import { test } from 'node:test';
import assert from 'node:assert/strict';
import { routeDecision, loginRedirectPath } from '../../lib/routeAccess.ts';

// The live bug this module was extracted to fix: the recovery pages were not
// public, so the people who need them — signed-out people — were bounced to
// /login, including everyone arriving from a reset email.
test('password recovery pages are reachable while signed out', () => {
  assert.equal(routeDecision('/forgot-password', false), 'pass');
  assert.equal(routeDecision('/reset-password/3f1c2a', false), 'pass');
});

test('the email-code page is reachable while signed out', () => {
  assert.equal(routeDecision('/verify-email', false), 'pass');
});

test('sign-in, sign-up and invitation pages are public', () => {
  for (const p of ['/login', '/signup', '/invite/abc', '/api/invite/abc', '/api/auth/workos/sign-in']) {
    assert.equal(routeDecision(p, false), 'pass', p);
  }
});

// The trailing slash on '/api/invite/' is load-bearing: '/api/invites' is the
// pending-invite roster and revoke endpoint, and startsWith('/api/invite')
// would open it to anyone.
test('the invite management API is NOT public', () => {
  assert.equal(routeDecision('/api/invites', false), 'login');
});

test('package views are public; their handlers check access themselves', () => {
  assert.equal(routeDecision('/portal/abc', false), 'pass');
});

test('the cron route is exempt by exact match only', () => {
  assert.equal(routeDecision('/api/cron/purge-trash', false), 'pass');
  assert.equal(routeDecision('/api/cron/purge-trash-everything', false), 'login');
});

test('everything else needs a session', () => {
  assert.equal(routeDecision('/', false), 'login');
  assert.equal(routeDecision('/settings/account', false), 'login');
  assert.equal(routeDecision('/api/projects', false), 'login');
});

test('a signed-in visitor passes everywhere', () => {
  for (const p of ['/', '/settings/account', '/api/invites', '/forgot-password']) {
    assert.equal(routeDecision(p, true), 'pass', p);
  }
});

test('the login redirect carries the requested path', () => {
  assert.equal(loginRedirectPath('/settings/account'), '/login?callbackUrl=%2Fsettings%2Faccount');
});

// The DWG/DXF converter is its own Vercel project (converter/), called server-to-server at
// CAD_CONVERTER_URL. The main app serves nothing at this path, so it gets no exemption.
test('the old drawing converter path has no exemption', () => {
  assert.equal(routeDecision('/api/convert_drawing', false), 'login');
});

test('the CAD worker callback is public; its handler checks the token itself', () => {
  assert.equal(routeDecision('/api/conversions/cad-callback', false), 'pass');
  assert.equal(routeDecision('/api/conversions/other', false), 'login');
});

// Stripe has no session. Only the webhook is exempt — checkout and the billing
// portal must stay behind sign-in.
test('the Stripe webhook is public, the rest of billing is not', () => {
  assert.equal(routeDecision('/api/billing/webhook', false), 'pass');
  assert.equal(routeDecision('/api/billing/checkout', false), 'login');
  assert.equal(routeDecision('/api/billing/portal', false), 'login');
  assert.equal(routeDecision('/api/billing/webhook-other', false), 'login');
});

test('/pricing is public, exactly', () => {
  assert.equal(routeDecision('/pricing', false), 'pass');
  assert.equal(routeDecision('/pricing-admin', false), 'login');
  assert.equal(routeDecision('/pricingx', false), 'login');
});

test('the /pricing nav logo loads for a signed-out visitor, exactly', () => {
  assert.equal(routeDecision('/marketing/stiko-logo.svg', false), 'pass');
  assert.equal(routeDecision('/marketing/other.svg', false), 'login');
  assert.equal(routeDecision('/marketing', false), 'login');
});

// A mail client fetching an email's images is never signed in. Without this
// the logo and banner in every email were redirected to /login and broke.
test('the two email images load signed out, exactly', () => {
  assert.equal(routeDecision('/email/logo-mark-white.png', false), 'pass');
  assert.equal(routeDecision('/email/banner-leaf.png', false), 'pass');
  assert.equal(routeDecision('/email/other.png', false), 'login');
  assert.equal(routeDecision('/email', false), 'login');
  assert.equal(routeDecision('/email/', false), 'login');
});

test('/api/geo is public, exactly', () => {
  assert.equal(routeDecision('/api/geo', false), 'pass');
  assert.equal(routeDecision('/api/geography', false), 'login');
});

test('only the browser crash report is open; the app’s own reports need a session', () => {
  assert.equal(routeDecision('/api/client-reports/crash', false), 'pass');
  assert.equal(routeDecision('/api/client-reports', false), 'login');
  assert.equal(routeDecision('/api/client-reports/crash/x', false), 'login');
});

test('the copy worker callback is public by exact path; its handler checks the token itself', () => {
  assert.equal(routeDecision('/api/conversions/copy-callback', false), 'pass');
  assert.equal(routeDecision('/api/conversions/copy-callback-other', false), 'login');
  assert.equal(routeDecision('/api/conversions/copy-callback/x', false), 'login');
});
