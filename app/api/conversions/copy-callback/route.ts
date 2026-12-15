import { NextRequest, NextResponse } from 'next/server';
import { sql } from '@/lib/db';
import { deleteObject, headObjectSize } from '@/lib/s3';
import { verifyCadCallbackToken } from '@/lib/cadWorkerToken';
import { callbackOutcome, parseCallbackBody } from '@/lib/cadConversion';
import { isCopyClaimId, serverCopyKey } from '@/lib/serverCopy';
import { trackFileEvent } from '@/lib/analytics/server';

/**
 * The copy worker's result for one claim (copy-worker/ on Modal; lib/serverCopy.ts). Public in
 * middleware by exact path (lib/routeAccess.ts): the HMAC token under COPY_WORKER_SECRET, bound to the
 * file and the claim, is the only authentication. Every write is guarded by conversion_job_id =
 * claimId, so a callback for an earlier attempt changes nothing; it still answers 200, so the worker
 * does not retry it.
 *
 * Unlike every other place that sets converted_storage_key, this keeps the file's part colours and
 * calibrations: the copy has the same part tree and the same coordinates as the browser's conversion
 * they were made on (see lib/schema.sql and the spec's fidelity rules).
 */
export async function POST(request: NextRequest) {
  const body = parseCallbackBody(await request.json().catch(() => null));
  if (!body || !isCopyClaimId(body.claimId)) return NextResponse.json({ error: 'Bad request' }, { status: 400 });

  const secret = process.env.COPY_WORKER_SECRET;
  if (!secret) {
    console.error('Copy callback received but COPY_WORKER_SECRET is unset');
    return NextResponse.json({ error: 'Not configured' }, { status: 503 });
  }
  if (!verifyCadCallbackToken(secret, body.fileId, body.claimId, body.token)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const rows = (await sql`
    SELECT storage_key AS "storageKey" FROM files
    WHERE id = ${body.fileId} AND conversion_job_id = ${body.claimId}
  `) as { storageKey: string }[];
  if (!rows[0]) {
    console.warn(`Copy callback for a claim that is no longer current: file ${body.fileId}, ${body.claimId}`);
    return NextResponse.json({ ok: true, ignored: true });
  }

  if (callbackOutcome(body) === 'failed') {
    console.error(`Server copy failed for file ${body.fileId}: ${body.reason ?? 'no reason given'}`);
    await sql`
      UPDATE files SET conversion_status = 'failed'
      WHERE id = ${body.fileId} AND conversion_job_id = ${body.claimId}
    `;
    await trackFileEvent('file_upload_failed', body.fileId, { reason_code: 'conversion_failed', converter: 'copy' });
    return NextResponse.json({ ok: true });
  }

  const key = serverCopyKey(rows[0].storageKey);
  let stored: number | null;
  try {
    stored = await headObjectSize(key);
  } catch (err) {
    console.error(`Copy callback could not check storage for file ${body.fileId}:`, err);
    return NextResponse.json({ error: 'Could not check the copy' }, { status: 503 });
  }
  // A 5xx makes the worker retry the callback; if storage still lacks the copy, the claim goes stale
  // and the whole job runs again.
  if (!stored) {
    console.error(`Copy callback for file ${body.fileId} reported a copy that storage does not hold`);
    return NextResponse.json({ error: 'The copy was not found in storage' }, { status: 503 });
  }

  // One statement: attach the copy unless one is already attached (a tab from before the switch
  // kept its own), which then stays.
  const attached = (await sql`
    UPDATE files
    SET conversion_status = 'completed',
        converted_storage_key = COALESCE(converted_storage_key, ${key})
    WHERE id = ${body.fileId} AND conversion_job_id = ${body.claimId}
    RETURNING converted_storage_key AS "convertedStorageKey"
  `) as { convertedStorageKey: string }[];
  if (!attached[0]) {
    console.warn(`Copy callback lost its claim while attaching: file ${body.fileId}, ${body.claimId}`);
    return NextResponse.json({ ok: true, ignored: true });
  }
  if (attached[0].convertedStorageKey !== key) {
    try {
      await deleteObject(key);
    } catch (err) {
      console.error(`Could not delete the unused copy ${key}:`, err);
    }
  }
  await trackFileEvent('file_processed', body.fileId, { conversion: 'server-copy' });
  return NextResponse.json({ ok: true });
}
