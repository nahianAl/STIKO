import 'server-only';
import { sql } from '@/lib/db';
import { storageKeysForFiles } from '@/lib/access';
import { deleteObjects } from '@/lib/s3';

/** As in app/api/cron/purge-trash: at most this many DeleteObject requests in flight at once. */
const S3_DELETE_CHUNK_SIZE = 100;

/**
 * Hard-delete projects and free their files' storage, in the same order and with the same key
 * collection as the trash purge (app/api/cron/purge-trash/route.ts):
 *
 * 1. Collect keys before the rows that name them are gone.
 * 2. Delete the rows; portals, submissions, files and comments cascade.
 * 3. Delete the objects last. A row that survives is retried; an object deleted from under a
 *    surviving row would look like the user's file vanishing.
 *
 * Comment snapshots and attachments are orphaned in the bucket exactly as the trash purge orphans
 * them. See the note above storageKeysForFiles in lib/access.ts for why that is deliberate.
 */
export async function purgeProjects(
  projectIds: string[],
): Promise<{ projects: number; storageKeysAttempted: number }> {
  if (projectIds.length === 0) return { projects: 0, storageKeysAttempted: 0 };
  // ::text[] because the HTTP driver sends parameters as text (same as the trash purge).
  const files = await sql`
    SELECT f.id
    FROM files f
    JOIN versions v ON v.id = f.version_id
    JOIN portals po ON po.id = v.portal_id
    WHERE po.project_id = ANY(${projectIds}::text[])
  `;
  const keys = await storageKeysForFiles(files.map((f) => f.id as string));
  const deleted = await sql`
    DELETE FROM projects WHERE id = ANY(${projectIds}::text[]) RETURNING id
  `;
  for (let i = 0; i < keys.length; i += S3_DELETE_CHUNK_SIZE) {
    await deleteObjects(keys.slice(i, i + S3_DELETE_CHUNK_SIZE));
  }
  return { projects: deleted.length, storageKeysAttempted: keys.length };
}

/** Walkthrough projects older than `olderThanDays`, oldest first, whatever their account's state. */
export async function abandonedWalkthroughProjectIds(olderThanDays: number, limit: number): Promise<string[]> {
  const rows = await sql`
    SELECT id FROM projects
    WHERE is_walkthrough AND created_at < now() - make_interval(days => ${olderThanDays}::int)
    ORDER BY created_at ASC
    LIMIT ${limit}
  `;
  return rows.map((r) => r.id as string);
}
