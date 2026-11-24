import { MAX_MODEL_LABEL } from './fileFormats.ts';
/**
 * Copy for the banner both upload screens show when a run left files behind.
 *
 * Pure (its one import, lib/fileFormats.ts, is pure too) so it can be unit tested under plain `node --test`
 * (lib/useUpload.ts is a React hook) and shared by the new-package page and the
 * add-submission drawer rather than copied between them.
 *
 * `blocked` is the hook's `wasBlocked()`: a full plan reads differently to a flaky
 * network, and only the former is fixed by upgrading rather than by trying again.
 */
export function notUploadedMessage(blocked: boolean): string {
  return blocked
    ? 'Storage is full, so some files weren’t uploaded. Upgrade or free up space, then retry them.'
    : 'Some files didn’t upload. Retry them — nothing is published until they all land.';
}

/** Why the dropzone turned a file away: a format Stiko can't open, or a 3D file over the limit. */
export type RefusalReason = 'format' | 'size';

/** One line of the dropzone's red notice. */
export interface Refusal {
  name: string;
  reason: RefusalReason;
  bytes: number;
}

/**
 * The sentence under the notice's heading. With only format refusals it is the sentence the notice
 * has always shown. Once any file is refused for size, the reasons differ line by line, so each line
 * carries its own and this only says the rest went in.
 */
export function refusalSentence(refusals: readonly Refusal[]): string {
  if (refusals.some((r) => r.reason === 'size')) return 'Everything else was added.';
  return refusals.length === 1
    ? "stiko can't open this format yet. Everything else was added."
    : "stiko can't open these formats yet. Everything else was added.";
}

/** Tenths, rounded UP: a file 1 byte over the limit must not read as "100.0 MB". */
function ceilTenths(n: number): string {
  return (Math.ceil(n * 10) / 10).toFixed(1);
}

/** A refused file's size in the dropzone's own 1024-based units. */
export function formatLargeSize(bytes: number): string {
  const mb = bytes / (1024 * 1024);
  return mb < 1024 ? `${ceilTenths(mb)} MB` : `${ceilTenths(mb / 1024)} GB`;
}

/**
 * What follows a too-large file's name. Never suggests compressing: Draco- and meshopt-compressed
 * GLBs don't open (the viewer has no decoders) and archives aren't accepted.
 */
export function sizeRefusalText(bytes: number): string {
  return `${formatLargeSize(bytes)}. 3D files can be up to ${MAX_MODEL_LABEL}. Export a lighter file, then upload.`;
}

/** What follows an unsupported file's name when the notice's sentence no longer says why. */
export function unsupportedFormatText(ext: string): string {
  return ext ? `stiko can't open .${ext} files yet.` : "stiko can't open files with no extension yet.";
}
