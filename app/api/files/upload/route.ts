import { NextRequest, NextResponse } from 'next/server';
import { v4 as uuidv4 } from 'uuid';
import { createMultipartUpload, getUploadPresignedUrl, getPublicUrl } from '@/lib/s3';
import { isOptimizableFilename, optimizedVariantKey, uploadStorageKey } from '@/lib/storageKeys';
import { planParts } from '@/lib/uploadPlan';
import { sql } from '@/lib/db';
import { auth } from '@/lib/auth';
import { getPackageAccess } from '@/lib/access';
import { planLimitResponse, storageLimitRefusal } from '@/lib/planGate';
import { isDeclaredFileSize } from '@/lib/planLimits';
import { isModelTooLargeFor } from '@/lib/modelLimits';
import { modelTooLargeResponse, sessionUploadLimits } from '@/lib/modelSizeGate';
import { track } from '@/lib/analytics/server';
import { extensionOf } from '@/lib/analytics/events';
import { walkthroughProjectResponse } from '@/lib/walkthrough/guard';

// Step 1: Request a presigned URL for direct S3 upload
export async function POST(request: NextRequest) {
  const session = await auth();
  if (!session?.user?.id) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const { versionId, filename, contentType, fileSize, protocol } = await request.json();

  if (!versionId || typeof filename !== 'string' || !filename) {
    return NextResponse.json(
      { error: 'versionId and filename are required' },
      { status: 400 }
    );
  }

  // Required, and signed into the PUT below, so the size the plan check
  // approves is the size R2 accepts. Without it the check would be advisory.
  // Zero is a real size (an empty file) and is signed as ContentLength: 0.
  if (!isDeclaredFileSize(fileSize)) {
    return NextResponse.json({ error: 'fileSize must be a non-negative integer' }, { status: 400 });
  }

  // 3D files over the uploader's limit are refused before anything is signed, on every plan: 100 MB,
  // or 500 MB for STEP / IGES / BREP when they are on LARGE_MODEL_EMAILS (lib/modelLimits.ts). It is
  // what the viewer opens well, not a plan limit, so this is a 413 and never the upgrade dialog's
  // 402. It needs only the body and the session, so it runs before the version lookup. The dropzone
  // refuses these first; this is for old tabs, and for scripts.
  const limits = sessionUploadLimits(session.user.email);
  if (isModelTooLargeFor(filename, fileSize, limits)) {
    await track('file_upload_failed', {
      userId: session.user.id,
      properties: { extension: extensionOf(filename), reason_code: 'too_large' },
    });
    return modelTooLargeResponse(filename, limits);
  }

  // This route used to mint a presigned PUT for anyone who asked, so an
  // unauthenticated caller could write arbitrary objects into the bucket.
  // A version id is an identifier, not a capability.
  const versionRows = await sql`
    SELECT po.id AS "portalId", po.project_id AS "projectId", pr.owner_id AS "ownerId",
           pr.is_walkthrough AS "isWalkthrough"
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

  // The practice project takes the server's demo copy only (lib/walkthrough/guard.ts).
  if (versionRows[0].isWalkthrough) return walkthroughProjectResponse();

  // The OWNER's storage, not the uploader's: collaborators are free, and the
  // owner is the one who pays for the space.
  const refusal = await storageLimitRefusal(versionRows[0].ownerId, session.user.id, fileSize);
  if (refusal) return planLimitResponse(refusal);

  const fileId = uuidv4();
  // projectId and portalId come from the version, never from the body. Trusting
  // the caller's copy would let an authorized uploader on one package write
  // objects under a different package's prefix.
  const storageKey = uploadStorageKey({
    projectId: versionRows[0].projectId,
    portalId: versionRows[0].portalId,
    versionId,
    fileId,
    filename,
  });

  // Protocol 2 (the tab says so): a large file goes up in parts, and the lighter viewer copy is
  // attached afterwards through /api/files/[id]/variant, so no link for it is minted here. A tab
  // opened before that shipped sends no protocol and gets exactly the answer below.
  if (protocol === 2) {
    const plan = planParts(fileSize);
    const type =
      typeof contentType === 'string' && contentType ? contentType : 'application/octet-stream';
    return NextResponse.json({
      fileId,
      storageKey,
      presignedUrl: plan ? null : await getUploadPresignedUrl(storageKey, type, 3600, fileSize),
      multipart: plan ? await createMultipartUpload(storageKey, type, fileSize, plan) : null,
    });
  }

  // One hour, not the 300s default. Three reasons, and the asymmetry with the
  // variant below used to run the wrong way round — the ORIGINAL is the larger
  // object and the one that takes longest to send.
  //
  //   1. lib/useUpload.ts now retries a dropped PUT up to MAX_UPLOAD_ATTEMPTS
  //      times against THIS SAME url, and both the backoff and the restarted
  //      transfers spend its lifetime.
  //   2. A large file on a slow uplink can exceed five minutes on its own.
  //   3. An expired url fails as 403, which the retry policy correctly refuses to
  //      retry — so too short a window converts a recoverable blip into a hard
  //      failure, which is exactly the bug this is fixing.
  //
  // Widening this is not a widening of authority: the key is derived server-side
  // from the version, the caller was already authorized for canUpload above, and
  // the url can write that one object and nothing else.
  const presignedUrl = await getUploadPresignedUrl(storageKey, contentType, 3600, fileSize);

  // The optimized variant is presigned HERE, in the same call, rather than in a later
  // round trip. The server has just minted the id and built the original key, so it can
  // derive the variant key itself — the client never names an object it will later read
  // back, and there is no window in which the file row must already exist.
  //
  // Presigning a variant the client may never use costs nothing: the URL simply expires.
  // KILL SWITCH, 2026-09-03: this is isOptimizableFilename (GLB only) rather than
  // producesViewerVariant (GLB + STEP) on purpose.
  //
  // Upload-time STEP tessellation was disabled after teammates hit failing uploads across
  // .stp, .step AND .stl, with ERR_CONNECTION_RESET / ERR_SSL_BAD_RECORD_MAC_ALERT on
  // PutObject and "THREE.WebGLRenderer: Context Lost". STL never had a variant, so the tab
  // itself — not the file type — was the common factor: OCCT tessellation runs concurrently
  // with a 4-wide upload pool, and under that memory pressure in-flight requests die.
  //
  // Returning null here means the client receives variantPresignedUrl: null and skips the
  // whole conversion block, so no OCCT runs during upload. The viewer-side worker, its
  // timeout and ModelErrorBoundary are all untouched and still fix the original tab-freeze.
  //
  // Re-enable by restoring producesViewerVariant, but only with the memory ceiling measured
  // first: MAX_STEP_BYTES is 50 MB of STEP text, which can be arbitrarily complex, and
  // conversions serialize across the pool while uploads are in flight.
  const variantStorageKey = isOptimizableFilename(filename)
    ? optimizedVariantKey(storageKey)
    : null;

  return NextResponse.json({
    fileId,
    presignedUrl,
    storageKey,
    publicUrl: getPublicUrl(storageKey),
    variantPresignedUrl: variantStorageKey
      ? // Same hour as the original above, and it needs every bit of it: this PUT only
        // happens after the original PUT completes — retries included — AND after
        // optimization finishes (up to 120s, see TIMEOUT_MS in lib/model/runOptimize.ts).
        // A short expiry would 403 the variant PUT for exactly the biggest files, and
        // useUpload.ts swallows that failure as a silent downgrade.
        await getUploadPresignedUrl(variantStorageKey, 'model/gltf-binary', 3600)
      : null,
  });
}
