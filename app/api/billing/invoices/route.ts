import { NextResponse, type NextRequest } from 'next/server';
import { auth } from '@/lib/auth';
import { isInvoiceId } from '@/lib/billingOverview';
import { getUserBilling, loadInvoicePage } from '@/lib/stripe';

export const dynamic = 'force-dynamic';

/**
 * The next page of the caller's invoice history: ?after=in_… (the cursor the
 * last page returned). Stripe filters by the caller's own customer, so a cursor
 * from anyone else's history returns nothing of theirs.
 */
export async function GET(req: NextRequest) {
  const session = await auth();
  if (!session?.user?.id) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

  const after = req.nextUrl.searchParams.get('after');
  if (!isInvoiceId(after)) return NextResponse.json({ error: 'after must be an invoice ID.' }, { status: 400 });

  try {
    const user = await getUserBilling(session.user.id);
    const page = user ? await loadInvoicePage(user, after) : { invoices: [], nextCursor: null };
    return NextResponse.json(page, { headers: { 'Cache-Control': 'private, no-store' } });
  } catch (err) {
    console.error('[api/billing/invoices]', err instanceof Error ? err.message : err);
    return NextResponse.json({ error: 'Could not load invoices.' }, { status: 503 });
  }
}
