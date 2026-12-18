import { occtFormatOf, type OcctFormat } from './storageKeys.ts';
import {
  capLikePattern,
  claimDecision,
  claimIdFor,
  monthlyCap,
  parseClaim,
  type ClaimDecision,
  type ClaimRules,
  type ConversionStatus,
} from './cadConversion.ts';
import { MAX_MODEL_BYTES, extensionOf } from './fileFormats.ts';

/**
 * Server viewing copies: a file gets a GLB made once by the copy worker (copy-worker/, on Modal),
 * stored as its converted_storage_key, so no browser has to convert or parse it on every open.
 * Three families:
 *   cad   STEP, IGES, BREP: copied at every size (spec 2026-12-13-step-server-copies-design.md)
 *   mesh  OBJ, FBX, 3MF, STL, PLY, DAE, 3DS, Rhino: copied only over MAX_MODEL_BYTES, the files a
 *         browser is never given (spec 2026-12-15-large-mesh-copies-design.md)
 *   gltf  GLB, glTF: as mesh, only over MAX_MODEL_BYTES; the copy is the browser's own tidy-up, made
 *         on the server, and keeps the Parts panel (spec 2026-12-18-large-glb-copies-design.md)
 *
 * Every rule lives here, pure, so the start and callback routes, the uploader and the viewer share
 * one definition and `node --test` covers it. Relative imports only (tested by node --test).
 */

/** The formats without a Parts panel, by extension. Rhino's label is "Rhino" (lib/modelLimits.ts). */
export const MESH_COPY_FORMATS = ['obj', 'fbx', '3mf', 'stl', 'ply', 'dae', '3ds', '3dm'] as const;
export type MeshCopyFormat = (typeof MESH_COPY_FORMATS)[number];
/** GLB and glTF: their copy is lib/model/optimizeGlb.ts run by the worker (copy-worker/gltf/). */
export const GLTF_COPY_FORMATS = ['glb', 'gltf'] as const;
export type GltfCopyFormat = (typeof GLTF_COPY_FORMATS)[number];
export type ServerCopyFormat = OcctFormat | MeshCopyFormat | GltfCopyFormat;
export type CopyFamily = 'cad' | 'mesh' | 'gltf';

/** Every server-copy format, in the order messages name them. */
export const SERVER_COPY_FORMAT_ORDER: readonly ServerCopyFormat[] = ['step', 'iges', 'brep', ...MESH_COPY_FORMATS, ...GLTF_COPY_FORMATS];

const MESH_SET: ReadonlySet<string> = new Set(MESH_COPY_FORMATS);
const GLTF_SET: ReadonlySet<string> = new Set(GLTF_COPY_FORMATS);

/** 'a.stp' → 'step', 'b.igs' → 'iges', 'c.brep' → 'brep', 'd.OBJ' → 'obj', 'e.glb' → 'glb', …; null for anything else. */
export function serverCopyFormatOf(filename: string): ServerCopyFormat | null {
  const occt = occtFormatOf(filename);
  if (occt) return occt;
  const ext = extensionOf(filename);
  if (MESH_SET.has(ext)) return ext as MeshCopyFormat;
  return GLTF_SET.has(ext) ? (ext as GltfCopyFormat) : null;
}

export function isServerCopyFilename(filename: string): boolean {
  return serverCopyFormatOf(filename) !== null;
}

export function copyFamilyOf(format: ServerCopyFormat): CopyFamily {
  if (MESH_SET.has(format)) return 'mesh';
  return GLTF_SET.has(format) ? 'gltf' : 'cad';
}

/**
 * Whether this file gets a server copy at all: every STEP / IGES / BREP file, and a mesh-format, GLB or
 * glTF file over MAX_MODEL_BYTES. The one question the viewer, the uploader and the start route ask.
 */
export function wantsServerCopy(filename: string, fileSize: number): boolean {
  const format = serverCopyFormatOf(filename);
  if (!format) return false;
  return copyFamilyOf(format) === 'cad' || fileSize > MAX_MODEL_BYTES;
}

/**
 * The formats the switch ignores: the worker refuses Rhino (copy-worker/copy_core.py) until its own
 * route passes its own gate, so a `3dm` in SERVER_COPY_FORMATS would only fail every big Rhino file
 * and raise the admins' Rhino limit past what the browser's rhino3dm.js can open (~250–300 MiB).
 */
const NOT_SWITCHABLE: ReadonlySet<ServerCopyFormat> = new Set<ServerCopyFormat>(['3dm']);

/**
 * SERVER_COPY_FORMATS, e.g. 'step,iges,brep,obj': lenient about separators and case. Only the
 * canonical names count; anything else, and `3dm` (NOT_SWITCHABLE), is dropped. Unset or empty is off.
 */
