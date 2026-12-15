import {
  CAD_CONVERSION_FORMATS,
  ENABLED_CAD_FORMATS,
  extensionOf,
  MODEL_FORMATS,
  type CadFormat,
} from './fileFormats.ts';

/**
 * Native CAD parts (SolidWorks, Inventor, CATIA, NX/Creo, Parasolid, JT, ACIS) are shown as GLBs:
 * the CAD worker (cad-worker/, on Modal) converts each one once, and the GLB becomes the file's
 * converted_storage_key. These are the rules around that, kept pure so they can be tested and
 * shared by the routes, the viewer and the portal page. The worker and the claim/callback protocol
 * are in docs/superpowers/specs/2026-10-18-sldprt-conversion-design.md; the format table in
 * docs/superpowers/specs/2026-11-19-more-cad-formats-design.md.
 */

/** Any format the worker converts, switched on or not: a converted file must keep opening. */
export function isCadFilename(filename: string): boolean {
  return Object.prototype.hasOwnProperty.call(CAD_CONVERSION_FORMATS, extensionOf(filename));
}

/** Whether this build converts the file's format (NEXT_PUBLIC_CAD_CONVERSION_FORMATS). */
export function cadFormatEnabled(filename: string, enabled: readonly string[] = ENABLED_CAD_FORMATS): boolean {
  return isCadFilename(filename) && enabled.includes(extensionOf(filename));
}

/** The app, noun and fallback advice for a CAD file, or null for anything else. */
export function cadLabel(filename: string): CadFormat | null {
  return isCadFilename(filename) ? CAD_CONVERSION_FORMATS[extensionOf(filename)] : null;
}

/** The portal's loading text while a CAD file has no GLB yet. */
export function cadPreparingLabel(filename: string): string {
  const label = cadLabel(filename);
  return label ? `Preparing ${label.app} ${label.noun}…` : 'Preparing file…';
}

/** A CAD file with no GLB yet: converting, deferred, failed, or switched off. */
export function isPendingCad(filename: string, convertedStorageKey: string | null): boolean {
  return isCadFilename(filename) && !convertedStorageKey;
}

/**
 * Whether the 3D viewer shows this file. A CAD file only through its GLB, whatever the switch
 * says, so files converted before a switch-off keep working.
 */
export function opensAsModel(filename: string, convertedStorageKey: string | null): boolean {
  if (isCadFilename(filename)) return !!convertedStorageKey;
  return MODEL_FORMATS.includes(extensionOf(filename));
}

/** files.conversion_job_id while a part converts: 'cad:<attempt>:<ISO time>'. */
export const CAD_CLAIM_PREFIX = 'cad:';
/** The worker gives up at 10 minutes; a claim older than this belongs to a job that died. */
export const CAD_CLAIM_STALE_MS = 15 * 60_000;
/** Stale claims are retried, but a file that kills the worker three times is marked failed. */
export const CAD_MAX_ATTEMPTS = 3;

/**
 * The claim columns' rules, shared by native CAD parts ('cad:') and server viewing copies
 * ('copy:', lib/serverCopy.ts). A claim is '<prefix><attempt>:<ISO time>'.
 */
export interface ClaimRules {
  prefix: string;
  staleMs: number;
  maxAttempts: number;
}

export const CAD_CLAIMS: ClaimRules = {
  prefix: CAD_CLAIM_PREFIX,
  staleMs: CAD_CLAIM_STALE_MS,
  maxAttempts: CAD_MAX_ATTEMPTS,
};

export function claimIdFor(prefix: string, attempt: number, now: Date): string {
  return `${prefix}${attempt}:${now.toISOString()}`;
}

export function cadClaimId(attempt: number, now: Date): string {
  return claimIdFor(CAD_CLAIM_PREFIX, attempt, now);
}

/** A claim of this prefix, or null for anything else (another prefix, a CloudConvert job id, junk). */
export function parseClaim(jobId: string | null, prefix: string): { attempt: number; claimedAt: number } | null {
  const id = jobId ?? '';
  if (!id.startsWith(prefix)) return null;
  const match = /^([1-9]\d*):(.+)$/.exec(id.slice(prefix.length));
  if (!match) return null;
  const claimedAt = Date.parse(match[2]);
  if (Number.isNaN(claimedAt)) return null;
  return { attempt: Number(match[1]), claimedAt };
}

