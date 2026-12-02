# Plan & billing page Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Turn Settings → Plan & billing into a full billing page: plan tiles, one state banner, the card on file, billing details, invoice history with PDFs, and in-app Cancel / Resume.

**Architecture:** Pure rules live in a new `lib/billingOverview.ts`, which is unit tested. Stripe I/O is added to `lib/stripe.ts`. Four new routes (`overview`, `invoices`, `cancel`, `resume`) and two changed ones (`portal`, `switch-to-yearly`) sit on top. The page is split into four focused components under `components/billing/settings/`. Card entry, details editing and plan switching open the matching Stripe portal screen (`flow_data`). Cancel and Resume call Stripe directly. No migration.

**Tech Stack:** Next.js App Router (client components), TypeScript, Tailwind, stripe-node 23.0.1, `node --test` with native type stripping, PGlite plus the Stripe sandbox for route checks, and chrome-devtools MCP for the browser check.

**Spec:** `docs/superpowers/specs/2026-12-01-plan-billing-page-design.md`

## Global Constraints

- Branch `feature/plan-billing-page`. Never commit to or push `main`; the user merges and pushes.
- Commit with explicit paths. **Never `git add -A` or `git add .`.** Three untracked handoff dirs plus `logo/` must stay untracked.
- End every commit message with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.
- No migration, no new env vars, no Stripe dashboard change.
- A unit-tested `lib/` module uses **relative imports with `.ts` extensions, never `@/`**. Anything from `lib/queries.ts` is `import type` only.
- **Action rule:** Update card, Edit, Cancel and Resume render only when `/api/billing/status` returns `action: 'manage'`. Upgrade renders only on `action: 'upgrade'`. With billing off, the page is read-only.
- Cancel is **at period end** (`cancel_at_period_end: true`), never immediate.
- Dates on this page are en-US short, for example `Nov 26, 2027` (`formatBillingDate`).
- `.env.local`'s `DATABASE_URL` is **production**. Route checks use PGlite through the harness's `@/lib/db` stub and must never read `DATABASE_URL`. The harness refuses to run unless `STRIPE_SECRET_KEY` starts with `sk_test_`. **Never print the key.**
- Customers must never see "Ergonic". Nothing here names the Stripe account.
- Tests: `npm test`. Types: `npx tsc --noEmit`. Lint: `npm run lint`. Build: `npm run build`.

## File Structure

| File | Status | Responsibility |
|---|---|---|
| `lib/billingOverview.ts` | create | Pure rules: overview/invoice/card shapes and mappers, banner choice, cancel/resume/portal body rules, Free-limit warning, date and notice text |
| `scripts/tests/billingOverview.test.mjs` | create | Unit tests for the mappers (Task 1) |
| `scripts/tests/billingOverviewRules.test.mjs` | create | Unit tests for the rules (Task 2) |
| `lib/stripe.ts` | modify | `loadBillingOverview`, `loadInvoicePage`, `scheduleCancellation`, `undoCancellation` |
| `app/api/billing/overview/route.ts` | create | GET everything the page shows |
| `app/api/billing/invoices/route.ts` | create | GET the next page of invoices |
| `app/api/billing/cancel/route.ts` | create | POST: cancel at period end |
| `app/api/billing/resume/route.ts` | create | POST: undo a scheduled cancellation |
| `app/api/billing/portal/route.ts` | modify | `{ flow: 'card' \| 'details' }`; returns to `/settings/billing` |
| `app/api/billing/switch-to-yearly/route.ts` | modify | `{ from: 'settings' }` backs out to `/settings/billing` |
| `components/billing/checkout.ts` | modify | `openPortal(flow?)`, `startSwitchToYearly(from?)` |
| `components/billing/settings/api.ts` | create | Client fetches: overview, invoice page, cancel, resume; the `Go` type |
| `components/billing/settings/PlanSummary.tsx` | create | Tiles + banner |
| `components/billing/settings/PaymentMethodCard.tsx` | create | Card on file + billing details |
| `components/billing/settings/BillingHistory.tsx` | create | Invoice table + Show more |
| `components/billing/settings/CancelSubscription.tsx` | create | DangerCard row + confirm Modal |
| `components/ui/Button.tsx` | modify | Optional `autoFocus` prop |
| `app/settings/billing/page.tsx` | rewrite | Composition: fetches, busy/error/notice state |
| `components/shell/BillingActions.tsx` | modify | Drop the portal buttons (the menu's own Plan & billing link replaces them) |
| `app/pricing/page.tsx` | modify | "Manage billing" links to `/settings/billing` |

The harness (Task 3) lives in the session scratchpad and is **never committed**:
`/private/tmp/claude-501/-Users-user-Desktop-STIKO-main/9a08dd59-bde1-4b3b-b8a6-c6cb17538d80/scratchpad/billing-harness` (called `$H` below).

---

### Task 1: Overview shapes, card and invoice mappers

**Files:**
- Create: `lib/billingOverview.ts`
- Test: `scripts/tests/billingOverview.test.mjs`

**Interfaces:**
- Consumes: `BillingInterval`, `SubscriptionFacts` (types) from `lib/billing.ts`.
- Produces (exact exports): types `PaymentMethodKind`, `PaymentMethodSummary`, `InvoiceStatus`, `InvoiceRow`, `InvoicePage`, `UpcomingInvoice`, `OverviewPart`, `BillingOverview`, `PaymentMethodLike`, `InvoiceLineLike`, `InvoiceListItemLike`, `IntervalByPrice`; functions `emptyOverview(): BillingOverview`, `paymentMethodSummary(pm): PaymentMethodSummary | null`, `standardLabel(interval): string`, `invoiceDescription(invoice, intervals): string`, `invoiceRow(invoice, intervals, transactionIds): InvoiceRow | null`, `invoiceRows(invoices, intervals, transactionIds): InvoiceRow[]`, `nextCursor(page): string | null`, `isInvoiceId(value): value is string`, `upcomingFromPreview(preview, renewsAt): UpcomingInvoice | null`.

- [ ] **Step 1: Write the failing test**

Create `scripts/tests/billingOverview.test.mjs`:

```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  emptyOverview,
  paymentMethodSummary,
  standardLabel,
  invoiceDescription,
  invoiceRow,
  invoiceRows,
  nextCursor,
  isInvoiceId,
  upcomingFromPreview,
} from '../../lib/billingOverview.ts';

const MONTH = 'price_month';
const YEAR = 'price_year';
const INTERVALS = new Map([[MONTH, 'month'], [YEAR, 'year']]);
const NO_TXNS = new Map();
const NOV_26_2026 = Date.UTC(2026, 10, 26, 12) / 1000;

function line(amount, price, proration = false) {
  return { amount, pricing: { price_details: { price } }, parent: { subscription_item_details: { proration } } };
}

function invoice(overrides = {}) {
  return {
    id: 'in_1Abc',
    status: 'paid',
    created: NOV_26_2026,
    total: 2000,
    currency: 'usd',
    billing_reason: 'subscription_create',
    invoice_pdf: 'https://pay.stripe.com/invoice/acct/x/pdf',
    hosted_invoice_url: 'https://invoice.stripe.com/i/acct/x',
    lines: { data: [line(2000, MONTH)] },
    ...overrides,
  };
}

test('an account with no customer gets a fresh empty overview each time', () => {
  const first = emptyOverview();
  first.invoices.push({});
  first.failed.push('card');
  assert.deepEqual(emptyOverview(), {
    customer: false,
    subscription: null,
    card: null,
    details: null,
    upcoming: null,
    invoices: [],
    nextCursor: null,
    failed: [],
  });
});

test('a card reads as brand, last four and a two-digit month', () => {
  assert.deepEqual(
    paymentMethodSummary({ type: 'card', card: { brand: 'visa', last4: '4242', exp_month: 8, exp_year: 2028 } }),
    { kind: 'card', label: 'Visa •••• 4242', expires: '08/2028' }
  );
  assert.deepEqual(
    paymentMethodSummary({ type: 'card', card: { brand: 'amex', last4: '0005', exp_month: 12, exp_year: 2030 } }),
    { kind: 'card', label: 'American Express •••• 0005', expires: '12/2030' }
  );
});

test('an unknown brand is title-cased and a missing one reads Card', () => {
  assert.equal(
    paymentMethodSummary({ type: 'card', card: { brand: 'new_brand', last4: '1111', exp_month: 1, exp_year: 2029 } }).label,
    'New Brand •••• 1111'
  );
  assert.deepEqual(
    paymentMethodSummary({ type: 'card', card: { brand: null, last4: null, exp_month: null, exp_year: null } }),
    { kind: 'card', label: 'Card', expires: null }
  );
});

test('a brand that names an Object.prototype key is still just a name', () => {
  assert.equal(paymentMethodSummary({ type: 'card', card: { brand: 'constructor', last4: '0001' } }).label, 'Constructor •••• 0001');
});

test('Link, bank accounts and other methods', () => {
  assert.deepEqual(paymentMethodSummary({ type: 'link', link: { email: 'ana@example.com' } }), {
    kind: 'link',
    label: 'Link · ana@example.com',
    expires: null,
  });
  assert.deepEqual(paymentMethodSummary({ type: 'link', link: null }), { kind: 'link', label: 'Link', expires: null });
  assert.deepEqual(paymentMethodSummary({ type: 'us_bank_account', us_bank_account: { last4: '6789' } }), {
    kind: 'bank',
    label: 'Bank •••• 6789',
    expires: null,
  });
  assert.deepEqual(paymentMethodSummary({ type: 'amazon_pay' }), { kind: 'other', label: 'Amazon Pay', expires: null });
});

test('no payment method is null', () => {
  assert.equal(paymentMethodSummary(null), null);
  assert.equal(paymentMethodSummary(undefined), null);
});

test('the plan label follows the interval', () => {
  assert.equal(standardLabel('year'), 'Standard · Yearly');
  assert.equal(standardLabel('month'), 'Standard · Monthly');
  assert.equal(standardLabel(null), 'Standard');
});

test('a first charge or renewal reads as the plan and interval', () => {
  assert.equal(invoiceDescription(invoice(), INTERVALS), 'Standard · Monthly');
  assert.equal(
    invoiceDescription(invoice({ billing_reason: 'subscription_cycle', lines: { data: [line(21600, YEAR)] } }), INTERVALS),
    'Standard · Yearly'
  );
});

test('an expanded price object is read by its id', () => {
  assert.equal(invoiceDescription(invoice({ lines: { data: [line(21600, { id: YEAR })] } }), INTERVALS), 'Standard · Yearly');
});

test('a plan change names the price now being paid for', () => {
  const toYearly = invoice({
    billing_reason: 'subscription_update',
    total: 20100,
    lines: { data: [line(-1500, MONTH, true), line(21600, YEAR)] },
  });
  assert.equal(invoiceDescription(toYearly, INTERVALS), 'Switch to yearly (prorated)');
  const toMonthly = invoice({
    billing_reason: 'subscription_update',
    lines: { data: [line(-19800, YEAR, true), line(2000, MONTH)] },
  });
  assert.equal(invoiceDescription(toMonthly, INTERVALS), 'Switch to monthly (prorated)');
  const unknown = invoice({ billing_reason: 'subscription_update', lines: { data: [line(500, 'price_other')] } });
  assert.equal(invoiceDescription(unknown, INTERVALS), 'Plan change (prorated)');
});

test('a proration line marks a change even on a renewal invoice', () => {
  const cycle = invoice({
    billing_reason: 'subscription_cycle',
    lines: { data: [line(21600, YEAR), line(-300, MONTH, true)] },
  });
  assert.equal(invoiceDescription(cycle, INTERVALS), 'Switch to yearly (prorated)');
});

test('an unknown price, or no lines at all, reads Standard', () => {
  assert.equal(invoiceDescription(invoice({ lines: { data: [line(2000, 'price_other')] } }), INTERVALS), 'Standard');
  assert.equal(invoiceDescription(invoice({ lines: null }), INTERVALS), 'Standard');
  assert.equal(invoiceDescription(invoice(), new Map()), 'Standard');
});

test('a paid invoice becomes a full row, with its transaction ID', () => {
  assert.deepEqual(invoiceRow(invoice(), INTERVALS, new Map([['in_1Abc', 'STK-ABCD-EFGH-JKMN']])), {
    id: 'in_1Abc',
    date: '2026-11-26T12:00:00.000Z',
    description: 'Standard · Monthly',
    status: 'paid',
    amountCents: 2000,
    currency: 'usd',
    pdfUrl: 'https://pay.stripe.com/invoice/acct/x/pdf',
    payUrl: null,
    transactionId: 'STK-ABCD-EFGH-JKMN',
  });
});

test('statuses map to what the table says, and only a due invoice offers Pay', () => {
  const due = invoiceRow(invoice({ status: 'open' }), INTERVALS, NO_TXNS);
  assert.equal(due.status, 'due');
  assert.equal(due.payUrl, 'https://invoice.stripe.com/i/acct/x');
  assert.equal(invoiceRow(invoice({ status: 'void' }), INTERVALS, NO_TXNS).status, 'void');
  assert.equal(invoiceRow(invoice({ status: 'uncollectible' }), INTERVALS, NO_TXNS).status, 'unpaid');
  assert.equal(invoiceRow(invoice(), INTERVALS, NO_TXNS).transactionId, null);
});

test('drafts and invoices without an id are not rows', () => {
  assert.equal(invoiceRow(invoice({ status: 'draft' }), INTERVALS, NO_TXNS), null);
  assert.equal(invoiceRow(invoice({ status: null }), INTERVALS, NO_TXNS), null);
  assert.equal(invoiceRow(invoice({ id: undefined }), INTERVALS, NO_TXNS), null);
  const rows = invoiceRows(
    [invoice({ id: 'in_3' }), invoice({ id: 'in_2', status: 'draft' }), invoice({ id: 'in_1' })],
    INTERVALS,
    NO_TXNS
  );
  assert.deepEqual(rows.map((row) => row.id), ['in_3', 'in_1']);
});

test('the next cursor is the last invoice Stripe returned, drafts included', () => {
  assert.equal(nextCursor({ has_more: false, data: [{ id: 'in_1' }] }), null);
  assert.equal(nextCursor({ has_more: true, data: [{ id: 'in_2' }, { id: 'in_1' }] }), 'in_1');
  assert.equal(nextCursor({ has_more: true, data: [] }), null);
});

test('only an invoice id is a cursor', () => {
  assert.equal(isInvoiceId('in_1NabcDEF'), true);
  for (const bad of ['in_', 'sub_1Nabc', 'in_1;drop', 'in_1 2', '', null, undefined, 42, `in_${'a'.repeat(260)}`]) {
    assert.equal(isInvoiceId(bad), false, String(bad));
  }
});

test('the upcoming charge sits on the renewal date', () => {
  assert.deepEqual(upcomingFromPreview({ total: 21600, currency: 'usd' }, '2027-11-26T12:00:00.000Z'), {
    amountCents: 21600,
    currency: 'usd',
    date: '2027-11-26T12:00:00.000Z',
  });
  assert.equal(upcomingFromPreview({ total: 21600, currency: 'usd' }, null), null);
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `node --test scripts/tests/billingOverview.test.mjs`
Expected: FAIL with `ERR_MODULE_NOT_FOUND` for `lib/billingOverview.ts`.

- [ ] **Step 3: Write the implementation**

Create `lib/billingOverview.ts`:

```ts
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

import type { BillingInterval, SubscriptionFacts } from './billing.ts';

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
    const raw = pm.card.brand ?? '';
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
```

- [ ] **Step 4: Run the test to verify it passes**

Run: `node --test scripts/tests/billingOverview.test.mjs`
Expected: PASS, 18 tests, 0 failures.

- [ ] **Step 5: Commit**

```bash
git add lib/billingOverview.ts scripts/tests/billingOverview.test.mjs
git commit -m "$(cat <<'EOF'
feat(billing): map Stripe cards and invoices for the Plan & billing page

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
EOF
)"
```

---

### Task 2: Banner, cancel/resume, portal and Free-limit rules

**Files:**
- Modify: `lib/billingOverview.ts` (replace the import line; append a section)
- Test: `scripts/tests/billingOverviewRules.test.mjs`

**Interfaces:**
- Consumes: `planForSubscriptionStatus`, `BillingAction` from `lib/billing.ts`; `PLANS`, `PlanId` from `lib/plans.ts`; `formatBytes` from `lib/design.ts`.
- Produces: type `BillingBanner = 'past_due' | 'cancelling' | 'switch_yearly' | 'upgrade' | 'granted'`, `BannerInput`; `bannerFor(input): BillingBanner | null`; `periodEnd(sub): string | null`; `YEARLY_SAVING = '$24'`; `formatBillingDate(iso): string`; `updatedNotice(value): string | null`; `CANCEL_REASONS`, type `CancelFeedback`, `CANCEL_COMMENT_MAX = 500`, `CancelRequest { feedback?; comment? }`, `ParsedCancel`; `parseCancelBody(body): ParsedCancel`; `cancelParams(req)`; `LiveSubscriptionLike`; `isOwnPayingSubscription(sub, customerId): boolean`; `isCancelling(sub): boolean`; `resumeParams(sub): { cancel_at_period_end: false } | { cancel_at: '' } | null`; type `PortalFlow = 'card' | 'details'`; `parsePortalFlow(body): PortalFlow | null | 'invalid'`; `freeLimitWarning({ projects, bytes }): string | null`.

- [ ] **Step 1: Write the failing test**

Create `scripts/tests/billingOverviewRules.test.mjs`:

```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  bannerFor,
  periodEnd,
  formatBillingDate,
  updatedNotice,
  YEARLY_SAVING,
  CANCEL_REASONS,
  CANCEL_COMMENT_MAX,
  parseCancelBody,
  cancelParams,
  isOwnPayingSubscription,
  isCancelling,
  resumeParams,
  parsePortalFlow,
  freeLimitWarning,
} from '../../lib/billingOverview.ts';
import { PRICE_DISPLAY } from '../../lib/billing.ts';

