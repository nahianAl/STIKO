import { NextRequest, NextResponse } from 'next/server';
import { auth } from '@/lib/auth';
import { track } from '@/lib/analytics/server';
import { portalDeepLinkPath } from '@/lib/portalDeepLink';
import { cleanPackageName, stepCompletedProperties } from '@/lib/walkthrough/rules';
import { advanceStep, readWalkthrough } from '@/lib/walkthrough/store';
import { ensureDemoPackage, findDemoPackage, type DemoPackage } from '@/lib/walkthrough/demoPackage';
import { respondWith, unauthorized, walkthroughOff, walkthroughOn } from '@/lib/walkthrough/respond';

// Ten server-side copies inside R2 (nine demo files and one ready-made GLB), each under 2.5 MB; well inside this.
export const maxDuration = 30;

const linkTo = (pkg: DemoPackage) =>
  portalDeepLinkPath(pkg.portalId, { versionId: pkg.versionId, fileId: pkg.modelFileId, commentId: null });

/**
 * POST { name }: step 3. Copies the demo files into a published package in the practice project
 * and answers with `link`, the viewer opened on the 3D model. Idempotent.
 */
export async function POST(request: NextRequest) {
  const session = await auth();
  if (!session?.user?.id) return unauthorized();
  if (!walkthroughOn()) return walkthroughOff();
  const userId = session.user.id;
  const body = await request.json().catch(() => null);
  const name = cleanPackageName(body?.name);

  const row = await readWalkthrough(userId);
  if (row?.status !== 'active' || row.step === null || !row.projectId) return respondWith(userId, 409);

  // A retry after it worked (double click, slow network): the same package again.
  if (row.step > 3) {
    const done = await findDemoPackage(row.projectId);
    return done ? respondWith(userId, 200, { link: linkTo(done) }) : respondWith(userId, 409);
  }
  if (row.step !== 3) return respondWith(userId, 409);

  // ensureDemoPackage claims step 4 once the package's row exists, and releases it if it fails.
  let pkg: DemoPackage | null;
  try {
    pkg = await ensureDemoPackage(userId, row.projectId, name, {
      claim: () => advanceStep(userId, 3, 4),
      release: () => advanceStep(userId, 4, 3),
    });
  } catch (err) {
    console.error('[walkthrough] could not set up the demo package', err);
    return NextResponse.json({ error: 'Couldn’t set up the demo files. Try again.' }, { status: 502 });
  }
  if (!pkg) return respondWith(userId, 409);
  await track('walkthrough_step_completed', { userId, properties: stepCompletedProperties(3, false, false) });
  return respondWith(userId, 200, { link: linkTo(pkg) });
}
