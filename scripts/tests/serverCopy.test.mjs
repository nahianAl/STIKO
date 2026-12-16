import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  COPY_CLAIM_STALE_MS, COPY_MAX_ATTEMPTS, COPY_POLL_INTERVAL_MS, COPY_WAIT_LIMIT_MS, LARGE_COPY_WAIT_LIMIT_MS,
  copyCapLikePattern, copyClaimDecision, copyClaimId, copyExpected, copyMonthlyCap, copyPollStep,
  isCopyClaimId, isServerCopyFilename, parseServerCopyFormats, serverCopyEnabled, serverCopyFormatOf,
  serverCopyKey, skipsBrowser,
} from '../../lib/serverCopy.ts';

const NOW = new Date('2026-12-13T10:00:00.000Z');
const ago = (ms) => new Date(NOW.getTime() - ms);

test('the formats are STEP, IGES and BREP, by extension', () => {
  for (const [name, format] of [
    ['a.STEP', 'step'], ['a.stp', 'step'], ['b.igs', 'iges'], ['b.IGES', 'iges'], ['c.brep', 'brep'],
    ['d.glb', null], ['e.sldprt', null], ['x.constructor', null], ['noext', null],
  ]) {
    assert.equal(serverCopyFormatOf(name), format, name);
    assert.equal(isServerCopyFilename(name), format !== null, name);
  }
});

test('the switch is a lenient list of the canonical names; unset or empty is off', () => {
  assert.deepEqual(parseServerCopyFormats(undefined), []);
  assert.deepEqual(parseServerCopyFormats(''), []);
  assert.deepEqual(parseServerCopyFormats('step,iges,brep'), ['step', 'iges', 'brep']);
  assert.deepEqual(parseServerCopyFormats(' STEP ; brep | step '), ['step', 'brep']);
  assert.deepEqual(parseServerCopyFormats('stp,igs,catpart'), []);
  assert.equal(serverCopyEnabled('x.stp', 'step'), true);
  assert.equal(serverCopyEnabled('x.igs', 'step'), false);
  assert.equal(serverCopyEnabled('x.step', undefined), false);
  assert.equal(serverCopyEnabled('x.glb', 'step,iges,brep'), false);
});

test('copy claims', () => {
  assert.equal(COPY_CLAIM_STALE_MS, 1_800_000);
  assert.equal(COPY_MAX_ATTEMPTS, 3);
  assert.equal(copyClaimId(2, NOW), 'copy:2:2026-12-13T10:00:00.000Z');
  assert.equal(isCopyClaimId(copyClaimId(1, NOW)), true);
  assert.equal(isCopyClaimId('cad:1:2026-12-13T10:00:00.000Z'), false);
  assert.equal(isCopyClaimId(null), false);
});

test('a row that never had a copy claim is claimed, whatever its old status', () => {
  for (const [status, jobId] of [
    [null, null], ['pending', null], ['failed', 'cloudconvert-job-1'], ['completed', 'abc'], ['processing', 'abc'],
  ]) {
    assert.deepEqual(copyClaimDecision(status, jobId, NOW), { kind: 'claim', attempt: 1 }, `${status} ${jobId}`);
  }
});

test('copy claims wait, go stale, give up and stay final', () => {
  assert.deepEqual(copyClaimDecision('processing', copyClaimId(1, ago(60_000)), NOW), { kind: 'wait' });
  assert.deepEqual(copyClaimDecision('processing', copyClaimId(1, ago(COPY_CLAIM_STALE_MS + 1)), NOW), { kind: 'claim', attempt: 2 });
  assert.deepEqual(copyClaimDecision('processing', copyClaimId(3, ago(COPY_CLAIM_STALE_MS + 1)), NOW), { kind: 'give-up' });
  assert.deepEqual(copyClaimDecision('failed', copyClaimId(1, ago(60_000)), NOW), { kind: 'final' });
});

test('the cap, its pattern and the key', () => {
  assert.equal(copyMonthlyCap(undefined), 1000);
  assert.equal(copyMonthlyCap('25'), 25);
  assert.equal(copyMonthlyCap('x'), 1000);
  assert.equal(copyCapLikePattern(NOW), 'copy:%:2026-12-%');
  assert.equal(serverCopyKey('a/b/part.step'), 'a/b/part.step.glb');
});

