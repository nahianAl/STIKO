import { NextRequest, NextResponse } from 'next/server';
import { auth } from '@/lib/auth';
import { normalizeClientReports } from '@/lib/clientReports';
import { storeClientReports } from '@/lib/clientReportStore';
import { track } from '@/lib/analytics/server';
import { reportableExtension } from '@/lib/analytics/events';

/** What the app itself reports: uploads that failed or were skipped, and a tab that died earlier. */
export async function POST(request: NextRequest) {
  const session = await auth();
  if (!session?.user?.id) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }
  const reports = normalizeClientReports(await request.json().catch(() => null));
  await storeClientReports(reports, session.user.id, request.headers.get('user-agent'));
  for (const r of reports) {
    if (r.kind !== 'upload_failed') continue;
    await track('file_upload_failed', {
      userId: session.user.id,
      properties: {
        extension: reportableExtension(String(r.details.ext ?? '')),
        reason_code: String(r.details.reason ?? 'unknown'),
      },
    });
  }
  return new NextResponse(null, { status: 204 });
}
