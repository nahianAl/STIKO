import { NextRequest, NextResponse } from 'next/server';
import { auth } from '@/lib/auth';
import { track } from '@/lib/analytics/server';
import { stepCompletedProperties } from '@/lib/walkthrough/rules';
import { advanceStep, ensureWalkthroughProject, readWalkthrough } from '@/lib/walkthrough/store';
import { respondWith, unauthorized, walkthroughOff, walkthroughOn } from '@/lib/walkthrough/respond';

/**
 * POST { skipped }: step 1. Creates the practice project (or returns it) and moves to step 2.
 * Fires walkthrough_step_completed, never project_created.
 */
export async function POST(request: NextRequest) {
  const session = await auth();
  if (!session?.user?.id) return unauthorized();
  if (!walkthroughOn()) return walkthroughOff();
  const userId = session.user.id;
  const body = await request.json().catch(() => null);
  const skipped = body?.skipped === true;

  const row = await readWalkthrough(userId);
  if (row?.status !== 'active' || row.startedAt === null) return respondWith(userId, 409);
  // Already past step 1 (a double click, a second tab): fine if the project is there.
  if (row.step !== 1) return respondWith(userId, row.projectId ? 200 : 409);
  if (!(await advanceStep(userId, 1, 2))) return respondWith(userId, 409);

  try {
    await ensureWalkthroughProject(userId);
  } catch (err) {
    console.error('[walkthrough] could not create the practice project', err);
    await advanceStep(userId, 2, 1);
    return NextResponse.json({ error: 'Couldn’t create the practice project. Try again.' }, { status: 500 });
  }
  await track('walkthrough_step_completed', { userId, properties: stepCompletedProperties(1, skipped, false) });
  return respondWith(userId);
}
