import { NextRequest, NextResponse } from 'next/server';
import { sql } from '@/lib/db';
import { auth } from '@/lib/auth';
import { getPackageAccess } from '@/lib/access';
import { isOptimizableFilename, optimizedVariantKey, uploadStorageKey } from '@/lib/storageKeys';
import { completeMultipartUpload, deleteObjects, headObjectSize } from '@/lib/s3';
import { isDeclaredFileSize } from '@/lib/planLimits';
import { planLimitResponse, storageLimitRefusal } from '@/lib/planGate';
import { track } from '@/lib/analytics/server';
import { extensionOf } from '@/lib/analytics/events';
import { isDrawingFilename } from '@/lib/drawingConversion';
import { isPendingCad } from '@/lib/cadConversion';
import { isModelTooLargeFor } from '@/lib/modelLimits';
import { modelTooLargeResponse, sessionUploadLimits } from '@/lib/modelSizeGate';

// Step 2: After the client has uploaded to S3, register the file in the DB
export async function POST(request: NextRequest) {
  const session = await auth();
  if (!session?.user?.id) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const {
    fileId, versionId, filename, storageKey, fileSize, fileType, folderPath,
    hasOptimizedVariant, uploadId,
  } = await request.json();

  if (!versionId) {
    return NextResponse.json({ error: 'versionId required' }, { status: 400 });
  }

  // This route used to insert whatever it was handed, so any signed-out caller
  // could attach a file row to any version. A version id is an identifier, not
  // a capability — resolve it to a package and check the caller may upload there.
  const versionRows = await sql`
    SELECT po.id AS "portalId", po.project_id AS "projectId", pr.owner_id AS "ownerId"
    FROM versions v
    JOIN portals po ON po.id = v.portal_id
    JOIN projects pr ON pr.id = po.project_id
    WHERE v.id = ${versionId}
  `;
  if (!versionRows[0]) {
    return NextResponse.json({ error: 'Not found' }, { status: 404 });
  }

  const access = await getPackageAccess(session.user.id, versionRows[0].portalId);
  if (!access) return NextResponse.json({ error: 'Not found' }, { status: 404 });
  if (!access.canUpload) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
  }

  if (!fileId || !filename) {
    return NextResponse.json(
      { error: 'fileId and filename are required' },
      { status: 400 }
    );
  }

  // The key is derived, then compared — never trusted. This route used to
  // insert whatever key it was handed, so a caller could register someone
  // else's object against their own draft and then delete it, destroying bytes
  // they never had access to.
  const expectedKey = uploadStorageKey({
    projectId: versionRows[0].projectId,
    portalId: versionRows[0].portalId,
    versionId,
    fileId,
    filename,
  });
  if (storageKey !== expectedKey) {
    return NextResponse.json({ error: 'Invalid storage key' }, { status: 400 });
  }

  // A complete is for a file that is NOT registered yet. A replay for one that
  // is (its fileId and storageKey are visible in GET /api/files) must stop here,
  // before the plan check and long before any delete: the plan check would
  // count that file twice — getAccountUsage already includes its row — refuse,
  // and the refusal branch below would delete the LIVE object, leaving a listed
  // row with no bytes. That would let anyone with canUpload destroy files
  // without the delete route's permission check or its row-before-bytes order.
  if (await isRegistered(fileId, storageKey)) {
    return NextResponse.json({ error: 'This file is already registered' }, { status: 409 });
  }

  // Sent in parts: put them together now. The parts are read back from R2, never from the body, and
  // the key was derived above, so this can only finish an upload this version was given.
  if (typeof uploadId === 'string' && uploadId) {
    if (!isDeclaredFileSize(fileSize)) {
      return NextResponse.json({ error: 'fileSize must be a non-negative integer' }, { status: 400 });
    }
    let outcome: Awaited<ReturnType<typeof completeMultipartUpload>>;
    try {
      outcome = await completeMultipartUpload(storageKey, uploadId, fileSize);
    } catch (err) {
      // Storage had a problem. The parts are still there, so the client's retry can finish the job.
      console.error('[files/complete] could not assemble the parts', err);
      return NextResponse.json(
        { error: 'Could not finish the upload. Please try again.' },
        { status: 503 }
      );
    }
    if (outcome === 'missing') {
      return NextResponse.json({ error: 'Some of the upload is missing' }, { status: 400 });
    }
    // 'unknown' falls through: it is what a replay sees when the first call assembled the parts and
    // its answer was lost, and the HEAD below finds the object. If there is none, that says so.
  }

  // Record what R2 holds, not what the client says. The PUT URL was signed
  // with the approved length, so these normally agree; when the HEAD itself
  // fails (not a 404), fall back to the claim rather than failing an upload
  // that has already landed — the signed length still bounds the real size.
  let storedSize: number | null;
  try {
    storedSize = await headObjectSize(storageKey);
  } catch (err) {
    console.error('[files/complete] HEAD failed, using the declared size', err);
    // The claim is only a stand-in if it is a usable size, by the same rule the
    // upload route applied when it signed it. Otherwise nothing here can be
    // recorded honestly: this is a failure to verify, not a missing object, so
    // 503 and let the client retry.
    if (!isDeclaredFileSize(fileSize)) {
      return NextResponse.json(
        { error: 'Could not verify the upload. Please try again.' },
        { status: 503 }
      );
    }
    storedSize = fileSize;
  }
  if (storedSize === null) {
    return NextResponse.json({ error: 'The upload was not found in storage' }, { status: 400 });
  }

  // The uploader's 3D size limit again, on the bytes R2 actually holds. The presign signed the
  // declared length, but R2 has never been shown to enforce a signed ContentLength, so without this
  // a script could presign 1 byte, PUT 500 MB and register it. Before the plan check: this is not a
  // plan limit and must not answer 402. Same steps as the storage refusal below.
  const limits = sessionUploadLimits(session.user.email);
  if (isModelTooLargeFor(filename, storedSize, limits)) {
    if (await isRegistered(fileId, storageKey)) {
      return NextResponse.json({ error: 'This file is already registered' }, { status: 409 });
    }
    await deleteUpload(storageKey, filename);
    await track('file_upload_failed', {
      userId: session.user.id,
      properties: { extension: extensionOf(filename), reason_code: 'too_large' },
    });
    return modelTooLargeResponse(filename, limits);
  }

  // The plan check again, on the bytes R2 actually holds. The presign check
  // reserves nothing, so without this a script — or several presigns made
  // before any of them completed — could each pass against the same free
  // space and register far more than the plan allows (verified: 6 GiB on a
  // 2 GiB plan). Checked against the OWNER's plan, as the presign is.
  //
  // A refused object is deleted rather than left for the purge: nothing would
  // ever reference it, and it is bytes the owner was just told they lack. The
  // variant is deleted whenever the file type has one, whatever the body
  // claims — deleting a key that does not exist is a no-op. deleteObjects logs
  // a failed delete and never throws, so the refusal still reaches the client.
  const refusal = await storageLimitRefusal(versionRows[0].ownerId, session.user.id, storedSize);
  if (refusal) {
    // Again, just before deleting: a concurrent complete for the same file may
    // have registered it since the check above. Narrows that window; the
    // object is never deleted once a row points at it as far as this can see.
    if (await isRegistered(fileId, storageKey)) {
      return NextResponse.json({ error: 'This file is already registered' }, { status: 409 });
    }
    await deleteUpload(storageKey, filename);
    await track('file_upload_failed', {
      userId: session.user.id,
      properties: { extension: extensionOf(filename), reason_code: 'storage_limit' },
    });
    return planLimitResponse(refusal);
  }

  // Derived, never accepted from the caller — see the security note in this task.
  //
  // This is the other place in the codebase that assigns converted_storage_key (the other is
  // the webhook's UPDATE, which also deletes any of this file's part_colors rows immediately
  // afterward, in its own statement that tolerates its own failure — see the invariant note in
  // lib/migrations/009-part-colors.sql). No such cleanup is needed here: fileId is a fresh
  // uuidv4() minted by /api/files/upload for this INSERT alone, and part_colors.file_id is
  // FK-constrained to an existing files row, so no part_colors row can already reference a file
  // id that has not been inserted yet.
  const convertedStorageKey = hasOptimizedVariant ? optimizedVariantKey(storageKey) : null;

  // conversion_status stays NULL here on purpose. 'completed' means a CloudConvert job
  // finished, and the STEP flow reads it that way; a client-optimized GLB is not that.
  // converted_storage_key is populated independently of the status column.
  //
  // uploaded_by comes from the session, never the body: it decides who may later
  // delete this file, so a caller must not be able to name someone else.
  const rows = await sql`
    INSERT INTO files (id, version_id, filename, storage_key, file_size, file_type, folder_path, converted_storage_key, uploaded_by)
    VALUES (${fileId}, ${versionId}, ${filename}, ${storageKey}, ${storedSize}, ${fileType}, ${folderPath || null}, ${convertedStorageKey}, ${session.user.id})
    RETURNING id, version_id AS "versionId", filename, storage_key AS "storageKey",
              file_size AS "fileSize", file_type AS "fileType",
              conversion_status AS "conversionStatus",
              converted_storage_key AS "convertedStorageKey",
              folder_path AS "folderPath",
              uploaded_by AS "uploadedBy",
              created_at AS "createdAt"
  `;

  const file = rows[0];
  const ext = extensionOf(filename);
  await track('file_uploaded', {
    userId: session.user.id,
    properties: { file_id: file.id, extension: ext, size_bytes: Number(file.fileSize) },
  });
  // Viewable now unless a server conversion still has to run (DWG/DXF → PDF,
  // CAD → GLB); those fire file_processed when the conversion lands.
  // STEP converts in the viewer, so it counts as processed here.
  if (!isDrawingFilename(filename) && !isPendingCad(filename, convertedStorageKey)) {
    await track('file_processed', {
      userId: session.user.id,
      properties: { file_id: file.id, extension: ext, conversion: 'none' },
    });
  }
  // file_size is BIGINT; pg-types parses it as a string (see the note in
  // app/api/files/route.ts), so it must be coerced to a number here too.
  return NextResponse.json({ ...file, fileSize: Number(file.fileSize) }, { status: 201 });
}

/** Whether a files row already claims this id or this object. */
async function isRegistered(fileId: string, storageKey: string): Promise<boolean> {
  const rows = await sql`
    SELECT 1 FROM files WHERE id = ${fileId} OR storage_key = ${storageKey} LIMIT 1
  `;
  return rows.length > 0;
}

/** Delete an upload nothing will reference: the object, and its variant when the type has one. */
async function deleteUpload(storageKey: string, filename: string): Promise<void> {
  // Deleting a key that does not exist is a no-op, and deleteObjects never throws.
  await deleteObjects([
    storageKey,
    isOptimizableFilename(filename) ? optimizedVariantKey(storageKey) : null,
  ]);
}
