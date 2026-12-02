/**
 * The Plan & billing page's rules: what Stripe's cards, invoices and
 * subscriptions mean on that page, which banner it shows, and what the cancel
 * dialog accepts.
 *
 * No Stripe or database access, so node --test can import it: relative imports
 * with `.ts` extensions only, never the `@/` alias. lib/stripe.ts does the
 * fetching and calls these. Spec:
 * docs/superpowers/specs/2026-12-01-plan-billing-page-design.md
 */

import {
  planForSubscriptionStatus,
  type BillingAction,
  type BillingInterval,
  type SubscriptionFacts,
} from './billing.ts';
import { PLANS, type PlanId } from './plans.ts';
import { formatBytes } from './design.ts';

// ── What GET /api/billing/overview returns ──

export type PaymentMethodKind = 'card' | 'link' | 'bank' | 'other';

export interface PaymentMethodSummary {
  kind: PaymentMethodKind;
  /** "Visa •••• 4242", "Link · ana@example.com", "Bank •••• 6789", "Amazon Pay". */
  label: string;
  /** "08/2028" for a card, null for everything else. */
  expires: string | null;
}

export type InvoiceStatus = 'paid' | 'due' | 'void' | 'unpaid';

export interface InvoiceRow {
  id: string;
  /** ISO 8601: when Stripe created the invoice. */
  date: string;
  description: string;
  status: InvoiceStatus;
  /** The invoice total in the currency's minor unit. A credit is negative. */
  amountCents: number;
  currency: string;
  pdfUrl: string | null;
  /** The hosted invoice page, only while the invoice is due. */
  payUrl: string | null;
  /** Stiko's STK- transaction ID, when a payments row exists for this invoice. */
  transactionId: string | null;
}

export interface InvoicePage {
  invoices: InvoiceRow[];
  /** Pass as ?after= for the next page; null when there is no next page. */
  nextCursor: string | null;
}

export interface UpcomingInvoice {
  amountCents: number;
  currency: string;
  /** ISO 8601: the renewal date. */
  date: string;
}

/** A part of the overview that could not be loaded; the rest still renders. */
export type OverviewPart = 'subscription' | 'card' | 'upcoming' | 'invoices';

export interface BillingOverview {
  /** False when the account has no Stripe customer: nothing else is filled in. */
  customer: boolean;
  /** Only for a paying subscription (active, trialing, past_due). */
  subscription: SubscriptionFacts | null;
  card: PaymentMethodSummary | null;
  details: { name: string | null; email: string | null } | null;
  upcoming: UpcomingInvoice | null;
  invoices: InvoiceRow[];
  nextCursor: string | null;
  failed: OverviewPart[];
}

/** The overview for an account with no Stripe customer. A new object each call. */
export function emptyOverview(): BillingOverview {
  return {
    customer: false,
    subscription: null,
    card: null,
    details: null,
    upcoming: null,
    invoices: [],
    nextCursor: null,
    failed: [],
  };
}

// ── Payment methods ──

/** The fields of a Stripe PaymentMethod this reads. stripe-node's PaymentMethod is assignable to it. */
export interface PaymentMethodLike {
  type: string;
  card?: {
    brand?: string | null;
    last4?: string | null;
    exp_month?: number | null;
    exp_year?: number | null;
  } | null;
  link?: { email?: string | null } | null;
  us_bank_account?: { last4?: string | null } | null;
}

// A Map, not an object literal: a brand string must never find Object.prototype's keys.
const CARD_BRANDS: ReadonlyMap<string, string> = new Map([
  ['amex', 'American Express'],
  ['cartes_bancaires', 'Cartes Bancaires'],
  ['diners', 'Diners Club'],
  ['discover', 'Discover'],
  ['eftpos_au', 'eftpos'],
  ['jcb', 'JCB'],
  ['mastercard', 'Mastercard'],
  ['unionpay', 'UnionPay'],
  ['visa', 'Visa'],
]);

/** "amazon_pay" → "Amazon Pay". */
function titleCase(value: string): string {
  return value
    .split(/[_\s]+/)
    .filter(Boolean)
    .map((word) => word[0].toUpperCase() + word.slice(1))
    .join(' ');
}

function lastFour(last4: string | null | undefined): string {
  return last4 ? ` •••• ${last4}` : '';
}

