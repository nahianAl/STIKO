import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createUploadEngine } from '../../lib/uploadEngine.ts';
import { createTransferSlots } from '../../lib/transferSlots.ts';
import { planParts } from '../../lib/uploadPlan.ts';
import { fakeXhrFactory, instantEnv } from './helpers/fakeXhr.mjs';

const MIB = 1024 * 1024;
const VARIANT_WAIT = 123_456;
console.error = console.warn = console.info = () => {};
const wait = (ms = 0) => new Promise((r) => setTimeout(r, ms));
const until = async (cond, ms = 2000) => {
  for (const end = Date.now() + ms; Date.now() < end; ) { if (cond()) return; await wait(1); }
  throw new Error('timed out waiting');
};

const fakeFile = (name, size, readable = true) => ({
  name, size, type: '',
  slice(a, b) { return { size: b - a, arrayBuffer: async () => { if (!readable) throw Object.assign(new Error('gone'), { name: 'NotReadableError' }); return new ArrayBuffer(0); } }; },
});
const entry = (path, size = 1000, readable) => ({ path, file: fakeFile(path.split('/').pop(), size, readable) });
const CTX = { versionId: 'v1', projectId: 'pr', portalId: 'po' };
const json = (body, status = 200) => ({ ok: status >= 200 && status < 300, status, json: async () => body, clone() { return this; } });

/** An engine over a fake server. `xhr` scripts storage; `api` may answer a call itself. */
function harness({ xhr = (x) => x.ok(), api = () => undefined, env = {} } = {}) {
  const { createXhr, log } = fakeXhrFactory((x) => xhr(x));
  let n = 0;
  const calls = [], reports = [], dialogs = [], activity = [], states = [], rows = [];
  const server = async (url, init = {}) => {
    const body = init.body ? JSON.parse(init.body) : {};
    const call = { url, method: init.method ?? 'GET', body };
    calls.push(call);
    const custom = await api(call, calls);
    if (custom instanceof Error) throw custom;
    if (custom) return custom;
    if (url === '/api/files/upload') {
      const fileId = `f${++n}`;
      const plan = planParts(body.fileSize);
      return json({
        fileId, storageKey: `k/${fileId}`,
        presignedUrl: plan ? null : `put/${body.filename}`,
        multipart: plan ? { uploadId: `u-${fileId}`, partSize: plan.partSize, urls: Array.from({ length: plan.partCount }, (_, i) => `part/${body.filename}/${i + 1}`) } : null,
      });
    }
    if (url.endsWith('/variant') && init.method === 'POST') return json({ url: `variant/${url.split('/')[3]}` });
    return json({});
  };
  const engine = createUploadEngine({
    ...instantEnv(createTransferSlots(), createXhr),
    fetch: server, requestTimeoutMs: 30_000, isOnline: () => true,
    shouldPrepareVariant: (name) => name.endsWith('.glb'),
    prepareVariant: async () => ({ buffer: new ArrayBuffer(10), summary: 's', worthStoring: true }),
    readPlanLimit: async (r) => (r.status === 402 ? { error: 'full', code: 'plan_limit', limit: 'storage' } : null),
    openUpgradeDialog: (p) => dialogs.push(p),
    afterRegistered: () => {}, report: (r) => reports.push(r), onActivity: (a) => activity.push(a),
    // Backoffs pass at once; the wait for lighter copies is long enough never to win by accident.
    sleep: (ms) => new Promise((r) => { const t = setTimeout(r, ms === VARIANT_WAIT ? env.sleepMs ?? 10_000 : 0); t.unref?.(); }),
    variantWaitMs: VARIANT_WAIT,
    ...env,
  }, (items) => { states.push(items.map((i) => i.state).join()); rows.push(items.map((i) => ({ ...i }))); });
  const registered = () => calls.filter((c) => c.url === '/api/files/complete').map((c) => c.body.filename);
  const state = (p) => engine.items().find((i) => i.path === p)?.state;
  return { engine, calls, reports, dialogs, activity, states, rows, log, registered, state };
}

test('a batch lands, every file is registered once, and each file says protocol 2', async () => {
  const h = harness();
  assert.equal(await h.engine.start([entry('a.pdf'), entry('dir/b.png'), entry('big.obj', 100 * MIB)], CTX), true);
  assert.deepEqual(h.registered().sort(), ['a.pdf', 'b.png', 'big.obj']);
  const done = h.calls.filter((c) => c.url === '/api/files/complete').map((c) => c.body);
  assert.equal(done.find((b) => b.filename === 'b.png').folderPath, 'dir');
  assert.equal(done.find((b) => b.filename === 'big.obj').uploadId, 'u-f3');
  assert.equal(done.find((b) => b.filename === 'a.pdf').uploadId, null);
  assert.ok(h.calls.filter((c) => c.url === '/api/files/upload').every((c) => c.body.protocol === 2));
  assert.ok(h.engine.allLanded());
});

