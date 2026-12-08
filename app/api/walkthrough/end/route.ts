import { NextRequest, NextResponse } from 'next/server';
import { auth } from '@/lib/auth';
import { visiblePackageIds } from '@/lib/access';
import { track } from '@/lib/analytics/server';
import { LAST_SAVED_STEP, stepCompletedProperties, type WalkthroughOutcome } from '@/lib/walkthrough/rules';
import { endWalkthrough, ownedProjectCount, readWalkthrough } from '@/lib/walkthrough/store';
import { respondWith, unauthorized, walkthroughOff, walkthroughOn } from '@/lib/walkthrough/respond';

/**
 * POST { outcome, skippedStep?, auto? }: finished (step 8's Home click) or skipped (Skip
 * walkthrough). Purges the practice project. Idempotent. `hasProjects` tells step 9 whether the
 * dashboard it returns to is not empty: the account owns a project, or a package is shared with it.
 */
export async function POST(request: NextRequest) {
  const session = await auth();
  if (!session?.user?.id) return unauthorized();
  if (!walkthroughOn()) return walkthroughOff();
  const userId = session.user.id;
  const body = await request.json().catch(() => null);
  const outcome: WalkthroughOutcome | null =
    body?.outcome === 'finished' || body?.outcome === 'skipped' ? body.outcome : null;
  if (!outcome) return NextResponse.json({ error: 'outcome must be finished or skipped' }, { status: 400 });

  const row = await readWalkthrough(userId);
  // Finishing is step 8's click; a stale tab asking from an earlier step is told where things are.
  if (row?.status === 'active' && outcome === 'finished' && row.step !== LAST_SAVED_STEP) {
    return respondWith(userId, 409);
  }

  const ended = await endWalkthrough(userId, outcome);
  if (ended && outcome === 'finished') {
    await track('walkthrough_step_completed', {
      userId,
      properties: stepCompletedProperties(LAST_SAVED_STEP, body?.skippedStep === true, body?.auto === true),
    });
    await track('walkthrough_finished', { userId });
  }
  if (ended && outcome === 'skipped') {
    await track('walkthrough_skipped', { userId, properties: { at_step: row?.step ?? null } });
  }
  // After the purge above, so the practice package cannot count. A package shared with this
  // account (an invited reviewer replaying the walkthrough) fills the dashboard too.
  const hasProjects =
    (await ownedProjectCount(userId, { includeTrashed: false })) > 0 ||
    (await visiblePackageIds(userId)).length > 0;
  return respondWith(userId, 200, { hasProjects });
}
