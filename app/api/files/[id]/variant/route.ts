import { NextRequest, NextResponse } from 'next/server';
import { auth } from '@/lib/auth';
import { sql } from '@/lib/db';
import { getFileAccess } from '@/lib/access';
import { canSupplyViewerCopy } from '@/lib/capabilities';
import { getUploadPresignedUrl, headObjectSize } from '@/lib/s3';
import { optimizedVariantKey, producesViewerVariant } from '@/lib/storageKeys';
import { isAcceptableVariantSize } from '@/lib/model/variantSize';
import { copyKeepsPartKeys } from '@/lib/model/viewerCopy';
import { serverMakesCopy } from '@/lib/serverCopy';

/**
 * The copy of a 3D file that the viewer opens instead of the original: a GLB's lighter copy, made
 * by the uploader, or a STEP / IGES / BREP file's tessellation, kept by the uploader's viewer the
 * first time it opens the file (lib/model/viewerCopy.ts) so no later open has to redo it.
 *
 * It used to be uploaded before the file was registered, so a copy that stalled kept a finished
 * upload out of its submission, and kept the submission from publishing (2026-12-01). Now the
 * original is registered first and the copy is attached here afterwards.
 *
 *   POST  sign a link for a copy of a declared size
 *   PUT   the copy is in storage: point the viewer at it
 *
 * /api/files is a public middleware prefix, so this checks the session itself.
 */

type Row = {
  filename: string;
  storageKey: string;
  fileSize: string | number;
  convertedStorageKey: string | null;
  uploadedBy: string | null;
};

const LINK_TTL_S = 15 * 60;

/** The file, if this person uploaded it, may still upload, and it can have a copy. */
async function load(fileId: string): Promise<{ file: Row } | { refusal: NextResponse }> {
  const session = await auth();
  if (!session?.user?.id) {
    return { refusal: NextResponse.json({ error: 'Unauthorized' }, { status: 401 }) };
  }
  const access = await getFileAccess(session.user.id, fileId);
  if (!access) return { refusal: NextResponse.json({ error: 'Not found' }, { status: 404 }) };

  const rows = (await sql`
    SELECT filename, storage_key AS "storageKey", file_size AS "fileSize",
           converted_storage_key AS "convertedStorageKey", uploaded_by AS "uploadedBy"
    FROM files WHERE id = ${fileId}
  `) as Row[];
  const file = rows[0];
  if (!file) return { refusal: NextResponse.json({ error: 'Not found' }, { status: 404 }) };
  // The viewer shows this copy to everyone in place of the original, so only the person whose file
  // it is may supply it.
  if (!canSupplyViewerCopy({ canUpload: access.canUpload, isOwnUpload: file.uploadedBy === session.user.id })) {
    return { refusal: NextResponse.json({ error: 'Forbidden' }, { status: 403 }) };
  }
  if (!producesViewerVariant(file.filename)) {
    return { refusal: NextResponse.json({ error: 'This file has no lighter copy' }, { status: 400 }) };
  }
  // While the server makes this file's copy (lib/serverCopy.ts), the browser no longer keeps its own: a
  // tab opened before that was switched on must not attach one either. Only for a file that gets a server
  // copy: a GLB of 100 MiB or less keeps the uploader's tidy-up while `glb` is switched on.
  if (serverMakesCopy(file.filename, Number(file.fileSize))) {
    return { refusal: NextResponse.json({ error: 'The server makes this copy' }, { status: 403 }) };
  }
  return { file };
}

export async function POST(request: NextRequest, { params }: { params: { id: string } }) {
  const found = await load(params.id);
  if ('refusal' in found) return found.refusal;
  const { file } = found;

  // Never a link to write over a copy already in use: viewers cache it as immutable.
  if (file.convertedStorageKey) {
    return NextResponse.json({ error: 'This file already has its copy' }, { status: 409 });
  }
  const body = await request.json().catch(() => null);
  const size = (body as { size?: unknown } | null)?.size;
  if (!isAcceptableVariantSize(size, Number(file.fileSize))) {
    return NextResponse.json({ error: 'Bad size' }, { status: 400 });
  }
  return NextResponse.json({
    url: await getUploadPresignedUrl(
      optimizedVariantKey(file.storageKey),
      'model/gltf-binary',
      LINK_TTL_S,
      size
    ),
  });
}

export async function PUT(_request: NextRequest, { params }: { params: { id: string } }) {
  const found = await load(params.id);
  if ('refusal' in found) return found.refusal;
  const { file } = found;

  const key = optimizedVariantKey(file.storageKey);
  // A replay whose first answer was lost.
  if (file.convertedStorageKey === key) return NextResponse.json({ attached: true });
  if (file.convertedStorageKey) {
    return NextResponse.json({ error: 'This file already has its copy' }, { status: 409 });
  }

  // What storage holds, not what was declared.
  let stored: number | null;
  try {
    stored = await headObjectSize(key);
  } catch (err) {
    console.error('[files/variant] HEAD failed', err);
    return NextResponse.json({ error: 'Could not check the copy' }, { status: 503 });
  }
  if (!isAcceptableVariantSize(stored, Number(file.fileSize))) {
    return NextResponse.json({ error: 'The copy was not found in storage' }, { status: 400 });
  }

  // Part colours and calibrations belong to the geometry they were made on (see the invariant note
  // in lib/migrations/009-part-colors.sql). Every other place that sets converted_storage_key
  // deletes them. Here a person may already be reviewing the original, so their work wins and the
  // copy is dropped instead. One statement, so nothing can be saved between the check and the swap.
  //
  // Except for a tessellation (copyKeepsPartKeys): that copy IS the geometry the colours were made
  // on, so nothing is invalidated, and refusing it would leave exactly the files people are
  // reviewing converting on every open.
  const rows = copyKeepsPartKeys(file.filename)
    ? await sql`
        UPDATE files f SET converted_storage_key = ${key}
        WHERE f.id = ${params.id}
          AND f.converted_storage_key IS NULL
        RETURNING f.id
      `
    : await sql`
        UPDATE files f SET converted_storage_key = ${key}
        WHERE f.id = ${params.id}
          AND f.converted_storage_key IS NULL
          AND NOT EXISTS (SELECT 1 FROM part_colors p WHERE p.file_id = f.id)
          AND NOT EXISTS (SELECT 1 FROM file_calibrations c WHERE c.file_id = f.id)
        RETURNING f.id
      `;
  if (!rows[0]) {
    return NextResponse.json({ error: 'The original is already in use' }, { status: 409 });
  }
  return NextResponse.json({ attached: true });
}
