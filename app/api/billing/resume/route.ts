import { NextResponse } from 'next/server';
import { auth } from '@/lib/auth';
import { billingEnabled } from '@/lib/billing';
import { getUserBilling, undoCancellation } from '@/lib/stripe';

export const dynamic = 'force-dynamic';

/**
 * Keep Standard: undo a scheduled cancellation. Only possible until the paid
 * period ends; after that the subscription is gone and a new one starts from
 * Upgrade.
 */
export async function POST() {
  const session = await auth();
  if (!session?.user?.id) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  if (!billingEnabled()) return NextResponse.json({ error: 'Billing is not available.' }, { status: 404 });

  try {
    const user = await getUserBilling(session.user.id);
    const subscription = user ? await undoCancellation(user) : null;
    if (!subscription) {
      return NextResponse.json({ error: 'This subscription has ended. Upgrade to start a new one.' }, { status: 404 });
    }
    return NextResponse.json({ subscription });
  } catch (err) {
    console.error('[api/billing/resume]', err instanceof Error ? err.message : err);
    return NextResponse.json({ error: 'Could not resume. Please try again.' }, { status: 500 });
  }
}
