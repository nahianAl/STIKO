import 'server-only';
import Stripe from 'stripe';
import { sql } from '@/lib/db';
import { planFor, type PlanId } from '@/lib/plans';
import {
  PRICE_LOOKUP_KEYS,
  decideBillingUpdate,
  planForSubscriptionStatus,
  summarizeSubscription,
  type BillingInterval,
  type SubscriptionFacts,
} from '@/lib/billing';
import {
  cancelParams,
  emptyOverview,
  invoiceRows,
  isCancelling,
  isOwnPayingSubscription,
  nextCursor,
  paymentMethodSummary,
  resumeParams,
  upcomingFromPreview,
  type BillingOverview,
  type CancelRequest,
  type InvoicePage,
  type OverviewPart,
  type PaymentMethodLike,
} from '@/lib/billingOverview';
import { track } from '@/lib/analytics/server';
import { billingTransitionEvents } from '@/lib/analytics/events';

/**
 * Server-side Stripe access. Everything that talks to Stripe or writes the
 * billing columns on users lives here; the pure rules are in lib/billing.ts.
 */

let client: Stripe | null = null;

/** Created lazily: the module is imported at build time, when no key exists. */
export function stripe(): Stripe {
  if (client) return client;
  const key = process.env.STRIPE_SECRET_KEY;
  if (!key) throw new Error('STRIPE_SECRET_KEY is not set');
  client = new Stripe(key, { appInfo: { name: 'Stiko' } });
  return client;
}

/** Marks the portal configuration scripts/stripe-setup.mjs creates. */
export const PORTAL_CONFIG_METADATA_KEY = 'stiko_portal';

const priceCache = new Map<BillingInterval, string>();

/**
 * The Stripe Price ID for an interval, found by lookup key. Callers on a page
 * that must not wait on a slow Stripe pass `requestOptions` to bound the call.
 */
export async function priceIdFor(
  interval: BillingInterval,
  requestOptions?: Stripe.RequestOptions
): Promise<string> {
  const cached = priceCache.get(interval);
  if (cached) return cached;
  const lookupKey = PRICE_LOOKUP_KEYS[interval];
  const { data } = await stripe().prices.list(
    { lookup_keys: [lookupKey], active: true, limit: 1 },
    requestOptions
  );
  const price = data[0];
  if (!price) {
    throw new Error(
      `No active Stripe price with lookup key "${lookupKey}". Run scripts/stripe-setup.mjs for this Stripe mode.`
    );
  }
  priceCache.set(interval, price.id);
  return price.id;
}

let portalConfigId: string | null | undefined;

/**
 * The customer-portal configuration made by scripts/stripe-setup.mjs, or
 * undefined to fall back to the account's default one.
 */
export async function portalConfigurationId(): Promise<string | undefined> {
  if (portalConfigId !== undefined) return portalConfigId ?? undefined;
  const { data } = await stripe().billingPortal.configurations.list({ active: true, limit: 100 });
  const ours = data.find((c) => c.metadata?.[PORTAL_CONFIG_METADATA_KEY]);
  portalConfigId = ours?.id ?? null;
  return ours?.id;
}

export interface UserBillingRow {
  id: string;
  email: string | null;
  name: string | null;
  plan: string;
  stripeCustomerId: string | null;
  stripeSubscriptionId: string | null;
  stripeSubscriptionStatus: string | null;
}

export async function getUserBilling(userId: string): Promise<UserBillingRow | null> {
  const rows = await sql`
    SELECT id, email, name, plan,
           stripe_customer_id AS "stripeCustomerId",
           stripe_subscription_id AS "stripeSubscriptionId",
           stripe_subscription_status AS "stripeSubscriptionStatus"
    FROM users WHERE id = ${userId}
  `;
  return (rows[0] as UserBillingRow | undefined) ?? null;
}

/**
 * Just the plan. Reads only users.plan, which predates the billing columns, so
 * it still works when migration 018 is missing; undefined if there is no such user.
 */
export async function getUserPlanId(userId: string): Promise<PlanId | undefined> {
  const rows = await sql`SELECT plan FROM users WHERE id = ${userId}`;
  const row = rows[0] as { plan: string } | undefined;
  return row ? planFor(row.plan).id : undefined;
}