test('afterRegistered gets the file id, name and size', async () => {
  const calls = [];
  const h = harness({ env: { afterRegistered: (id, name, bytes) => calls.push([id, name, bytes]) } });
  assert.equal(await h.engine.start([entry('scan.obj', 2048)], CTX), true);
  assert.deepEqual(calls, [['f1', 'scan.obj', 2048]]);
});

// The 2026-12-01 incident: 14 files in, one 100 MB OBJ going nowhere, nothing publishable.
test('a stuck file can be skipped, and the rest can then be published', async () => {
  const h = harness({ xhr: (x) => (x.url.includes('villa') ? x.progress(1) : x.ok()) });
  const run = h.engine.start([entry('a.pdf'), entry('villa.obj', 100 * MIB), entry('c.png')], CTX);
  await until(() => h.state('a.pdf') === 'done' && h.state('c.png') === 'done');
  assert.equal(h.engine.canPublishWithout(), false, 'still moving');
  assert.equal(h.engine.skip('villa.obj'), true);
  // Never true, so nothing publishes by itself: the person chooses to publish without it.
  assert.equal(await run, false);
  assert.equal(h.state('villa.obj'), 'skipped');
  assert.equal(h.engine.canPublishWithout(), true);
  assert.equal(h.engine.allLanded(), false);
  assert.equal(h.log.open, 0, 'its connections are closed');
  assert.deepEqual(h.calls.filter((c) => c.url === '/api/files/upload/abort').map((c) => c.body.uploadId), ['u-f2']);
  assert.deepEqual(h.registered().sort(), ['a.pdf', 'c.png']);
  assert.equal(h.reports[0].kind, 'upload_skipped');
});

test('a skipped file can be added back', async () => {
  let stuck = true;
  const h = harness({ xhr: (x) => (stuck && x.url.includes('villa') ? null : x.ok()) });
  const run = h.engine.start([entry('a.pdf'), entry('villa.obj', 40 * MIB)], CTX);
  await until(() => h.state('villa.obj') === 'uploading' && h.log.open > 0 && h.state('a.pdf') === 'done');
  h.engine.skip('villa.obj');
  await run;
  stuck = false;
  assert.equal(await h.engine.retry('villa.obj'), true);
  assert.ok(h.engine.allLanded());
});

test('skipping a file that has not started takes it out of the queue', async () => {
  const held = [];
  const h = harness({ xhr: (x) => held.push(x) });
  const run = h.engine.start(['a', 'b', 'c', 'd', 'e'].map((n) => entry(`${n}.pdf`)), CTX);
  await until(() => held.length === 4);
  assert.equal(h.state('e.pdf'), 'pending');
  h.engine.skip('e.pdf');
  held.forEach((x) => x.ok());
  await run;
  assert.ok(!h.calls.some((c) => c.body.filename === 'e.pdf'));
  assert.equal(h.reports.length, 0, 'nothing went wrong, so there is nothing to report');
});

test('skipping while the server is registering the file is refused, because it may already be in', async () => {
  let release;
  const h = harness({ api: (c) => (c.url === '/api/files/complete' ? new Promise((r) => (release = () => r(json({})))) : undefined) });
  const run = h.engine.start([entry('a.pdf')], CTX);
  await until(() => release);
  assert.equal(h.engine.skip('a.pdf'), false);
  release();
  assert.equal(await run, true);
  assert.equal(h.state('a.pdf'), 'done');
});

test('a failed row says why, and the report carries the same reason', async () => {
  const h = harness({ xhr: (x) => x.drop() });
  assert.equal(await h.engine.start([entry('a.pdf')], CTX), false);
  const row = h.engine.items()[0];
  assert.equal(row.state, 'failed');
  assert.match(row.error, /connection dropped/i);
  assert.equal(h.reports[0].reason, 'network');
});

test('a file that can no longer be read is not blamed on the internet', async () => {
  const h = harness({ xhr: (x) => x.drop() });
  await h.engine.start([entry('cloud.obj', 1000, false)], CTX);
  assert.match(h.engine.items()[0].error, /can’t read this file/);
  assert.equal(h.reports[0].reason, 'file_unreadable');
});