export function parseCadClaim(jobId: string | null): { attempt: number; claimedAt: number } | null {
  return parseClaim(jobId, CAD_CLAIM_PREFIX);
}

export type ConversionStatus = 'pending' | 'processing' | 'completed' | 'failed' | null;

export type ClaimDecision =
  | { kind: 'claim'; attempt: number }
  | { kind: 'wait' }
  | { kind: 'give-up' }
  | { kind: 'final' };

/** What the start route does with a row: claim it, wait for a live claim, give up, or leave it. */
export function claimDecision(
  status: ConversionStatus,
  jobId: string | null,
  now: Date,
  rules: ClaimRules = CAD_CLAIMS
): ClaimDecision {
  if (status === 'completed' || status === 'failed') return { kind: 'final' };
  if (status !== 'processing') return { kind: 'claim', attempt: 1 };
  const claim = parseClaim(jobId, rules.prefix);
  if (!claim) return { kind: 'claim', attempt: 1 };
  if (now.getTime() - claim.claimedAt <= rules.staleMs) return { kind: 'wait' };
  if (claim.attempt >= rules.maxAttempts) return { kind: 'give-up' };
  return { kind: 'claim', attempt: claim.attempt + 1 };
}

/** LIKE pattern for this UTC month's claims of a prefix. A reclaim overwrites the earlier one, so it can undercount slightly. */
export function capLikePattern(now: Date, prefix: string = CAD_CLAIM_PREFIX): string {
  return `${prefix}%:${now.toISOString().slice(0, 7)}-%`;
}

/** The first day of next month (UTC), as YYYY-MM-DD, for "Preview available from …". */
export function firstOfNextMonth(now: Date): string {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1)).toISOString().slice(0, 10);
}

export const DEFAULT_MONTHLY_CAP = 300;

/** SLDPRT_MONTHLY_CAP (shared by every converted format, despite its name) as a whole number of conversions; anything unreadable means the fallback (the default). */
export function monthlyCap(value: string | undefined, fallback: number = DEFAULT_MONTHLY_CAP): number {
  const trimmed = (value ?? '').trim();
  if (!/^\d+$/.test(trimmed)) return fallback;
  return Number(trimmed);
}

/**
 * The worker's start reply. The start endpoint never reads the file, so no reply is a verdict on
 * it: only a 200 with a call id means a job is running, and everything else is retried.
 */
export function workerStartOutcome(status: number | null, body: unknown): 'started' | 'retry' {
  const callId = (body as { callId?: unknown } | null)?.callId;
  return status === 200 && typeof callId === 'string' && callId.length > 0 ? 'started' : 'retry';
}

export interface CallbackBody {
  fileId: string;
  claimId: string;
  token: string;
  ok: boolean;
  glbBytes?: number;
  reason?: string;
}

export function parseCallbackBody(raw: unknown): CallbackBody | null {
  if (!raw || typeof raw !== 'object') return null;
  const b = raw as Record<string, unknown>;
  for (const key of ['fileId', 'claimId', 'token'] as const) {
    if (typeof b[key] !== 'string' || (b[key] as string).length === 0) return null;
  }
  if (typeof b.ok !== 'boolean') return null;
  return {
    fileId: b.fileId as string,
    claimId: b.claimId as string,
    token: b.token as string,
    ok: b.ok,
    ...(typeof b.glbBytes === 'number' ? { glbBytes: b.glbBytes } : {}),
    ...(typeof b.reason === 'string' ? { reason: b.reason } : {}),
  };
}

export function callbackOutcome(body: CallbackBody): 'completed' | 'failed' {
  return body.ok && typeof body.glbBytes === 'number' && body.glbBytes > 0 ? 'completed' : 'failed';
}

export const CAD_POLL_INTERVAL_MS = 3000;
export const CAD_POLL_LIMIT_MS = 300_000;

export type CadPollStep = 'done' | 'failed' | 'wait' | 'timeout';

/** What the viewer does after one status check while a part converts. */
export function nextCadPollStep(status: ConversionStatus, convertedStorageKey: string | null, elapsedMs: number): CadPollStep {
  if (status === 'completed' && convertedStorageKey) return 'done';
  if (status === 'failed') return 'failed';
  if (elapsedMs >= CAD_POLL_LIMIT_MS) return 'timeout';
  return 'wait';
}