/**
 * The user's Stripe customer, created on first need.
 *
 * The idempotency key stops a double-click creating two customers in Stripe,
 * and the conditional UPDATE stops two requests both writing one: whichever
 * lands second reads back the winner's ID.
 */
export async function ensureCustomer(user: UserBillingRow): Promise<string> {
  if (user.stripeCustomerId) return user.stripeCustomerId;

  const customer = await stripe().customers.create(
    {
      email: user.email ?? undefined,
      name: user.name ?? undefined,
      metadata: { stiko_user_id: user.id },
    },
    { idempotencyKey: `stiko-customer-${user.id}` }
  );

  const updated = await sql`
    UPDATE users SET stripe_customer_id = ${customer.id}
    WHERE id = ${user.id} AND stripe_customer_id IS NULL
    RETURNING stripe_customer_id AS "stripeCustomerId"
  `;
  if (updated[0]) return customer.id;

  const again = await getUserBilling(user.id);
  if (!again?.stripeCustomerId) throw new Error(`Could not record a Stripe customer for ${user.id}`);
  return again.stripeCustomerId;
}

/**
 * Bring users.plan in line with a subscription, fetched fresh from Stripe.
 *
 * The user is found by Stripe customer ID. `fallbackUserId` (from checkout's
 * client_reference_id or the subscription's metadata) links a customer to a
 * user that has none recorded yet — it never re-points an existing link.
 */
export async function syncSubscription(
  subscriptionId: string,
  fallbackUserId?: string | null
): Promise<void> {
  const sub = await stripe().subscriptions.retrieve(subscriptionId);
  const customerId = typeof sub.customer === 'string' ? sub.customer : sub.customer.id;

  let rows = await sql`
    SELECT id, stripe_subscription_id AS "subscriptionId"
    FROM users WHERE stripe_customer_id = ${customerId}
  `;

  const linkUserId = fallbackUserId ?? sub.metadata?.stiko_user_id ?? null;
  if (!rows[0] && linkUserId) {
    rows = await sql`
      UPDATE users SET stripe_customer_id = ${customerId}
      WHERE id = ${linkUserId} AND stripe_customer_id IS NULL
      RETURNING id, stripe_subscription_id AS "subscriptionId"
    `;
  }

  const user = rows[0] as { id: string; subscriptionId: string | null } | undefined;
  if (!user) {
    // Not an error worth a retry storm: a customer made by hand in the Stripe
    // dashboard, say. Logged so it can be found.
    console.warn(`[stripe] no Stiko user for customer ${customerId} (subscription ${sub.id})`);
    return;
  }

  const decision = decideBillingUpdate({ subscriptionId: user.subscriptionId }, sub);
  if (decision.kind === 'ignore') {
    console.info(`[stripe] ignored for user ${user.id}: ${decision.reason}`);
    return;
  }

  // The status this account had immediately BEFORE the write, read by the write
  // itself. One checkout is synced several times at once (the return redirect,
  // checkout.session.completed, customer.subscription.created and .updated), so a
  // status read earlier would be the same stale value for every one of them and
  // each would announce the same subscription_started. FOR UPDATE queues the
  // later statements behind the first, and they read the status it just wrote.
  const written = await sql`
    UPDATE users u
    SET plan = ${decision.plan},
        stripe_subscription_id = ${decision.subscriptionId},
        stripe_subscription_status = ${decision.status}
    FROM (
      SELECT id, stripe_subscription_status AS status
      FROM users WHERE id = ${user.id} FOR UPDATE
    ) prev
    WHERE u.id = prev.id
    RETURNING prev.status AS "prevStatus"
  `;

  // Funnel events fire only on ENTERING a status, from Stripe's own state and
  // never the browser (see billingTransitionEvents).
  if (written[0]) {
    for (const event of billingTransitionEvents(
      (written[0].prevStatus as string | null) ?? null,
      decision.status
    )) {
      const price = sub.items?.data?.[0]?.price;
      await track(event, {
        userId: user.id,
        properties: {
          plan: decision.plan,
          interval: price?.recurring?.interval ?? null,
          amount: typeof price?.unit_amount === 'number' ? price.unit_amount / 100 : null,
          currency: price?.currency ?? null,
          stripe_subscription_id: sub.id,
        },
        set: { plan: decision.plan, subscription_status: decision.status },
      });
    }
  }
  console.info(`[stripe] user ${user.id} → ${decision.plan} (${sub.id} ${sub.status})`);
}

