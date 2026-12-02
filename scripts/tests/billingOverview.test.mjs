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

test("Stripe's brand 'unknown' reads like a missing brand", () => {
  assert.deepEqual(
    paymentMethodSummary({ type: 'card', card: { brand: 'unknown', last4: '4242', exp_month: 3, exp_year: 2030 } }),
    { kind: 'card', label: 'Card •••• 4242', expires: '03/2030' }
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
