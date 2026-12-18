import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  BROWSER_FALLBACK_MAX_BYTES, COPY_CLAIM_STALE_MS, COPY_MAX_ATTEMPTS, COPY_POLL_INTERVAL_MS, COPY_WAIT_LIMIT_MS, LARGE_COPY_WAIT_LIMIT_MS,
  GLTF_COPY_FORMATS, MESH_COPY_FORMATS, SERVER_COPY_FORMAT_ORDER,
  copyCapLikePattern, copyClaimDecision, copyClaimId, copyExpected, copyFamilyOf, copyMonthlyCap, copyPollStep,
  isCopyClaimId, isServerCopyFilename, noCopyOutcome, parseServerCopyFormats, serverCopyEnabled, serverCopyFormatOf,
  serverCopyKey, serverMakesCopy, skipsBrowser, wantsServerCopy,
} from '../../lib/serverCopy.ts';

const MIB = 1024 * 1024;
const NOW = new Date('2026-12-13T10:00:00.000Z');
const ago = (ms) => new Date(NOW.getTime() - ms);

test('the formats are STEP, IGES, BREP, the eight mesh formats, GLB and glTF, by extension', () => {
  for (const [name, format] of [
    ['a.STEP', 'step'], ['a.stp', 'step'], ['b.igs', 'iges'], ['b.IGES', 'iges'], ['c.brep', 'brep'],
    ['m.obj', 'obj'], ['m.FBX', 'fbx'], ['m.3mf', '3mf'], ['m.stl', 'stl'], ['m.ply', 'ply'],
    ['m.dae', 'dae'], ['m.3DS', '3ds'], ['m.3dm', '3dm'],
    ['d.glb', 'glb'], ['d.GLB', 'glb'], ['d.gltf', 'gltf'], ['e.sldprt', null], ['x.constructor', null], ['noext', null], ['.obj', null],
    ['.glb', null], ['d.glb.zip', null],
  ]) {
    assert.equal(serverCopyFormatOf(name), format, name);
    assert.equal(isServerCopyFilename(name), format !== null, name);
  }
  assert.deepEqual([...MESH_COPY_FORMATS], ['obj', 'fbx', '3mf', 'stl', 'ply', 'dae', '3ds', '3dm']);
  assert.deepEqual([...GLTF_COPY_FORMATS], ['glb', 'gltf']);
  assert.deepEqual([...SERVER_COPY_FORMAT_ORDER], ['step', 'iges', 'brep', 'obj', 'fbx', '3mf', 'stl', 'ply', 'dae', '3ds', '3dm', 'glb', 'gltf']);
});

test('families: STEP, IGES and BREP are cad; the eight are mesh; GLB and glTF are gltf', () => {
  for (const f of ['step', 'iges', 'brep']) assert.equal(copyFamilyOf(f), 'cad', f);
  for (const f of MESH_COPY_FORMATS) assert.equal(copyFamilyOf(f), 'mesh', f);
  for (const f of GLTF_COPY_FORMATS) assert.equal(copyFamilyOf(f), 'gltf', f);
});

test('a cad file wants a copy at every size; a mesh, GLB or glTF file only over 100 MiB', () => {
  for (const name of ['a.step', 'b.igs', 'c.brep']) {
    assert.equal(wantsServerCopy(name, 1), true, name);
    assert.equal(wantsServerCopy(name, 300 * MIB), true, name);
  }
  for (const name of ['m.obj', 'm.fbx', 'm.3mf', 'm.stl', 'm.ply', 'm.dae', 'm.3ds', 'm.3dm', 'd.glb', 'd.gltf']) {
    assert.equal(wantsServerCopy(name, 100 * MIB), false, name);
    assert.equal(wantsServerCopy(name, 100 * MIB + 1), true, name);
  }
  for (const name of ['e.sldprt', 'f.pdf']) assert.equal(wantsServerCopy(name, 300 * MIB), false, name);
});

test('no copy coming: cad files fail; mesh files open in the browser unless their copy failed for good', () => {
  const size = 150 * MIB; // under the browser ceiling: these assertions are about the answer, not the size
  const failed = { conversionStatus: 'failed', convertedStorageKey: null };
  const capped = { conversionStatus: null, convertedStorageKey: null, reason: 'capped' };
  const disabled = { conversionStatus: null, convertedStorageKey: null, reason: 'disabled' };
  assert.equal(noCopyOutcome('a.step', size, true, failed), 'failed');
  assert.equal(noCopyOutcome('a.step', size, false, disabled), 'failed');
  assert.equal(noCopyOutcome('a.step', size, false, null), 'failed');
  assert.equal(noCopyOutcome('m.obj', size, true, failed), 'failed');
  assert.equal(noCopyOutcome('m.obj', size, true, capped), 'browser');
  assert.equal(noCopyOutcome('m.obj', size, false, disabled), 'browser');
  assert.equal(noCopyOutcome('m.obj', size, false, { conversionStatus: null, convertedStorageKey: null, reason: 'retry' }), 'browser');
  assert.equal(noCopyOutcome('m.obj', size, false, null), 'browser');
  assert.equal(noCopyOutcome('m.stl', size, false, failed), 'browser'); // not an answer from the route: no verdict
});