const GiB = 1024 ** 3;

function sub(overrides = {}) {
  return {
    status: 'active',
    interval: 'year',
    renewsAt: '2027-11-26T12:00:00.000Z',
    cancelAtPeriodEnd: false,
    cancelAt: null,
    ...overrides,
  };
}

function manage(subscription) {
  return { action: 'manage', plan: 'standard', limitsEnforced: true, subscription };
}

test('a failed payment outranks every other banner', () => {
  assert.equal(bannerFor(manage(sub({ status: 'past_due' }))), 'past_due');
  assert.equal(bannerFor(manage(sub({ status: 'past_due', cancelAtPeriodEnd: true, interval: 'month' }))), 'past_due');
});

test('a paying subscription shows cancelling, switch-to-yearly, or nothing', () => {
  assert.equal(bannerFor(manage(sub({ cancelAtPeriodEnd: true, interval: 'month' }))), 'cancelling');
  assert.equal(bannerFor(manage(sub({ interval: 'month' }))), 'switch_yearly');
  assert.equal(bannerFor(manage(sub())), null);
  assert.equal(bannerFor(manage(null)), null);
  assert.equal(bannerFor(manage(undefined)), null);
});

test('Free with billing on is offered the upgrade', () => {
  assert.equal(bannerFor({ action: 'upgrade', plan: 'free', limitsEnforced: true, subscription: null }), 'upgrade');
});

test('Standard granted by hand says so, but only while billing is on', () => {
  assert.equal(bannerFor({ action: 'none', plan: 'standard', limitsEnforced: true, subscription: null }), 'granted');
  assert.equal(bannerFor({ action: 'none', plan: 'standard', limitsEnforced: false, subscription: null }), null);
  assert.equal(bannerFor({ action: 'none', plan: 'standard', limitsEnforced: undefined, subscription: null }), null);
  assert.equal(bannerFor({ action: 'none', plan: 'free', limitsEnforced: true, subscription: null }), null);
});

test('nothing shows while the status is still loading', () => {
  assert.equal(
    bannerFor({ action: undefined, plan: undefined, limitsEnforced: undefined, subscription: sub({ interval: 'month' }) }),
    null
  );
});

test('the period ends on the scheduled cancel date, else the renewal date', () => {
  assert.equal(periodEnd(sub()), '2027-11-26T12:00:00.000Z');
  assert.equal(
    periodEnd(sub({ cancelAtPeriodEnd: true, cancelAt: '2027-11-20T12:00:00.000Z' })),
    '2027-11-20T12:00:00.000Z'
  );
  assert.equal(periodEnd(null), null);
});

test('the yearly saving matches the prices on display', () => {
  const monthly = Number(PRICE_DISPLAY.month.perMonth.slice(1));
  const yearly = Number(PRICE_DISPLAY.year.note.match(/\$(\d+)/)[1]);
  assert.equal(YEARLY_SAVING, `$${monthly * 12 - yearly}`);
});

test('dates read the way Stripe writes them', () => {
  assert.equal(formatBillingDate('2027-11-26T12:00:00.000Z'), 'Nov 26, 2027');
  assert.equal(formatBillingDate('not a date'), '—');
});

test('coming back from a Stripe screen says what changed', () => {
  assert.equal(updatedNotice('card'), 'Card updated.');
  assert.equal(updatedNotice('details'), 'Billing details updated.');
  assert.equal(updatedNotice('other'), null);
  assert.equal(updatedNotice(null), null);
});

test('the dialog offers exactly these Stripe feedback values', () => {
  assert.deepEqual(
    CANCEL_REASONS.map((reason) => reason.value),
    ['too_expensive', 'missing_features', 'switched_service', 'unused', 'other']
  );
});

test('a cancel body may be empty', () => {
  for (const body of [undefined, null, {}, 'text', [], { feedback: '', comment: '   ' }]) {
    assert.deepEqual(parseCancelBody(body), { ok: true, value: {} }, JSON.stringify(body));
  }
});

test('a reason and a trimmed comment are kept', () => {
  assert.deepEqual(parseCancelBody({ feedback: 'too_expensive', comment: '  Too pricey for one project.  ' }), {
    ok: true,
    value: { feedback: 'too_expensive', comment: 'Too pricey for one project.' },
  });
});

test('a reason the dialog does not offer is refused', () => {
  assert.equal(parseCancelBody({ feedback: 'customer_service' }).ok, false);
  assert.equal(parseCancelBody({ feedback: 'toString' }).ok, false);
});

test('the comment must be text and at most 500 characters', () => {
  assert.equal(CANCEL_COMMENT_MAX, 500);
  assert.equal(parseCancelBody({ comment: 'x'.repeat(500) }).ok, true);
  assert.equal(parseCancelBody({ comment: 'x'.repeat(501) }).ok, false);
  assert.equal(parseCancelBody({ comment: 5 }).ok, false);
});

test('the Stripe update carries the reason only when one was given', () => {
  assert.deepEqual(cancelParams({}), { cancel_at_period_end: true });
  assert.deepEqual(cancelParams({ feedback: 'unused' }), {
    cancel_at_period_end: true,
    cancellation_details: { feedback: 'unused' },
  });
  assert.deepEqual(cancelParams({ feedback: 'other', comment: 'Moving on' }), {
    cancel_at_period_end: true,
    cancellation_details: { feedback: 'other', comment: 'Moving on' },
  });
});

function live(overrides = {}) {
  return { status: 'active', customer: 'cus_A', cancel_at: null, cancel_at_period_end: false, ...overrides };
}

test("only the customer's own paying subscription can be changed", () => {
  assert.equal(isOwnPayingSubscription(live(), 'cus_A'), true);
  assert.equal(isOwnPayingSubscription(live({ customer: { id: 'cus_A' } }), 'cus_A'), true);
  assert.equal(isOwnPayingSubscription(live({ status: 'past_due' }), 'cus_A'), true);
  assert.equal(isOwnPayingSubscription(live(), 'cus_B'), false);
  assert.equal(isOwnPayingSubscription(live({ status: 'canceled' }), 'cus_A'), false);
});

test('either flag means the subscription is set to end', () => {
  assert.equal(isCancelling(live()), false);
  assert.equal(isCancelling(live({ cancel_at_period_end: true })), true);
  assert.equal(isCancelling(live({ cancel_at: 1795694400 })), true);
});

test('resume clears only the flag that is set', () => {
  assert.deepEqual(resumeParams(live({ cancel_at_period_end: true, cancel_at: 1795694400 })), {
    cancel_at_period_end: false,
  });
  assert.deepEqual(resumeParams(live({ cancel_at: 1795694400 })), { cancel_at: '' });
  assert.equal(resumeParams(live()), null);
});

test('the portal opens on a named screen, the home, or refuses', () => {
  assert.equal(parsePortalFlow(undefined), null);
  assert.equal(parsePortalFlow(null), null);
  assert.equal(parsePortalFlow({}), null);
  assert.equal(parsePortalFlow({ flow: 'card' }), 'card');
  assert.equal(parsePortalFlow({ flow: 'details' }), 'details');
  assert.equal(parsePortalFlow({ flow: 'cancel' }), 'invalid');
});