/** Longest the Plan & billing page waits on Stripe before showing the page without renewal facts. */
const SUBSCRIPTION_LOOKUP_TIMEOUT_MS = 3000;

/**
 * Renewal facts for the Plan & billing page, read live from Stripe.
 *
 * Bounded on purpose: no retries and a short timeout, because the caller
 * treats failure as "no renewal line" and a slow Stripe must not hold the
 * page. The mapping itself (period end on the item, cancel flags) is the pure
 * summarizeSubscription in lib/billing.ts.
 */
export async function subscriptionSummary(subscriptionId: string): Promise<SubscriptionFacts> {
  const sub = await stripe().subscriptions.retrieve(
    subscriptionId,
    {},
    { timeout: SUBSCRIPTION_LOOKUP_TIMEOUT_MS, maxNetworkRetries: 0 }
  );
  return summarizeSubscription(sub);
}

// ── Settings → Plan & billing (docs/superpowers/specs/2026-12-01-plan-billing-page-design.md) ──

/** The same bounds as subscriptionSummary: a slow call fails its own part of the page, nothing more. */
const OVERVIEW_REQUEST = { timeout: SUBSCRIPTION_LOOKUP_TIMEOUT_MS, maxNetworkRetries: 0 };

export const INVOICE_PAGE_SIZE = 12;

/**
 * Price ID → interval for the two Standard prices. Empty if Stripe can't say, so rows read "Standard".
 * Never rejects (it catches internally), so it is safe to start before it is awaited.
 */
async function intervalsByPrice(): Promise<Map<string, BillingInterval>> {
  try {
    const [month, year] = await Promise.all([
      priceIdFor('month', OVERVIEW_REQUEST),
      priceIdFor('year', OVERVIEW_REQUEST),
    ]);
    return new Map<string, BillingInterval>([
      [month, 'month'],
      [year, 'year'],
    ]);
  } catch (err) {
    console.error('[stripe] price lookup for invoice rows', err instanceof Error ? err.message : err);
    return new Map();
  }
}

/** Stiko transaction IDs for these invoices, read only from this user's own payments rows. */
async function transactionIdsFor(userId: string, invoiceIds: string[]): Promise<Map<string, string>> {
  if (invoiceIds.length === 0) return new Map();
  try {
    const rows = await sql`
      SELECT id, stripe_invoice_id AS "invoiceId"
      FROM payments
      WHERE user_id = ${userId} AND stripe_invoice_id = ANY(${invoiceIds})
    `;
    return new Map(rows.map((row): [string, string] => [String(row.invoiceId), String(row.id)]));
  } catch (err) {
    // History without the IDs beats no history.
    console.error('[stripe] payments lookup for invoice rows', err instanceof Error ? err.message : err);
    return new Map();
  }
}

async function invoicePageFor(userId: string, customerId: string, after?: string): Promise<InvoicePage> {
  // Started first so the price lookup runs alongside the invoice list, not after it.
  const intervalsCall = intervalsByPrice();
  const page = await stripe().invoices.list(
    { customer: customerId, limit: INVOICE_PAGE_SIZE, ...(after ? { starting_after: after } : {}) },
    OVERVIEW_REQUEST
  );
  const ids = page.data.flatMap((invoice) => (invoice.id ? [invoice.id] : []));
  const [intervals, transactionIds] = await Promise.all([intervalsCall, transactionIdsFor(userId, ids)]);
  return { invoices: invoiceRows(page.data, intervals, transactionIds), nextCursor: nextCursor(page) };
}

/** The next page of this user's invoice history, after the invoice `after`. */
export async function loadInvoicePage(user: UserBillingRow, after: string): Promise<InvoicePage> {
  if (!user.stripeCustomerId) return { invoices: [], nextCursor: null };
  return invoicePageFor(user.id, user.stripeCustomerId, after);
}

function expandedPaymentMethod(value: unknown): PaymentMethodLike | null {
  return value && typeof value === 'object' ? (value as PaymentMethodLike) : null;
}

