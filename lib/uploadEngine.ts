/**
 * The state machine behind every upload: a batch of files, a pool that sends them, and what the
 * person can do to any one of them. lib/useUpload.ts is a thin React wrapper around this.
 *
 * Kept free of React, the DOM and `@/` imports so a whole batch, including the failures nobody can
 * reproduce by hand, runs under plain `node --test` with a fake network.
 */
import type { FileWithPath } from '../components/ui/FileDropzone';
import type { UploadItem } from '../components/ui/UploadProgress';
import type { VariantResult } from './model/runOptimize';
import type { PlanLimitPayload } from './planLimits';
import { putParts, putWithRetry, type TransferEnv } from './transfer.ts';
import {
  UploadCancelled,
  UploadFailure,
  apiFailure,
  asUploadFailure,
  failureMessage,
} from './uploadFailure.ts';
import type { UploadReport } from './clientReports.ts';

/** Files sent at once. Their parts share the transfer slots, which are the real network limit. */
export const CONCURRENCY = 4;

/** Attempts at the small JSON calls either side of a transfer. Losing one must not cost the transfer. */
const API_ATTEMPTS = 3;

/**
 * How long publishing waits for the lighter copies once every original is in. The originals are
 * what reviewers need; a copy that takes longer than this finishes in the background.
 */
export const VARIANT_WAIT_MS = 60_000;

/** Part links last 12 hours. Past this age a retry starts over rather than trust them. */
const RESUME_MAX_AGE_MS = 11 * 60 * 60 * 1000;

/** 'optimizing': every original that will land has landed; only lighter copies are being made. */
export type UploadActivity = 'uploading' | 'optimizing' | 'idle';

export interface UploadContext {
  versionId: string;
  projectId: string;
  portalId: string;
}

export interface EngineEnv extends TransferEnv {
  fetch: typeof fetch;
  requestTimeoutMs: number;
  isOnline: () => boolean;
  shouldPrepareVariant: (filename: string, bytes: number) => boolean;
  prepareVariant: (file: File, signal: AbortSignal) => Promise<VariantResult | null>;
  readPlanLimit: (res: Response) => Promise<PlanLimitPayload | null>;
  openUpgradeDialog: (payload: PlanLimitPayload) => void;
  /** Called after a file is registered, for the conversions the server starts. */
  afterRegistered: (fileId: string, filename: string, bytes: number) => void;
  /** Operational report, never awaited and never able to fail an upload. */
  report: (r: UploadReport) => void;
  /** What the batch is doing, whenever it changes: drives the leave-page warning and the crash note. */
  onActivity?: (activity: UploadActivity) => void;
  variantWaitMs?: number;
}

interface PresignResponse {
  fileId: string;
  storageKey: string;
  presignedUrl: string | null;
  multipart: { uploadId: string; partSize: number; urls: string[] } | null;
}

/** What a retry needs in order to carry on instead of starting over. */
interface ResumableUpload {
  presign: PresignResponse;
  /** Parts storage has confirmed. Unused for a single PUT. */
  done: Set<number>;
  /** Every byte is in storage; only registering is left. */
  transferred: boolean;
  /** Registering was sent at least once, so "already registered" is our own lost answer. */
  registerTried: boolean;
  versionId: string;
  startedAt: number;
}

class PlanLimitHit extends Error {
  payload: PlanLimitPayload;
  constructor(payload: PlanLimitPayload) {
    super(payload.error);
    this.payload = payload;
  }
}

type Phase = 'transfer' | 'registering' | 'variant';

const isLanded = (i: UploadItem) => i.state === 'done' || i.state === 'optimizing';
const isMoving = (i: UploadItem) => i.state === 'pending' || i.state === 'uploading';
const isLeftBehind = (i: UploadItem) => i.state === 'failed' || i.state === 'blocked' || i.state === 'skipped';