test('the browser ceiling is 210 MiB: the 200 MB promise plus the tiers\' hidden buffer', () => {
  assert.equal(BROWSER_FALLBACK_MAX_BYTES, 210 * 1024 * 1024);
});

test('a mesh file with no copy coming opens in the browser up to the ceiling, and fails above it', () => {
  const at = BROWSER_FALLBACK_MAX_BYTES;
  const answers = {
    capped: [true, { conversionStatus: null, convertedStorageKey: null, reason: 'capped' }],
    retry: [false, { conversionStatus: null, convertedStorageKey: null, reason: 'retry' }],
    'not-configured': [false, { conversionStatus: null, convertedStorageKey: null, reason: 'not-configured' }],
    'not ok, no reason': [false, { conversionStatus: null, convertedStorageKey: null }],
    'not ok, failed status': [false, { conversionStatus: 'failed', convertedStorageKey: null }],
    'no answer': [false, null],
  };
  for (const name of ['m.obj', 'm.fbx', 'm.3mf', 'm.stl', 'm.ply', 'm.dae', 'm.3ds', 'd.glb', 'd.gltf']) {
    for (const [label, [ok, body]] of Object.entries(answers)) {
      assert.equal(noCopyOutcome(name, at, ok, body), 'browser', `${name} at the ceiling, ${label}`);
      assert.equal(noCopyOutcome(name, at + 1, ok, body), 'failed', `${name} one byte over, ${label}`);
      assert.equal(noCopyOutcome(name, 520 * MIB, ok, body), 'failed', `${name} at 520 MiB, ${label}`);
    }
  }
});

test('copies switched off (503 disabled) opens a mesh file in the browser at any size', () => {
  const disabled = { conversionStatus: null, convertedStorageKey: null, reason: 'disabled' };
  for (const size of [BROWSER_FALLBACK_MAX_BYTES, BROWSER_FALLBACK_MAX_BYTES + 1, 520 * MIB, 2048 * MIB]) {
    assert.equal(noCopyOutcome('m.obj', size, false, disabled), 'browser', String(size));
    assert.equal(noCopyOutcome('m.stl', size, true, disabled), 'browser', String(size)); // whatever the status
  }
  // The spec's named case: the 217 MiB Rhino file in production, its format switched off.
  assert.equal(noCopyOutcome('r.3dm', 217 * MIB, false, disabled), 'browser');
  // A big GLB from before the 100 MB limit opens as it did before copies, while glb is switched off.
  assert.equal(noCopyOutcome('d.glb', 300 * MIB, false, disabled), 'browser');
});

test('a mesh file whose copy failed for good fails at any size', () => {
  const failed = { conversionStatus: 'failed', convertedStorageKey: null };
  for (const format of MESH_COPY_FORMATS) {
    for (const size of [1, 100 * MIB + 1, BROWSER_FALLBACK_MAX_BYTES, BROWSER_FALLBACK_MAX_BYTES + 1, 520 * MIB]) {
      assert.equal(noCopyOutcome(`m.${format}`, size, true, failed), 'failed', `${format} ${size}`);
    }
  }
});

test('a GLB or glTF file whose copy failed for good opens in the browser up to the ceiling, and fails above it', () => {
  // The GLB route refuses or caps files the browser opens today (GPU instancing; WebP, AVIF or texture
  // transforms required; a quantized file whose copy is over 520 MiB; a timeout): its verdict must not stop
  // one of them opening.
  const failed = { conversionStatus: 'failed', convertedStorageKey: null };
  for (const name of ['d.glb', 'd.GLB', 'd.gltf']) {
    for (const size of [1, 100 * MIB + 1, BROWSER_FALLBACK_MAX_BYTES]) {
      assert.equal(noCopyOutcome(name, size, true, failed), 'browser', `${name} ${size}`);
    }
    for (const size of [BROWSER_FALLBACK_MAX_BYTES + 1, 520 * MIB]) {
      assert.equal(noCopyOutcome(name, size, true, failed), 'failed', `${name} ${size}`);
    }
  }
});

