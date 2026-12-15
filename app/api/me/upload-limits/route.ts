import { NextResponse } from 'next/server';
import { auth } from '@/lib/auth';
import { sessionUploadLimits } from '@/lib/modelSizeGate';

/**
 * The signed-in person's 3D upload limits (lib/modelLimits.ts), for the upload box. Only their own
 * numbers: LARGE_MODEL_EMAILS never leaves the server. The presign and complete routes enforce the
 * same limits whatever the upload box believed.
 */
export async function GET() {
  const session = await auth();
  if (!session?.user?.id) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }
  return NextResponse.json(sessionUploadLimits(session.user.email), {
    headers: { 'Cache-Control': 'no-store' },
  });
}
