/**
 * A size the lighter copy of a file may have. Pure.
 *
 * The copy does not count toward anyone's storage and the viewer opens it in place of the original,
 * so an unbounded one would be a way around both the plan and any file size limit. Merging can make
 * a file slightly larger, hence the slack; the fixed part is for tiny files.
 */
export function isAcceptableVariantSize(size: unknown, originalBytes: number): size is number {
  if (typeof size !== 'number' || !Number.isSafeInteger(size) || size <= 0) return false;
  return size <= originalBytes * 1.5 + 1024 * 1024;
}
