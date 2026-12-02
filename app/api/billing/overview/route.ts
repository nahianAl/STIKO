import { NextResponse } from 'next/server';
import { auth } from '@/lib/auth';
import { emptyOverview } from '@/lib/billingOverview';
import { getUserBilling, loadBillingOverview } from '@/lib/stripe';

export const dynamic = 'force-dynamic';

/**
 * Everything Settings → Plan & billing shows: subscription, card, billing
 * details, the upcoming charge and the first page of invoices.
 *
 * Read-only and scoped to the caller's own Stripe customer. Not gated by
 * BILLING_ENABLED, like /api/billing/receipt: a payer can still read their own
 * history with billing switched off. The page takes its BUTTONS from
 * /api/billing/status, so the kill switch still hides every action.
 */
export async function GET() {
  const session = await auth();
  if (!session?.user?.id) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

  try {
    const user = await getUserBilling(session.user.id);
    const overview = user ? await loadBillingOverview(user) : emptyOverview();
    return NextResponse.json(overview, { headers: { 'Cache-Control': 'private, no-store' } });
  } catch (err) {
    console.error('[api/billing/overview]', err instanceof Error ? err.message : err);
    return NextResponse.json({ error: 'Billing details unavailable' }, { status: 503 });
  }
}
