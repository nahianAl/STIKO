/**
 * How a large upload is cut into parts. Pure, shared by the server (which signs one URL per part
 * with that part's exact length) and the browser (which slices the file the same way).
 *
 * Why parts at all: a single PUT restarts from byte 0 whenever the connection drops. On 2026-12-01
 * a 100 MB OBJ was stuck on one person's connection while the other files in the same batch went
 * through. With parts, a drop costs at most one part.
 */

const MIB = 1024 * 1024;

/** Files up to this size go up in one PUT: too little to lose to be worth the extra round trips. */
export const MULTIPART_THRESHOLD = 16 * MIB;

/** The smallest part. S3 and R2 require at least 5 MiB for every part but the last. */
export const MIN_PART_SIZE = 8 * MIB;

/** Bounds the response that carries one signed URL per part. S3's own ceiling is 10,000. */
export const MAX_PARTS = 500;

export interface PartPlan {
  partSize: number;
  partCount: number;
}

/**
 * The parts for a file, or null when it should go up in one PUT. Every part is `partSize` except
 * the last: R2 refuses to assemble an upload whose parts differ in size.
 */
export function planParts(fileSize: number): PartPlan | null {
  if (!Number.isSafeInteger(fileSize) || fileSize <= MULTIPART_THRESHOLD) return null;
  const partSize = Math.max(MIN_PART_SIZE, Math.ceil(fileSize / MAX_PARTS / MIB) * MIB);
  return { partSize, partCount: Math.ceil(fileSize / partSize) };
}

/** The bytes part `n` (1-based) covers: [start, end). */
export function partRange(n: number, partSize: number, fileSize: number): { start: number; end: number } {
  const start = (n - 1) * partSize;
  return { start, end: Math.min(start + partSize, fileSize) };
}

export interface StoredPart {
  partNumber: number;
  size: number;
  etag: string;
}

/**
 * Whether storage holds every part of this file, each at its right size. The parts are read back
 * from R2 and never taken from the client, so the browser needs no ETags (R2's CORS rule does not
 * expose them) and cannot claim a part it did not send.
 */
export function missingParts(stored: readonly StoredPart[], fileSize: number): number[] {
  const plan = planParts(fileSize);
  if (!plan) return [];
  const sizes: Record<number, number> = {};
  stored.forEach((p) => {
    sizes[p.partNumber] = p.size;
  });
  const missing: number[] = [];
  for (let n = 1; n <= plan.partCount; n++) {
    const { start, end } = partRange(n, plan.partSize, fileSize);
    if (sizes[n] !== end - start) missing.push(n);
  }
  return missing;
}
