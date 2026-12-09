import {
  S3Client,
  PutObjectCommand,
  GetObjectCommand,
  DeleteObjectCommand,
  HeadObjectCommand,
  CopyObjectCommand,
  CreateMultipartUploadCommand,
  UploadPartCommand,
  ListPartsCommand,
  CompleteMultipartUploadCommand,
  AbortMultipartUploadCommand,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { URL_WINDOW_MS, signingWindowStart } from './urlWindow.ts';
import { missingParts, partRange, type PartPlan, type StoredPart } from './uploadPlan.ts';

if (!process.env.R2_ACCESS_KEY_ID) throw new Error('R2_ACCESS_KEY_ID is not set');
if (!process.env.R2_SECRET_ACCESS_KEY) throw new Error('R2_SECRET_ACCESS_KEY is not set');
if (!process.env.R2_ENDPOINT_URL) throw new Error('R2_ENDPOINT_URL is not set');
if (!process.env.R2_BUCKET_NAME) throw new Error('R2_BUCKET_NAME is not set');

export const s3 = new S3Client({
  region: 'auto',
  endpoint: process.env.R2_ENDPOINT_URL,
  credentials: {
    accessKeyId: process.env.R2_ACCESS_KEY_ID,
    secretAccessKey: process.env.R2_SECRET_ACCESS_KEY,
  },
});

export const BUCKET = process.env.R2_BUCKET_NAME;

/**
 * Signs part links. Separate from `s3` only to leave out the checksum the SDK otherwise signs in: it
 * is the checksum of an EMPTY body, because the bytes are not here to be read.
 */
const partSigner = new S3Client({
  region: 'auto',
  endpoint: process.env.R2_ENDPOINT_URL,
  credentials: {
    accessKeyId: process.env.R2_ACCESS_KEY_ID,
    secretAccessKey: process.env.R2_SECRET_ACCESS_KEY,
  },
  requestChecksumCalculation: 'WHEN_REQUIRED',
});

// Generate a presigned URL for a direct client → R2 PUT upload.
//
// When contentLength is given it is signed into the URL, so the client cannot
// PUT a body of a different size than the one the server approved. Without it
// the size check is advisory only: the caller declares a size, gets a URL, and
// could then upload anything.
export async function getUploadPresignedUrl(
  storageKey: string,
  contentType: string,
  expiresIn = 300, // 5 minutes
  contentLength?: number
): Promise<string> {
  const command = new PutObjectCommand({
    Bucket: BUCKET,
    Key: storageKey,
    ContentType: contentType,
    ...(contentLength !== undefined ? { ContentLength: contentLength } : {}),
  });
  return getSignedUrl(s3, command, { expiresIn });
}

// Generate a presigned URL for the VIEWER's render path.
//
// Differs from getDownloadPresignedUrl in one way, and it is the whole point: the
// signing date is quantized to the start of the current window, so the same key
// produces a byte-identical URL for an hour. A URL string is the cache key for BOTH
// the browser's HTTP cache and useLoader's parsed-model cache, so the old behaviour —
// a fresh signature per call — meant a model the user merely returned to was
// re-downloaded and re-parsed every single time, while the previous parse was never
// freed. See docs/superpowers/specs/2026-09-08-model-load-caching-design.md.
//
// expiresIn is deliberately TWICE the window. A URL minted at the last second of a
// window is still being handed out then, so anything shorter would 403 while in use.
// The floor on remaining life is therefore exactly URL_WINDOW_MS — the same one hour
// the unquantized version guaranteed, so availability does not get worse.
//
// Revocation is a different property, and it DOES get weaker: it is governed by the
// ceiling, not the floor, and the ceiling doubles. A URL minted at the start of a
// window is valid for the full 2h, where the unquantized version capped every URL at
// 1h. This app has per-version invites and download authorization, so pulling
// someone's access now can leave a working URL for up to twice as long — and because
// the URL is byte-identical for every authorized caller within the window, a leaked
// link is effectively a shared capability for that long. Accepted deliberately, for
// the caching win described above; not a free property.
//
// Deliberately NOT folded into getDownloadPresignedUrl: that function still serves
// the download route, which varies ResponseContentDisposition per request and so
// could not be stable anyway.
//
// Comment snapshots and attachments used to be in that list, described as not
// wanting a stable URL. That was wrong, and for the same reason it was wrong for
// the model: /api/comments re-signs every snapshot and attachment on every GET,
// the portal now GETs that route on a six-second poll, and a URL that changes per
// call is a browser cache key that changes per call — so every open thread
// re-downloaded every image it showed, on every poll. It also defeated
// preserveIfUnchanged, which compares payloads by JSON and saw a difference in
// X-Amz-Date alone. They use getCommentAssetPresignedUrl below, which is this
// function under a name that says whose keys it is for.
export async function getViewerPresignedUrl(storageKey: string): Promise<string> {
  const command = new GetObjectCommand({
    Bucket: BUCKET,
    Key: storageKey,
    // Signed into the URL, so this needs no re-upload of the objects already in the
    // bucket — none of which carries a Cache-Control of its own. `private` because
    // these URLs are authorized per user and no shared cache should ever hold one.
    // `immutable` is honest: an upload key carries a fresh fileId per upload and is
    // never overwritten in place. The same holds for the annotation-snapshot and
    // comment-attachment keys that reach here through `/api/files/url` and through
    // getCommentAssetPresignedUrl — both are UUID-derived and never overwritten in
    // place either. Anyone adding a caller for a key that CAN be overwritten in
    // place must not reuse `immutable` unmodified.
    ResponseCacheControl: `private, max-age=${URL_WINDOW_MS / 1000}, immutable`,
  });
  return getSignedUrl(s3, command, {
    expiresIn: (2 * URL_WINDOW_MS) / 1000,
    signingDate: signingWindowStart(Date.now()),
  });
}

// Presigned URL for an annotation snapshot or a comment attachment.
//
// Same signing as the viewer path, and for the same reason: /api/comments re-signs
// these on every GET, and the portal's change feed GETs that route every six
// seconds. An unquantized signature would give the <img> a new src per poll and
// re-fetch the image from R2 each time, and would make preserveIfUnchanged — which
// compares the whole payload by JSON — report a change on every single poll.
//
// Kept as its own name rather than calling getViewerPresignedUrl from the comments
// route so the call site reads as what it is, and so the two windows can diverge
// later without one quietly dragging the other with it.
export function getCommentAssetPresignedUrl(storageKey: string): Promise<string> {
  return getViewerPresignedUrl(storageKey);
}

// Generate a presigned URL for a direct client ← R2 GET download
export async function getDownloadPresignedUrl(
  storageKey: string,
  expiresIn = 3600, // 1 hour
  downloadFilename?: string
): Promise<string> {
  const command = new GetObjectCommand({
    Bucket: BUCKET,
    Key: storageKey,
    // Without this the browser navigates to the object and renders it in place;
    // a PDF or image would open rather than save. Only set when a filename is
    // given, so the viewer's own presigned URLs are unaffected.
    // A quote would end the header value early; a CR or LF would split it; a
    // backslash escapes the closing quote of the RFC 6266 quoted-string and
    // corrupts the header the same way a bare quote would. filename comes
    // from the upload request body, so none of this is hypothetical.
    ...(downloadFilename
      ? {
          ResponseContentDisposition: `attachment; filename="${downloadFilename.replace(/["\\\x00-\x1F\x7F]/g, '')}"`,
        }
      : {}),
  });
  return getSignedUrl(s3, command, { expiresIn });
}

// Construct the public URL for a stored object
export function getPublicUrl(storageKey: string): string {
  return `${process.env.R2_ENDPOINT_URL}/${BUCKET}/${storageKey}`;
}

export async function deleteObject(storageKey: string): Promise<void> {
  await s3.send(new DeleteObjectCommand({ Bucket: BUCKET, Key: storageKey }));
}

// Download a file from a remote URL and upload it to R2
export async function uploadFromUrl(
  remoteUrl: string,
  storageKey: string,
  contentType: string
): Promise<void> {
  const response = await fetch(remoteUrl);
  if (!response.ok) throw new Error(`Failed to fetch ${remoteUrl}`);
  const body = await response.arrayBuffer();

  await s3.send(
    new PutObjectCommand({
      Bucket: BUCKET,
      Key: storageKey,
      Body: Buffer.from(body),
      ContentType: contentType,
    })
  );
}

/**
 * Remove several stored objects, best effort.
 *
 * Deliberately never throws. Callers run this *after* the database rows are
 * gone, so by the time it fails the user's intent is already satisfied; turning
 * a storage hiccup into a failed request would tell them the delete did not
 * happen when it did. A failure here leaves an orphaned object: invisible,
 * slightly costly, harmless.
 *
 * The reverse order — storage first — would risk a file gone from R2 but still
 * listed in the UI, which reads to the user as corruption.
 */
export async function deleteObjects(
  keys: (string | null | undefined)[]
): Promise<void> {
  const present = keys.filter(
    (k): k is string => typeof k === 'string' && k.length > 0
  );
  await Promise.all(
    present.map(async (key) => {
      try {
        await deleteObject(key);
      } catch (err) {
        console.error(`[s3] orphaned object, delete failed: ${key}`, err);
      }
    })
  );
}

/**
 * The stored size of an object, or null if it does not exist.
 *
 * What /api/files/complete records, so the storage meter and the plan limit
 * count bytes R2 actually holds rather than whatever the client claimed.
 */
export async function headObjectSize(storageKey: string): Promise<number | null> {
  try {
    const out = await s3.send(new HeadObjectCommand({ Bucket: BUCKET, Key: storageKey }));
    return typeof out.ContentLength === 'number' ? out.ContentLength : null;
  } catch (err) {
    const status = (err as { $metadata?: { httpStatusCode?: number } }).$metadata?.httpStatusCode;
    if (status === 404) return null;
    throw err;
  }
}

/**
 * Server-side copy within the bucket; the bytes never pass through this server. Used for the
 * walkthrough's demo package (lib/walkthrough/demoPackage.ts). R2 supports CopyObject.
 * CopySource is "bucket/key", URL-encoded per segment, because the demo keys may hold spaces.
 */
export async function copyObject(sourceKey: string, destKey: string): Promise<void> {
  const source = `${BUCKET}/${sourceKey.split('/').map(encodeURIComponent).join('/')}`;
  await s3.send(new CopyObjectCommand({ Bucket: BUCKET, Key: destKey, CopySource: source }));
}

/** How long part links live. They die sooner, with the upload they belong to. */
const PART_URL_TTL_S = 12 * 60 * 60;

/**
 * Start an upload in parts and sign one link per part, each bound to that part's exact length (R2
 * refuses a body of any other size, verified 2026-12-01), so the parts together can only ever add
 * up to the size the plan check approved.
 *
 * All the links are signed up front rather than on demand: signing is local arithmetic, and a large
 * file over a slow connection outlives the one-hour link a single PUT gets. A long life is safe
 * here because the links stop working the moment the upload is completed or aborted.
 *
 * An upload nobody finishes is removed by R2 itself after seven days.
 */
export async function createMultipartUpload(
  storageKey: string,
  contentType: string,
  fileSize: number,
  plan: PartPlan
): Promise<{ uploadId: string; partSize: number; urls: string[] }> {
  const created = await s3.send(
    new CreateMultipartUploadCommand({ Bucket: BUCKET, Key: storageKey, ContentType: contentType })
  );
  const uploadId = created.UploadId;
  if (!uploadId) throw new Error('R2 returned no UploadId');
  const urls = await Promise.all(
    Array.from({ length: plan.partCount }, (_, i) => {
      const { start, end } = partRange(i + 1, plan.partSize, fileSize);
      return getSignedUrl(
        partSigner,
        new UploadPartCommand({
          Bucket: BUCKET,
          Key: storageKey,
          UploadId: uploadId,
          PartNumber: i + 1,
          ContentLength: end - start,
        }),
        { expiresIn: PART_URL_TTL_S }
      );
    })
  );
  return { uploadId, partSize: plan.partSize, urls };
}

/**
 * Put the parts together. 'missing' when storage does not hold every part at its right size, and
 * 'unknown' when there is no such upload, which includes one this call already finished: the
 * caller's own look at the stored object tells those two apart.
 */
export async function completeMultipartUpload(
  storageKey: string,
  uploadId: string,
  fileSize: number
): Promise<'completed' | 'missing' | 'unknown'> {
  try {
    const listed = await s3.send(
      new ListPartsCommand({ Bucket: BUCKET, Key: storageKey, UploadId: uploadId })
    );
    const parts: StoredPart[] = (listed.Parts ?? []).map((p) => ({
      partNumber: p.PartNumber ?? 0,
      size: p.Size ?? -1,
      etag: p.ETag ?? '',
    }));
    if (parts.length === 0 || missingParts(parts, fileSize).length > 0) return 'missing';
    await s3.send(
      new CompleteMultipartUploadCommand({
        Bucket: BUCKET,
        Key: storageKey,
        UploadId: uploadId,
        MultipartUpload: {
          Parts: parts
            .sort((a, b) => a.partNumber - b.partNumber)
            .map((p) => ({ PartNumber: p.partNumber, ETag: p.etag })),
        },
      })
    );
    return 'completed';
  } catch (err) {
    if ((err as { name?: string }).name === 'NoSuchUpload') return 'unknown';
    throw err;
  }
}

/** Throw an unfinished upload's parts away. Best effort, like deleteObjects and for the same reason. */
export async function abortMultipartUpload(storageKey: string, uploadId: string): Promise<void> {
  try {
    await s3.send(
      new AbortMultipartUploadCommand({ Bucket: BUCKET, Key: storageKey, UploadId: uploadId })
    );
  } catch (err) {
    console.error(`[s3] could not abort multipart upload: ${storageKey}`, err);
  }
}
