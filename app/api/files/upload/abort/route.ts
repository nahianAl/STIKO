import { NextRequest, NextResponse } from 'next/server';
import { auth } from '@/lib/auth';
import { sql } from '@/lib/db';
import { getPackageAccess } from '@/lib/access';
import { abortMultipartUpload } from '@/lib/s3';
import { uploadStorageKey } from '@/lib/storageKeys';

/**
 * Throw away the parts of an upload the person skipped. Fire-and-forget from the browser, and only
 * tidiness: R2 drops unfinished uploads by itself after a week.
 *
 * The key is derived, never accepted, so this can only reach an unfinished upload inside a
 * submission the caller may upload to. A finished file has no upload id left to abort.
 */
export async function POST(request: NextRequest) {
  const session = await auth();
  if (!session?.user?.id) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const body = await request.json().catch(() => null);
  const { versionId, fileId, filename, uploadId } = (body ?? {}) as Record<string, unknown>;
  if (![versionId, fileId, filename, uploadId].every((v) => typeof v === 'string' && v)) {
    return NextResponse.json({ error: 'Bad request' }, { status: 400 });
  }

  const rows = await sql`
    SELECT po.id AS "portalId", po.project_id AS "projectId"
    FROM versions v JOIN portals po ON po.id = v.portal_id
    WHERE v.id = ${versionId}
  `;
  if (!rows[0]) return NextResponse.json({ error: 'Not found' }, { status: 404 });
  const access = await getPackageAccess(session.user.id, rows[0].portalId);
  if (!access) return NextResponse.json({ error: 'Not found' }, { status: 404 });
  if (!access.canUpload) return NextResponse.json({ error: 'Forbidden' }, { status: 403 });

  await abortMultipartUpload(
    uploadStorageKey({
      projectId: rows[0].projectId,
      portalId: rows[0].portalId,
      versionId: versionId as string,
      fileId: fileId as string,
      filename: filename as string,
    }),
    uploadId as string
  );
  return new NextResponse(null, { status: 204 });
}