export function createUploadEngine(env: EngineEnv, onChange: (items: UploadItem[]) => void) {
  let items: UploadItem[] = [];
  let files = new Map<string, FileWithPath>();
  let ctx: UploadContext | null = null;
  let queue: FileWithPath[] = [];
  /** How many pools are running. A second beside a running one would send the same files twice. */
  let activePools = 0;
  let blocked = false;
  /** Bumped by reset() so work belonging to a discarded batch can tell. */
  let generation = 0;

  const active = new Map<string, { controller: AbortController; phase: Phase }>();
  const resumable = new Map<string, ResumableUpload>();
  let variantQueue: { path: string; file: File; fileId: string }[] = [];
  let variantChain: Promise<void> = Promise.resolve();
  let variantsLeft = 0;

  const activity = (): UploadActivity => (activePools > 0 ? 'uploading' : variantsLeft > 0 ? 'optimizing' : 'idle');
  let lastActivity: UploadActivity = 'idle';
  const noteActivity = () => {
    const now = activity();
    if (now === lastActivity) return;
    lastActivity = now;
    env.onActivity?.(now);
  };

  const write = (next: UploadItem[]) => {
    items = next;
    onChange(items);
  };
  const patch = (path: string, next: Partial<UploadItem>) =>
    write(items.map((i) => (i.path === path ? { ...i, ...next } : i)));
  const item = (path: string) => items.find((i) => i.path === path);

  // ── Small JSON calls ────────────────────────────────────────────────────────

  const postJson = (url: string, body: unknown, method = 'POST') =>
    env.fetch(url, {
      method,
      signal: AbortSignal.timeout(env.requestTimeoutMs),
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });

  /** Retries a call that never got an answer, or got a 5xx. */
  async function withApiRetry<T>(
    call: () => Promise<T>,
    signal?: AbortSignal
  ): Promise<T> {
    for (let attempt = 1; ; attempt++) {
      try {
        return await call();
      } catch (err) {
        if (signal?.aborted) throw new UploadCancelled();
        const failure = err instanceof UploadFailure ? err : null;
        const name = (err as { name?: string } | null)?.name;
        const noAnswer = name === 'TypeError' || name === 'TimeoutError';
        const serverFault =
          failure !== null && failure.reason === 'server' && (failure.status === null || failure.status >= 500);
        if (attempt >= API_ATTEMPTS || !(noAnswer || serverFault)) throw err;
        await env.waitForOnline(signal);
        await env.sleep(1000 * 2 ** (attempt - 1), signal);
        if (signal?.aborted) throw new UploadCancelled();
      }
    }
  }

  async function presign(entry: FileWithPath, context: UploadContext, signal: AbortSignal): Promise<PresignResponse> {
    return withApiRetry(async () => {
      const res = await postJson('/api/files/upload', {
        versionId: context.versionId,
        projectId: context.projectId,
        portalId: context.portalId,
        filename: entry.file.name,
        contentType: entry.file.type || 'application/octet-stream',
        // Signed into the link; must equal what is sent.
        fileSize: entry.file.size,
        // Says this tab understands parts and attaches the lighter copy afterwards. A tab opened
        // before that shipped does not send it, and gets the answer it always got.
        protocol: 2,
      });
      const limit = await env.readPlanLimit(res);
      if (limit) throw new PlanLimitHit(limit);
      if (!res.ok) throw apiFailure(res.status);
      return (await res.json()) as PresignResponse;
    }, signal);
  }

  async function register(entry: FileWithPath, context: UploadContext, r: ResumableUpload): Promise<void> {
    const p = r.presign;
    const slash = entry.path.lastIndexOf('/');
    await withApiRetry(async () => {
      const replay = r.registerTried;
      r.registerTried = true;
      const res = await postJson('/api/files/complete', {
        fileId: p.fileId,
        versionId: context.versionId,
        filename: entry.file.name,
        storageKey: p.storageKey,
        fileSize: entry.file.size,
        fileType: entry.file.type || 'application/octet-stream',
        folderPath: slash >= 0 ? entry.path.slice(0, slash) : null,
        hasOptimizedVariant: false,
        uploadId: p.multipart?.uploadId ?? null,
      });
      // The server re-checks the plan on the stored size and, when it refuses, has already deleted
      // the object, so a retry must not resume against it.
      const limit = await env.readPlanLimit(res);
      if (limit) {
        resumable.delete(entry.path);
        throw new PlanLimitHit(limit);
      }
      // Our own earlier attempt registered it and only its answer was lost.
      if (res.status === 409 && replay) return;
      // Storage does not hold what this upload says it does: start over rather than resume into it.
      if (res.status === 400) resumable.delete(entry.path);
      if (!res.ok) throw apiFailure(res.status);
    });
  }

  function abortMultipart(entry: FileWithPath | undefined, r: ResumableUpload | undefined) {
    if (!entry || !r?.presign.multipart) return;
    env
      .fetch('/api/files/upload/abort', {
        method: 'POST',
        keepalive: true,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          versionId: r.versionId,
          fileId: r.presign.fileId,
          filename: entry.file.name,
          uploadId: r.presign.multipart.uploadId,
        }),
      })
      .catch(() => {
        // Storage drops unfinished uploads by itself after a week.
      });
  }

  // ── One file ────────────────────────────────────────────────────────────────

  async function isReadable(file: File): Promise<boolean> {
    try {
      await file.slice(0, 1).arrayBuffer();
      return true;
    } catch {
      return false;
    }
  }

  async function uploadOne(entry: FileWithPath): Promise<void> {
    const context = ctx;
    if (!context) return;
    const gen = generation;
    const mine = () => gen === generation;
    const controller = new AbortController();
    const { signal } = controller;
    const run = { controller, phase: 'transfer' as Phase };
    active.set(entry.path, run);

    const size = entry.file.size;
    const startedAt = Date.now();
    let sent = 0;
    let retries = 0;

    let r = resumable.get(entry.path);
    if (r && (r.versionId !== context.versionId || Date.now() - r.startedAt > RESUME_MAX_AGE_MS)) {
      resumable.delete(entry.path);
      r = undefined;
    }

    patch(entry.path, { state: 'uploading', progress: 0, error: undefined, reconnecting: false });

    try {
      if (!r) {
        const presigned = await presign(entry, context, signal);
        r = {
          presign: presigned,
          done: new Set(),
          transferred: false,
          registerTried: false,
          versionId: context.versionId,
          startedAt: Date.now(),
        };
        if (signal.aborted) {
          abortMultipart(entry, r);
          throw new UploadCancelled();
        }
        // A single PUT has nothing to resume until its bytes are in; parts do from the start.
        if (presigned.multipart) resumable.set(entry.path, r);
      }
      const p = r.presign;

      const onProgress = (bytes: number) => {
        // Moving again clears the note; a restart (fewer bytes than before) does not.
        const moved = bytes > sent;
        sent = bytes;
        if (!mine()) return;
        const progress = size > 0 ? Math.min(100, Math.round((bytes / size) * 100)) : 100;
        const now = item(entry.path);
        if (now && now.progress === progress && !(moved && now.reconnecting)) return;
        patch(entry.path, moved ? { progress, reconnecting: false } : { progress });
      };
      const onRetry = () => {
        retries++;
        if (mine()) patch(entry.path, { reconnecting: true });
      };

      if (r.transferred) {
        onProgress(size);
      } else if (p.multipart) {
        await putParts(env, entry.file, p.multipart, r.done, { signal, onProgress, onRetry });
      } else if (p.presignedUrl) {
        await putWithRetry(env, p.presignedUrl, entry.file, {
          contentType: entry.file.type || 'application/octet-stream',
          signal,
          onProgress,
          onRetry,
        });
      } else {
        throw new UploadFailure('server', null, 'No upload link in the answer');
      }

      // From here a skip is too late: the server may already have registered the file, and telling
      // the person it was skipped while reviewers can see it would be worse than finishing.
      run.phase = 'registering';
      r.transferred = true;
      resumable.set(entry.path, r);
      await register(entry, context, r);
      resumable.delete(entry.path);
      if (!mine()) return;

      env.afterRegistered(p.fileId, entry.file.name, size);
      patch(entry.path, { state: 'done', progress: 100, error: undefined, reconnecting: false });
      if (env.shouldPrepareVariant(entry.file.name, size)) {
        variantQueue.push({ path: entry.path, file: entry.file, fileId: p.fileId });
      }
    } catch (err) {
      if (!mine()) return;
      if (err instanceof PlanLimitHit) {
        patch(entry.path, { state: 'blocked', reconnecting: false });
        // One dialog per batch, however many workers hit the wall at once.
        if (!blocked) {
          blocked = true;
          env.openUpgradeDialog(err.payload);
        }
        return;
      }
      if (signal.aborted) {
        // skip() already set the row and tidied up.
        return;
      }
      let failure = asUploadFailure(err, env.isOnline());
      // A file that moved or changed on disk reaches XHR as a plain network error. Telling someone
      // to check their internet for that sends them the wrong way.
      if ((failure.reason === 'network' || failure.reason === 'stalled') && !(await isReadable(entry.file))) {
        failure = new UploadFailure('file_unreadable', failure.status);
      }
      if (!mine()) return;
      if (failure.reason === 'expired' || failure.reason === 'file_unreadable') {
        abortMultipart(entry, resumable.get(entry.path));
        resumable.delete(entry.path);
      }
      console.error(`Upload failed for ${entry.path} (${failure.reason})`, err);
      patch(entry.path, { state: 'failed', error: failureMessage(failure.reason), reconnecting: false });
      env.report({
        kind: 'upload_failed',
        filename: entry.file.name,
        reason: failure.reason,
        status: failure.status,
        sizeBytes: size,
        sentBytes: sent,
        retries,
        parts: r?.presign.multipart?.urls.length ?? 1,
        partsDone: r?.done.size ?? 0,
        elapsedMs: Date.now() - startedAt,
      });
    } finally {
      if (active.get(entry.path) === run) active.delete(entry.path);
    }
  }

  // ── The lighter viewer copies, after the originals ──────────────────────────

  /**
   * Start the copies that are waiting. They run after the pool rather than inside it, one at a
   * time: preparing one takes many times the file's size in memory, and doing that while other
   * files were in flight is what killed transfers in the 2026-09-03 incident.
   *
   * Nothing here can fail an upload. The original is registered already, and it is what the viewer
   * opens whenever there is no copy.
   */
  function drainVariants(): Promise<void> {
    const jobs = variantQueue;
    variantQueue = [];
    const gen = generation;
    for (const job of jobs) {
      variantsLeft++;
      variantChain = variantChain
        .then(() => runVariant(job, gen))
        .finally(() => {
          variantsLeft--;
          noteActivity();
        });
    }
    return variantChain;
  }

  async function runVariant(job: { path: string; file: File; fileId: string }, gen: number): Promise<void> {
    const mine = () => gen === generation;
    const controller = new AbortController();
    const { signal } = controller;
    const run = { controller, phase: 'variant' as Phase };
    if (mine()) {
      active.set(job.path, run);
      patch(job.path, { state: 'optimizing' });
    }
    try {
      const variant = await env.prepareVariant(job.file, signal);
      if (!variant || signal.aborted) return;
      if (!variant.worthStoring) {
        console.info(`${variant.summary}; not worth a second upload, keeping the original.`);
        return;
      }
      const base = `/api/files/${job.fileId}/variant`;
      const res = await postJson(base, { size: variant.buffer.byteLength });
      if (!res.ok) throw apiFailure(res.status);
      const { url } = (await res.json()) as { url: string };
      await putWithRetry(env, url, variant.buffer, { contentType: 'model/gltf-binary', signal });
      const attached = await withApiRetry(async () => {
        const r = await postJson(base, {}, 'PUT');
        if (r.status >= 500) throw apiFailure(r.status);
        return r;
      }, signal);
      if (!attached.ok) throw apiFailure(attached.status);
      console.info(variant.summary);
    } catch (err) {
      if (signal.aborted) return;
      const failure = asUploadFailure(err, env.isOnline());
      console.warn(`Could not store the lighter copy of ${job.file.name} (${failure.reason})`, err);
      env.report({
        kind: 'variant_failed',
        filename: job.file.name,
        reason: failure.reason,
        status: failure.status,
        sizeBytes: job.file.size,
      });
    } finally {
      if (active.get(job.path) === run) active.delete(job.path);
      if (mine()) patch(job.path, { state: 'done' });
    }
  }

  // ── The batch ───────────────────────────────────────────────────────────────

  async function runPool(entries: FileWithPath[]): Promise<boolean> {
    // A fresh run, so a retry after freeing space is allowed to try again (and to re-open the
    // dialog if it hits the limit again).
    blocked = false;
    const gen = generation;
    activePools++;
    noteActivity();
    queue = [...entries];
    let copies: Promise<void> | null = null;
    try {
      const worker = async () => {
        for (;;) {
          // Storage is full: every further presign would be refused too, so stop pulling files
          // instead of sending the rest of the batch to the wall.
          if (blocked || gen !== generation) return;
          const next = queue.shift();
          if (!next) return;
          await uploadOne(next);
        }
      };
      await Promise.all(Array.from({ length: Math.min(CONCURRENCY, entries.length) }, worker));
      if (gen !== generation) return false;
      // Whatever was never started is not a failure, it is just not uploaded.
      if (blocked) for (const left of queue) patch(left.path, { state: 'blocked' });
      queue = [];

      copies = drainVariants();
    } finally {
      activePools--;
      noteActivity();
      onChange(items);
    }
    if (!items.every(isLanded)) return false;
    // The pool is already over here, so a row can be skipped or the package published meanwhile.
    await Promise.race([copies, env.sleep(env.variantWaitMs ?? VARIANT_WAIT_MS)]);
    return gen === generation;
  }

  return {
    /** Upload everything. Resolves true only if every file landed. */
    start(list: FileWithPath[], context: UploadContext): Promise<boolean> {
      ctx = context;
      // Two files can arrive with the same path (the same name picked twice). Rows are keyed by it,
      // so each must be its own or one could never be retried. Only the key changes: the name shown
      // and stored is the file's, and the folder is the part before the last slash.
      const seen: Record<string, number> = {};
      const unique = list.map((f) => {
        const key = `p:${f.path}`;
        seen[key] = (seen[key] ?? 0) + 1;
        return seen[key] === 1 ? f : { ...f, path: `${f.path}#${seen[key]}` };
      });
      files = new Map(unique.map((f) => [f.path, f] as [string, FileWithPath]));
      resumable.clear();
      write(
        unique.map((f) => ({
          path: f.path,
          filename: f.file.name,
          progress: 0,
          bytes: f.file.size,
          state: 'pending' as const,
        }))
      );
      return runPool(unique);
    },

    /**
     * Re-run ONLY the files that did not land: failed, or blocked by a full plan. Not the skipped
     * ones, which the person chose to leave out. Files that landed are never sent again, which
     * would register them a second time.
     */
    async retryFailed(): Promise<boolean> {
      // A second pool beside a running one would restart files the first is still sending.
      if (activePools > 0) return false;
      const again = items
        .filter((i) => i.state === 'failed' || i.state === 'blocked')
        .map((i) => files.get(i.path))
        .filter((f): f is FileWithPath => Boolean(f));
      if (again.length === 0) return items.length > 0 && items.every(isLanded);
      // Claimed now, so a row the pool has not reached yet cannot also be retried on its own.
      const claimed = new Set(again.map((f) => f.path));
      write(
        items.map((i) =>
          claimed.has(i.path) ? { ...i, state: 'pending' as const, progress: 0, error: undefined } : i
        )
      );
      return runPool(again);
    },

    /** Retry one failed or skipped file. Resolves true only if every file has now landed. */
    async retry(path: string): Promise<boolean> {
      const entry = files.get(path);
      const state = item(path)?.state;
      if (!entry || activePools > 0) return false;
      if (state !== 'failed' && state !== 'skipped') return false;
      return runPool([entry]);
    },

    /**
     * Leave one file out. Stops it if it is moving, and lets the rest of the batch finish. On a row
     * that is only being optimised, skips that step: the file itself is already in.
     *
     * Returns false when it is too late (the file is being registered, or is already in).
     */
    skip(path: string): boolean {
      const current = item(path);
      const entry = files.get(path);
      if (!current || !entry) return false;
      const run = active.get(path);
      if (current.state === 'optimizing') {
        run?.controller.abort();
        return true;
      }
      if (current.state === 'done' || current.state === 'skipped') return false;
      if (run?.phase === 'registering') return false;

      queue = queue.filter((f) => f.path !== path);
      const r = resumable.get(path);
      const wasMoving = current.state === 'uploading';
      patch(path, { state: 'skipped', error: undefined, reconnecting: false });
      run?.controller.abort();
      resumable.delete(path);
      abortMultipart(entry, r);
      if (wasMoving || current.state === 'failed') {
        env.report({
          kind: 'upload_skipped',
          filename: entry.file.name,
          reason: wasMoving ? 'while_uploading' : 'after_failure',
          status: null,
          sizeBytes: entry.file.size,
          sentBytes: Math.round((current.progress / 100) * entry.file.size),
        });
      }
      return true;
    },

    /** Forget everything. Anything still moving stops, and nothing it does afterwards is shown. */
    reset() {
      generation++;
      active.forEach((run) => {
        if (run.phase === 'transfer') run.controller.abort();
      });
      resumable.forEach((r, path) => abortMultipart(files.get(path), r));
      resumable.clear();
      active.clear();
      queue = [];
      variantQueue = [];
      files = new Map();
      ctx = null;
      write([]);
    },

    /** Drop what the person is publishing without. Call once the batch is idle. */
    releaseUnlanded() {
      resumable.forEach((r, path) => abortMultipart(files.get(path), r));
      resumable.clear();
    },

    items: () => items,
    /** Whether the last run stopped on a plan limit. */
    wasBlocked: () => blocked,
    isRunning: () => activePools > 0,
    /** Every file is in. A row still being optimised counts: its original is registered. */
    allLanded: () => items.length > 0 && items.every(isLanded),
    hasFailedOrBlocked: () => items.some((i) => i.state === 'failed' || i.state === 'blocked'),
    /** Nothing is moving, some files are in and some are not: publishing without the rest is possible. */
    canPublishWithout: () =>
      activePools === 0 && !items.some(isMoving) && items.some(isLanded) && items.some(isLeftBehind),
  };
}

export type UploadEngine = ReturnType<typeof createUploadEngine>;
