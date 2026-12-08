import 'server-only';
import { NextResponse } from 'next/server';
import { readWalkthrough } from '@/lib/walkthrough/store';
import { walkthroughEnabled, walkthroughPayload, type WalkthroughPayload } from '@/lib/walkthrough/rules';
import { safeVideoUrl } from '@/lib/walkthrough/video';

/** The kill switch: WALKTHROUGH=on, read per request so a redeploy is all a change needs. */
export function walkthroughOn(): boolean {
  return walkthroughEnabled(process.env.WALKTHROUGH);
}

export async function payloadFor(userId: string): Promise<WalkthroughPayload> {
  const enabled = walkthroughOn();
  return walkthroughPayload(
    enabled,
    enabled ? await readWalkthrough(userId) : null,
    safeVideoUrl(process.env.HOWTO_VIDEO_URL),
  );
}

/** Every walkthrough route answers with the account's current state, so the client can adopt it. */
export async function respondWith(
  userId: string,
  status = 200,
  extra: Record<string, unknown> = {},
): Promise<NextResponse> {
  return NextResponse.json({ ...(await payloadFor(userId)), ...extra }, { status });
}

export function walkthroughOff(): NextResponse {
  return NextResponse.json({ error: 'The walkthrough is off.' }, { status: 404 });
}

export function unauthorized(): NextResponse {
  return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
}