export function parseServerCopyFormats(value: string | undefined): ServerCopyFormat[] {
  const formats: ServerCopyFormat[] = [];
  for (const part of (value ?? '').toLowerCase().split(/[\s,;|]+/)) {
    const format = SERVER_COPY_FORMAT_ORDER.find((f) => f === part && !NOT_SWITCHABLE.has(f));
    if (format && !formats.includes(format)) formats.push(format);
  }
  return formats;
}

/** Whether this deployment makes server copies of this file's format. Server-only: the browser never reads SERVER_COPY_FORMATS. */
export function serverCopyEnabled(
  filename: string,
  value: string | undefined = process.env.SERVER_COPY_FORMATS
): boolean {
  const format = serverCopyFormatOf(filename);
  return format !== null && parseServerCopyFormats(value).includes(format);
}

/**
 * Whether the server, not the browser, makes this file's viewing copy: its format is switched on and the file
 * wants a copy (wantsServerCopy). The variant route refuses the browser's own copy only then: a GLB of 100 MiB
 * or less keeps the browser's tidy-up while `glb` is switched on. Server-only, as serverCopyEnabled.
 */
export function serverMakesCopy(
  filename: string,
  fileSize: number,
  value: string | undefined = process.env.SERVER_COPY_FORMATS
): boolean {
  return serverCopyEnabled(filename, value) && wantsServerCopy(filename, fileSize);
}

export const COPY_CLAIM_PREFIX = 'copy:';
/** The worker gives up at 25 minutes (copy-worker/app.py, timeout=1500): a claim older than 30 belongs to a job that died. */
export const COPY_CLAIM_STALE_MS = 30 * 60_000;
/** Stale claims are retried, but a file whose claim goes stale three times is marked failed. */
export const COPY_MAX_ATTEMPTS = 3;

export const COPY_CLAIMS: ClaimRules = {
  prefix: COPY_CLAIM_PREFIX,
  staleMs: COPY_CLAIM_STALE_MS,
  maxAttempts: COPY_MAX_ATTEMPTS,
};

export function copyClaimId(attempt: number, now: Date): string {
  return claimIdFor(COPY_CLAIM_PREFIX, attempt, now);
}

export function isCopyClaimId(id: string | null): boolean {
  return parseClaim(id, COPY_CLAIM_PREFIX) !== null;
}

/**
 * What the start route does with a STEP / IGES / BREP row that has no copy. A row whose job id is
 * not a copy claim has never had a copy attempted: a CloudConvert-era status or job id from before
 * 2026-09-03 means nothing here.
 */
export function copyClaimDecision(status: ConversionStatus, jobId: string | null, now: Date): ClaimDecision {
  if (!isCopyClaimId(jobId)) return { kind: 'claim', attempt: 1 };
  return claimDecision(status, jobId, now, COPY_CLAIMS);
}

export const DEFAULT_COPY_MONTHLY_CAP = 1000;

/** COPY_MONTHLY_CAP as a whole number of copies a month; anything unreadable means 1000. */
export function copyMonthlyCap(value: string | undefined): number {
  return monthlyCap(value, DEFAULT_COPY_MONTHLY_CAP);
}

export function copyCapLikePattern(now: Date): string {
  return capLikePattern(now, COPY_CLAIM_PREFIX);
}

/** Where a file's copy is stored: beside the original. */
export function serverCopyKey(storageKey: string): string {
  return `${storageKey}.glb`;
}

// ---- The viewer's side (components/viewers/useServerCopy.ts) ----

export const COPY_POLL_INTERVAL_MS = 3000;
/** How long the viewer waits for a copy once the browser's own conversion has failed. */
export const COPY_WAIT_LIMIT_MS = 5 * 60_000;
/** How long the viewer waits for the copy of a file the browser never tries (skipsBrowser). */
export const LARGE_COPY_WAIT_LIMIT_MS = 15 * 60_000;

/**
 * A server-copy format over MAX_MODEL_BYTES with no copy yet: the browser never tries it (only the
 * admins can upload one now; older uploads predate the limit), and the viewer waits for the server
 * copy instead. By format alone, whether or not copies are switched on: the browser cannot read
 * SERVER_COPY_FORMATS, and the start route says when no copy is coming (see noCopyOutcome).
 */
export function skipsBrowser(filename: string, fileSize: number, convertedStorageKey: string | null): boolean {
  return isServerCopyFilename(filename) && !convertedStorageKey && fileSize > MAX_MODEL_BYTES;
}