test('the Free warning names only the limits that are exceeded', () => {
  assert.equal(freeLimitWarning({ projects: 2, bytes: 1 * GiB }), null);
  assert.equal(freeLimitWarning({ projects: 2, bytes: 2 * GiB }), null);
  assert.equal(
    freeLimitWarning({ projects: 7, bytes: 1 * GiB }),
    "You have 7 projects. On Free you can't create projects until you have fewer than 2."
  );
  assert.equal(
    freeLimitWarning({ projects: 1, bytes: 14.2 * GiB }),
    "You're using 14.2 GB. On Free you can't upload until you're under 2 GB."
  );
  assert.equal(
    freeLimitWarning({ projects: 7, bytes: 14.2 * GiB }),
    "You have 7 projects and are using 14.2 GB. On Free you can't create projects until you have fewer than 2, or upload until you're under 2 GB."
  );
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `node --test scripts/tests/billingOverviewRules.test.mjs`
Expected: FAIL with a `SyntaxError` saying `lib/billingOverview.ts` does not provide an export named `bannerFor`.

- [ ] **Step 3: Write the implementation**

In `lib/billingOverview.ts`, replace

```ts
import type { BillingInterval, SubscriptionFacts } from './billing.ts';
```

with

```ts
import {
  planForSubscriptionStatus,
  type BillingAction,
  type BillingInterval,
  type SubscriptionFacts,
} from './billing.ts';
import { PLANS, type PlanId } from './plans.ts';
import { formatBytes } from './design.ts';
```

Then append to the end of `lib/billingOverview.ts`:

```ts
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
```

- [ ] **Step 4: Run both test files to verify they pass**

Run: `node --test scripts/tests/billingOverview.test.mjs scripts/tests/billingOverviewRules.test.mjs`
Expected: PASS, 38 tests, 0 failures.

- [ ] **Step 5: Run the whole suite and the type check**

Run: `npm test 2>&1 | tail -5 && npx tsc --noEmit`
Expected: `# fail 0` and no tsc output.

- [ ] **Step 6: Commit**

```bash
git add lib/billingOverview.ts scripts/tests/billingOverviewRules.test.mjs
git commit -m "$(cat <<'EOF'
feat(billing): banner, cancel, resume and Free-limit rules for Plan & billing

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
EOF
)"
```

---

### Task 3: Route harness (PGlite + Stripe sandbox), scratchpad only

This runs the real route handlers against an in-memory Postgres and the **Stripe sandbox**, with no production database. Nothing in this task is committed.

**Files (all under `$H` = `/private/tmp/claude-501/-Users-user-Desktop-STIKO-main/9a08dd59-bde1-4b3b-b8a6-c6cb17538d80/scratchpad/billing-harness`):**
- Create: `package.json`, `register.mjs`, `hooks.mjs`, `stubs/db.mjs`, `stubs/auth.mjs`, `stubs/analytics.mjs`, `stubs/empty.mjs`, `lib.mjs`, `smoke.mjs`

**Interfaces:**
- Produces, for Tasks 4–6: `lib.mjs` exports `REPO`, `setup(): Promise<{ pg, stripe }>`, `as(userId | null)`, `call(handler, { method?, url?, body? }): Promise<{ status, json }>`, `addUser(pg, { id, email, plan?, customer?, sub?, status? })`, `sandboxSubscriber(stripe, interval?): Promise<{ customer, sub, status }>`, `bareCustomer(stripe): Promise<string>`, `cleanup(stripe, customerIds)`, `check(name, cond, detail?)`, `done(pg)`. `stubs/analytics.mjs` exports `tracked: Array<[event, opts]>`. Run any check with `cd $H && node --import ./register.mjs <file>.mjs`.

- [ ] **Step 1: Create the package and install PGlite**

```bash
H=/private/tmp/claude-501/-Users-user-Desktop-STIKO-main/9a08dd59-bde1-4b3b-b8a6-c6cb17538d80/scratchpad/billing-harness
mkdir -p "$H/stubs" && cd "$H" && printf '{ "name": "billing-harness", "private": true, "type": "module" }\n' > package.json && npm install --silent @electric-sql/pglite && ls node_modules/@electric-sql
```

Expected: `pglite`.

- [ ] **Step 2: Write the loader hook**

`$H/register.mjs`:

```js
import { register } from 'node:module';
register('./hooks.mjs', import.meta.url);
```

`$H/hooks.mjs`:

```js
// Resolves Stiko's `@/` alias to the repo, swaps four modules for stubs, and
// retries a bare specifier with `.js` (needed for `next/server`).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const REPO = '/Users/user/Desktop/STIKO-main';
const HERE = path.dirname(fileURLToPath(import.meta.url));
const STUBS = {
  '@/lib/db': 'stubs/db.mjs',
  '@/lib/auth': 'stubs/auth.mjs',
  '@/lib/analytics/server': 'stubs/analytics.mjs',
  'server-only': 'stubs/empty.mjs',
};

function fileFor(base) {
  for (const ext of ['', '.ts', '.tsx', '/index.ts']) {
    const candidate = base + ext;
    if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) return candidate;
  }
  return null;
}

export async function resolve(specifier, context, next) {
  if (STUBS[specifier]) {
    return { url: pathToFileURL(path.join(HERE, STUBS[specifier])).href, shortCircuit: true };
  }
  if (specifier.startsWith('@/')) {
    const file = fileFor(path.join(REPO, specifier.slice(2)));
    if (file) return { url: pathToFileURL(file).href, shortCircuit: true };
  }
  if ((specifier.startsWith('./') || specifier.startsWith('../')) && context.parentURL?.startsWith('file:')) {
    const file = fileFor(path.resolve(path.dirname(fileURLToPath(context.parentURL)), specifier));
    if (file) return { url: pathToFileURL(file).href, shortCircuit: true };
  }
  try {
    return await next(specifier, context);
  } catch (err) {
    if (!specifier.startsWith('.') && !specifier.endsWith('.js')) return next(`${specifier}.js`, context);
    throw err;
  }
}
```

- [ ] **Step 3: Write the stubs**

`$H/stubs/db.mjs`:

```js
// `sql` as a tagged template over the PGlite instance lib.mjs puts on globalThis.
// Arrays become Postgres array literals so `= ANY(${ids})` works.
function param(value) {
  if (Array.isArray(value)) {
    return `{${value.map((v) => `"${String(v).replace(/(["\\])/g, '\\$1')}"`).join(',')}}`;
  }
  if (value instanceof Date) return value.toISOString();
  return value;
}

export function sql(strings, ...values) {
  let text = strings[0];
  values.forEach((_, i) => {
    text += `$${i + 1}${strings[i + 1]}`;
  });
  return globalThis.__pg.query(text, values.map(param)).then((result) => result.rows);
}
```

`$H/stubs/auth.mjs`:

```js
export async function auth() {
  return globalThis.__session ?? null;
}
```

`$H/stubs/analytics.mjs`:

```js
export const tracked = [];
export async function track(event, opts) {
  tracked.push([event, opts]);
}
export async function trackNow(event, opts) {
  tracked.push([event, opts]);
}
```

`$H/stubs/empty.mjs`:

```js
export {};
```

- [ ] **Step 4: Write the shared helpers**

`$H/lib.mjs`:

```js
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { PGlite } from '@electric-sql/pglite';

export const REPO = '/Users/user/Desktop/STIKO-main';
const ORIGIN = 'https://app.example.test';

/** The sandbox key from .env.local. Never printed; refuses anything but sk_test_. */
function sandboxKey() {
  const text = fs.readFileSync(path.join(REPO, '.env.local'), 'utf8');
  const line = text.split('\n').map((l) => l.trim()).find((l) => l.startsWith('STRIPE_SECRET_KEY='));
  const key = line?.slice('STRIPE_SECRET_KEY='.length).trim().replace(/^["']|["']$/g, '');
  if (!key?.startsWith('sk_test_')) {
    throw new Error('Refusing to run: STRIPE_SECRET_KEY in .env.local is not a sk_test_ sandbox key.');
  }
  return key;
}

export async function setup() {
  delete process.env.DATABASE_URL; // the db module is stubbed; make sure nothing can reach production
  delete process.env.NEXTAUTH_URL;
  process.env.STRIPE_SECRET_KEY = sandboxKey();
  process.env.BILLING_ENABLED = 'true';
  process.env.APP_URL = ORIGIN;
  const pg = new PGlite();
  await pg.exec(fs.readFileSync(path.join(REPO, 'lib/schema.sql'), 'utf8'));
  globalThis.__pg = pg;
  const require = createRequire(path.join(REPO, 'package.json'));
  const StripeModule = require('stripe');
  const Stripe = StripeModule.default ?? StripeModule;
  return { pg, stripe: new Stripe(process.env.STRIPE_SECRET_KEY) };
}

export function as(userId) {
  globalThis.__session = userId ? { user: { id: userId } } : null;
}

export async function call(handler, { method = 'GET', url = `${ORIGIN}/api/x`, body } = {}) {
  const { NextRequest } = await import(path.join(REPO, 'node_modules/next/server.js'));
  const req = new NextRequest(url, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const res = await handler(req);
  return { status: res.status, json: await res.json().catch(() => null) };
}

export async function addUser(pg, { id, email, plan = 'free', customer = null, sub = null, status = null }) {
  await pg.query(
    `INSERT INTO users (id, email, plan, stripe_customer_id, stripe_subscription_id, stripe_subscription_status)
     VALUES ($1, $2, $3, $4, $5, $6)`,
    [id, email, plan, customer, sub, status]
  );
}

async function standardPrice(stripe, interval) {
  const key = interval === 'year' ? 'stiko_standard_yearly' : 'stiko_standard_monthly';
  const [price] = (await stripe.prices.list({ lookup_keys: [key], active: true, limit: 1 })).data;
  if (!price) throw new Error(`Sandbox has no active price "${key}".`);
  return price;
}

export async function bareCustomer(stripe) {
  const customer = await stripe.customers.create({
    email: `harness+${Date.now()}@example.test`,
    metadata: { stiko_harness: '1' },
  });
  return customer.id;
}

/** A sandbox customer paying Standard with the 4242 test card. */
export async function sandboxSubscriber(stripe, interval = 'month') {
  const price = await standardPrice(stripe, interval);
  const customer = await stripe.customers.create({
    email: `harness+${Date.now()}@example.test`,
    name: 'Harness Customer',
    metadata: { stiko_harness: '1' },
  });
  const pm = await stripe.paymentMethods.attach('pm_card_visa', { customer: customer.id });
  await stripe.customers.update(customer.id, { invoice_settings: { default_payment_method: pm.id } });
  const sub = await stripe.subscriptions.create({
    customer: customer.id,
    items: [{ price: price.id }],
    default_payment_method: pm.id,
  });
  return { customer: customer.id, sub: sub.id, status: sub.status, price: price.id };
}

export async function yearlyPrice(stripe) {
  return (await standardPrice(stripe, 'year')).id;
}

/** Deleting a sandbox customer also cancels its subscriptions. */
export async function cleanup(stripe, customerIds) {
  for (const id of customerIds) await stripe.customers.del(id).catch(() => {});
}

let failures = 0;
export function check(name, cond, detail) {
  if (cond) {
    console.log(`ok   ${name}`);
  } else {
    failures += 1;
    console.log(`FAIL ${name}`, detail === undefined ? '' : JSON.stringify(detail));
  }
}

export async function done(pg) {
  console.log(failures ? `${failures} FAILED` : 'all passed');
  await pg.close();
  process.exit(failures ? 1 : 0);
}
```

- [ ] **Step 5: Write and run the smoke check**

`$H/smoke.mjs`:

```js
import { setup, check, done } from './lib.mjs';

const { pg, stripe } = await setup();
const users = await pg.query('SELECT count(*)::int AS n FROM users');
check('schema loaded into PGlite', users.rows[0].n === 0);
const prices = await stripe.prices.list({
  lookup_keys: ['stiko_standard_monthly', 'stiko_standard_yearly'],
  active: true,
});
check('sandbox has both Stiko prices', prices.data.length === 2, prices.data.map((p) => p.lookup_key));
const configs = await stripe.billingPortal.configurations.list({ active: true, limit: 100 });
check('sandbox has the stiko_portal configuration', configs.data.some((c) => c.metadata?.stiko_portal), configs.data.length);
const { billingEnabled } = await import('@/lib/billing');
check('the @/ alias resolves into the repo', billingEnabled() === true);
await done(pg);
```

Run: `cd $H && node --import ./register.mjs smoke.mjs`
Expected: four `ok` lines and `all passed`.

If either sandbox check fails, **stop and report BLOCKED**. Don't run `scripts/stripe-setup.mjs` without the controller's go-ahead.

- [ ] **Step 6: No commit.** Confirm nothing leaked into the repo: `git -C /Users/user/Desktop/STIKO-main status --short | grep -v '^??'` prints nothing new.

---

### Task 4: Overview and invoice-page I/O and routes

**Files:**
- Modify: `lib/stripe.ts` (imports; append a section)
- Create: `app/api/billing/overview/route.ts`, `app/api/billing/invoices/route.ts`
- Check: `$H/check-overview.mjs` (scratchpad, not committed)

**Interfaces:**
- Consumes: Task 1/2 exports; `priceIdFor`, `getUserBilling`, `UserBillingRow`, `SUBSCRIPTION_LOOKUP_TIMEOUT_MS` (already in `lib/stripe.ts`); `summarizeSubscription`, `planForSubscriptionStatus` from `@/lib/billing`.
- Produces: `loadBillingOverview(user: UserBillingRow): Promise<BillingOverview>`, `loadInvoicePage(user: UserBillingRow, after: string): Promise<InvoicePage>`, `INVOICE_PAGE_SIZE = 12` in `lib/stripe.ts`. `GET /api/billing/overview` returns `BillingOverview` (401 signed out, 503 on failure). `GET /api/billing/invoices?after=in_…` returns `InvoicePage` (400 for a bad cursor).

- [ ] **Step 1: Write the failing route check**

`$H/check-overview.mjs`:

```js
import { setup, as, call, addUser, sandboxSubscriber, bareCustomer, cleanup, check, done } from './lib.mjs';

const { pg, stripe } = await setup();
const { GET: overview } = await import('@/app/api/billing/overview/route');
const { GET: invoices } = await import('@/app/api/billing/invoices/route');

const a = await sandboxSubscriber(stripe, 'month');
const bare1 = await bareCustomer(stripe);
const bare2 = await bareCustomer(stripe);
const made = [a.customer, bare1, bare2];
try {
  await addUser(pg, { id: 'u_a', email: 'a@example.test', plan: 'standard', customer: a.customer, sub: a.sub, status: a.status });
  await addUser(pg, { id: 'u_none', email: 'none@example.test' });
  await addUser(pg, { id: 'u_b', email: 'b@example.test' });

  as(null);
  let r = await call(overview);
  check('signed out is 401', r.status === 401, r);

  as('u_none');
  r = await call(overview);
  check('no customer: customer false and nothing else', r.status === 200 && r.json.customer === false && r.json.invoices.length === 0, r.json);

  const [first] = (await stripe.invoices.list({ customer: a.customer, limit: 1 })).data;
  await pg.query(
    `INSERT INTO payments (id, user_id, stripe_customer_id, stripe_invoice_id, plan, amount_cents, currency, livemode, paid_at)
     VALUES ('STK-AAAA-AAAA-AAAA', 'u_a', $1, $2, 'standard', 2000, 'usd', false, now())`,
    [a.customer, first.id]
  );

  as('u_a');
  r = await call(overview);
  const o = r.json;
  check('A: 200', r.status === 200, o);
  check('A: monthly, not cancelling', o.subscription?.interval === 'month' && o.subscription.cancelAtPeriodEnd === false, o.subscription);
  check('A: card is the 4242 Visa with an expiry', o.card?.label === 'Visa •••• 4242' && /^\d{2}\/\d{4}$/.test(o.card.expires ?? ''), o.card);
  check('A: details carry the customer', o.details?.name === 'Harness Customer' && o.details.email?.startsWith('harness+'), o.details);
  check('A: upcoming is $20.00 on the renewal date', o.upcoming?.amountCents === 2000 && o.upcoming.date === o.subscription?.renewsAt, o.upcoming);
  check('A: first invoice is Standard · Monthly, paid, with a PDF', o.invoices[0]?.description === 'Standard · Monthly' && o.invoices[0].status === 'paid' && !!o.invoices[0].pdfUrl, o.invoices[0]);
  check('A: the transaction ID is joined', o.invoices[0]?.transactionId === 'STK-AAAA-AAAA-AAAA', o.invoices[0]);
  check('A: nothing failed', o.failed.length === 0, o.failed);

  await pg.query(`UPDATE payments SET user_id = 'u_b' WHERE id = 'STK-AAAA-AAAA-AAAA'`);
  r = await call(overview);
  check("another user's payments row does not leak", r.json.invoices[0]?.transactionId === null, r.json.invoices[0]);

  await addUser(pg, { id: 'u_bogus', email: 'bogus@example.test', plan: 'standard', customer: bare1, sub: 'sub_doesnotexist', status: 'active' });
  as('u_bogus');
  r = await call(overview);
  check('a missing subscription fails only its own part', r.status === 200 && r.json.failed.includes('subscription') && !r.json.failed.includes('invoices') && Array.isArray(r.json.invoices), r.json.failed);
  check('upcoming is not a second failure when the subscription failed', !r.json.failed.includes('upcoming'), r.json.failed);

  await addUser(pg, { id: 'u_pastdue', email: 'pd@example.test', plan: 'standard', customer: bare2, sub: 'sub_doesnotexist2', status: 'past_due' });
  as('u_pastdue');
  r = await call(overview);
  check('past_due survives a failed lookup', r.json.subscription?.status === 'past_due', r.json.subscription);

  as('u_a');
  r = await call(invoices, { url: 'https://app.example.test/api/billing/invoices?after=abc' });
  check('a bad cursor is 400', r.status === 400, r);
  r = await call(invoices, { url: `https://app.example.test/api/billing/invoices?after=${first.id}` });
  check('a cursor page is 200', r.status === 200 && Array.isArray(r.json.invoices) && 'nextCursor' in r.json, r.json);
} finally {
  await cleanup(stripe, made);
}
await done(pg);
```

Run: `cd $H && node --import ./register.mjs check-overview.mjs`
Expected: FAIL, because `app/api/billing/overview/route` cannot be resolved.

- [ ] **Step 2: Add the imports to `lib/stripe.ts`**

Replace the existing import block

```ts
import {
  PRICE_LOOKUP_KEYS,
  decideBillingUpdate,
  summarizeSubscription,
  type BillingInterval,
  type SubscriptionFacts,
} from '@/lib/billing';
```

with

```ts
import {
  PRICE_LOOKUP_KEYS,
  decideBillingUpdate,
  planForSubscriptionStatus,
  summarizeSubscription,
  type BillingInterval,
  type SubscriptionFacts,
} from '@/lib/billing';
import {
  emptyOverview,
  invoiceRows,
  isCancelling,
  isOwnPayingSubscription,
  nextCursor,
  paymentMethodSummary,
  upcomingFromPreview,
  type BillingOverview,
  type InvoicePage,
  type OverviewPart,
  type PaymentMethodLike,
} from '@/lib/billingOverview';
```

- [ ] **Step 3: Append the overview I/O to the end of `lib/stripe.ts`**

```ts
// ── Settings → Plan & billing (docs/superpowers/specs/2026-12-01-plan-billing-page-design.md) ──

/** The same bounds as subscriptionSummary: a slow call fails its own part of the page, nothing more. */
const OVERVIEW_REQUEST = { timeout: SUBSCRIPTION_LOOKUP_TIMEOUT_MS, maxNetworkRetries: 0 };

export const INVOICE_PAGE_SIZE = 12;

/** Price ID → interval for the two Standard prices. Empty if Stripe can't say, so rows read "Standard". */
async function intervalsByPrice(): Promise<Map<string, BillingInterval>> {
  try {
    const [month, year] = await Promise.all([priceIdFor('month'), priceIdFor('year')]);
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
  const page = await stripe().invoices.list(
    { customer: customerId, limit: INVOICE_PAGE_SIZE, ...(after ? { starting_after: after } : {}) },
    OVERVIEW_REQUEST
  );
  const ids = page.data.flatMap((invoice) => (invoice.id ? [invoice.id] : []));
  const [intervals, transactionIds] = await Promise.all([intervalsByPrice(), transactionIdsFor(userId, ids)]);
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
  if (!customerId || !process.env.STRIPE_SECRET_KEY) return emptyOverview();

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

  overview.failed = [...failed];
  return overview;
}
```

- [ ] **Step 4: Create the two routes**

`app/api/billing/overview/route.ts`:

```ts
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
```

`app/api/billing/invoices/route.ts`:

```ts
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
```

- [ ] **Step 5: Type-check, then run the route check**

Run: `cd /Users/user/Desktop/STIKO-main && npx tsc --noEmit`
Expected: no output. If tsc rejects `customerResult.value` narrowing or a Stripe param type, fix the types without changing behaviour and say so in the report.

Run: `cd $H && node --import ./register.mjs check-overview.mjs`
Expected: every line `ok`, then `all passed`.

- [ ] **Step 6: Commit**

```bash
cd /Users/user/Desktop/STIKO-main
git add lib/stripe.ts app/api/billing/overview/route.ts app/api/billing/invoices/route.ts
git commit -m "$(cat <<'EOF'
feat(billing): overview and invoice-history routes for Plan & billing

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
EOF
)"
```

---

### Task 5: Cancel and resume

**Files:**
- Modify: `lib/stripe.ts` (extend the billingOverview import; append)
- Create: `app/api/billing/cancel/route.ts`, `app/api/billing/resume/route.ts`
- Check: `$H/check-actions.mjs`

**Interfaces:**
- Consumes: `cancelParams`, `resumeParams`, `isCancelling`, `isOwnPayingSubscription`, `CancelRequest`, `parseCancelBody` (Task 2); `syncSubscription`, `track` (already imported in `lib/stripe.ts`).
- Produces: `scheduleCancellation(user, request: CancelRequest): Promise<SubscriptionFacts | null>`, `undoCancellation(user): Promise<SubscriptionFacts | null>`. `POST /api/billing/cancel` (body `{ feedback?, comment? }`) and `POST /api/billing/resume` both return `{ subscription: SubscriptionFacts }`. Errors: 401, 404 (billing off or nothing to change), 400 (bad body), 500.

- [ ] **Step 1: Write the failing route check**

`$H/check-actions.mjs`:

```js
import { setup, as, call, addUser, sandboxSubscriber, bareCustomer, cleanup, check, done } from './lib.mjs';
import { tracked } from './stubs/analytics.mjs';

const { pg, stripe } = await setup();
const { POST: cancel } = await import('@/app/api/billing/cancel/route');
const { POST: resume } = await import('@/app/api/billing/resume/route');
const { GET: overview } = await import('@/app/api/billing/overview/route');

const a = await sandboxSubscriber(stripe, 'month');
const b = await sandboxSubscriber(stripe, 'month');
const thiefCustomer = await bareCustomer(stripe);
const made = [a.customer, b.customer, thiefCustomer];
const post = (handler, body) => call(handler, { method: 'POST', body });
try {
  await addUser(pg, { id: 'u_a', email: 'a@example.test', plan: 'standard', customer: a.customer, sub: a.sub, status: a.status });
  await addUser(pg, { id: 'u_b', email: 'b@example.test', plan: 'standard', customer: b.customer, sub: b.sub, status: b.status });
  await addUser(pg, { id: 'u_thief', email: 't@example.test', plan: 'standard', customer: thiefCustomer, sub: a.sub, status: 'active' });

  as('u_a');
  process.env.BILLING_ENABLED = 'false';
  let r = await post(cancel, {});
  check('billing off: cancel is 404', r.status === 404, r);
  r = await post(resume, {});
  check('billing off: resume is 404', r.status === 404, r);
  process.env.BILLING_ENABLED = 'true';

  r = await post(cancel, { feedback: 'customer_service' });
  check('a reason the dialog does not offer is 400', r.status === 400, r);
  r = await post(cancel, { comment: 'x'.repeat(501) });
  check('a 501-character comment is 400', r.status === 400, r);

  as('u_thief');
  r = await post(cancel, {});
  check("someone else's subscription is 404", r.status === 404, r);
  check("and it was not touched", (await stripe.subscriptions.retrieve(a.sub)).cancel_at_period_end === false);

  as('u_a');
  r = await post(cancel, { feedback: 'too_expensive', comment: 'harness' });
  check('cancel is 200 and says it is ending', r.status === 200 && r.json.subscription?.cancelAtPeriodEnd === true, r.json);
  let liveA = await stripe.subscriptions.retrieve(a.sub);
  check('Stripe has cancel_at_period_end and the reason', liveA.cancel_at_period_end === true && liveA.cancellation_details?.feedback === 'too_expensive' && liveA.cancellation_details?.comment === 'harness', liveA.cancellation_details);
  check('the cancel was tracked with its reason', tracked.some(([event, opts]) => event === 'subscription_cancel_scheduled' && opts.properties.feedback === 'too_expensive'));

  r = await post(cancel, { feedback: 'other' });
  liveA = await stripe.subscriptions.retrieve(a.sub);
  check('cancelling again is 200 and keeps the first reason', r.status === 200 && liveA.cancellation_details?.feedback === 'too_expensive', liveA.cancellation_details);

  r = await call(overview);
  check('while cancelling: no upcoming charge, flagged as ending', r.json.upcoming === null && r.json.subscription?.cancelAtPeriodEnd === true && !r.json.failed.includes('upcoming'), r.json);

  r = await post(resume, {});
  liveA = await stripe.subscriptions.retrieve(a.sub);
  check('resume is 200 and Stripe no longer ends it', r.status === 200 && r.json.subscription?.cancelAtPeriodEnd === false && liveA.cancel_at_period_end === false && liveA.cancel_at === null, { json: r.json, cancel_at: liveA.cancel_at });
  r = await post(resume, {});
  check('resuming again is 200 (nothing to undo)', r.status === 200, r);

  await stripe.subscriptions.update(a.sub, { cancel_at: Math.floor(Date.now() / 1000) + 7 * 86400 });
  r = await post(resume, {});
  liveA = await stripe.subscriptions.retrieve(a.sub);
  check('resume clears a cancel scheduled for a date', r.status === 200 && liveA.cancel_at === null && liveA.cancel_at_period_end === false, { cancel_at: liveA.cancel_at });

  await stripe.subscriptions.cancel(b.sub);
  as('u_b');
  r = await post(resume, {});
  check('resuming an ended subscription is 404 with the upgrade hint', r.status === 404 && /has ended/.test(r.json?.error ?? ''), r);
  r = await post(cancel, {});
  check('cancelling an ended subscription is 404', r.status === 404, r);
} finally {
  await cleanup(stripe, made);
}
await done(pg);
```

Run: `cd $H && node --import ./register.mjs check-actions.mjs`
Expected: FAIL, because `app/api/billing/cancel/route` cannot be resolved.

- [ ] **Step 2: Extend the import in `lib/stripe.ts`**

In the `@/lib/billingOverview` import added in Task 4, add `cancelParams,` and `resumeParams,` to the value list and `type CancelRequest,` to the type list. The block becomes:

```ts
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
```

- [ ] **Step 3: Append cancel and resume to the end of `lib/stripe.ts`**

```ts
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
```

- [ ] **Step 4: Create the routes**

`app/api/billing/cancel/route.ts`:

```ts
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
```

`app/api/billing/resume/route.ts`:

```ts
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
```

- [ ] **Step 5: Type-check and run the route checks**

Run: `cd /Users/user/Desktop/STIKO-main && npx tsc --noEmit`
Expected: no output.

Run: `cd $H && node --import ./register.mjs check-actions.mjs && node --import ./register.mjs check-overview.mjs`
Expected: `all passed` twice.

- [ ] **Step 6: Commit**

```bash
cd /Users/user/Desktop/STIKO-main
git add lib/stripe.ts app/api/billing/cancel/route.ts app/api/billing/resume/route.ts
git commit -m "$(cat <<'EOF'
feat(billing): cancel at period end and resume, checked against the live subscription

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
EOF
)"
```

---

### Task 6: Portal screens, switch-to-yearly return, client calls

**Files:**
- Modify: `app/api/billing/portal/route.ts` (full replacement), `app/api/billing/switch-to-yearly/route.ts`, `components/billing/checkout.ts`
- Create: `components/billing/settings/api.ts`
- Check: `$H/check-portal.mjs`

**Interfaces:**
- Consumes: `parsePortalFlow`, `PortalFlow`, `CancelRequest`, `BillingOverview`, `InvoicePage` (Tasks 1–2).
- Produces: `openPortal(flow?: PortalFlow)`, `startSwitchToYearly(from?: 'settings')` in `components/billing/checkout.ts`. `components/billing/settings/api.ts` exports `type Go = (key: string, fn: () => Promise<void>) => void`, `fetchOverview(): Promise<BillingOverview>`, `fetchInvoicePage(after: string): Promise<InvoicePage>`, `cancelSubscription(req: CancelRequest)` and `resumeSubscription()`, both resolving to `{ subscription: SubscriptionFacts }`.

- [ ] **Step 1: Write the failing route check**

`$H/check-portal.mjs`:

```js
import { setup, as, call, addUser, sandboxSubscriber, yearlyPrice, cleanup, check, done } from './lib.mjs';