export function paymentMethodSummary(pm: PaymentMethodLike | null | undefined): PaymentMethodSummary | null {
  if (!pm) return null;
  if (pm.type === 'card' && pm.card) {
    // Stripe writes 'unknown' for a card whose network it could not tell.
    const raw = pm.card.brand === 'unknown' ? '' : (pm.card.brand ?? '');
    const brand = CARD_BRANDS.get(raw) ?? (raw ? titleCase(raw) : 'Card');
    const month = pm.card.exp_month;
    const year = pm.card.exp_year;
    return {
      kind: 'card',
      label: `${brand}${lastFour(pm.card.last4)}`,
      expires: month && year ? `${String(month).padStart(2, '0')}/${year}` : null,
    };
  }
  if (pm.type === 'link') {
    const email = pm.link?.email;
    return { kind: 'link', label: email ? `Link · ${email}` : 'Link', expires: null };
  }
  if (pm.type === 'us_bank_account') {
    return { kind: 'bank', label: `Bank${lastFour(pm.us_bank_account?.last4)}`, expires: null };
  }
  return { kind: 'other', label: titleCase(pm.type), expires: null };
}

// ── Invoices ──

type Ref = string | { id: string } | null | undefined;

function refId(ref: Ref): string | null {
  if (!ref) return null;
  return typeof ref === 'string' ? ref : ref.id;
}

/** The fields of a Stripe invoice line this reads. */
export interface InvoiceLineLike {
  amount: number;
  pricing?: { price_details?: { price?: Ref } | null } | null;
  parent?: { subscription_item_details?: { proration?: boolean | null } | null } | null;
}

/** The fields of a Stripe Invoice this reads. stripe-node's Invoice is assignable to it. */
export interface InvoiceListItemLike {
  id?: string;
  status: string | null;
  created: number;
  total: number;
  currency: string;
  billing_reason: string | null;
  invoice_pdf?: string | null;
  hosted_invoice_url?: string | null;
  lines?: { data: InvoiceLineLike[] } | null;
}

/** The two Standard prices' IDs, mapped to their interval. */
export type IntervalByPrice = ReadonlyMap<string, BillingInterval>;

/** "Standard · Yearly", "Standard · Monthly", or "Standard". */
export function standardLabel(interval: BillingInterval | null | undefined): string {
  if (interval === 'year') return 'Standard · Yearly';
  if (interval === 'month') return 'Standard · Monthly';
  return 'Standard';
}

/**
 * What an invoice was for. A plan change is named by the price now being paid
 * for (its largest line); anything else reads as the plan and interval.
 */
export function invoiceDescription(invoice: InvoiceListItemLike, intervals: IntervalByPrice): string {
  const lines = invoice.lines?.data ?? [];
  const main = lines.reduce<InvoiceLineLike | null>(
    (best, line) => (!best || line.amount > best.amount ? line : best),
    null
  );
  const price = refId(main?.pricing?.price_details?.price);
  const interval = price ? (intervals.get(price) ?? null) : null;
  const isChange =
    invoice.billing_reason === 'subscription_update' ||
    lines.some((line) => line.parent?.subscription_item_details?.proration === true);
  if (!isChange) return standardLabel(interval);
  if (interval === 'year') return 'Switch to yearly (prorated)';
  if (interval === 'month') return 'Switch to monthly (prorated)';
  return 'Plan change (prorated)';
}

const STATUSES: ReadonlyMap<string, InvoiceStatus> = new Map([
  ['paid', 'paid'],
  ['open', 'due'],
  ['void', 'void'],
  ['uncollectible', 'unpaid'],
]);

/** One history row, or null for an invoice that is not shown (a draft, or one with no ID). */
export function invoiceRow(
  invoice: InvoiceListItemLike,
  intervals: IntervalByPrice,
  transactionIds: ReadonlyMap<string, string>
): InvoiceRow | null {
  const status = invoice.status ? STATUSES.get(invoice.status) : undefined;
  if (!invoice.id || !status) return null;
  return {
    id: invoice.id,
    date: new Date(invoice.created * 1000).toISOString(),
    description: invoiceDescription(invoice, intervals),
    status,
    amountCents: invoice.total,
    currency: invoice.currency,
    pdfUrl: invoice.invoice_pdf ?? null,
    payUrl: status === 'due' ? (invoice.hosted_invoice_url ?? null) : null,
    transactionId: transactionIds.get(invoice.id) ?? null,
  };
}

