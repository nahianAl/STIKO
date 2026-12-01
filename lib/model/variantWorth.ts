import type { OptimizeStats } from './optimizeGlb';

/**
 * Whether the optimized copy is better than the original in any way a viewer would notice. Pure.
 *
 * Storing it costs a second upload of about the same size, and a file whose weight is textures
 * comes out no smaller: on 2026-11-19 a 35.3 MB GLB was followed by a 35.3 MB copy of itself.
 *
 * Bytes are not the only point, though. Fewer draw calls is what the optimizer is for, and the part
 * markers it stamps are what the parts panel reads, so either one is reason enough to keep it.
 */
export function isVariantWorthStoring(stats: OptimizeStats): boolean {
  const { before, after } = stats;
  if (after.parts >= 2) return true;
  if (after.bytes < before.bytes * 0.9) return true;
  return after.primitives < before.primitives * 0.8;
}