function logOverviewPart(part: string, reason: unknown): void {
  console.error(`[stripe] billing overview: ${part}`, reason instanceof Error ? reason.message : reason);
}

/**
 * Everything Settings → Plan & billing shows, for this user's own customer.
 * The calls run in parallel, each bounded, and each fails on its own: a slow
 * card lookup lists 'card' in `failed` and the invoices still show.
 */
export async function loadBillingOverview(user: UserBillingRow): Promise<BillingOverview> {
  const customerId = user.stripeCustomerId;
  if (!customerId) return emptyOverview();
  if (!process.env.STRIPE_SECRET_KEY) {
    // Without this a misconfigured deploy makes a payer look like they never paid, silently.
    console.error('[stripe] billing overview: STRIPE_SECRET_KEY is not set');
    return emptyOverview();
  }

  // Only a paying subscription has anything to show. A churned user keeps the
  // old ID and must not get a renewal date (the same guard as /api/billing/status).
  const subscriptionId =
    user.stripeSubscriptionId && planForSubscriptionStatus(user.stripeSubscriptionStatus) === 'standard'
      ? user.stripeSubscriptionId
      : null;

  // Typed as one Promise: `.then` on a union of two Promise types does not type-check.
  const subscriptionCall: Promise<Stripe.Subscription | null> = subscriptionId
    ? stripe().subscriptions.retrieve(subscriptionId, { expand: ['default_payment_method'] }, OVERVIEW_REQUEST)
    : Promise.resolve(null);
  const customerCall = stripe().customers.retrieve(
    customerId,
    { expand: ['invoice_settings.default_payment_method'] },
    OVERVIEW_REQUEST
  );
  const invoicesCall = invoicePageFor(user.id, customerId);
  // The preview needs the live subscription: one that is set to end has nothing upcoming.
  const upcomingCall = subscriptionCall.then((sub) =>
    sub && isOwnPayingSubscription(sub, customerId) && !isCancelling(sub)
      ? stripe().invoices.createPreview({ customer: customerId, subscription: sub.id }, OVERVIEW_REQUEST)
      : null
  );

  const [subResult, customerResult, invoicesResult, upcomingResult] = await Promise.allSettled([
    subscriptionCall,
    customerCall,
    invoicesCall,
    upcomingCall,
  ]);

  const overview = emptyOverview();
  overview.customer = true;
  const failed = new Set<OverviewPart>();

  let subscriptionCard: PaymentMethodLike | null = null;
  if (subResult.status === 'fulfilled') {
    const sub = subResult.value;
    if (sub && isOwnPayingSubscription(sub, customerId)) {
      overview.subscription = summarizeSubscription(sub);
      subscriptionCard = expandedPaymentMethod(sub.default_payment_method);
    }
  } else {
    failed.add('subscription');
    logOverviewPart('subscription', subResult.reason);
    // The failed-payment banner must survive a slow Stripe: the stored status is enough to say it.
    if (user.stripeSubscriptionStatus === 'past_due') {
      overview.subscription = {
        status: 'past_due',
        interval: null,
        renewsAt: null,
        cancelAtPeriodEnd: false,
        cancelAt: null,
      };
    }
  }

  let customerCard: PaymentMethodLike | null = null;
  if (customerResult.status === 'fulfilled') {
    const customer = customerResult.value;
    if (!('deleted' in customer && customer.deleted)) {
      const live = customer as Stripe.Customer;
      overview.details = { name: live.name ?? null, email: live.email ?? null };
      customerCard = expandedPaymentMethod(live.invoice_settings?.default_payment_method);
    }
  } else {
    failed.add('card');
    logOverviewPart('customer', customerResult.reason);
  }

  if (subscriptionId) {
    // Checkout sets the subscription's default card; the portal's card update sets the customer's.
    overview.card = paymentMethodSummary(subscriptionCard ?? customerCard);
    if (!overview.card && subResult.status === 'rejected') failed.add('card');
  }

  if (upcomingResult.status === 'fulfilled') {
    const preview = upcomingResult.value;
    if (preview && overview.subscription) {
      overview.upcoming = upcomingFromPreview(preview, overview.subscription.renewsAt);
    }
  } else if (subResult.status === 'fulfilled') {
    // When the subscription itself failed the preview never ran, so that is not a second failure.
    failed.add('upcoming');
    logOverviewPart('upcoming', upcomingResult.reason);
  }

  if (invoicesResult.status === 'fulfilled') {
    overview.invoices = invoicesResult.value.invoices;
    overview.nextCursor = invoicesResult.value.nextCursor;
  } else {
    failed.add('invoices');
    logOverviewPart('invoices', invoicesResult.reason);
  }

  overview.failed = Array.from(failed);
  return overview;
}

