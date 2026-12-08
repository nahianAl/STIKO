import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  autoStartDecision, cleanPackageName, healedStep, isOnStepPage, marksOnWelcome, nextStepAfter,
  pageForStep, pathForStep, showsOffRouteBar, stepCompletedProperties, walkthroughEnabled,
  walkthroughPayload, STEP_KEYS, WALKTHROUGH_PACKAGE_NAME,
} from '../../lib/walkthrough/rules.ts';
import { stripForbidden } from '../../lib/analytics/events.ts';

test('only the exact value "on" turns the walkthrough on', () => {
  assert.equal(walkthroughEnabled('on'), true);
  for (const v of [undefined, '', 'ON', 'true', '1', 'off']) assert.equal(walkthroughEnabled(v), false);
});

test('only the full /welcome variant is offered the walkthrough', () => {
  assert.equal(marksOnWelcome('full'), true);
  assert.equal(marksOnWelcome('role'), false);
  assert.equal(marksOnWelcome('company'), false);
});

test('auto-start: a new owner starts, an owner with projects is retired, the rest are left alone', () => {
  assert.equal(autoStartDecision({ status: 'active', started: false, ownedProjects: 0 }), 'start');
  assert.equal(autoStartDecision({ status: 'active', started: false, ownedProjects: 1 }), 'retire');
  assert.equal(autoStartDecision({ status: 'active', started: true, ownedProjects: 3 }), 'none');
  assert.equal(autoStartDecision({ status: null, started: false, ownedProjects: 0 }), 'none');
  assert.equal(autoStartDecision({ status: 'finished', started: true, ownedProjects: 0 }), 'none');
  assert.equal(autoStartDecision({ status: 'skipped', started: false, ownedProjects: 0 }), 'none');
});

test('a plain step completes only when it is the current one', () => {
  for (const s of [2, 4, 5, 6, 7]) assert.equal(nextStepAfter(s, s), s + 1);
  assert.equal(nextStepAfter(4, 2), null, 'a stale tab finishing step 2 again');
  assert.equal(nextStepAfter(4, 5), null, 'a step from the future');
  assert.equal(nextStepAfter(null, 2), null);
});

test('steps 1, 3 and 8 have routes of their own and are refused as plain steps', () => {
  for (const s of [1, 3, 8]) assert.equal(nextStepAfter(s, s), null);
});

test('each step lives on one page', () => {
  assert.deepEqual(
    [1, 2, 3, 4, 5, 6, 7, 8, 9].map(pageForStep),
    ['dashboard', 'dashboard', 'upload', 'viewer', 'viewer', 'viewer', 'viewer', 'viewer', 'dashboard'],
  );
});

test('the path for a step names the walkthrough project or package', () => {
  const ids = { projectId: 'p 1', portalId: 'po1' };
  assert.equal(pathForStep(1, ids), '/');
  assert.equal(pathForStep(3, ids), '/new?project=p%201');
  assert.equal(pathForStep(6, ids), '/portal/po1');
  assert.equal(pathForStep(6, { projectId: 'p', portalId: null }), '/', 'no package yet: the dashboard');
});

test('the upload step is only on /new for the walkthrough project', () => {
  const ids = { projectId: 'p1', portalId: null };
  assert.equal(isOnStepPage(3, '/new', '?project=p1', ids), true);
  assert.equal(isOnStepPage(3, '/new', '?project=other', ids), false);
  assert.equal(isOnStepPage(3, '/new', '', ids), false);
  assert.equal(isOnStepPage(3, '/', '', ids), false);
});

test('viewer steps are only on the walkthrough package itself, not its settings', () => {
  const ids = { projectId: 'p1', portalId: 'po1' };
  assert.equal(isOnStepPage(5, '/portal/po1', '?submission=v&file=f', ids), true);
  assert.equal(isOnStepPage(5, '/portal/po1/settings', '', ids), false);
  assert.equal(isOnStepPage(5, '/portal/other', '', ids), false);
  assert.equal(isOnStepPage(1, '/', '', ids), true);
  assert.equal(isOnStepPage(1, '/settings/account', '', ids), false);
});

test('the off-route bar never shows on sign-in, sign-up or /welcome', () => {
  for (const p of ['/', '/new', '/pricing', '/portal/x', '/portal/x/settings', '/settings/account']) {
    assert.equal(showsOffRouteBar(p), true, p);
  }
  for (const p of ['/login', '/signup', '/welcome', '/invite/abc', '/billing/success', '/verify-email']) {
    assert.equal(showsOffRouteBar(p), false, p);
  }
});

test('a step whose project or package has gone falls back to recreate it', () => {
  assert.equal(healedStep(5, { projectLive: true, packageLive: true }), 5);
  assert.equal(healedStep(5, { projectLive: true, packageLive: false }), 3);
  assert.equal(healedStep(5, { projectLive: false, packageLive: false }), 1);
  assert.equal(healedStep(3, { projectLive: true, packageLive: false }), 3);
  assert.equal(healedStep(2, { projectLive: false, packageLive: false }), 1);
  assert.equal(healedStep(1, { projectLive: false, packageLive: false }), 1);
  assert.equal(healedStep(null, { projectLive: false, packageLive: false }), null);
});

test('the payload hides everything but the video link when the switch is off', () => {
  const row = { status: 'active', step: 4, startedAt: '2026-12-07T00:00:00Z', projectId: 'p', portalId: 'po' };
  assert.deepEqual(walkthroughPayload(false, row, 'https://v.test'), {
    enabled: false, status: null, step: null, started: false, projectId: null, portalId: null, videoUrl: 'https://v.test',
  });
  assert.deepEqual(walkthroughPayload(true, row, null), {
    enabled: true, status: 'active', step: 4, started: true, projectId: 'p', portalId: 'po', videoUrl: null,
  });
  assert.equal(walkthroughPayload(true, null, null).status, null, 'no row (deleted account): nothing');
});

test('a finished walkthrough reports no step and no ids', () => {
  const row = { status: 'finished', step: 8, startedAt: new Date(), projectId: 'p', portalId: 'po' };
  const out = walkthroughPayload(true, row, null);
  assert.equal(out.status, 'finished');
  assert.equal(out.step, null);
  assert.equal(out.projectId, null);
  assert.equal(out.portalId, null);
});

test('step analytics use step_key, which the analytics scrubber keeps', () => {
  const props = stepCompletedProperties(5, true, false);
  assert.deepEqual(props, { step: 5, step_key: 'markup', skipped: true, auto_skipped: false });
  assert.deepEqual(stripForbidden(props), props);
  assert.deepEqual(stripForbidden({ step_name: 'markup' }), {}, 'why it is not called step_name');
  for (let s = 1; s <= 9; s += 1) assert.match(STEP_KEYS[s], /^[a-z_]+$/);
});

test('a typed package name is kept, trimmed and capped; a blank one falls back', () => {
  assert.equal(cleanPackageName('  Lobby  '), 'Lobby');
  assert.equal(cleanPackageName(''), WALKTHROUGH_PACKAGE_NAME);
  assert.equal(cleanPackageName(42), WALKTHROUGH_PACKAGE_NAME);
  assert.equal(cleanPackageName('x'.repeat(300)).length, 120);
});
