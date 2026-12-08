import { NextRequest } from 'next/server';
import { auth } from '@/lib/auth';
import { track } from '@/lib/analytics/server';
import { autoStartDecision } from '@/lib/walkthrough/rules';
import {
  ownedProjectCount, readWalkthrough, restartWalkthrough, retireWalkthrough, stampStarted,
} from '@/lib/walkthrough/store';
import { respondWith, unauthorized, walkthroughOff, walkthroughOn } from '@/lib/walkthrough/respond';

/**
 * POST { replay }.
 * replay false: the first automatic display. The server decides between starting (stamps
 *   started_at, fires walkthrough_started) and retiring an account that already owns a project.
 * replay true: Help → Replay. Clears any leftover practice project and starts at step 1.
 */
export async function POST(request: NextRequest) {
  const session = await auth();
  if (!session?.user?.id) return unauthorized();
  if (!walkthroughOn()) return walkthroughOff();
  const userId = session.user.id;
  const body = await request.json().catch(() => null);

  if (body?.replay === true) {
    await restartWalkthrough(userId);
    await track('walkthrough_started', { userId, properties: { replay: true } });
    return respondWith(userId);
  }

  const row = await readWalkthrough(userId);
  const waiting = row?.status === 'active' && row.startedAt === null;
  const decision = autoStartDecision({
    status: row?.status ?? null,
    started: row?.startedAt != null,
    ownedProjects: waiting ? await ownedProjectCount(userId, { includeTrashed: true }) : 0,
  });
  if (decision === 'retire') await retireWalkthrough(userId);
  if (decision === 'start' && (await stampStarted(userId))) {
    await track('walkthrough_started', { userId, properties: { replay: false } });
  }
  return respondWith(userId);
}