/** The live subscription, if it is this user's and still paid for; null otherwise. */
async function ownPayingSubscription(user: UserBillingRow): Promise<Stripe.Subscription | null> {
  if (!user.stripeCustomerId || !user.stripeSubscriptionId) return null;
  const sub = await stripe().subscriptions.retrieve(user.stripeSubscriptionId);
  return isOwnPayingSubscription(sub, user.stripeCustomerId) ? sub : null;
}

/** Stripe has already changed. A failed copy is caught up by the webhook, so it must not fail the request. */
async function syncAfterChange(subscriptionId: string): Promise<void> {
  try {
    await syncSubscription(subscriptionId);
  } catch (err) {
    console.error('[stripe] sync after a Plan & billing change', err instanceof Error ? err.message : err);
  }
}

/**
 * End this user's subscription at the end of the paid period, with the reason
 * when one was given. Checked against the LIVE subscription. Null when they
 * have no paying subscription. Already ending is a success that changes
 * nothing, so the first reason given is the one kept.
 */
export async function scheduleCancellation(
  user: UserBillingRow,
  request: CancelRequest
): Promise<SubscriptionFacts | null> {
  const sub = await ownPayingSubscription(user);
  if (!sub) return null;
  if (isCancelling(sub)) return summarizeSubscription(sub);
  const updated = await stripe().subscriptions.update(sub.id, cancelParams(request));
  await syncAfterChange(updated.id);
  await track('subscription_cancel_scheduled', {
    userId: user.id,
    properties: { feedback: request.feedback ?? null, stripe_subscription_id: updated.id },
  });
  return summarizeSubscription(updated);
}

/** Undo a scheduled end. Null when there is no paying subscription, including one that has already ended. */
export async function undoCancellation(user: UserBillingRow): Promise<SubscriptionFacts | null> {
  const sub = await ownPayingSubscription(user);
  if (!sub) return null;
  const params = resumeParams(sub);
  if (!params) return summarizeSubscription(sub);
  const updated = await stripe().subscriptions.update(sub.id, params);
  await syncAfterChange(updated.id);
  return summarizeSubscription(updated);
}

/**
 * Make the subscription charge the customer's default card, so the portal's
 * card update (which sets only the customer's default) changes the card Stripe
 * actually charges, including retries of a failed invoice. Checkout puts the
 * card on the subscription, where it would override the customer's default.
 *
 * Nothing changes for the customer: the card in use is copied to the customer
 * before it is cleared from the subscription. A no-op when the subscription
 * already has no card of its own.
 */
export async function prepareCardUpdate(user: UserBillingRow): Promise<void> {
  if (!user.stripeCustomerId || !user.stripeSubscriptionId) return;
  if (planForSubscriptionStatus(user.stripeSubscriptionStatus) !== 'standard') return;
  const sub = await stripe().subscriptions.retrieve(user.stripeSubscriptionId);
  if (!isOwnPayingSubscription(sub, user.stripeCustomerId)) return;
  const subCard =
    typeof sub.default_payment_method === 'string' ? sub.default_payment_method : sub.default_payment_method?.id;
  if (!subCard) return;
  const customer = await stripe().customers.retrieve(user.stripeCustomerId);
  if ('deleted' in customer && customer.deleted) return;
  const ref = (customer as Stripe.Customer).invoice_settings?.default_payment_method;
  const customerCard = typeof ref === 'string' ? ref : (ref?.id ?? null);
  if (customerCard !== subCard) {
    await stripe().customers.update(user.stripeCustomerId, {
      invoice_settings: { default_payment_method: subCard },
    });
  }
  await stripe().subscriptions.update(sub.id, { default_payment_method: '' });
}