export function invoiceRows(
  invoices: InvoiceListItemLike[],
  intervals: IntervalByPrice,
  transactionIds: ReadonlyMap<string, string>
): InvoiceRow[] {
  return invoices.flatMap((invoice) => {
    const row = invoiceRow(invoice, intervals, transactionIds);
    return row ? [row] : [];
  });
}

/** The cursor for the next page: the last invoice Stripe returned, drafts included. */
export function nextCursor(page: { has_more: boolean; data: Array<{ id?: string }> }): string | null {
  if (!page.has_more) return null;
  return page.data[page.data.length - 1]?.id ?? null;
}

/** A Stripe invoice ID: the only thing GET /api/billing/invoices accepts as ?after=. */
export function isInvoiceId(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 255 && /^in_[A-Za-z0-9]+$/.test(value);
}

/** The upcoming charge: the preview's total on the renewal date. Null with no date to put it on. */
export function upcomingFromPreview(
  preview: { total: number; currency: string },
  renewsAt: string | null
): UpcomingInvoice | null {
  if (!renewsAt) return null;
  return { amountCents: preview.total, currency: preview.currency, date: renewsAt };
}

// ── The banner, dates and notices ──

export type BillingBanner = 'past_due' | 'cancelling' | 'switch_yearly' | 'upgrade' | 'granted';

export interface BannerInput {
  /** From /api/billing/status; undefined while it loads. */
  action: BillingAction | undefined;
  plan: PlanId | undefined;
  limitsEnforced: boolean | undefined;
  /** From /api/billing/overview; null or undefined when there is none, or it has not loaded. */
  subscription: SubscriptionFacts | null | undefined;
}

/** The one banner the Plan card shows, or null. A failed payment outranks everything. */
export function bannerFor({ action, plan, limitsEnforced, subscription: sub }: BannerInput): BillingBanner | null {
  if (action === 'manage') {
    if (!sub) return null;
    if (sub.status === 'past_due') return 'past_due';
    if (sub.cancelAtPeriodEnd) return 'cancelling';
    if (sub.interval === 'month') return 'switch_yearly';
    return null;
  }
  if (action === 'upgrade') return 'upgrade';
  // With billing on (the limits follow the same switch), 'none' can only mean
  // Standard granted by hand: see billingActionFor in lib/billing.ts.
  if (action === 'none' && limitsEnforced === true && plan === 'standard') return 'granted';
  return null;
}

/** When the paid period ends: the scheduled cancel date if there is one, else the renewal date. */
export function periodEnd(sub: SubscriptionFacts | null | undefined): string | null {
  if (!sub) return null;
  return sub.cancelAt ?? sub.renewsAt;
}

/** Display only, like PRICE_DISPLAY in lib/billing.ts: 12 × $20 − $216. */
export const YEARLY_SAVING = '$24';

/** "Nov 26, 2027", the way Stripe's own pages write it. "—" for a date that does not parse. */
export function formatBillingDate(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '—';
  return date.toLocaleDateString('en-US', { day: 'numeric', month: 'short', year: 'numeric' });
}

/** The line shown after a Stripe screen sends the customer back with ?updated=. */
export function updatedNotice(value: string | null): string | null {
  if (value === 'card') return 'Card updated.';
  if (value === 'details') return 'Billing details updated.';
  return null;
}

// ── Cancel and resume ──

/** The reasons the cancel dialog offers, as Stripe cancellation_details.feedback values. */
export const CANCEL_REASONS = [
  { value: 'too_expensive', label: 'Too expensive' },
  { value: 'missing_features', label: 'Missing a feature I need' },
  { value: 'switched_service', label: 'Switched to another tool' },
  { value: 'unused', label: 'My project ended / not using it' },
  { value: 'other', label: 'Something else' },
] as const;

export type CancelFeedback = (typeof CANCEL_REASONS)[number]['value'];

export const CANCEL_COMMENT_MAX = 500;

export interface CancelRequest {
  feedback?: CancelFeedback;
  comment?: string;
}

export type ParsedCancel = { ok: true; value: CancelRequest } | { ok: false; error: string };

