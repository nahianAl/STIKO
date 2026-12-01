/**
 * Copy for the banner both upload screens show when a run left files behind.
 *
 * Pure and dependency-free so it can be unit tested under plain `node --test`
 * (lib/useUpload.ts is a React hook) and shared by the new-package page and the
 * add-submission drawer rather than copied between them.
 *
 * `blocked` is the hook's `wasBlocked()`: a full plan reads differently to a flaky
 * network, and only the former is fixed by upgrading rather than by trying again.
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
