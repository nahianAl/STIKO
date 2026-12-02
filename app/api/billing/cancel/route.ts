import { NextResponse } from 'next/server';
import { auth } from '@/lib/auth';
import { billingEnabled } from '@/lib/billing';
import { parseCancelBody } from '@/lib/billingOverview';
import { getUserBilling, scheduleCancellation } from '@/lib/stripe';

export const dynamic = 'force-dynamic';

/**
 * Cancel Standard at the end of the paid period, from Settings → Plan & billing.
 * Body: { feedback?, comment? }, both optional, saved on the Stripe
 * subscription's cancellation_details. Checked against the LIVE subscription,
 * never the page, which can be stale.
 */
export async function POST(req: Request) {
  const session = await auth();
  if (!session?.user?.id) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  if (!billingEnabled()) return NextResponse.json({ error: 'Billing is not available.' }, { status: 404 });

  const parsed = parseCancelBody(await req.json().catch(() => null));
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 400 });

  try {
    const user = await getUserBilling(session.user.id);
    const subscription = user ? await scheduleCancellation(user, parsed.value) : null;
    if (!subscription) return NextResponse.json({ error: 'No subscription to cancel.' }, { status: 404 });
    return NextResponse.json({ subscription });
  } catch (err) {
    console.error('[api/billing/cancel]', err instanceof Error ? err.message : err);
    return NextResponse.json({ error: 'Could not cancel. Please try again.' }, { status: 500 });
  }
}