test('a signed-out session says so', async () => {
  const h = harness({ api: (c) => (c.url === '/api/files/upload' ? json({}, 401) : undefined) });
  await h.engine.start([entry('a.pdf')], CTX);
  assert.match(h.engine.items()[0].error, /signed out/);
});

test('a retry resumes: the parts already in storage are not sent again', async () => {
  let broken = true;
  const h = harness({ xhr: (x) => (broken && x.url.endsWith('/5') ? x.drop() : x.ok()) });
  assert.equal(await h.engine.start([entry('m.obj', 40 * MIB)], CTX), false);
  const before = h.log.requests.length;
  broken = false;
  assert.equal(await h.engine.retryFailed(), true);
  const resent = h.log.requests.slice(before).map((r) => r.url);
  assert.ok(resent.length <= 2, `resent ${resent}`);
  assert.ok(resent.includes('part/m.obj/5'));
  assert.equal(h.calls.filter((c) => c.url === '/api/files/upload').length, 1, 'same upload, not a new one');
});

test('a lost link starts over with a new one', async () => {
  let expired = true;
  const h = harness({ xhr: (x) => (expired ? x.fail(403) : x.ok()) });
  await h.engine.start([entry('m.obj', 40 * MIB)], CTX);
  assert.match(h.engine.items()[0].error, /link expired/);
  expired = false;
  assert.equal(await h.engine.retryFailed(), true);
  assert.equal(h.calls.filter((c) => c.url === '/api/files/upload').length, 2);
});

test('a blip while registering never costs the transfer', async () => {
  let n = 0;
  const h = harness({ api: (c) => (c.url === '/api/files/complete' && n++ < 2 ? (n === 1 ? new TypeError('Failed to fetch') : json({}, 503)) : undefined) });
  assert.equal(await h.engine.start([entry('a.pdf')], CTX), true);
  assert.equal(h.log.requests.length, 1);
});

test('registered but the answer was lost: the replay’s 409 is success, even on a later retry', async () => {
  let n = 0;
  const h = harness({ api: (c) => { if (c.url !== '/api/files/complete') return; return n++ < 3 ? new TypeError('x') : json({ error: 'already' }, 409); } });
  assert.equal(await h.engine.start([entry('a.pdf')], CTX), false);
  assert.equal(await h.engine.retryFailed(), true);
  assert.equal(h.log.requests.length, 1, 'bytes sent once');
});

test('a 409 with no earlier attempt of ours is a failure', async () => {
  const h = harness({ api: (c) => (c.url === '/api/files/complete' ? json({}, 409) : undefined) });
  assert.equal(await h.engine.start([entry('a.pdf')], CTX), false);
});

test('a full plan blocks, opens one dialog and is not a failure', async () => {
  const h = harness({ api: (c) => (c.url === '/api/files/upload' ? json({ code: 'plan_limit' }, 402) : undefined) });
  assert.equal(await h.engine.start(['a', 'b', 'c', 'd', 'e', 'f'].map((x) => entry(`${x}.pdf`)), CTX), false);
  assert.ok(h.engine.items().every((i) => i.state === 'blocked'));
  assert.equal(h.dialogs.length, 1);
  assert.equal(h.reports.length, 0);
  assert.equal(h.engine.wasBlocked(), true);
});

test('the original is registered before the lighter copy is even started', async () => {
  const order = [];
  const h = harness({
    api: (c) => { order.push(`${c.method} ${c.url}`); },
    env: { prepareVariant: async () => { order.push('optimise'); return { buffer: new ArrayBuffer(9), summary: '', worthStoring: true }; } },
  });
  assert.equal(await h.engine.start([entry('m.glb')], CTX), true);
  assert.deepEqual(order, ['POST /api/files/upload', 'POST /api/files/complete', 'optimise', 'POST /api/files/f1/variant', 'PUT /api/files/f1/variant']);
});

test('copies are made one at a time and only after every transfer', async () => {
  let live = 0, peak = 0, openAtStart = [];
  const h = harness({ env: { prepareVariant: async () => {
    openAtStart.push(h.log.open); peak = Math.max(peak, ++live); await wait(3); live--; return null;
  } } });
  await h.engine.start([entry('a.glb'), entry('b.glb'), entry('c.obj', 60 * MIB)], CTX);
  assert.equal(peak, 1);
  assert.deepEqual(openAtStart, [0, 0]);
});