/** POST /api/billing/cancel's body. Both fields are optional, and an empty one is dropped. */
export function parseCancelBody(body: unknown): ParsedCancel {
  const fields: Record<string, unknown> = body && typeof body === 'object' ? (body as Record<string, unknown>) : {};
  const value: CancelRequest = {};

  const feedback = fields.feedback;
  if (feedback !== undefined && feedback !== null && feedback !== '') {
    const known = CANCEL_REASONS.find((reason) => reason.value === feedback);
    if (!known) return { ok: false, error: 'Unknown reason.' };
    value.feedback = known.value;
  }

  const comment = fields.comment;
  if (comment !== undefined && comment !== null) {
    if (typeof comment !== 'string') return { ok: false, error: 'The comment must be text.' };
    const trimmed = comment.trim();
    if (trimmed.length > CANCEL_COMMENT_MAX) {
      return { ok: false, error: `Keep the comment to ${CANCEL_COMMENT_MAX} characters.` };
    }
    if (trimmed) value.comment = trimmed;
  }

  return { ok: true, value };
}

/** The subscription update that schedules the end, with the reason when one was given. */
export function cancelParams(request: CancelRequest): {
  cancel_at_period_end: true;
  cancellation_details?: CancelRequest;
} {
  const details: CancelRequest = {};
  if (request.feedback) details.feedback = request.feedback;
  if (request.comment) details.comment = request.comment;
  return Object.keys(details).length > 0
    ? { cancel_at_period_end: true, cancellation_details: details }
    : { cancel_at_period_end: true };
}

/** The fields of a live Stripe Subscription that cancel and resume check. */
export interface LiveSubscriptionLike {
  status: string;
  customer: string | { id: string };
  cancel_at: number | null;
  cancel_at_period_end: boolean;
}

/** The live subscription is this customer's and still paid for, so it may be cancelled or resumed. */
export function isOwnPayingSubscription(sub: LiveSubscriptionLike, customerId: string): boolean {
  const owner = typeof sub.customer === 'string' ? sub.customer : sub.customer.id;
  return owner === customerId && planForSubscriptionStatus(sub.status) === 'standard';
}

/** Either flag means the subscription is set to end. */
export function isCancelling(sub: Pick<LiveSubscriptionLike, 'cancel_at' | 'cancel_at_period_end'>): boolean {
  return sub.cancel_at_period_end || sub.cancel_at != null;
}

/**
 * The update that undoes a scheduled end, or null when none is scheduled. Only
 * the flag that is set is cleared: Stripe fills in cancel_at itself when
 * cancel_at_period_end is set, and clears it again with that flag.
 */
export function resumeParams(
  sub: Pick<LiveSubscriptionLike, 'cancel_at' | 'cancel_at_period_end'>
): { cancel_at_period_end: false } | { cancel_at: '' } | null {
  if (sub.cancel_at_period_end) return { cancel_at_period_end: false };
  if (sub.cancel_at != null) return { cancel_at: '' };
  return null;
}

// ── Stripe screens ──

export type PortalFlow = 'card' | 'details';

/** POST /api/billing/portal's body: null opens the portal home, and 'invalid' is a 400. */
export function parsePortalFlow(body: unknown): PortalFlow | null | 'invalid' {
  const flow = body && typeof body === 'object' ? (body as Record<string, unknown>).flow : undefined;
  if (flow === undefined || flow === null) return null;
  return flow === 'card' || flow === 'details' ? flow : 'invalid';
}

// ── The cancel dialog's warning ──

/**
 * What changes on Free for an account over its limits, or null when it is
 * within them. The plan gates only refuse additions (lib/planGate.ts), so
 * nothing here says anything is removed.
 */
export function freeLimitWarning(usage: { projects: number; bytes: number }): string | null {
  const free = PLANS.free;
  const maxProjects = free.maxProjects;
  const overProjects = maxProjects !== null && usage.projects > maxProjects;
  const overBytes = usage.bytes > free.storageBytes;
  const used = formatBytes(usage.bytes);
  const cap = formatBytes(free.storageBytes);
  if (overProjects && overBytes) {
    return `You have ${usage.projects} projects and are using ${used}. On Free you can't create projects until you have fewer than ${maxProjects}, or upload until you're under ${cap}.`;
  }
  if (overProjects) {
    return `You have ${usage.projects} projects. On Free you can't create projects until you have fewer than ${maxProjects}.`;
  }
  if (overBytes) return `You're using ${used}. On Free you can't upload until you're under ${cap}.`;
  return null;
}
