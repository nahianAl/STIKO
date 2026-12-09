import 'server-only';
import { v4 as uuidv4 } from 'uuid';
import { sql } from '@/lib/db';
import { storageKeysForFiles } from '@/lib/access';
import { copyObject, deleteObjects, headObjectSize } from '@/lib/s3';
import { cadGlbKey, uploadStorageKey } from '@/lib/storageKeys';
import type { DemoFile } from '@/lib/walkthrough/demoFiles';
import { DEMO_CHANGELOG } from '@/lib/walkthrough/rules';

export interface DemoPackage {
  portalId: string;
  versionId: string;
  /** The first file, always a 3D model: the viewer opens on it. */
  modelFileId: string;
}

/** The walkthrough project's published package, if it has one. */
export async function findDemoPackage(projectId: string): Promise<DemoPackage | null> {
  const rows = await sql`
    SELECT po.id AS "portalId", v.id AS "versionId",
           (SELECT f.id FROM files f WHERE f.version_id = v.id ORDER BY f.created_at ASC LIMIT 1) AS "modelFileId"
    FROM portals po
    JOIN versions v ON v.portal_id = po.id AND v.published_at IS NOT NULL
    WHERE po.project_id = ${projectId} AND po.deleted_at IS NULL
    ORDER BY po.created_at ASC
    LIMIT 1
  `;
  const r = rows[0];
  return r && r.modelFileId
    ? { portalId: r.portalId as string, versionId: r.versionId as string, modelFileId: r.modelFileId as string }
    : null;
}

/** How step 3 moves with the package: claimed once the package's row exists, released if it fails. */
export interface StepClaim {
  claim(): Promise<boolean>;
  release(): Promise<unknown>;
}

/**
 * The walkthrough project's one package: the demo files the user added (`files`, in library order,
 * from pickDemoFiles) copied inside R2, rows written, submission published (spec §5). A native CAD part also gets its ready-made GLB, copied to the
 * key the CAD worker would have written, so it opens at once and is never sent to the worker. Idempotent: a published package is returned as it is.
 *
 * It claims the step through `step`, and only after the package's row exists. `readWalkthrough`
 * heals step 4 back to 3 when no package is published or being set up, so a step claimed first
 * could be undone by a read before the row lands. Returns null when another request holds the
 * step: this call then leaves nothing behind. A failure releases the step and rethrows.
 *
 * It fires no analytics. project_created, sent_for_review and file_uploaded are marketing's
 * activation numbers, and a practice package is not activation.
 */
export async function ensureDemoPackage(
  userId: string, projectId: string, name: string, files: readonly DemoFile[], step: StepClaim,
): Promise<DemoPackage | null> {
  const existing = await findDemoPackage(projectId);
  if (existing) return (await step.claim()) ? existing : null;

  const portalId = uuidv4();
  const versionId = uuidv4();
  // Keys from the same helper real uploads use, so purge and access treat these like any file.
  const planned = files.map((demo) => {
    const fileId = uuidv4();
    const key = uploadStorageKey({ projectId, portalId, versionId, fileId, filename: demo.name });
    return { demo, fileId, key, convertedKey: demo.convertedSourceKey ? cadGlbKey(key) : null };
  });
  const plannedKeys = planned.flatMap((p) => (p.convertedKey ? [p.key, p.convertedKey] : [p.key]));
  const removeOwnPortal = async () => {
    try {
      await sql`DELETE FROM portals WHERE id = ${portalId}`;
    } catch (cleanupErr) {
      console.error('[walkthrough] could not remove a failed demo package', cleanupErr);
    }
  };

  // The unpublished portal is what `readWalkthrough` sees as a package being set up. Nothing is
  // claimed and no object is copied yet, so a failure here has only this row to remove.
  try {
    await sql`
      INSERT INTO portals (id, project_id, name, last_version_number)
      VALUES (${portalId}, ${projectId}, ${name}, 1)
    `;
    await sql`
      INSERT INTO versions (id, portal_id, version_number, created_by)
      VALUES (${versionId}, ${portalId}, 1, ${userId})
    `;
  } catch (err) {
    await removeOwnPortal();
    throw err;
  }

  let won: boolean;
  try {
    won = await step.claim();
  } catch (err) {
    await removeOwnPortal();
    throw err;
  }
  if (!won) {
    await removeOwnPortal();
    return null;
  }

  try {
    // An earlier attempt that died before publishing. Nothing else can be in this project (every
    // other way in is refused), so whatever is there goes, except this call's own portal: keys
    // first, then rows, then objects.
    const leftovers = await sql`
      SELECT f.id FROM files f
      JOIN versions v ON v.id = f.version_id
      JOIN portals po ON po.id = v.portal_id
      WHERE po.project_id = ${projectId} AND po.id <> ${portalId}
    `;
    const leftoverKeys = await storageKeysForFiles(leftovers.map((f) => f.id as string));
    await sql`DELETE FROM portals WHERE project_id = ${projectId} AND id <> ${portalId}`;
    await deleteObjects(leftoverKeys);

    // Every copy settles before any is judged. With Promise.all, a copy still in flight when its
    // neighbour failed would land after the cleanup below, under a key nothing would ever name.
    const copies = await Promise.allSettled(
      planned.map(async ({ demo, key, convertedKey }) => {
        await copyObject(demo.sourceKey, key);
        if (demo.convertedSourceKey && convertedKey) await copyObject(demo.convertedSourceKey, convertedKey);
        const size = await headObjectSize(key);
        if (size === null) throw new Error(`demo copy is missing after CopyObject: ${demo.sourceKey}`);
        return size;
      }),
    );
    const failed = copies.find((c): c is PromiseRejectedResult => c.status === 'rejected');
    if (failed) throw failed.reason;
    const sizes = copies.map((c) => (c as PromiseFulfilledResult<number>).value);
    // One at a time, model first: the viewer lists files by created_at and opens the first.
    for (let i = 0; i < planned.length; i++) {
      const { demo, fileId, key, convertedKey } = planned[i];
      // A CAD part is stored as the worker leaves one it has converted: status completed, GLB beside it.
      await sql`
        INSERT INTO files (id, version_id, filename, storage_key, file_size, file_type, converted_storage_key, conversion_status, uploaded_by)
        VALUES (${fileId}, ${versionId}, ${demo.name}, ${key}, ${sizes[i]}, ${demo.contentType}, ${convertedKey},
                ${convertedKey ? 'completed' : null}, ${userId})
      `;
    }
    await sql`UPDATE versions SET published_at = NOW(), changelog = ${DEMO_CHANGELOG} WHERE id = ${versionId}`;
  } catch (err) {
    // Release the step before the portal goes. Once the portal row is gone a read heals step 4 to 3
    // by itself and a second request can claim it; a release after that would undo its claim.
    try {
      await step.release();
    } catch (releaseErr) {
      console.error('[walkthrough] could not release the step after a failed demo package', releaseErr);
    }
    await removeOwnPortal();
    // Every planned key, not only those known to have landed: deleting a missing key is harmless.
    await deleteObjects(plannedKeys);
    throw err;
  }
  return { portalId, versionId, modelFileId: planned[0].fileId };
}