const { pg, stripe } = await setup();
const { POST: portal } = await import('@/app/api/billing/portal/route');
const { POST: toYearly } = await import('@/app/api/billing/switch-to-yearly/route');
const { GET: overview } = await import('@/app/api/billing/overview/route');

const warnings = [];
const warn = console.warn;
console.warn = (...args) => {
  warnings.push(args.map(String).join(' '));
  warn(...args);
};

const a = await sandboxSubscriber(stripe, 'month');
const made = [a.customer];
const post = (handler, body) => call(handler, { method: 'POST', body });
try {
  await addUser(pg, { id: 'u_a', email: 'a@example.test', plan: 'standard', customer: a.customer, sub: a.sub, status: a.status });
  as('u_a');

  let r = await post(portal, undefined);
  check('no body opens the portal home', r.status === 200 && /^https:\/\//.test(r.json?.url ?? ''), r);

  r = await post(portal, { flow: 'card' });
  check('card flow opens', r.status === 200 && /^https:\/\//.test(r.json?.url ?? ''), r);
  check('card flow was not refused', !warnings.some((w) => w.includes('flow refused')), warnings);

  const before = warnings.length;
  r = await post(portal, { flow: 'details' });
  check('details flow opens (directly or via the home fallback)', r.status === 200 && /^https:\/\//.test(r.json?.url ?? ''), r);
  console.log(warnings.length > before ? 'NOTE customer_update FELL BACK to the portal home' : 'NOTE customer_update accepted by Stripe');

  r = await post(portal, { flow: 'cancel' });
  check('an unknown flow is 400', r.status === 400, r);

  r = await post(toYearly, { from: 'settings' });
  check('switch to yearly from settings opens', r.status === 200 && /^https:\/\//.test(r.json?.url ?? ''), r);

  // Make the switch the way the portal would, then read it back.
  const live = await stripe.subscriptions.retrieve(a.sub);
  await stripe.subscriptions.update(a.sub, {
    items: [{ id: live.items.data[0].id, price: await yearlyPrice(stripe) }],
    proration_behavior: 'always_invoice',
  });
  r = await call(overview);
  console.log('NOTE first invoice after the switch reads:', JSON.stringify(r.json.invoices[0]?.description));
  check('now yearly', r.json.subscription?.interval === 'year', r.json.subscription);
  check('the switch invoice is named as a switch', r.json.invoices[0]?.description === 'Switch to yearly (prorated)', r.json.invoices[0]);
} finally {
  await cleanup(stripe, made);
}
await done(pg);
```

Run: `cd $H && node --import ./register.mjs check-portal.mjs`
Expected: FAIL at `an unknown flow is 400`, because today's route ignores the body and returns 200.

- [ ] **Step 2: Replace `app/api/billing/portal/route.ts`**

```ts
import { NextResponse } from 'next/server';
import { auth } from '@/lib/auth';
import { appBaseUrl } from '@/lib/appUrl';
import { billingEnabled } from '@/lib/billing';
import { parsePortalFlow } from '@/lib/billingOverview';
import { getUserBilling, portalConfigurationId, stripe } from '@/lib/stripe';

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
```

- [ ] **Step 3: Let switch-to-yearly return to Settings**

In `app/api/billing/switch-to-yearly/route.ts`, change the signature line

```ts
export async function POST() {
```

to

```ts
export async function POST(req: Request) {
```

Directly after the `if (!billingEnabled()) { … }` block, insert:

```ts
  // From Settings → Plan & billing, backing out of Stripe's confirm screen returns there.
  const body: unknown = await req.json().catch(() => null);
  const backTo =
    body && typeof body === 'object' && (body as { from?: unknown }).from === 'settings'
      ? '/settings/billing'
      : '/pricing';
```

Then change

```ts
      return_url: `${base}/pricing`,
```

to

```ts
      return_url: `${base}${backTo}`,
```

- [ ] **Step 4: Update the client helpers in `components/billing/checkout.ts`**

Change the type import line

```ts
import type { BillingInterval } from '@/lib/billing';
```

to

```ts
import type { BillingInterval } from '@/lib/billing';
import type { PortalFlow } from '@/lib/billingOverview';
```

Replace

```ts
export function openPortal(): Promise<void> {
  return follow('/api/billing/portal');
}

/** Stripe's confirm screen for moving a monthly subscription to yearly. Nothing changes until confirmed there. */
export function startSwitchToYearly(): Promise<void> {
  return follow('/api/billing/switch-to-yearly');
}
```

with

```ts
/** Stripe's billing portal: on one screen ('card', 'details') or its home page. */
export function openPortal(flow?: PortalFlow): Promise<void> {
  return follow('/api/billing/portal', flow ? { flow } : undefined);
}

/**
 * Stripe's confirm screen for moving a monthly subscription to yearly. Nothing
 * changes until confirmed there. `from: 'settings'` makes Back return to
 * Settings → Plan & billing instead of /pricing.
 */
export function startSwitchToYearly(from?: 'settings'): Promise<void> {
  return follow('/api/billing/switch-to-yearly', from ? { from } : undefined);
}
```

- [ ] **Step 5: Create `components/billing/settings/api.ts`**

```ts
import type { SubscriptionFacts } from '@/lib/billing';
import type { BillingOverview, CancelRequest, InvoicePage } from '@/lib/billingOverview';

/**
 * Starts an action that may leave the page (a Stripe screen). The page holds
 * the busy state: `key` names the button showing "Opening…".
 */
export type Go = (key: string, fn: () => Promise<void>) => void;

async function readJson<T>(res: Response): Promise<T> {
  const data: unknown = await res.json().catch(() => ({}));
  if (!res.ok) {
    const message = (data as { error?: unknown }).error;
    throw new Error(typeof message === 'string' ? message : 'Something went wrong.');
  }
  return data as T;
}

export async function fetchOverview(): Promise<BillingOverview> {
  return readJson<BillingOverview>(await fetch('/api/billing/overview', { cache: 'no-store' }));
}

export async function fetchInvoicePage(after: string): Promise<InvoicePage> {
  return readJson<InvoicePage>(
    await fetch(`/api/billing/invoices?after=${encodeURIComponent(after)}`, { cache: 'no-store' })
  );
}

async function post(endpoint: string, body?: object): Promise<{ subscription: SubscriptionFacts }> {
  const res = await fetch(endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  return readJson(res);
}

export function cancelSubscription(request: CancelRequest): Promise<{ subscription: SubscriptionFacts }> {
  return post('/api/billing/cancel', request);
}

export function resumeSubscription(): Promise<{ subscription: SubscriptionFacts }> {
  return post('/api/billing/resume');
}
```

- [ ] **Step 6: Type-check and run all three route checks**

Run: `cd /Users/user/Desktop/STIKO-main && npx tsc --noEmit`
Expected: no output.

Run: `cd $H && for f in check-portal check-actions check-overview; do node --import ./register.mjs $f.mjs || break; done`
Expected: `all passed` three times. Copy both `NOTE` lines from check-portal into your report.

If `the switch invoice is named as a switch` fails, the NOTE line shows what Stripe produced. Report it with that line and **do not change `invoiceDescription`** on your own: the controller decides.

- [ ] **Step 7: Commit**

```bash
cd /Users/user/Desktop/STIKO-main
git add app/api/billing/portal/route.ts app/api/billing/switch-to-yearly/route.ts components/billing/checkout.ts components/billing/settings/api.ts
git commit -m "$(cat <<'EOF'
feat(billing): open Stripe on the card or details screen and come back to Plan & billing

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
EOF
)"
```

---

### Task 7: PlanSummary (tiles + banner)

**Files:**
- Create: `components/billing/settings/PlanSummary.tsx`

**Interfaces:**
- Consumes: `bannerFor`, `periodEnd`, `formatBillingDate`, `YEARLY_SAVING`, `BillingBanner`, `BillingOverview` (Tasks 1–2); `Go` (Task 6); `startCheckout`, `startSwitchToYearly`, `openPortal` (Task 6); `formatAmount`, `intervalLabel` from `@/lib/payments`; `formatBytes` from `@/lib/design`; `PLANS` from `@/lib/plans`; `PRICE_DISPLAY` from `@/lib/billing`.
- Produces: default export `PlanSummary(props: { status: BillingStatusPayload | null; usage: UsagePayload | null; usageFailed: boolean; overview: BillingOverview | null; busy: string | null; go: Go; onResume: () => void })`.

- [ ] **Step 1: Create the component**

```tsx
'use client';

import type { ReactNode } from 'react';
import Link from 'next/link';
import Button from '@/components/ui/Button';
import type { UsagePayload } from '@/components/shell/UsageMeters';
import { openPortal, startCheckout, startSwitchToYearly } from '@/components/billing/checkout';
import { PRICE_DISPLAY, type BillingInterval, type BillingStatusPayload } from '@/lib/billing';
import {
  bannerFor,
  formatBillingDate,
  periodEnd,
  YEARLY_SAVING,
  type BillingBanner,
  type BillingOverview,
} from '@/lib/billingOverview';
import { formatAmount, intervalLabel } from '@/lib/payments';
import { formatBytes } from '@/lib/design';
import { PLANS } from '@/lib/plans';
import type { Go } from './api';

interface Props {
  status: BillingStatusPayload | null;
  usage: UsagePayload | null;
  usageFailed: boolean;
  overview: BillingOverview | null;
  busy: string | null;
  go: Go;
  onResume: () => void;
}

/** The Plan card: summary tiles, then the one banner for this account's state. */
export default function PlanSummary({ status, usage, usageFailed, overview, busy, go, onResume }: Props) {
  const sub = overview?.subscription ?? null;
  const planId = usage?.plan.id ?? status?.plan;
  const banner = bannerFor({
    action: status?.action,
    plan: planId,
    limitsEnforced: status?.limitsEnforced,
    subscription: sub,
  });
  const cadence = sub ? intervalLabel(sub.interval) : null;
  const end = periodEnd(sub);
  const upcoming = overview?.upcoming ?? null;

  return (
    <section className="rounded-panel bg-white px-6 py-[22px] shadow-stiko-panel">
      <h2 className="text-[17px] font-extrabold text-stiko-ink">Plan</h2>

      <div
        className={`mt-4 grid gap-px overflow-hidden rounded-[12px] border border-stiko-border bg-stiko-border ${
          sub ? 'grid-cols-2 lg:grid-cols-4' : 'grid-cols-1 sm:grid-cols-2'
        }`}
      >
        <Tile label="Plan">
          <div className="flex flex-wrap items-baseline gap-x-1">
            <span className="text-[17px] font-bold text-stiko-ink">{planId ? PLANS[planId].label : '—'}</span>
            {cadence && <span className="text-[13px] text-stiko-muted">({cadence})</span>}
          </div>
          <Link
            href="/pricing"
            className="mt-1 inline-block text-[11px] font-extrabold uppercase tracking-label !text-stiko-primary hover:!text-stiko-primary-hover"
          >
            Compare plans
          </Link>
        </Tile>
        <Tile label="Usage">
          <UsageTile usage={usage} failed={usageFailed} />
        </Tile>
        {sub && (
          <>
            <Tile label={sub.cancelAtPeriodEnd ? 'Ends on' : 'Next billing date'}>
              <span className="text-[17px] font-bold text-stiko-ink">{end ? formatBillingDate(end) : '—'}</span>
            </Tile>
            <Tile label="Next invoice">
              <span className="text-[17px] font-bold text-stiko-ink">
                {sub.cancelAtPeriodEnd
                  ? 'None'
                  : upcoming
                    ? formatAmount(upcoming.amountCents, upcoming.currency)
                    : '—'}
              </span>
            </Tile>
          </>
        )}
      </div>

      {!sub && overview?.failed.includes('subscription') && (
        <p className="mt-3 text-[12px] text-stiko-muted">Couldn&apos;t load your subscription.</p>
      )}

      {banner && (
        <Banner kind={banner} status={status} end={end} busy={busy} go={go} onResume={onResume} />
      )}
    </section>
  );
}

function Tile({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="min-w-0 bg-white px-4 py-[14px]">
      <div className="text-[10.5px] font-extrabold uppercase tracking-label text-stiko-muted">{label}</div>
      <div className="mt-[6px]">{children}</div>
    </div>
  );
}

function UsageTile({ usage, failed }: { usage: UsagePayload | null; failed: boolean }) {
  if (failed) return <p className="text-[12.5px] text-stiko-muted">Usage unavailable</p>;
  if (!usage) return <p className="text-[12.5px] text-stiko-faint">Loading…</p>;
  const cap = usage.plan.storageBytes;
  const used = usage.storage.totalBytes;
  const fraction = cap > 0 ? Math.min(1, used / cap) : 0;
  const count = usage.projects.count;
  const projects =
    usage.projects.max === null
      ? `${count} project${count === 1 ? '' : 's'}`
      : `${count} of ${usage.projects.max} projects`;
  return (
    <>
      <div className="text-[15px] font-bold text-stiko-ink">
        {formatBytes(used)}{' '}
        <span className="text-[12.5px] font-semibold text-stiko-muted">of {formatBytes(cap)}</span>
      </div>
      <div className="mt-2 h-[6px] overflow-hidden rounded-full bg-stiko-idle">
        <div
          className="h-full rounded-full"
          style={{ width: `${fraction * 100}%`, background: used > cap ? '#FF6B6B' : '#5B60FF' }}
        />
      </div>
      <div className="mt-2 text-[12px] text-stiko-secondary">{projects}</div>
    </>
  );
}

function Banner({
  kind,
  status,
  end,
  busy,
  go,
  onResume,
}: {
  kind: BillingBanner;
  status: BillingStatusPayload | null;
  end: string | null;
  busy: string | null;
  go: Go;
  onResume: () => void;
}) {
  const disabled = busy !== null;

  if (kind === 'granted') {
    return (
      <p className="mt-4 rounded-[12px] bg-stiko-tint px-4 py-3 text-[12.5px] font-semibold text-stiko-secondary">
        Standard, provided by Stiko. There&apos;s nothing to bill.
      </p>
    );
  }

  if (kind === 'past_due') {
    return (
      <BannerFrame
        tone="danger"
        title="Your last payment failed"
        body="Update your card to keep Standard. Stripe will try the charge again."
        action={
          <Button variant="danger" disabled={disabled} onClick={() => go('card', () => openPortal('card'))}>
            {busy === 'card' ? 'Opening…' : 'Update card'}
          </Button>
        }
      />
    );
  }

  if (kind === 'cancelling') {
    return (
      <BannerFrame
        tone="plain"
        title={end ? `Standard ends on ${formatBillingDate(end)}` : 'Standard is set to end'}
        body="After that you move to Free. Nothing is deleted."
        action={
          <Button disabled={disabled} onClick={onResume}>
            {busy === 'resume' ? 'Resuming…' : 'Resume Standard'}
          </Button>
        }
      />
    );
  }

  if (kind === 'switch_yearly') {
    return (
      <BannerFrame
        tone="accent"
        tag={`Save ${YEARLY_SAVING}`}
        title="Switch to yearly"
        body={`${PRICE_DISPLAY.year.note}: ${PRICE_DISPLAY.year.perMonth}/mo instead of ${PRICE_DISPLAY.month.perMonth}. Stripe shows the prorated amount before anything changes.`}
        action={
          <Button disabled={disabled} onClick={() => go('yearly', () => startSwitchToYearly('settings'))}>
            {busy === 'yearly' ? 'Opening…' : 'Switch to yearly'}
          </Button>
        }
      />
    );
  }

  const prices = status?.prices ?? PRICE_DISPLAY;
  return (
    <BannerFrame
      tone="accent"
      title="Upgrade to Standard"
      body={`${formatBytes(PLANS.standard.storageBytes)} storage, unlimited projects and packages.`}
      action={
        <div className="flex flex-wrap gap-2">
          {(['month', 'year'] as BillingInterval[]).map((interval) => (
            <Button
              key={interval}
              variant={interval === 'year' ? 'primary' : 'secondary'}
              disabled={disabled}
              onClick={() => go(interval, () => startCheckout(interval))}
            >
              {busy === interval
                ? 'Opening…'
                : `${interval === 'month' ? 'Monthly' : 'Yearly'} · ${prices[interval].perMonth}/mo`}
            </Button>
          ))}
        </div>
      }
    />
  );
}

function BannerFrame({
  tone,
  tag,
  title,
  body,
  action,
}: {
  tone: 'accent' | 'danger' | 'plain';
  tag?: string;
  title: string;
  body: string;
  action: ReactNode;
}) {
  const frame =
    tone === 'danger'
      ? 'border-stiko-chip-red bg-[#FFF5F5]'
      : tone === 'accent'
        ? 'border-stiko-card-line bg-stiko-tint'
        : 'border-stiko-divider bg-stiko-wash';
  return (
    <div className={`relative mt-5 flex flex-wrap items-center gap-4 rounded-[12px] border px-5 py-4 ${frame}`}>
      {tag && (
        <span className="absolute -top-[11px] right-6 rounded-[6px] bg-note-green-text px-2 py-[3px] text-[10.5px] font-extrabold uppercase tracking-label text-white">
          {tag}
        </span>
      )}
      <div className="min-w-0 flex-1">
        <div className={`text-[14.5px] font-extrabold ${tone === 'danger' ? 'text-[#B23A52]' : 'text-stiko-ink'}`}>
          {title}
        </div>
        <p className="mt-1 text-[12.5px] leading-[1.5] text-stiko-secondary">{body}</p>
      </div>
      <div className="shrink-0">{action}</div>
    </div>
  );
}
```

- [ ] **Step 2: Type-check and lint**

Run: `npx tsc --noEmit && npx next lint --file components/billing/settings/PlanSummary.tsx`
Expected: no tsc output, and `✔ No ESLint warnings or errors`.

- [ ] **Step 3: Commit**

```bash
git add components/billing/settings/PlanSummary.tsx
git commit -m "$(cat <<'EOF'
feat(billing): Plan & billing summary tiles and state banner

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
EOF
)"
```

---

### Task 8: PaymentMethodCard and BillingHistory

**Files:**
- Create: `components/billing/settings/PaymentMethodCard.tsx`, `components/billing/settings/BillingHistory.tsx`

**Interfaces:**
- Consumes: `BillingOverview`, `InvoiceRow`, `InvoiceStatus`, `formatBillingDate`, `standardLabel` (Task 1); `openPortal` (Task 6); `fetchInvoicePage`, `Go` (Task 6); `formatAmount` from `@/lib/payments`.
- Produces: default `PaymentMethodCard(props: { overview: BillingOverview; canManage: boolean; busy: string | null; go: Go })` and default `BillingHistory(props: { overview: BillingOverview })`.

- [ ] **Step 1: Create `PaymentMethodCard.tsx`**

```tsx
'use client';

import type { ReactNode } from 'react';
import Button from '@/components/ui/Button';
import { openPortal } from '@/components/billing/checkout';
import type { BillingOverview } from '@/lib/billingOverview';
import type { Go } from './api';

/** The card on file and the billing details. Buttons only when billing is on (canManage). */
export default function PaymentMethodCard({
  overview,
  canManage,
  busy,
  go,
}: {
  overview: BillingOverview;
  canManage: boolean;
  busy: string | null;
  go: Go;
}) {
  const { card, details } = overview;
  const failed = overview.failed.includes('card');
  const disabled = busy !== null;

  return (
    <section className="rounded-panel bg-white px-6 py-[22px] shadow-stiko-panel">
      <h2 className="text-[17px] font-extrabold text-stiko-ink">Payment method</h2>
      <div className="mt-4 divide-y divide-stiko-border rounded-[12px] border border-stiko-border">
        <Row
          label="Card"
          action={
            canManage ? (
              <Button variant="secondary" size="sm" disabled={disabled} onClick={() => go('card', () => openPortal('card'))}>
                {busy === 'card' ? 'Opening…' : 'Update card'}
              </Button>
            ) : null
          }
        >
          {card ? (
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
              <span className="text-[14px] font-semibold text-stiko-ink">{card.label}</span>
              {card.expires && <span className="text-[12.5px] text-stiko-muted">Expires {card.expires}</span>}
              <span className="rounded-chip bg-note-green px-[7px] py-[2px] text-[10px] font-extrabold uppercase tracking-label text-note-green-text">
                Default
              </span>
            </div>
          ) : (
            <span className="text-[13px] text-stiko-muted">{failed ? "Couldn't load your card." : 'No card on file'}</span>
          )}
        </Row>
        <Row
          label="Billing details"
          action={
            canManage ? (
              <Button variant="ghost" size="sm" disabled={disabled} onClick={() => go('details', () => openPortal('details'))}>
                {busy === 'details' ? 'Opening…' : 'Edit'}
              </Button>
            ) : null
          }
        >
          {details ? (
            <div className="min-w-0">
              <div className="truncate text-[14px] font-semibold text-stiko-ink">{details.name ?? '—'}</div>
              {details.email && <div className="truncate text-[12.5px] text-stiko-muted">{details.email}</div>}
            </div>
          ) : (
            <span className="text-[13px] text-stiko-muted">
              {failed ? "Couldn't load your billing details." : '—'}
            </span>
          )}
        </Row>
      </div>
    </section>
  );
}

function Row({ label, action, children }: { label: string; action: ReactNode; children: ReactNode }) {
  return (
    <div className="flex flex-wrap items-center gap-3 px-4 py-[14px]">
      <div className="w-[120px] shrink-0 text-[10.5px] font-extrabold uppercase tracking-label text-stiko-muted">
        {label}
      </div>
      <div className="min-w-0 flex-1">{children}</div>
      {action && <div className="shrink-0">{action}</div>}
    </div>
  );
}
```

- [ ] **Step 2: Create `BillingHistory.tsx`**

```tsx
'use client';

import { useState } from 'react';
import Button from '@/components/ui/Button';
import {
  formatBillingDate,
  standardLabel,
  type BillingOverview,
  type InvoiceRow,
  type InvoiceStatus,
} from '@/lib/billingOverview';
import { formatAmount } from '@/lib/payments';
import { fetchInvoicePage } from './api';

const CHIPS: Record<InvoiceStatus | 'upcoming', { label: string; className: string }> = {
  upcoming: { label: 'Upcoming', className: 'bg-stiko-tint text-stiko-primary' },
  paid: { label: 'Paid', className: 'bg-note-green text-note-green-text' },
  due: { label: 'Due', className: 'bg-note-red text-note-red-text' },
  void: { label: 'Void', className: 'bg-stiko-idle text-stiko-secondary' },
  unpaid: { label: 'Unpaid', className: 'bg-note-red text-note-red-text' },
};

/** Desktop columns; on a phone each row wraps instead. */
const GRID = 'md:grid md:grid-cols-[112px_minmax(0,1fr)_96px_96px_40px] md:items-center md:gap-3';

/** Invoices, newest first, with the upcoming charge on top and Show more for older pages. */
export default function BillingHistory({ overview }: { overview: BillingOverview }) {
  const [source, setSource] = useState(overview);
  const [rows, setRows] = useState<InvoiceRow[]>(overview.invoices);
  const [cursor, setCursor] = useState<string | null>(overview.nextCursor);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // A fresh overview (after Cancel or Resume) starts the list again. Adjusted
  // during render, React's pattern for state that follows a prop.
  if (source !== overview) {
    setSource(overview);
    setRows(overview.invoices);
    setCursor(overview.nextCursor);
    setError(null);
  }

  const more = async () => {
    if (!cursor) return;
    setLoading(true);
    setError(null);
    try {
      const page = await fetchInvoicePage(cursor);
      setRows((current) => [...current, ...page.invoices]);
      setCursor(page.nextCursor);
    } catch {
      setError("Couldn't load more invoices. Try again.");
    } finally {
      setLoading(false);
    }
  };

  const failed = overview.failed.includes('invoices');
  const upcoming = overview.upcoming;
  const empty = rows.length === 0 && !upcoming;

  return (
    <section className="rounded-panel bg-white px-6 py-[22px] shadow-stiko-panel">
      <h2 className="text-[17px] font-extrabold text-stiko-ink">Billing history</h2>

      {failed ? (
        <p className="mt-3 text-[12.5px] text-stiko-muted">Couldn&apos;t load your invoices.</p>
      ) : empty ? (
        <p className="mt-3 text-[12.5px] text-stiko-muted">No invoices yet.</p>
      ) : (
        <div className="mt-4" role="table" aria-label="Billing history">
          <div
            role="row"
            className={`hidden border-b border-stiko-border px-2 pb-2 text-[10.5px] font-extrabold uppercase tracking-label text-stiko-muted ${GRID}`}
          >
            <span role="columnheader">Date</span>
            <span role="columnheader">Description</span>
            <span role="columnheader">Status</span>
            <span role="columnheader" className="text-right">
              Amount
            </span>
            <span role="columnheader">
              <span className="sr-only">Download</span>
            </span>
          </div>
          {upcoming && (
            <Line
              date={upcoming.date}
              description={standardLabel(overview.subscription?.interval)}
              chip="upcoming"
              amount={formatAmount(upcoming.amountCents, upcoming.currency)}
            />
          )}
          {rows.map((row) => (
            <Line
              key={row.id}
              date={row.date}
              description={row.description}
              transactionId={row.transactionId}
              chip={row.status}
              amount={formatAmount(row.amountCents, row.currency)}
              pdfUrl={row.pdfUrl}
              payUrl={row.payUrl}
            />
          ))}
        </div>
      )}

      {!failed && cursor && (
        <div className="mt-3">
          <Button variant="ghost" size="sm" disabled={loading} onClick={more}>
            {loading ? 'Loading…' : 'Show more'}
          </Button>
        </div>
      )}
      {error && <p className="mt-2 text-[12px] text-red-600">{error}</p>}
    </section>
  );
}

function Line({
  date,
  description,
  transactionId,
  chip,
  amount,
  pdfUrl,
  payUrl,
}: {
  date: string;
  description: string;
  transactionId?: string | null;
  chip: InvoiceStatus | 'upcoming';
  amount: string;
  pdfUrl?: string | null;
  payUrl?: string | null;
}) {
  const status = CHIPS[chip];
  const day = formatBillingDate(date);
  return (
    <div
      role="row"
      className={`flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-stiko-border px-2 py-3 last:border-b-0 ${GRID}`}
    >
      <span role="cell" className="text-[13px] text-stiko-secondary">
        {day}
      </span>
      <span role="cell" className="min-w-0 basis-full md:basis-auto">
        <span className="block truncate text-[13px] font-semibold text-stiko-ink">{description}</span>
        {transactionId && <span className="block font-mono text-[10.5px] text-stiko-faint">{transactionId}</span>}
      </span>
      <span role="cell" className="flex items-center gap-2">
        <span className={`rounded-chip px-[8px] py-[3px] text-[11px] font-bold ${status.className}`}>{status.label}</span>
        {payUrl && (
          <a href={payUrl} target="_blank" rel="noopener noreferrer" className="text-[12px] font-bold !text-stiko-primary">
            Pay
          </a>
        )}
      </span>
      <span role="cell" className="ml-auto text-right text-[13px] font-semibold text-stiko-ink md:ml-0">
        {amount}
      </span>
      <span role="cell" className="flex justify-end">
        {pdfUrl && (
          <a
            href={pdfUrl}
            target="_blank"
            rel="noopener noreferrer"
            aria-label={`Download the ${day} invoice`}
            title="Download PDF"
            className="rounded-lg p-1 text-stiko-muted transition hover:bg-stiko-app hover:text-stiko-ink"
          >
            <svg
              className="h-[18px] w-[18px]"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth={2}
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <path d="M12 4v11m0 0l-4-4m4 4l4-4M5 19h14" />
            </svg>
          </a>
        )}
      </span>
    </div>
  );
}
```

- [ ] **Step 3: Type-check and lint**

Run: `npx tsc --noEmit && npx next lint --file components/billing/settings/PaymentMethodCard.tsx --file components/billing/settings/BillingHistory.tsx`
Expected: no tsc output and `✔ No ESLint warnings or errors`.

- [ ] **Step 4: Commit**

```bash
git add components/billing/settings/PaymentMethodCard.tsx components/billing/settings/BillingHistory.tsx
git commit -m "$(cat <<'EOF'
feat(billing): card on file, billing details and invoice history cards

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
EOF
)"
```

---

### Task 9: CancelSubscription (DangerCard + dialog)

**Files:**
- Modify: `components/ui/Button.tsx` (optional `autoFocus`)
- Create: `components/billing/settings/CancelSubscription.tsx`

**Interfaces:**
- Consumes: `CANCEL_REASONS`, `CANCEL_COMMENT_MAX`, `CancelFeedback`, `formatBillingDate`, `freeLimitWarning` (Task 2); `cancelSubscription` (Task 6); `DangerCard` from `@/components/settings/SettingsShell`; `Modal`.
- Produces: default `CancelSubscription(props: { periodEnd: string | null; usage: UsagePayload | null; onCancelled: () => void })`.

- [ ] **Step 1: Add `autoFocus` to `Button`**

In `components/ui/Button.tsx`, add to `ButtonProps` after `title?: string;`:

```ts
  autoFocus?: boolean;
```

In the destructuring, after `title,` add:

```ts
  autoFocus = false,
```

and on the `<button>` element, after `title={title}` add:

```tsx
      autoFocus={autoFocus}
```

- [ ] **Step 2: Create `CancelSubscription.tsx`**

```tsx
'use client';

import { useCallback, useState } from 'react';
import Button from '@/components/ui/Button';
import Modal from '@/components/ui/Modal';
import { DangerCard } from '@/components/settings/SettingsShell';
import type { UsagePayload } from '@/components/shell/UsageMeters';
import {
  CANCEL_COMMENT_MAX,
  CANCEL_REASONS,
  formatBillingDate,
  freeLimitWarning,
  type CancelFeedback,
} from '@/lib/billingOverview';
import { cancelSubscription } from './api';

/** The Cancel subscription row and its confirm dialog. Ends Standard at the end of the paid period. */
export default function CancelSubscription({
  periodEnd,
  usage,
  onCancelled,
}: {
  periodEnd: string | null;
  usage: UsagePayload | null;
  onCancelled: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [feedback, setFeedback] = useState<CancelFeedback | null>(null);
  const [comment, setComment] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const date = periodEnd ? formatBillingDate(periodEnd) : null;
  const until = date ? `until ${date}` : "until the end of the period you've paid for";
  const warning = usage
    ? freeLimitWarning({ projects: usage.projects.count, bytes: usage.storage.totalBytes })
    : null;

  // Stable between keystrokes, so Modal's keyboard listener isn't torn down on each one.
  const close = useCallback(() => {
    if (!busy) setOpen(false);
  }, [busy]);

  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      await cancelSubscription({ feedback: feedback ?? undefined, comment: comment.trim() || undefined });
      setOpen(false);
      onCancelled();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Something went wrong.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <DangerCard
        rows={[
          {
            title: 'Cancel subscription',
            description: `You'll keep Standard ${until}, then move to Free.`,
            actionLabel: 'Cancel subscription',
            onAction: () => {
              setError(null);
              setOpen(true);
            },
          },
        ]}
      />
      <Modal
        isOpen={open}
        onClose={close}
        title="Cancel Standard?"
        subtitle={`You keep Standard ${until}. Nothing is deleted.`}
        footer={
          <>
            <Button variant="secondary" onClick={close} disabled={busy} autoFocus>
              Keep Standard
            </Button>
            <Button variant="danger" onClick={submit} disabled={busy}>
              {busy ? 'Cancelling…' : 'Cancel subscription'}
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-4">
          {warning && (
            <p className="rounded-[10px] bg-note-yellow px-3 py-[10px] text-[12.5px] leading-[1.5] text-note-yellow-text">
              {warning}
            </p>
          )}
          <fieldset>
            <legend className="mb-1 text-[12.5px] font-bold text-stiko-ink">
              Why are you cancelling? <span className="font-normal text-stiko-muted">Optional</span>
            </legend>
            {CANCEL_REASONS.map((reason) => (
              <label
                key={reason.value}
                className="flex cursor-pointer items-center gap-2 py-[5px] text-[13px] text-stiko-secondary"
              >
                <input
                  type="radio"
                  name="cancel-reason"
                  value={reason.value}
                  checked={feedback === reason.value}
                  onChange={() => setFeedback(reason.value)}
                  className="accent-stiko-primary"
                />
                {reason.label}
              </label>
            ))}
          </fieldset>
          <label className="block">
            <span className="mb-1 block text-[12.5px] font-bold text-stiko-ink">
              Anything else? <span className="font-normal text-stiko-muted">Optional</span>
            </span>
            <textarea
              value={comment}
              onChange={(e) => setComment(e.target.value)}
              maxLength={CANCEL_COMMENT_MAX}
              rows={3}
              className="w-full resize-none rounded-[10px] border border-stiko-divider px-3 py-2 text-[13px] text-stiko-ink outline-none focus:border-stiko-primary"
            />
          </label>
          {error && (
            <p role="alert" className="text-[12px] text-red-600">
              {error}
            </p>
          )}
        </div>
      </Modal>
    </>
  );
}
```

- [ ] **Step 3: Type-check and lint**

Run: `npx tsc --noEmit && npx next lint --file components/billing/settings/CancelSubscription.tsx --file components/ui/Button.tsx`
Expected: no tsc output and `✔ No ESLint warnings or errors`.

- [ ] **Step 4: Commit**

```bash
git add components/ui/Button.tsx components/billing/settings/CancelSubscription.tsx
git commit -m "$(cat <<'EOF'
feat(billing): cancel dialog with optional reason and the Free-limit warning

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
EOF
)"
```

---

### Task 10: Compose the page

**Files:**
- Rewrite: `app/settings/billing/page.tsx`

**Interfaces:**
- Consumes: everything from Tasks 6–9; `periodEnd`, `updatedNotice`, `BillingOverview` (Tasks 1–2); `useResetOnPageShow` from `components/billing/checkout.ts`.
- Produces: the page. Fetches `/api/billing/status` (no `include`), `/api/me/usage`, and `/api/billing/overview`.

- [ ] **Step 1: Replace `app/settings/billing/page.tsx` entirely**

```tsx
'use client';

import { useCallback, useEffect, useState } from 'react';
import { SettingsShell } from '@/components/settings/SettingsShell';
import { ACCOUNT_RAIL } from '@/components/settings/accountRail';
import type { UsagePayload } from '@/components/shell/UsageMeters';
import { useResetOnPageShow } from '@/components/billing/checkout';
import PlanSummary from '@/components/billing/settings/PlanSummary';
import PaymentMethodCard from '@/components/billing/settings/PaymentMethodCard';
import BillingHistory from '@/components/billing/settings/BillingHistory';
import CancelSubscription from '@/components/billing/settings/CancelSubscription';
import { fetchOverview, resumeSubscription } from '@/components/billing/settings/api';
import { periodEnd, updatedNotice, type BillingOverview } from '@/lib/billingOverview';
import type { BillingStatusPayload } from '@/lib/billing';

function okJson(res: Response) {
  return res.ok ? res.json() : Promise.reject(new Error(String(res.status)));
}

/**
 * Settings → Plan & billing: plan tiles and banner, card on file, invoice
 * history and Cancel. Buttons come from /api/billing/status (`action`), so the
 * BILLING_ENABLED kill switch leaves this page read-only.
 */
export default function BillingSettings() {
  const [status, setStatus] = useState<BillingStatusPayload | null>(null);
  const [statusFailed, setStatusFailed] = useState(false);
  const [usage, setUsage] = useState<UsagePayload | null>(null);
  const [usageFailed, setUsageFailed] = useState(false);
  const [overview, setOverview] = useState<BillingOverview | null>(null);
  const [overviewFailed, setOverviewFailed] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Back from Stripe restores the page mid-"Opening…".
  useResetOnPageShow(() => setBusy(null));

  const loadOverview = useCallback(async () => {
    try {
      setOverview(await fetchOverview());
      setOverviewFailed(false);
    } catch {
      setOverviewFailed(true);
    }
  }, []);

  useEffect(() => {
    // A failed status call is billing "off" as far as this page goes: no buttons.
    fetch('/api/billing/status')
      .then(okJson)
      .then(setStatus)
      .catch(() => {
        setStatus({ action: 'none' });
        setStatusFailed(true);
      });
    fetch('/api/me/usage')
      .then(okJson)
      .then(setUsage)
      .catch(() => setUsageFailed(true));
    void loadOverview();

    // Back from a Stripe screen: say what changed once, then drop the query.
    const message = updatedNotice(new URLSearchParams(window.location.search).get('updated'));
    if (message) {
      setNotice(message);
      window.history.replaceState(null, '', window.location.pathname);
    }
  }, [loadOverview]);

  /** For actions that leave the page: the busy state stays on while it navigates. */
  const go = (key: string, fn: () => Promise<void>) => {
    setBusy(key);
    setError(null);
    fn().catch((err: unknown) => {
      setError(err instanceof Error ? err.message : 'Something went wrong.');
      setBusy(null);
    });
  };

  const resume = () => {
    setBusy('resume');
    setError(null);
    resumeSubscription()
      .then(() => loadOverview())
      .catch((err: unknown) => setError(err instanceof Error ? err.message : 'Something went wrong.'))
      .finally(() => setBusy(null));
  };

  const canManage = status?.action === 'manage';
  const sub = overview?.subscription ?? null;

  return (
    <SettingsShell
      crumbs={[{ label: 'Settings' }, { label: 'Account' }]}
      railLabel="Account"
      items={ACCOUNT_RAIL}
      active="billing"
    >
      {notice && (
        <p
          role="status"
          className="rounded-[12px] bg-note-green px-4 py-[10px] text-[12.5px] font-semibold text-note-green-text"
        >
          {notice}
        </p>
      )}
      {error && (
        <p role="alert" className="rounded-[12px] bg-[#FFF5F5] px-4 py-[10px] text-[12.5px] font-semibold text-[#B23A52]">
          {error}
        </p>
      )}

      <PlanSummary
        status={status}
        usage={usage}
        usageFailed={usageFailed}
        overview={overview}
        busy={busy}
        go={go}
        onResume={resume}
      />

      {(statusFailed || overviewFailed) && (
        <p className="px-1 text-[12px] text-stiko-muted">
          Billing details are unavailable right now. Try again in a moment.
        </p>
      )}

      {overview?.customer && sub && (
        <PaymentMethodCard overview={overview} canManage={canManage} busy={busy} go={go} />
      )}
      {overview?.customer && <BillingHistory overview={overview} />}
      {canManage && sub && !sub.cancelAtPeriodEnd && (
        <CancelSubscription periodEnd={periodEnd(sub)} usage={usage} onCancelled={() => void loadOverview()} />
      )}
    </SettingsShell>
  );
}
```

- [ ] **Step 2: Type-check, lint and run the tests**

Run: `npx tsc --noEmit && npx next lint --file app/settings/billing/page.tsx && npm test 2>&1 | tail -3`
Expected: no tsc output, `✔ No ESLint warnings or errors`, `# fail 0`.

- [ ] **Step 3: Commit**

```bash
git add app/settings/billing/page.tsx
git commit -m "$(cat <<'EOF'
feat(billing): compose the new Plan & billing page

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
EOF
)"
```

---

### Task 11: Entry points: avatar menu and pricing page

**Files:**
- Modify: `components/shell/BillingActions.tsx`, `app/pricing/page.tsx`

**Interfaces:**
- Consumes: nothing new.
- Produces: no portal calls remain outside Settings. `openPortal` is used only by `components/billing/settings/*`.

- [ ] **Step 1: Avatar menu: drop the portal buttons**

The account menu already has a "Plan & billing" link (`components/shell/AvatarMenu.tsx`, `MenuLink href="/settings/billing"`), so `BillingActions` keeps only the Upgrade block.

In `components/shell/BillingActions.tsx`:

1. Change `import { startCheckout, openPortal, useResetOnPageShow } from '@/components/billing/checkout';` to `import { startCheckout, useResetOnPageShow } from '@/components/billing/checkout';`
2. Replace the doc comment `Upgrade / Manage billing in the account menu. Both hand off to a Stripe page by following the URL the server returns.` with `Upgrade in the account menu. Managing a subscription (card, invoices, cancel) lives in Settings → Plan & billing, which the menu links to just below.`
3. Change `if (!status || status.action === 'none') return null;` to `if (!status || status.action !== 'upgrade') return null;`
4. Delete the whole `if (status.action === 'manage') { … }` block.
5. Delete the `{status.hasBillingHistory && ( <button …>Billing history</button> )}` block.
6. Delete the now-unused `MenuButton` function.

- [ ] **Step 2: Pricing page: Manage billing goes to Settings**

In `app/pricing/page.tsx`:

1. Remove `openPortal,` from the `@/components/billing/checkout` import list.
2. Replace

```tsx
            <button
              type="button"
              className="font-semibold text-white/80 underline-offset-2 hover:text-white hover:underline disabled:opacity-60"
              disabled={busy}
              onClick={() => run(openPortal)}
            >
              Manage billing
            </button>
```

with

```tsx
            <Link
              href="/settings/billing"
              className="font-semibold text-white/80 underline-offset-2 hover:text-white hover:underline"
            >
              Manage billing
            </Link>
```

3. Replace

```tsx
        <button type="button" className={BTN_ON_DARK} disabled={busy} onClick={() => run(openPortal)}>
          {busy ? 'Opening…' : 'Manage billing'}
        </button>
```

with

```tsx
        <Link href="/settings/billing" className={BTN_ON_DARK}>
          Manage billing
        </Link>
```

- [ ] **Step 3: Confirm no stray portal callers remain**

Run: `grep -rn "openPortal" app components | grep -v "components/billing/"`
Expected: no output.

- [ ] **Step 4: Type-check, lint, test**

Run: `npx tsc --noEmit && npm run lint && npm test 2>&1 | tail -3`
Expected: clean, with `# fail 0`.

- [ ] **Step 5: Commit**

```bash
git add components/shell/BillingActions.tsx app/pricing/page.tsx
git commit -m "$(cat <<'EOF'
feat(billing): Manage billing now opens Settings → Plan & billing

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
EOF
)"
```

---

### Task 12: Browser check of every state

Real components and CSS, with stubbed billing data. **Read paths only:** the dev server's database is production.

**Files:** none committed. A temporary fallback page may be created and **must** be deleted (Step 2).

- [ ] **Step 1: Start the dev server**

Run (background): `cd /Users/user/Desktop/STIKO-main && npm run dev`
Wait until `Ready` appears in its output.

- [ ] **Step 2: Reach the page**

With chrome-devtools, open `http://localhost:3000/settings/billing`. If it redirects to `/login` (there is no signed-in local session), create the temporary file `app/login/billing-preview/page.tsx`:

```tsx
export { default } from '@/app/settings/billing/page';
```

Then use `http://localhost:3000/login/billing-preview` instead. `/login` is a public prefix in `lib/routeAccess.ts`. **Delete this file before Task 13**, and confirm with `git status --short app/login`.

- [ ] **Step 3: Stub the data per state**

Navigate with an `initScript` that defines `FIX` (below) and then this stub:

```js
const realFetch = window.fetch;
window.fetch = function (input, init) {
  const url = typeof input === 'string' ? input : (input && input.url) || '';
  const reply = (body, status = 200) =>
    Promise.resolve(new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } }));
  if (url.includes('/api/billing/status')) return reply(FIX.status);
  if (url.includes('/api/me/usage')) return reply(FIX.usage);
  if (url.includes('/api/billing/overview')) return reply(FIX.overview);
  if (url.includes('/api/billing/invoices')) return reply({ invoices: [FIX.olderInvoice], nextCursor: null });
  if (url.includes('/api/billing/cancel')) {
    FIX.overview = { ...FIX.overview, upcoming: null, subscription: { ...FIX.overview.subscription, cancelAtPeriodEnd: true, cancelAt: FIX.overview.subscription.renewsAt } };
    return reply({ subscription: FIX.overview.subscription });
  }
  if (url.includes('/api/billing/resume')) return reply({ subscription: FIX.overview.subscription });
  return realFetch.apply(this, arguments);
};
```

Shared pieces (paste above the stub, then set `FIX` per state):

```js
const GiB = 1024 ** 3;
const FREE = { id: 'free', label: 'Free', storageBytes: 2 * GiB, maxProjects: 2, maxPackagesPerProject: 2 };
const STANDARD = { id: 'standard', label: 'Standard', storageBytes: 100 * GiB, maxProjects: null, maxPackagesPerProject: null };
const PRICES = { month: { perMonth: '$20', note: 'Billed monthly' }, year: { perMonth: '$18', note: 'Billed $216 yearly' } };
const usage = (plan, bytes, count) => ({ plan, storage: { projectBytes: bytes, trashBytes: 0, totalBytes: bytes }, projects: { count, max: plan.maxProjects } });
const sub = (o = {}) => ({ status: 'active', interval: 'year', renewsAt: '2027-11-26T12:00:00.000Z', cancelAtPeriodEnd: false, cancelAt: null, ...o });
const inv = (o = {}) => ({ id: 'in_1', date: '2026-11-26T12:00:00.000Z', description: 'Standard · Yearly', status: 'paid', amountCents: 21600, currency: 'usd', pdfUrl: 'https://example.test/x.pdf', payUrl: null, transactionId: 'STK-7KQ2-M9XD-4HTP', ...o });
const overview = (o = {}) => ({ customer: true, subscription: sub(), card: { kind: 'card', label: 'Visa •••• 4242', expires: '08/2028' }, details: { name: 'Iftee Rahman', email: 'billing@example.test' }, upcoming: { amountCents: 21600, currency: 'usd', date: '2027-11-26T12:00:00.000Z' }, invoices: [inv(), inv({ id: 'in_0', date: '2026-11-03T12:00:00.000Z', description: 'Standard · Monthly', amountCents: 2000, transactionId: null })], nextCursor: 'in_0', failed: [], ...o });
const NONE = { customer: false, subscription: null, card: null, details: null, upcoming: null, invoices: [], nextCursor: null, failed: [] };
```

States (set `FIX` to each, with `olderInvoice: inv({ id: 'in_old', date: '2026-10-28T12:00:00.000Z', description: 'Standard · Monthly', amountCents: 2000 })`):

| # | State | `FIX.status` | `FIX.usage` | `FIX.overview` | What must show |
|---|---|---|---|---|---|
| 1 | Free, never paid | `{ action: 'upgrade', plan: 'free', limitsEnforced: true, prices: PRICES }` | `usage(FREE, 0.6*GiB, 1)` | `NONE` | 2 tiles, Upgrade banner with Monthly $20/mo and Yearly $18/mo, no other cards |
| 2 | Free, paid before | as 1 | as 1 | `overview({ subscription: null, card: null, upcoming: null })` | Upgrade banner, Billing history only (no Payment, no Cancel) |
| 3 | Standard monthly | `{ action: 'manage', plan: 'standard', limitsEnforced: true, prices: PRICES }` | `usage(STANDARD, 14.2*GiB, 7)` | `overview({ subscription: sub({ interval: 'month' }), upcoming: { amountCents: 2000, currency: 'usd', date: '2026-12-26T12:00:00.000Z' } })` | 4 tiles, "Standard (Monthly)", Switch to yearly with a SAVE $24 tag, Payment, History with an Upcoming row, Cancel |
| 4 | Standard yearly | as 3 | as 3 | `overview()` | No banner; Upcoming $216.00; STK ID under the first paid row; Show more loads `in_old` |
| 5 | Cancelling | as 3 | as 3 | `overview({ upcoming: null, subscription: sub({ cancelAtPeriodEnd: true, cancelAt: '2027-11-26T12:00:00.000Z' }) })` | "Ends on" tile, Next invoice "None", "Standard ends on Nov 26, 2027" with Resume, no Cancel row, no Upcoming row |
| 6 | Payment failed | as 3 | as 3 | `overview({ subscription: sub({ status: 'past_due', interval: 'month' }) })` | Red "Your last payment failed" with Update card, even though monthly |
| 7 | Granted | `{ action: 'none', plan: 'standard', limitsEnforced: true }` | `usage(STANDARD, 3*GiB, 4)` | `NONE` | 2 tiles, "Standard, provided by Stiko", nothing else |
| 8 | Billing off, paying | `{ action: 'none', plan: 'standard', limitsEnforced: false }` | as 3 | `overview()` | Tiles, Payment and History, and **no buttons anywhere**, no Cancel |
| 9 | Partial failure | as 3 | as 3 | `overview({ card: null, details: null, failed: ['card'] })` | "Couldn't load your card." and "Couldn't load your billing details."; History still shows |

- [ ] **Step 4: Exercise the dialog and the notice**

- In state 3, click **Cancel subscription**. The dialog shows the yellow warning: "You have 7 projects and are using 14.2 GB. On Free you can't create projects until you have fewer than 2, or upload until you're under 2 GB." Focus is on **Keep Standard**. Escape closes it. Reopen, pick "Too expensive", confirm, and the page reloads into state 5's look.
- Navigate to `…?updated=card`. The green "Card updated." line shows, and the address bar drops `?updated=card`.

- [ ] **Step 5: Check every state at two widths**

For each state, at 1280×900 and at 390×844 (`emulate` or `resize_page`):
- Take a screenshot.
- `evaluate_script`: `document.documentElement.scrollWidth <= window.innerWidth` must be `true` (no horizontal scroll).
- `list_console_messages`: no errors from `/settings/billing` code. Errors from unstubbed shell endpoints (for example `/api/notifications`) don't count.

Save screenshots to `/private/tmp/claude-501/-Users-user-Desktop-STIKO-main/9a08dd59-bde1-4b3b-b8a6-c6cb17538d80/scratchpad/billing-screens/` and list the full paths in the report.

- [ ] **Step 6: Clean up**

Stop the dev server. Delete `app/login/billing-preview/page.tsx` if it was created. Run `git status --short | grep -v '^??'` and expect no output. Run `git status --short app/login` and expect no output.

Any visual fix found here gets its own commit, with explicit paths, in the file it belongs to.

---

### Task 13: Final verification, docs and handoff

**Files:**
- Modify: `docs/superpowers/specs/2026-12-01-plan-billing-page-design.md` (status line)
- Memory: `/Users/user/.claude/projects/-Users-user-Desktop-STIKO-main/memory/stiko-plan-billing-page.md` and its `MEMORY.md` line

- [ ] **Step 1: Full verification**

Run: `cd /Users/user/Desktop/STIKO-main && npm test 2>&1 | tail -4 && npx tsc --noEmit && npm run lint && npm run build 2>&1 | tail -15`
Expected: `# fail 0`, no tsc output, `✔ No ESLint warnings or errors`, and a successful build listing `/api/billing/overview`, `/api/billing/invoices`, `/api/billing/cancel` and `/api/billing/resume`.

Run: `cd $H && for f in check-overview check-actions check-portal; do node --import ./register.mjs $f.mjs || break; done`
Expected: `all passed` three times.

- [ ] **Step 2: Update the spec's status line**

In the spec, replace `Status: approved in conversation; not built.` with `Status: built on feature/plan-billing-page; sandbox-verified; not yet on production.` If check-portal printed `customer_update FELL BACK`, add the sentence `Edit details opens the portal home: Stripe refused the customer_update flow in the sandbox.`

```bash
git add docs/superpowers/specs/2026-12-01-plan-billing-page-design.md
git commit -m "$(cat <<'EOF'
docs(spec): Plan & billing page status

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
EOF
)"
```

- [ ] **Step 3: Update memory**

Rewrite the body of `stiko-plan-billing-page.md` to record: the HEAD commit, that it's built but not merged, the test counts, the sandbox results (including the two NOTE lines), and that it was never opened on production. Update its `MEMORY.md` line to match.

- [ ] **Step 4: Hand the user one paste block**

For the VS Code terminal, in `STIKO-main`:

```bash
git checkout main && git pull --ff-only && git merge --no-ff feature/plan-billing-page -m "merge: Plan & billing page with card, invoices, cancel" && git push origin main && git branch -d feature/plan-billing-page
```

Rollback: `git revert -m 1 HEAD && git push origin main`. No migration is needed, and no env or Stripe dashboard change. After it deploys, the user opens Settings → Plan & billing on a paying account and checks the card, invoices and Upcoming row against Stripe.
