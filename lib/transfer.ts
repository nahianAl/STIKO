/**
 * Sending bytes from the browser straight to storage: one PUT, or many parts.
 *
 * No React and no `@/` imports, so it runs under plain `node --test` with a fake XMLHttpRequest.
 */
import {
  MAX_PART_ATTEMPTS,
  MAX_UPLOAD_ATTEMPTS,
  isRetriableUploadFailure,
  retryDelayMs,
  shouldAbortForStall,
} from './uploadRetry.ts';
import { UploadCancelled, UploadFailure, storageFailure } from './uploadFailure.ts';
import { partRange } from './uploadPlan.ts';
import type { TransferSlots } from './transferSlots.ts';

export interface TransferEnv {
  slots: TransferSlots;
  createXhr: () => XMLHttpRequest;
  sleep: (ms: number, signal?: AbortSignal) => Promise<void>;
  /** Resolves at once when online; otherwise when the connection returns, or after a while. */
  waitForOnline: (signal?: AbortSignal) => Promise<void>;
  /** How often the stall watchdog looks. */
  watchdogMs?: number;
  now?: () => number;
}

export interface PutOptions {
  /** Sent as Content-Type when given. A part must not send one: its URL was not signed with it. */
  contentType?: string;
  /** Bytes of THIS body handed to the network so far. */
  onProgress?: (sentBytes: number) => void;
  /** An attempt failed and another will follow. */
  onRetry?: () => void;
  signal?: AbortSignal;
}

/** One PUT attempt. XHR rather than fetch: fetch still has no upload progress event. */
export function putOnce(env: TransferEnv, url: string, body: Blob | ArrayBuffer, opts: PutOptions): Promise<void> {
  const { signal } = opts;
  const now = env.now ?? Date.now;
  return new Promise<void>((resolve, reject) => {
    if (signal?.aborted) return reject(new UploadCancelled());
    const xhr = env.createXhr();

    // A black-holed socket fires neither onload nor onerror, so without this the promise never
    // settles. It is a stall detector and not a total timeout: a slow upload keeps emitting progress.
    let lastProgressAt = now();
    let stalled = false;
    let settled = false;
    const watchdog = setInterval(() => {
      if (!shouldAbortForStall(now() - lastProgressAt)) return;
      stalled = true;
      xhr.abort();
    }, env.watchdogMs ?? 5_000);

    const onCancel = () => xhr.abort();
    const settle = (act: () => void) => {
      if (settled) return;
      settled = true;
      clearInterval(watchdog);
      signal?.removeEventListener('abort', onCancel);
      act();
    };
    signal?.addEventListener('abort', onCancel, { once: true });

    xhr.open('PUT', url);
    if (opts.contentType) xhr.setRequestHeader('Content-Type', opts.contentType);
    xhr.upload.onprogress = (e) => {
      lastProgressAt = now();
      opts.onProgress?.(e.loaded);
    };
    xhr.onload = () =>
      settle(() => (xhr.status >= 200 && xhr.status < 300 ? resolve() : reject(storageFailure(xhr.status))));
    // No HTTP response ever arrived: a connection reset, a dropped VPN, a proxy closing the socket,
    // or a file that changed on disk while it was being read.
    xhr.onerror = () => settle(() => reject(new UploadFailure('network')));
    xhr.onabort = () =>
      settle(() => reject(stalled && !signal?.aborted ? new UploadFailure('stalled') : new UploadCancelled()));
    xhr.send(body);
  });
}

/**
 * PUT with bounded retries. The browser sends straight to storage, so anything between the two can
 * reset the connection: flaky wifi, a VPN, a proxy inspecting TLS, a laptop suspending.
 *
 * Every attempt takes its own slot, so the wait between attempts never holds one.
 */
export async function putWithRetry(
  env: TransferEnv,
  url: string,
  body: Blob | ArrayBuffer,
  opts: PutOptions & { maxAttempts?: number }
): Promise<void> {
  const maxAttempts = opts.maxAttempts ?? MAX_UPLOAD_ATTEMPTS;
  for (let attempt = 0; ; attempt++) {
    try {
      await env.slots.run(() => putOnce(env, url, body, opts), opts.signal);
      return;
    } catch (err) {
      if (opts.signal?.aborted) throw new UploadCancelled();
      if (!(err instanceof UploadFailure)) throw err;
      if (attempt >= maxAttempts - 1 || !isRetriableUploadFailure(err.status)) throw err;
      opts.onRetry?.();
      // This body starts over, so its progress must too rather than appear stuck where it dropped.
      opts.onProgress?.(0);
      await env.waitForOnline(opts.signal);
      await env.sleep(retryDelayMs(attempt), opts.signal);
      if (opts.signal?.aborted) throw new UploadCancelled();
    }
  }
}

/** Parts of one file in flight at once. Fewer than the slots, so a small file is never shut out. */
export const PARTS_PER_FILE = 3;

/**
 * Send every part not yet in `done`, adding each to it as it lands. A later call with the same
 * `done` sends only what is left: that is the whole of "resume".
 */
export async function putParts(
  env: TransferEnv,
  file: Blob,
  parts: { partSize: number; urls: readonly string[] },
  done: Set<number>,
  opts: PutOptions
): Promise<void> {
  const sent: Record<number, number> = {};
  const size = (n: number) => {
    const { start, end } = partRange(n, parts.partSize, file.size);
    return end - start;
  };
  const report = () => {
    let total = 0;
    parts.urls.forEach((_, i) => {
      total += done.has(i + 1) ? size(i + 1) : sent[i + 1] ?? 0;
    });
    opts.onProgress?.(total);
  };

  const queue = parts.urls.map((_, i) => i + 1).filter((n) => !done.has(n));
  report();

  // One part giving up ends the file's run; its siblings stop with it rather than spend minutes
  // failing the same way. What already landed stays landed.
  const inner = new AbortController();
  const onOuter = () => inner.abort();
  opts.signal?.addEventListener('abort', onOuter, { once: true });
  if (opts.signal?.aborted) inner.abort();
  let failure: unknown = null;

  const worker = async () => {
    for (;;) {
      if (failure) return;
      const n = queue.shift();
      if (n === undefined) return;
      const { start, end } = partRange(n, parts.partSize, file.size);
      try {
        await putWithRetry(env, parts.urls[n - 1], file.slice(start, end), {
          maxAttempts: MAX_PART_ATTEMPTS,
          signal: inner.signal,
          onRetry: opts.onRetry,
          onProgress: (b) => {
            sent[n] = b;
            report();
          },
        });
        done.add(n);
        report();
      } catch (err) {
        // The first error is the cause; the ones after it are the abort below.
        if (!failure) failure = err;
        inner.abort();
        return;
      }
    }
  };

  try {
    await Promise.all(Array.from({ length: Math.min(PARTS_PER_FILE, queue.length) }, worker));
  } finally {
    opts.signal?.removeEventListener('abort', onOuter);
  }
  if (opts.signal?.aborted) throw new UploadCancelled();
  if (failure) throw failure;
}