/** What the start route and /api/files/[id]/conversion-status answer. */
export interface CopyStatusBody {
  conversionStatus: ConversionStatus;
  convertedStorageKey: string | null;
  reason?: string;
}

/**
 * Whether a start-route answer means a copy exists or is being made. Capped, switched off, not
 * configured or not started (any reason, or not ok) means no copy is coming.
 */
export function copyExpected(ok: boolean, body: CopyStatusBody | null): boolean {
  if (!ok || !body || body.reason) return false;
  return !!body.convertedStorageKey || body.conversionStatus === 'processing';
}

/**
 * The biggest mesh-format, GLB or glTF file (OBJ, FBX, 3MF, STL, PLY, DAE, 3DS, GLB, glTF) the viewer
 * opens in the browser when no server copy is coming: the "200 MB" rule. Counted the way
 * LARGE_MODEL_BYTES counts its "500 MB" (lib/modelLimits.ts): the promised size plus the tiers' hidden
 * buffer. The planned tiers accept 100 / 210 / 520 MiB and advertise 100 / 200 / 500 MB, so any file the
 * Standard tier accepts still falls back to the browser. Measured earlier: about 200 MiB opens in the
 * browser, slowly; bigger files freeze or crash the tab. It lives here, not in modelLimits.ts, because
 * modelLimits.ts imports this file (a second import the other way would be a cycle) and only
 * noCopyOutcome uses it.
 */
export const BROWSER_FALLBACK_MAX_BYTES = 210 * 1024 * 1024;

/**
 * For a file the browser skips, when the start route says no copy is coming. 'failed' shows the
 * failure view. 'browser' opens the original in the browser, as before copies existed.
 *
 * A STEP / IGES / BREP file always fails: the browser cannot convert it at this size. A mesh-format,
 * GLB or glTF file is decided by what the route said:
 *   - its copy failed for good (200, status 'failed', no reason): a mesh-format file 'failed', at any
 *     size; a GLB or glTF file 'browser' while it is at most BROWSER_FALLBACK_MAX_BYTES, 'failed' above
 *     it. The GLB route refuses or caps files the browser opens today (GPU instancing; WebP, AVIF or
 *     texture transforms required; a quantized file whose copy is over 520 MiB; a timeout), and its
 *     verdict must not stop one of them opening;
 *   - copies switched off for its format (reason 'disabled', the route's 503): 'browser', at any size,
 *     which is what happened to it before copies existed;
 *   - any other no-copy answer (reason 'not-configured', 'capped' or 'retry', a refusal without one of
 *     those, or no answer at all): 'browser' while the file is at most BROWSER_FALLBACK_MAX_BYTES,
 *     'failed' above it, where the browser would freeze or crash.
 */
export function noCopyOutcome(
  filename: string,
  fileSize: number,
  ok: boolean,
  body: CopyStatusBody | null
): 'failed' | 'browser' {
  const format = serverCopyFormatOf(filename);
  if (!format || copyFamilyOf(format) === 'cad') return 'failed';
  // A copy failed for good: final for a mesh-format file; a GLB or glTF file takes the size rule below.
  const failedForGood = ok && body?.conversionStatus === 'failed' && !body.reason;
  if (failedForGood && copyFamilyOf(format) === 'mesh') return 'failed';
  if (body?.reason === 'disabled') return 'browser';
  return fileSize <= BROWSER_FALLBACK_MAX_BYTES ? 'browser' : 'failed';
}

export type CopyPollStep = 'swap' | 'stop' | 'show-failed' | 'show-slow' | 'wait';

/**
 * One status check while a copy is expected.
 *   swap         open the copy: the model is not on screen yet, or the browser failed
 *   stop         stop watching: the model is on screen, or no copy is coming while the browser still tries
 *   show-failed  the browser failed and no copy is coming
 *   show-slow    the browser failed and the copy has taken waitLimitMs since
 *   wait         check again
 * failedAt is when the browser's own conversion failed, or null while it has not. A file the browser
 * never tries counts as failed from the start, with LARGE_COPY_WAIT_LIMIT_MS as its waitLimitMs.
 */
export function copyPollStep(
  status: ConversionStatus,
  key: string | null,
  modelShown: boolean,
  failedAt: number | null,
  now: number,
  waitLimitMs: number = COPY_WAIT_LIMIT_MS
): CopyPollStep {
  if (failedAt === null && modelShown) return 'stop';
  if (status === 'completed' && key) return 'swap';
  if (status !== 'processing') return failedAt === null ? 'stop' : 'show-failed';
  if (failedAt !== null && now - failedAt >= waitLimitMs) return 'show-slow';
  return 'wait';
}
