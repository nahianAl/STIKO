import { NextRequest, NextResponse } from 'next/server';
import { sql } from '@/lib/db';
import { auth } from '@/lib/auth';
import { getFileAccess } from '@/lib/access';
import { getDownloadPresignedUrl, getUploadPresignedUrl } from '@/lib/s3';
import { trackFileEvent } from '@/lib/analytics/server';
import { converterEndpoint } from '@/lib/drawingConversion';
import { appBaseUrlOrNull } from '@/lib/appUrl';
import { cadCallbackToken } from '@/lib/cadWorkerToken';
import { workerStartOutcome, type ConversionStatus } from '@/lib/cadConversion';
import {
  copyCapLikePattern,
  copyClaimDecision,
  copyClaimId,
  copyMonthlyCap,
  isServerCopyFilename,
  serverCopyEnabled,
  serverCopyKey,
  wantsServerCopy,
} from '@/lib/serverCopy';

export const maxDuration = 30;
/** The start endpoint only spawns a job; it answers in well under a second once warm. */
const WORKER_TIMEOUT_MS = 15_000;
/** Covers a queued job plus the worker's 25-minute limit. */
const URL_TTL_S = 3600;

type Row = {
  filename: string;
  fileSize: string | number;
  storageKey: string;
  conversionStatus: ConversionStatus;
  convertedStorageKey: string | null;
  conversionJobId: string | null;
};

type Reason = 'disabled' | 'not-configured' | 'capped' | 'retry';

function reply(
  conversionStatus: ConversionStatus,
  convertedStorageKey: string | null,
  reason?: Reason,
  status = 200
) {
  return NextResponse.json({ conversionStatus, convertedStorageKey, ...(reason ? { reason } : {}) }, { status });
}

/**
 * Start the server's viewing copy of a STEP, IGES or BREP file, or of an OBJ, FBX, 3MF, STL, PLY, DAE,
 * 3DS, GLB or glTF file over 100 MiB (wantsServerCopy in lib/serverCopy.ts; specs
 * docs/superpowers/specs/2026-12-13-step-server-copies-design.md,
 * docs/superpowers/specs/2026-12-15-large-mesh-copies-design.md and
 * docs/superpowers/specs/2026-12-18-large-glb-copies-design.md), at most once at a time per file.
 *
 * Called fire-and-forget by the uploader after an upload, and by the viewer whenever such a file with
 * no copy is opened, which is how older files get theirs. Both ask only for files that wantsServerCopy. /api/files is a public middleware prefix, so
 * this checks the session and the caller's access itself. The worker (copy-worker/ on Modal) gets
 * presigned URLs and a callback token, never credentials, and reports to
 * /api/conversions/copy-callback, which attaches the copy.
 *
 * Statuses that are not about a copy (a CloudConvert job from before 2026-09-03) are never answered
 * back: they mean nothing to the viewer.
 */
