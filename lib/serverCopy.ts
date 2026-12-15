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

/**
 * Server viewing copies: a STEP, IGES or BREP file gets a GLB made once by the copy worker
 * (copy-worker/, on Modal), stored as its converted_storage_key, so no browser has to convert it
 * on every open. Spec: docs/superpowers/specs/2026-12-13-step-server-copies-design.md.
 *
 * Every rule lives here, pure, so the start and callback routes, the uploader and the viewer share
 * one definition and `node --test` covers it. Relative imports only (tested by node --test).
 */

export type ServerCopyFormat = OcctFormat;

const FORMATS: readonly ServerCopyFormat[] = ['step', 'iges', 'brep'];

/** 'a.stp' → 'step', 'b.igs' → 'iges', 'c.brep' → 'brep'; null for anything else. */
export function serverCopyFormatOf(filename: string): ServerCopyFormat | null {
  return occtFormatOf(filename);
}

export function isServerCopyFilename(filename: string): boolean {
  return serverCopyFormatOf(filename) !== null;
}

/**
 * SERVER_COPY_FORMATS, e.g. 'step,iges,brep': lenient about separators and case. Only the
 * canonical names count; anything else is dropped. Unset or empty is off.
 */
export function parseServerCopyFormats(value: string | undefined): ServerCopyFormat[] {
  const formats: ServerCopyFormat[] = [];
  for (const part of (value ?? '').toLowerCase().split(/[\s,;|]+/)) {
    const format = FORMATS.find((f) => f === part);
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

export type CopyPollStep = 'swap' | 'stop' | 'show-failed' | 'show-slow' | 'wait';

/**
 * One status check while a copy is expected.
 *   swap         open the copy: the model is not on screen yet, or the browser failed
 *   stop         stop watching: the model is on screen, or no copy is coming while the browser still tries
 *   show-failed  the browser failed and no copy is coming
 *   show-slow    the browser failed and the copy has taken COPY_WAIT_LIMIT_MS since
 *   wait         check again
 * failedAt is when the browser's own conversion failed, or null while it has not.
 */
export function copyPollStep(
  status: ConversionStatus,
  key: string | null,
  modelShown: boolean,
  failedAt: number | null,
  now: number
): CopyPollStep {
  if (failedAt === null && modelShown) return 'stop';
  if (status === 'completed' && key) return 'swap';
  if (status !== 'processing') return failedAt === null ? 'stop' : 'show-failed';
  if (failedAt !== null && now - failedAt >= COPY_WAIT_LIMIT_MS) return 'show-slow';
  return 'wait';
}
