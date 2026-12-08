import { NextRequest } from 'next/server';
import { auth } from '@/lib/auth';
import { track } from '@/lib/analytics/server';
import { nextStepAfter, stepCompletedProperties } from '@/lib/walkthrough/rules';
import { advanceStep, readWalkthrough } from '@/lib/walkthrough/store';
import { respondWith, unauthorized, walkthroughOff, walkthroughOn } from '@/lib/walkthrough/respond';

/**
 * POST { step, skipped, auto }: steps 2, 4, 5, 6 and 7. Records `step` as done and moves to the
 * next. Anything but the current step gets 409 and the current state (a stale tab adopts it).
 */
export async function POST(request: NextRequest) {
  const session = await auth();
  if (!session?.user?.id) return unauthorized();
  if (!walkthroughOn()) return walkthroughOff();
  const userId = session.user.id;
  const body = await request.json().catch(() => null);
  const step = Number(body?.step);

  const row = await readWalkthrough(userId);
  const next = row?.status === 'active' ? nextStepAfter(row.step, step) : null;
  if (next === null || !(await advanceStep(userId, step, next))) return respondWith(userId, 409);

  await track('walkthrough_step_completed', {
    userId,
    properties: stepCompletedProperties(step, body?.skipped === true, body?.auto === true),
  });
  return respondWith(userId);
}