export async function POST(_request: NextRequest, { params }: { params: { id: string } }) {
  const session = await auth();
  if (!session?.user?.id) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const access = await getFileAccess(session.user.id, params.id);
  if (!access) return NextResponse.json({ error: 'Not found' }, { status: 404 });

  const rows = (await sql`
    SELECT filename, file_size AS "fileSize", storage_key AS "storageKey",
           conversion_status AS "conversionStatus", converted_storage_key AS "convertedStorageKey",
           conversion_job_id AS "conversionJobId"
    FROM files WHERE id = ${params.id}
  `) as Row[];
  const file = rows[0];
  if (!file) return NextResponse.json({ error: 'Not found' }, { status: 404 });
  if (!isServerCopyFilename(file.filename)) {
    return NextResponse.json({ error: 'Not a format Stiko makes viewing copies of' }, { status: 400 });
  }
  // OBJ, FBX, 3MF, STL, PLY, DAE, 3DS, Rhino, GLB and glTF files are copied only over 100 MB: smaller
  // ones open in the browser. The viewer and the uploader never ask for one (they ask only when
  // wantsServerCopy); refusing protects the monthly cap.
  if (!wantsServerCopy(file.filename, Number(file.fileSize))) {
    return NextResponse.json({ error: 'Only files over 100 MB of this format get a viewing copy' }, { status: 400 });
  }
  if (file.convertedStorageKey) return reply(file.conversionStatus, file.convertedStorageKey);
  if (!serverCopyEnabled(file.filename)) return reply(null, null, 'disabled', 503);

  // Not configured is not the file's fault: refuse before claiming, so the row stays as it was.
  const secret = process.env.COPY_WORKER_SECRET;
  const workerUrl = converterEndpoint(process.env.COPY_WORKER_URL);
  const base = appBaseUrlOrNull();
  if (!secret || !workerUrl || !base) {
    const problems = [
      !secret && 'COPY_WORKER_SECRET is unset',
      !workerUrl && 'COPY_WORKER_URL is unset or not https',
      !base && 'NEXTAUTH_URL / APP_URL is unset',
    ].filter(Boolean);
    console.error(`Server copies are not configured: ${problems.join('; ')}`);
    return reply(null, null, 'not-configured', 503);
  }

  const now = new Date();
  const decision = copyClaimDecision(file.conversionStatus, file.conversionJobId, now);
  if (decision.kind === 'final') return reply(file.conversionStatus, null);
  if (decision.kind === 'wait') return reply('processing', null);
  if (decision.kind === 'give-up') {
    console.error(`Server copy gave up on file ${params.id} after repeated stale claims`);
    // Only a still-processing row with no copy may be marked failed: a late callback may have
    // recorded a verdict (or attached a copy) since this request read the row.
    const gaveUp = await sql`
      UPDATE files SET conversion_status = 'failed'
      WHERE id = ${params.id}
        AND conversion_job_id IS NOT DISTINCT FROM ${file.conversionJobId}
        AND conversion_status = 'processing'
        AND converted_storage_key IS NULL
      RETURNING id
    `;
    if (gaveUp.length === 0) {
      const fresh = (await sql`
        SELECT conversion_status AS "conversionStatus", converted_storage_key AS "convertedStorageKey"
        FROM files WHERE id = ${params.id}
      `) as Pick<Row, 'conversionStatus' | 'convertedStorageKey'>[];
      return reply(fresh[0]?.conversionStatus ?? null, fresh[0]?.convertedStorageKey ?? null);
    }
    await trackFileEvent('file_upload_failed', params.id, { reason_code: 'conversion_failed', converter: 'copy' });
    return reply('failed', null);
  }

  const counted = (await sql`
    SELECT count(*)::int AS n FROM files WHERE conversion_job_id LIKE ${copyCapLikePattern(now)}
  `) as { n: number }[];
  if ((counted[0]?.n ?? 0) >= copyMonthlyCap(process.env.COPY_MONTHLY_CAP)) {
    console.warn(`Server copy not started for file ${params.id}: this month's cap is reached`);
    return reply(null, null, 'capped');
  }

  // Compare-and-set on the values just read: if another request claimed first, no row updates and
  // this one stands down instead of starting a second job.
  const claimId = copyClaimId(decision.attempt, now);
  const claimed = await sql`
    UPDATE files SET conversion_status = 'processing', conversion_job_id = ${claimId}
    WHERE id = ${params.id}
      AND converted_storage_key IS NULL
      AND conversion_status IS NOT DISTINCT FROM ${file.conversionStatus}
      AND conversion_job_id IS NOT DISTINCT FROM ${file.conversionJobId}
    RETURNING id
  `;
  if (claimed.length === 0) return reply('processing', null);

  let status: number | null = null;
  let body: unknown = null;
  let reason = '';
  try {
    // redirect 'manual': a redirect would carry the secret elsewhere; it counts as a retry.
    const res = await fetch(workerUrl, {
      method: 'POST',
      redirect: 'manual',
      headers: { 'Content-Type': 'application/json', 'X-Worker-Secret': secret },
      signal: AbortSignal.timeout(WORKER_TIMEOUT_MS),
      body: JSON.stringify({
        sourceUrl: await getDownloadPresignedUrl(file.storageKey, URL_TTL_S),
        targetUrl: await getUploadPresignedUrl(serverCopyKey(file.storageKey), 'model/gltf-binary', URL_TTL_S),
        callbackUrl: `${base}/api/conversions/copy-callback`,
        filename: file.filename,
        fileId: params.id,
        claimId,
        token: cadCallbackToken(secret, params.id, claimId),
      }),
    });
    status = res.status;
    const text = await res.text().catch(() => '');
    try {
      body = JSON.parse(text);
    } catch {
      body = null;
    }
    reason = `worker answered ${res.status}: ${text.slice(0, 300)}`;
  } catch (err) {
    reason = err instanceof Error ? `${err.name}: ${err.message}` : String(err);
  }

  if (workerStartOutcome(status, body) === 'started') return reply('processing', null);

  console.error(`Server copy not started for file ${params.id}, will retry: ${reason}`);
  // Release only a claim that is still this one, still processing and still without a copy: the
  // worker may have started after all, and its callback may already have recorded the verdict.
  await sql`
    UPDATE files SET conversion_status = NULL, conversion_job_id = NULL
    WHERE id = ${params.id}
      AND conversion_job_id = ${claimId}
      AND conversion_status = 'processing'
      AND converted_storage_key IS NULL
  `;
  return reply(null, null, 'retry', 503);
}
