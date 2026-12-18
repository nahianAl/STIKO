/**
 * The server copy of a big GLB or glTF file (copy-worker/gltf/build_gltf.mjs): what it records in its scene's
 * extras, and what the viewer reads from them. Spec: docs/superpowers/specs/2026-12-18-large-glb-copies-design.md.
 *
 * The only reader and writer of the `stikoParts` extras key. No imports: the worker, the viewer, the gate
 * and `node --test` share it.
 */

/**
 * The most parts a copy keeps. A file with more is copied as a file without parts (optimizeGlb's unsegmented
 * steps: one draw call per material), and its Parts panel shows TOO_MANY_PARTS_NOTE instead of a list.
 * 40,000 (measured 2026-12-18); set by measuring the viewer (copy-worker/README.md, "The part line").
 */
export const PARTS_LINE = 40_000;

/** The scene extras key. */
export const STIKO_PARTS = 'stikoParts';

/** What a copy that dropped its parts records: `count`, the parts the file has. */
export interface DroppedParts {
  dropped: true;
  count: number;
}

/** The scene extras for a copy that dropped its `count` parts. */
export function droppedPartsExtras(count: number): Record<string, DroppedParts> {
  return { [STIKO_PARTS]: { dropped: true, count } };
}

/**
 * The record in a scene's extras (glTF Transform's Scene#getExtras(), or the userData three's GLTFLoader
 * copies them into), or null when there is none or it is not one this file writes.
 */
export function droppedPartsOf(extras: unknown): DroppedParts | null {
  if (typeof extras !== 'object' || extras === null) return null;
  const value = (extras as Record<string, unknown>)[STIKO_PARTS];
  if (typeof value !== 'object' || value === null) return null;
  const { dropped, count } = value as { dropped?: unknown; count?: unknown };
  if (dropped !== true || typeof count !== 'number' || !Number.isInteger(count) || count < 0) return null;
  return { dropped: true, count };
}

/** The Parts panel's one line for a copy that dropped its parts. */
export const TOO_MANY_PARTS_NOTE = 'This model has too many parts to list them here.';

/** What the Parts panel shows: its list when there are parts, the note when the copy dropped them, else nothing. */
export function partsPanelContent(partCount: number, dropped: boolean): 'list' | 'note' | 'none' {
  if (partCount > 0) return 'list';
  return dropped ? 'note' : 'none';
}