// The defect found in the incident: this step had no timeout and held publishing for good.
test('a copy that never finishes does not hold publishing, and still lands later', async () => {
  let release;
  const h = harness({ env: { sleepMs: 5, prepareVariant: () => new Promise((r) => (release = () => r({ buffer: new ArrayBuffer(5), summary: '', worthStoring: true }))) } });
  assert.equal(await h.engine.start([entry('m.glb')], CTX), true);
  assert.equal(h.state('m.glb'), 'optimizing');
  assert.ok(h.engine.allLanded());
  h.engine.reset(); // what the drawer does after publishing
  release();
  await until(() => h.calls.some((c) => c.method === 'PUT'));
});

test('a copy whose upload is dropped is retried, and its failure never fails the file', async () => {
  const h = harness({ xhr: (x) => (x.url.startsWith('variant/') ? x.drop() : x.ok()) });
  assert.equal(await h.engine.start([entry('m.glb')], CTX), true);
  assert.equal(h.state('m.glb'), 'done');
  assert.ok(h.log.requests.filter((r) => r.url.startsWith('variant/')).length > 1);
  assert.equal(h.reports[0].kind, 'variant_failed');
});

test('a copy no better than the original is not uploaded', async () => {
  const h = harness({ env: { prepareVariant: async () => ({ buffer: new ArrayBuffer(5), summary: '', worthStoring: false }) } });
  await h.engine.start([entry('m.glb')], CTX);
  assert.ok(!h.calls.some((c) => c.url.endsWith('/variant')));
});

test('skipping a row that is being optimised skips only that step', async () => {
  const h = harness({ env: { prepareVariant: (f, signal) => new Promise((r) => signal.addEventListener('abort', () => r(null))) } });
  const run = h.engine.start([entry('m.glb')], CTX);
  await until(() => h.state('m.glb') === 'optimizing');
  assert.equal(h.engine.isRunning(), false);
  h.engine.skip('m.glb');
  assert.equal(await run, true);
  assert.equal(h.state('m.glb'), 'done');
});

test('activity says what the tab is doing, and always comes back to idle', async () => {
  const h = harness();
  await h.engine.start([entry('m.glb')], CTX);
  await until(() => h.activity[h.activity.length - 1] === 'idle');
  assert.deepEqual(h.activity, ['uploading', 'optimizing', 'idle']);
});

test('two files with the same path are two rows, and the failed one can be retried', async () => {
  let first = true;
  const h = harness({ xhr: (x) => { if (first) { first = false; x.fail(400); } else x.ok(); } });
  assert.equal(await h.engine.start([entry('a.pdf'), entry('a.pdf')], CTX), false);
  assert.equal(h.engine.items().length, 2);
  assert.equal(await h.engine.retryFailed(), true);
  assert.equal(h.registered().length, 2);
  assert.deepEqual(h.registered(), ['a.pdf', 'a.pdf']);
});

test('retryFailed leaves skipped files out and never re-sends what landed', async () => {
  let bad = true;
  const h = harness({ xhr: (x) => (x.url.includes('stuck') ? null : bad && x.url.includes('flaky') ? x.fail(400) : x.ok()) });
  const run = h.engine.start([entry('ok.pdf'), entry('flaky.pdf'), entry('stuck.pdf')], CTX);
  await until(() => h.state('flaky.pdf') === 'failed' && h.state('ok.pdf') === 'done');
  assert.equal(await h.engine.retryFailed(), false, 'refused while the pool runs');
  h.engine.skip('stuck.pdf');
  await run;
  bad = false;
  assert.equal(await h.engine.retryFailed(), false);
  assert.equal(h.state('flaky.pdf'), 'done');
  assert.equal(h.state('stuck.pdf'), 'skipped');
  assert.deepEqual(h.registered().sort(), ['flaky.pdf', 'ok.pdf']);
});

test('reset mid-flight stops transfers and shows nothing afterwards', async () => {
  const h = harness({ xhr: () => {} });
  const run = h.engine.start([entry('m.obj', 40 * MIB), entry('a.pdf')], CTX);
  await until(() => h.log.open > 0);
  h.engine.reset();
  assert.equal(await run, false);
  assert.equal(h.log.open, 0);
  assert.deepEqual(h.engine.items(), []);
  assert.equal(h.calls.filter((c) => c.url === '/api/files/upload/abort').length, 1);
});

test('reconnecting shows while a retry is pending and clears when bytes move again', async () => {
  let n = 0;
  const h = harness({ xhr: (x) => (n++ === 0 ? x.drop() : x.ok()) });
  await h.engine.start([entry('a.pdf')], CTX);
  assert.ok(h.rows.some(([r]) => r.reconnecting === true && r.state === 'uploading'));
  assert.equal(h.engine.items()[0].reconnecting, false);
});
