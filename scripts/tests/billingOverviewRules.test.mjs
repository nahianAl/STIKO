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
  // Local noon, so the day reads the same in every time zone.
  assert.equal(formatBillingDate(new Date(2027, 10, 26, 12).toISOString()), 'Nov 26, 2027');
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
