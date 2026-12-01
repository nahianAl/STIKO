import { NextRequest, NextResponse } from 'next/server';
import { auth } from '@/lib/auth';
import { normalizeCrashReports } from '@/lib/clientReports';
import { storeClientReports } from '@/lib/clientReportStore';

const MAX_BODY_BYTES = 32 * 1024;

/**
 * Where the browser sends its own report of a page that died ("Aw, Snap"): see the
 * Reporting-Endpoints header in next.config.mjs. The page is gone by then, so nothing in it can
 * answer a sign-in redirect; lib/routeAccess.ts lets this exact path through, and the session is
 * used when the browser happens to send it. Anyone can call this, so it stores only a reason code
 * and a kind of page, from a capped body, up to a daily cap.
 */
export async function POST(request: NextRequest) {
  const text = await request.text().catch(() => '');
  if (text.length > MAX_BODY_BYTES) return new NextResponse(null, { status: 204 });
  let body: unknown = null;
  try {
    body = JSON.parse(text);
  } catch {
    // Not JSON: nothing to store.
  }
  const reports = normalizeCrashReports(body);
  if (reports.length > 0) {
    const session = await auth().catch(() => null);
    await storeClientReports(reports, session?.user?.id ?? null, request.headers.get('user-agent'));
  }
  return new NextResponse(null, { status: 204 });
}
