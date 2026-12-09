import { isTessellatableFilename } from '../storageKeys.ts';

/**
 * Keeping the browser's STEP / IGES / BREP tessellation, so it happens once per file instead of
 * once per open.
 *
 * Since the 2026-09-03 kill switch (app/api/files/upload/route.ts) these formats are tessellated
 * in the viewer on EVERY open, against a fixed time budget. How long that takes depends on what
 * else the machine is doing, so the same file could open at one moment and time out the next
 * (2026-12-09: "STEP conversion exceeded 60000ms", with WebGL context loss alongside it). Once
 * a file has opened successfully, the GLB that made it open is stored as the file's
 * converted_storage_key, and every later open by anyone loads that instead.
 *
 * It is the uploader's tab that stores it (canSupplyViewerCopy): the copy is shown to everyone in
 * place of the original. The upload itself still never tessellates.
 *
 * Pure apart from the injected fetch, so it runs under `node --test`.
 */

type Saver = (glb: ArrayBuffer) => void;

/**
 * Keyed by the exact viewer URL, which both sides hold: ViewerContainer fetched it, and
 * STEPLoader was handed it by useLoader.
 */
const savers = new Map<string, Saver>();

/**
 * Ask for the next successful conversion of `url`. Returns the withdrawal, for an effect cleanup.
 * The withdrawal only removes THIS registration, so a cleanup that runs after a newer
 * registration for the same url (StrictMode, a fast re-render) cannot cancel it.
 */
export function wantViewerCopy(url: string, save: Saver): () => void {
  savers.set(url, save);
  return () => {
    if (savers.get(url) === save) savers.delete(url);
  };
}

/**
 * Called by STEPLoader after a conversion parsed. One-shot: the saver is removed before it is
 * called. With nobody registered the bytes are not kept anywhere — a reviewer's tab must not
 * accumulate GLBs it has no right to store.
 */
export function offerViewerCopy(url: string, glb: ArrayBuffer): void {
  const save = savers.get(url);
  if (!save) return;
  savers.delete(url);
  save(glb);
}

type Http = (
  url: string,
  init?: { method?: string; headers?: Record<string, string>; body?: BodyInit }
) => Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>;

export type SaveOutcome = 'saved' | 'refused' | 'failed';

/**
 * Sign, store, attach — the same three steps the uploader uses for a GLB's lighter copy
 * (lib/uploadEngine.ts), against app/api/files/[id]/variant. Never throws: by the time this runs
 * the model is already on screen, and nothing here may disturb it. A file whose copy could not be
 * stored simply keeps converting in the viewer, as before.
 */
export async function saveViewerCopy(
  fileId: string,
  glb: ArrayBuffer,
  http: Http = (url, init) => fetch(url, init)
): Promise<SaveOutcome> {
  const route = `/api/files/${encodeURIComponent(fileId)}/variant`;
  try {
    const signed = await http(route, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ size: glb.byteLength }),
    });
    if (!signed.ok) return 'refused';
    const link = ((await signed.json()) as { url?: unknown } | null)?.url;
    if (typeof link !== 'string' || link.length === 0) return 'failed';

    // The link is signed for this content type and this exact length.
    const stored = await http(link, {
      method: 'PUT',
      headers: { 'Content-Type': 'model/gltf-binary' },
      body: glb,
    });
    // Attaching before the bytes are in storage would point every viewer at nothing.
    if (!stored.ok) return 'failed';

    const attached = await http(route, { method: 'PUT' });
    return attached.ok ? 'saved' : 'refused';
  } catch {
    return 'failed';
  }
}

/**
 * Whether a stored copy is the very geometry the viewer has been showing, so part colours and
 * calibrations made on the original still name the same parts.
 *
 * True for OCCT formats: the copy is the GLB the viewer's own tessellation produced and parsed —
 * the same bytes, the same tree, the same index-path part keys. Not for a GLB's optimized copy,
 * where merging draw calls may renumber parts (lib/migrations/009-part-colors.sql).
 */
export function copyKeepsPartKeys(filename: string): boolean {
  return isTessellatableFilename(filename);
}