test('a cad file with no copy coming fails at every size and for every answer', () => {
  const bodies = [
    null,
    { conversionStatus: 'failed', convertedStorageKey: null },
    { conversionStatus: null, convertedStorageKey: null, reason: 'disabled' },
    { conversionStatus: null, convertedStorageKey: null, reason: 'capped' },
  ];
  for (const name of ['a.step', 'b.igs', 'c.brep']) {
    for (const size of [1, BROWSER_FALLBACK_MAX_BYTES, BROWSER_FALLBACK_MAX_BYTES + 1, 520 * MIB]) {
      for (const body of bodies) {
        for (const ok of [true, false]) assert.equal(noCopyOutcome(name, size, ok, body), 'failed', `${name} ${size} ${ok}`);
      }
    }
  }
});

test('the switch is a lenient list of the canonical names; unset or empty is off', () => {
  assert.deepEqual(parseServerCopyFormats(undefined), []);
  assert.deepEqual(parseServerCopyFormats(''), []);
  assert.deepEqual(parseServerCopyFormats('step,iges,brep'), ['step', 'iges', 'brep']);
  assert.deepEqual(parseServerCopyFormats(' STEP ; brep | step '), ['step', 'brep']);
  assert.deepEqual(parseServerCopyFormats('stp,igs,catpart'), []);
  assert.deepEqual(parseServerCopyFormats('obj, FBX;3mf|stl ply dae 3ds'), ['obj', 'fbx', '3mf', 'stl', 'ply', 'dae', '3ds']);
  assert.deepEqual(parseServerCopyFormats('glb,GLTF,rhino'), ['glb', 'gltf']);
  assert.equal(serverCopyEnabled('x.stp', 'step'), true);
  assert.equal(serverCopyEnabled('x.igs', 'step'), false);
  assert.equal(serverCopyEnabled('x.step', undefined), false);
  assert.equal(serverCopyEnabled('x.glb', 'step,iges,brep'), false);
  assert.equal(serverCopyEnabled('x.glb', 'step,glb'), true);
  assert.equal(serverCopyEnabled('x.gltf', 'step,glb'), false);
});

test('the switch ignores 3dm: the worker refuses Rhino, so a slip must not start copies or raise the Rhino limit', () => {
  assert.deepEqual(parseServerCopyFormats('3dm'), []);
  assert.deepEqual(parseServerCopyFormats('step, 3DM ;stl'), ['step', 'stl']);
  assert.deepEqual(parseServerCopyFormats('obj, FBX;3mf|stl ply dae 3ds 3dm'), ['obj', 'fbx', '3mf', 'stl', 'ply', 'dae', '3ds']);
  assert.equal(serverCopyEnabled('m.3dm', 'step,iges,brep,obj,fbx,3mf,stl,ply,dae,3ds,3dm'), false);
  // The rules still know the format, so the viewer asks for a big Rhino file's copy; the start route answers
  // `disabled`, and the viewer opens the original in the browser, as it does for any format switched off.
  assert.equal(serverCopyFormatOf('m.3dm'), '3dm');
  assert.equal(wantsServerCopy('m.3dm', 200 * 1024 * 1024), true);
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
  const saved = process.env.SERVER_COPY_FORMATS;
  delete process.env.SERVER_COPY_FORMATS;
  try {
    for (const name of ['a.step', 'a.STP', 'b.igs', 'b.iges', 'c.brep']) {
      assert.equal(skipsBrowser(name, 100 * MIB + 1, null), true, name);
      assert.equal(skipsBrowser(name, 100 * MIB, null), false, name);
      assert.equal(skipsBrowser(name, 300 * MIB, 'k.glb'), false, name);
    }
    for (const name of ['f.pdf', 'g.sldprt']) {
      assert.equal(skipsBrowser(name, 300 * MIB, null), false, name);
    }
    for (const name of ['e.obj', 'e.stl', 'e.3mf', 'e.3dm', 'e.glb', 'e.gltf']) {
      assert.equal(skipsBrowser(name, 100 * MIB + 1, null), true, name);
      assert.equal(skipsBrowser(name, 100 * MIB, null), false, name);
      assert.equal(skipsBrowser(name, 300 * MIB, 'k.glb'), false, name);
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

test('the server makes the copy only of a file that wants one, its format switched on', () => {
  const on = 'step,iges,brep,obj,glb,gltf';
  for (const name of ['d.glb', 'd.gltf', 'm.obj']) {
    assert.equal(serverMakesCopy(name, 100 * MIB, on), false, `${name} at 100 MiB keeps the browser's own copy`);
    assert.equal(serverMakesCopy(name, 100 * MIB + 1, on), true, `${name} over 100 MiB`);
    assert.equal(serverMakesCopy(name, 300 * MIB, 'step'), false, `${name} switched off`);
  }
  assert.equal(serverMakesCopy('a.step', 1, on), true, 'a STEP file at any size');
  assert.equal(serverMakesCopy('a.step', 1, 'glb'), false);
  assert.equal(serverMakesCopy('f.pdf', 300 * MIB, on), false);
  assert.equal(serverMakesCopy('d.glb', 300 * MIB, ''), false, 'nothing switched on');
});
