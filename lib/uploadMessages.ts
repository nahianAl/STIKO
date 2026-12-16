import { DEFAULT_UPLOAD_LIMITS, tooLargeMessage, type UploadLimits } from './modelLimits.ts';
/**
 * Copy for the two places the upload screens tell someone a file didn't go in:
 *
 * - the "not uploaded" banner both upload screens show when a run left files behind
 *   (`notUploadedMessage`);
 * - the red notice under the dropzone when it turns files away before upload
 *   (`refusalSentence`, `sizeRefusalText`, `unsupportedFormatText`, `formatLargeSize`).
 *
 * Pure (lib/modelLimits.ts and what it imports are pure too, and imports stay relative `.ts` ones)
 * so it can be unit tested under plain `node --test` (lib/useUpload.ts is a React hook, and
 * components/ui/FileDropzone.tsx a component) and shared by the new-package page and the
 * add-submission drawer rather than copied between them.
 */

/**
 * The banner's copy. `blocked` is the hook's `wasBlocked()`: a full plan reads differently to a
 * flaky network, and only the former is fixed by upgrading rather than by trying again.
 */
export function notUploadedMessage(blocked: boolean): string {
  return blocked
    ? 'Storage is full, so some files weren’t uploaded. Upgrade or free up space, then retry them.'
    : 'Some files didn’t upload. Retry them, or publish without them.';
}

/**
 * Where a batch stands once nothing is moving and the person has skipped files. Not an error: they
 * chose it. `landed` is how many files are in.
 */
export function skippedMessage(skipped: number, landed: number): string {
  const what = skipped === 1 ? '1 file skipped' : `${skipped} files skipped`;
  if (landed === 0) return `${what}. Add one back to continue.`;
  return `${what}. Nothing is published yet: add ${skipped === 1 ? 'it' : 'them'} back, or publish without ${skipped === 1 ? 'it' : 'them'}.`;
}

/** The button that publishes what is in and leaves the rest out. */
export function publishWithoutLabel(left: number): string {
  return left === 1 ? 'Publish without 1 file' : `Publish without ${left} files`;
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
 * The sentence under the notice's heading, or null when the heading and the rows say it all.
 * `added` is how many files that same add accepted: "Everything else was added." is only true
 * when something was.
 *
 * With only format refusals it is the sentence the notice has always shown (minus the tail when
 * nothing was added). Once any file is refused for size, the reasons differ line by line, so each
 * line carries its own and this only says the rest went in, or nothing when none did.
 */
export function refusalSentence(refusals: readonly Refusal[], added: number): string | null {
  if (refusals.some((r) => r.reason === 'size')) {
    return added > 0 ? 'Everything else was added.' : null;
  }
  const lead = refusals.length === 1
    ? "stiko can't open this format yet."
    : "stiko can't open these formats yet.";
  return added > 0 ? `${lead} Everything else was added.` : lead;
}

/** Tenths, rounded UP: a file 1 byte over the limit must not read as "100.0 MB". */
function ceilTenths(n: number): string {
  return (Math.ceil(n * 10) / 10).toFixed(1);
}

/**
 * A refused file's size in the dropzone's own 1024-based units. The unit is chosen on the ROUNDED
 * value, so 1023.97 MiB (which rounds up to 1024.0) reads "1.0 GB", never "1024.0 MB".
 */
export function formatLargeSize(bytes: number): string {
  const mb = bytes / (1024 * 1024);
  return Math.ceil(mb * 10) < 1024 * 10 ? `${ceilTenths(mb)} MB` : `${ceilTenths(mb / 1024)} GB`;
}

/**
 * What follows a too-large file's name. Never suggests compressing: Draco- and meshopt-compressed
 * GLBs don't open (the viewer has no decoders) and archives aren't accepted. `limits` are the
 * person's (lib/modelLimits.ts); the default gives the line everyone off the admin list has always
 * seen. The admins' line names their two limits instead of advising a lighter export.
 */
export function sizeRefusalText(bytes: number, limits: UploadLimits = DEFAULT_UPLOAD_LIMITS): string {
  const advice = limits.largeModelBytes === null ? ' Export a lighter file, then upload.' : '';
  return `${formatLargeSize(bytes)}. ${tooLargeMessage(limits)}${advice}`;
}

/** What follows an unsupported file's name when the notice's sentence no longer says why. */
export function unsupportedFormatText(ext: string): string {
  return ext ? `stiko can't open .${ext} files yet.` : "stiko can't open files with no extension yet.";
}
