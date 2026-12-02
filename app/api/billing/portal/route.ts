import { NextResponse } from 'next/server';
import { auth } from '@/lib/auth';
import { appBaseUrl } from '@/lib/appUrl';
import { billingEnabled } from '@/lib/billing';
import { parsePortalFlow } from '@/lib/billingOverview';
import { getUserBilling, portalConfigurationId, prepareCardUpdate, stripe } from '@/lib/stripe';

export const dynamic = 'force-dynamic';

/**
 * Open Stripe's billing portal. With { flow: 'card' } or { flow: 'details' } it
 * opens straight on that one screen and comes back to Settings → Plan & billing
 * with ?updated=card|details. With no body it opens the portal home.
 */
export async function POST(req: Request) {
  const session = await auth();
  if (!session?.user?.id) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }
  if (!billingEnabled()) {
    return NextResponse.json({ error: 'Billing is not available.' }, { status: 404 });
  }

  const flow = parsePortalFlow(await req.json().catch(() => null));
  if (flow === 'invalid') {
    return NextResponse.json({ error: 'Unknown billing screen.' }, { status: 400 });
  }

  try {
    const user = await getUserBilling(session.user.id);
    if (!user?.stripeCustomerId) {
      return NextResponse.json({ error: 'No billing account yet.' }, { status: 404 });
    }
    const base = appBaseUrl();
    const home = {
      customer: user.stripeCustomerId,
      return_url: `${base}/settings/billing`,
      configuration: await portalConfigurationId(),
    };

    if (flow === 'card') {
      // The portal's card update changes only the customer's default card. Make
      // sure that is the card Stripe charges. A failure must not block the
      // portal: a card update the customer can make beats a refusal.
      try {
        await prepareCardUpdate(user);
      } catch (err) {
        console.error('[api/billing/portal] prepare card update', err instanceof Error ? err.message : err);
      }
    }

    if (flow) {
      try {
        const portal = await stripe().billingPortal.sessions.create({
          ...home,
          flow_data: {
            type: flow === 'card' ? 'payment_method_update' : 'customer_update',
            after_completion: {
              type: 'redirect',
              redirect: { return_url: `${base}/settings/billing?updated=${flow}` },
            },
          },
        });
        return NextResponse.json({ url: portal.url });
      } catch (err) {
        // customer_update is in stripe-node's types but had never been called
        // when this shipped. If Stripe refuses a flow, the portal home still
        // lets the customer do the same thing.
        console.warn(
          '[api/billing/portal] flow refused, opening the portal home',
          flow,
          err instanceof Error ? err.message : err
        );
      }
    }

    const portal = await stripe().billingPortal.sessions.create(home);
    return NextResponse.json({ url: portal.url });
  } catch (err) {
    console.error('[api/billing/portal]', err instanceof Error ? err.message : err);
    return NextResponse.json({ error: 'Could not open billing. Please try again.' }, { status: 500 });
  }
}
