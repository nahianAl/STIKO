import { test } from 'node:test';
import assert from 'node:assert/strict';
import { putParts, putWithRetry } from '../../lib/transfer.ts';
import { createTransferSlots } from '../../lib/transferSlots.ts';
import { planParts } from '../../lib/uploadPlan.ts';
import { MAX_PART_ATTEMPTS } from '../../lib/uploadRetry.ts';
import { fakeXhrFactory, instantEnv } from './helpers/fakeXhr.mjs';

const MIB = 1024 * 1024;
/** A Blob of the given size that costs no memory: only size and slice are used. */
const fakeBlob = (size, start = 0) => ({ size, start, slice: (a, b) => fakeBlob(b - a, start + a) });
const multipart = (size) => {
  const plan = planParts(size);
  return { partSize: plan.partSize, urls: Array.from({ length: plan.partCount }, (_, i) => `part/${i + 1}`) };
};

test('a dropped connection costs one part, not the file', async () => {
  const size = 104_983_967;
  let drops = 0;
  const { createXhr, log } = fakeXhrFactory((x) => {
    if (x.url === 'part/7' && drops++ === 0) { x.progress(4 * MIB); x.drop(); } else x.ok();
  });
  const done = new Set();
  let last = 0;
  await putParts(instantEnv(createTransferSlots(), createXhr), fakeBlob(size), multipart(size), done, { onProgress: (n) => (last = n) });
  assert.equal(done.size, 13);
  assert.equal(last, size);
  assert.equal(log.requests.length, 14);
  // Re-sent bytes: one 8 MiB part out of 100 MB.
  assert.equal(log.requests.reduce((t, r) => t + r.size, 0) - size, 8 * MIB);
});

test('parts send no Content-Type: their links were not signed with one', async () => {
  const { createXhr, log } = fakeXhrFactory((x) => x.ok());
  await putParts(instantEnv(createTransferSlots(), createXhr), fakeBlob(20 * MIB), multipart(20 * MIB), new Set(), {});
  for (const r of log.requests) assert.deepEqual(r.headers, {});
});

test('a retry after a failure sends only the parts that are missing', async () => {
  const size = 40 * MIB; // 5 parts
  let broken = true;
  const { createXhr, log } = fakeXhrFactory((x) => (broken && x.url === 'part/5' ? x.drop() : x.ok()));
  const env = instantEnv(createTransferSlots(1), createXhr);
  const done = new Set();
  await assert.rejects(putParts(env, fakeBlob(size), multipart(size), done, {}), (e) => e.reason === 'network');
  assert.deepEqual([...done], [1, 2, 3, 4]);
  assert.equal(log.requests.filter((r) => r.url === 'part/5').length, MAX_PART_ATTEMPTS);

  broken = false;
  log.requests.length = 0;
  const seen = [];
  await putParts(env, fakeBlob(size), multipart(size), done, { onProgress: (n) => seen.push(n) });
  assert.deepEqual(log.requests.map((r) => r.url), ['part/5']);
  // The bar picks up where it was instead of going back to zero.
  assert.equal(seen[0], 32 * MIB);
  assert.equal(seen[seen.length - 1], size);
});

test('a connection that goes silent is aborted and retried', async () => {
  let clock = 0;
  let calls = 0;
  const { createXhr } = fakeXhrFactory((x) => { if (calls++ > 0) x.ok(); });
  const env = instantEnv(createTransferSlots(), createXhr, { watchdogMs: 1, now: () => (clock += 20_000) });
  await putWithRetry(env, 'u', fakeBlob(10), {});
  assert.equal(calls, 2);
});

test('silent every time is reported as stalled', async () => {
  let clock = 0;
  const { createXhr } = fakeXhrFactory(() => {});
  const env = instantEnv(createTransferSlots(), createXhr, { watchdogMs: 1, now: () => (clock += 20_000) });
  await assert.rejects(putWithRetry(env, 'u', fakeBlob(10), {}), (e) => e.reason === 'stalled');
});

test('waiting for a slot is not a stall: the watchdog starts with the request', async () => {
  let clock = 0;
  const held = [];
  const { createXhr, log } = fakeXhrFactory((x) => (held.length < 1 ? held.push(x) : x.ok()));
  const env = instantEnv(createTransferSlots(1), createXhr, { watchdogMs: 5, now: () => clock });
  const first = putWithRetry(env, 'a', fakeBlob(10), {});
  const second = putWithRetry(env, 'b', fakeBlob(10), {});
  await new Promise((r) => setTimeout(r, 20));
  clock = 59_000;
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(log.requests.length, 1);
  held[0].ok();
  await Promise.all([first, second]);
  assert.equal(log.requests.length, 2, 'the waiter was sent once and never aborted');
});

test('a refusal is not retried', async () => {
  const { createXhr, log } = fakeXhrFactory((x) => x.fail(403));
  await assert.rejects(putWithRetry(instantEnv(createTransferSlots(), createXhr), 'u', fakeBlob(10), {}), (e) => e.reason === 'expired' && e.status === 403);
  assert.equal(log.requests.length, 1);
});

test('skipping stops every part at once and is not a failure', async () => {
  const size = 80 * MIB;
  const { createXhr, log } = fakeXhrFactory(() => {});
  const ac = new AbortController();
  const p = putParts(instantEnv(createTransferSlots(), createXhr), fakeBlob(size), multipart(size), new Set(), { signal: ac.signal });
  await new Promise((r) => setTimeout(r, 5));
  assert.equal(log.open, 3);
  ac.abort();
  await assert.rejects(p, (e) => e.name === 'UploadCancelled');
  assert.equal(log.open, 0);
});

test('several large files together never open more than four connections', async () => {
  const { createXhr, log } = fakeXhrFactory((x) => setTimeout(() => x.ok(), 1));
  const env = instantEnv(createTransferSlots(), createXhr);
  await Promise.all([1, 2, 3, 4].map(() => putParts(env, fakeBlob(64 * MIB), multipart(64 * MIB), new Set(), {})));
  assert.equal(log.peak, 4);
});
