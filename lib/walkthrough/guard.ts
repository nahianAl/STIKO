import 'server-only';
import { NextResponse } from 'next/server';
import { sql } from '@/lib/db';

/**
 * The practice project holds the server's demo copy and nothing else (walkthrough spec, "The
 * walkthrough project"). That is what makes leaving it out of the Free limits safe: no upload, new
 * package, new submission or move can put uncounted bytes in it, or carry them out of it.
 * Comment attachments are allowed, because step 5 needs one.
 */
export const WALKTHROUGH_PROJECT_CODE = 'walkthrough_project';

export async function isWalkthroughProject(projectId: string): Promise<boolean> {
  const rows = await sql`SELECT is_walkthrough FROM projects WHERE id = ${projectId}`;
  return rows[0]?.is_walkthrough === true;
}

export async function isWalkthroughPackage(portalId: string): Promise<boolean> {
  const rows = await sql`
    SELECT pr.is_walkthrough FROM portals po JOIN projects pr ON pr.id = po.project_id
    WHERE po.id = ${portalId}
  `;
  return rows[0]?.is_walkthrough === true;
}

export function walkthroughProjectResponse(
  message = 'The practice project only holds the demo files.',
): NextResponse {
  return NextResponse.json(
    { error: message, code: WALKTHROUGH_PROJECT_CODE },
    { status: 409 },
  );
}

/**
 * The most comment-attachment bytes one practice project may hold. Step 5 attaches one markup
 * snapshot (a megabyte or two). The project is outside the storage limit, so this keeps that
 * exemption bounded.
 */
export const WALKTHROUGH_ATTACHMENT_CAP_BYTES = 50 * 1024 * 1024;

/**
 * For a file in a practice project: the bytes of every comment attachment in that project so far.
 * null for a file anywhere else, or one that is gone.
 *
 * Counts every comment on any file in the project, trashed or not, because the bytes stay in
 * storage until the purge job runs.
 *
 * KEEP IN STEP with the attachment_bytes CTE in getAccountUsage (lib/queries.ts), the same way
 * packageCountedBytes does: the attachment-size expression below is a copy of theirs (the tagged
 * `sql` cannot compose fragments). A non-array comments.attachments must be normalised to '[]'
 * BEFORE jsonb_array_elements() sees it, and a size is read as ::numeric, only when it is a JSONB
 * number.
 */
export async function walkthroughAttachmentBytes(fileId: string): Promise<number | null> {
  const rows = await sql`
    SELECT
      COALESCE((
        SELECT SUM(
          CASE WHEN jsonb_typeof(att->'size') = 'number'
               THEN (att->>'size')::numeric
               ELSE 0 END
        )
        FROM files pf
        JOIN versions pv ON pv.id = pf.version_id
        JOIN portals pp ON pp.id = pv.portal_id
        JOIN comments c ON c.file_id = pf.id
        CROSS JOIN LATERAL jsonb_array_elements(
          CASE WHEN jsonb_typeof(c.attachments) = 'array'
               THEN c.attachments
               ELSE '[]'::jsonb END
        ) AS att
        WHERE pp.project_id = pr.id
      ), 0) AS "attachmentBytes"
    FROM files f
    JOIN versions v ON v.id = f.version_id
    JOIN portals po ON po.id = v.portal_id
    JOIN projects pr ON pr.id = po.project_id
    WHERE f.id = ${fileId} AND pr.is_walkthrough
  `;
  if (rows.length === 0) return null;
  // NUMERIC aggregates arrive as strings from the HTTP driver.
  return Number(rows[0].attachmentBytes ?? 0);
}