test('a start answer expects a copy only when one exists or is being made', () => {
  assert.equal(copyExpected(true, { conversionStatus: 'processing', convertedStorageKey: null }), true);
  assert.equal(copyExpected(true, { conversionStatus: null, convertedStorageKey: 'k.glb' }), true);
  assert.equal(copyExpected(true, { conversionStatus: null, convertedStorageKey: null, reason: 'capped' }), false);
  assert.equal(copyExpected(false, { conversionStatus: 'processing', convertedStorageKey: null }), false);
  assert.equal(copyExpected(true, null), false);
  assert.equal(copyExpected(true, { conversionStatus: 'failed', convertedStorageKey: null }), false);
});

test('while a copy is expected: swap before the model shows or after the browser failed, never over a shown model', () => {
  const t = NOW.getTime();
  assert.equal(COPY_POLL_INTERVAL_MS, 3000);
  assert.equal(COPY_WAIT_LIMIT_MS, 300_000);
  assert.equal(copyPollStep('completed', 'k.glb', true, null, t), 'stop');
  assert.equal(copyPollStep('processing', null, true, null, t), 'stop');
  assert.equal(copyPollStep('completed', 'k.glb', false, null, t), 'swap');
  assert.equal(copyPollStep('completed', 'k.glb', false, t, t + 1), 'swap');
  assert.equal(copyPollStep('failed', null, false, null, t), 'stop');
  assert.equal(copyPollStep('failed', null, false, t, t + 1), 'show-failed');
  assert.equal(copyPollStep(null, null, false, null, t), 'stop');
  assert.equal(copyPollStep(null, null, false, t, t + 1), 'show-failed');
  assert.equal(copyPollStep('processing', null, false, null, t + 10 * COPY_WAIT_LIMIT_MS), 'wait');
  assert.equal(copyPollStep('processing', null, false, t, t + COPY_WAIT_LIMIT_MS - 1), 'wait');
  assert.equal(copyPollStep('processing', null, false, t, t + COPY_WAIT_LIMIT_MS), 'show-slow');
});

test('a STEP, IGES or BREP file over 100 MB with no copy skips the browser, whether or not copies are on', () => {
  const MIB = 1024 * 1024;
  const saved = process.env.SERVER_COPY_FORMATS;
  delete process.env.SERVER_COPY_FORMATS;
  try {
    for (const name of ['a.step', 'a.STP', 'b.igs', 'b.iges', 'c.brep']) {
      assert.equal(skipsBrowser(name, 100 * MIB + 1, null), true, name);
      assert.equal(skipsBrowser(name, 100 * MIB, null), false, name);
      assert.equal(skipsBrowser(name, 300 * MIB, 'k.glb'), false, name);
    }
    for (const name of ['d.glb', 'e.obj', 'f.pdf', 'g.sldprt']) {
      assert.equal(skipsBrowser(name, 300 * MIB, null), false, name);
    }
    process.env.SERVER_COPY_FORMATS = 'step';
    assert.equal(skipsBrowser('c.brep', 300 * MIB, null), true, 'brep with only step switched on');
    assert.equal(skipsBrowser('a.step', 300 * MIB, null), true, 'step with step switched on');
  } finally {
    if (saved === undefined) delete process.env.SERVER_COPY_FORMATS;
    else process.env.SERVER_COPY_FORMATS = saved;
  }
});

test('a file that skipped the browser waits 15 minutes before "still preparing"', () => {
  const t = NOW.getTime();
  const L = LARGE_COPY_WAIT_LIMIT_MS;
  assert.equal(L, 900_000);
  assert.equal(copyPollStep('processing', null, false, t, t + COPY_WAIT_LIMIT_MS, L), 'wait');
  assert.equal(copyPollStep('processing', null, false, t, t + L - 1, L), 'wait');
  assert.equal(copyPollStep('processing', null, false, t, t + L, L), 'show-slow');
  assert.equal(copyPollStep('completed', 'k.glb', false, t, t + 1, L), 'swap');
  assert.equal(copyPollStep('failed', null, false, t, t + 1, L), 'show-failed');
  assert.equal(copyPollStep(null, null, false, t, t + 1, L), 'show-failed');
});
