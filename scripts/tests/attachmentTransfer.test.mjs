import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sendAttachment } from '../../lib/attachmentTransfer.ts';
import { createTransferSlots } from '../../lib/transferSlots.ts';
import { MAX_UPLOAD_ATTEMPTS } from '../../lib/uploadRetry.ts';
import { fakeXhrFactory, instantEnv } from './helpers/fakeXhr.mjs';

const file = { name: 'markup.jpg', type: 'image/jpeg', size: 1234 };
const json = (status, body) => ({ ok: status >= 200 && status < 300, status, json: async () => body });

/** A fetch that answers the presign, and fails the test if anything else is fetched. */
function presignFetch(response = json(200, { presignedUrl: 'https://r2/put', storageKey: 'comment-attachments/k.jpg' })) {
  const calls = [];
  const fetch = async (url, init) => {
    calls.push({ url, init });
    if (url !== '/api/comments/attachments') throw new TypeError('Failed to fetch');
    if (response instanceof Error) throw response;
    return response;
  };
  return { fetch, calls };
}

const envFor = (createXhr, fetch, extra = {}) => ({
  transfer: instantEnv(createTransferSlots(), createXhr),
  fetch,
  isOnline: () => true,
  refusePlanLimit: async () => {},
  ...extra,
});

test('the bytes go to storage over XHR, never fetch: a fetch-wrapping extension broke them (2026-12-01)', async () => {
  const { createXhr, log } = fakeXhrFactory((x) => x.ok());
  const { fetch, calls } = presignFetch();
  const record = await sendAttachment(envFor(createXhr, fetch), file, 'file-1');

  assert.deepEqual(calls.map((c) => c.url), ['/api/comments/attachments']);
  assert.deepEqual(JSON.parse(calls[0].init.body), { filename: 'markup.jpg', contentType: 'image/jpeg', size: 1234, fileId: 'file-1' });
  assert.equal(log.requests.length, 1);
  assert.equal(log.requests[0].method, 'PUT');
  assert.equal(log.requests[0].url, 'https://r2/put');
  assert.equal(log.requests[0].body, file);
  assert.deepEqual(log.requests[0].headers, { 'Content-Type': 'image/jpeg' });
  assert.deepEqual(record, { storageKey: 'comment-attachments/k.jpg', filename: 'markup.jpg', contentType: 'image/jpeg', size: 1234 });
});

test('a dropped connection is retried instead of failing the comment', async () => {
  let drops = 0;
  const { createXhr, log } = fakeXhrFactory((x) => (drops++ === 0 ? x.drop() : x.ok()));
  await sendAttachment(envFor(createXhr, presignFetch().fetch), file, 'file-1');
  assert.equal(log.requests.length, 2);
});

test('a connection that never gets through says so in words, naming the file', async () => {
  const { createXhr, log } = fakeXhrFactory((x) => x.drop());
  await assert.rejects(sendAttachment(envFor(createXhr, presignFetch().fetch), file, 'file-1'), (e) => {
    assert.match(e.message, /^Couldn’t attach markup\.jpg\./);
    assert.match(e.message, /browser extension/);
    assert.doesNotMatch(e.message, /Failed to fetch/);
    return true;
  });
  assert.equal(log.requests.length, MAX_UPLOAD_ATTEMPTS);
});

test('storage refusing the link reads as an expired link, not a network error', async () => {
  const { createXhr } = fakeXhrFactory((x) => x.fail(403));
  await assert.rejects(
    sendAttachment(envFor(createXhr, presignFetch().fetch), file, 'file-1'),
    (e) => /^Couldn’t attach markup\.jpg\. The upload link expired/.test(e.message)
  );
});

test('the presign request failing on the network is readable too', async () => {
  const { createXhr, log } = fakeXhrFactory((x) => x.ok());
  await assert.rejects(
    sendAttachment(envFor(createXhr, presignFetch(new TypeError('Failed to fetch')).fetch), file, 'file-1'),
    (e) => /^Couldn’t attach markup\.jpg\./.test(e.message) && !/Failed to fetch/.test(e.message)
  );
  assert.equal(log.requests.length, 0);
});

test('the route’s own reason is kept for a refused file type or a view-only role', async () => {
  const { createXhr } = fakeXhrFactory((x) => x.ok());
  for (const [status, error] of [[400, 'That file type cannot be attached'], [403, 'Your role on this package is view-only']]) {
    await assert.rejects(
      sendAttachment(envFor(createXhr, presignFetch(json(status, { error })).fetch), file, 'file-1'),
      (e) => e.message === `Couldn’t attach markup.jpg. ${error}`
    );
  }
});

test('a signed-out presign says so rather than echoing "Unauthorized"', async () => {
  const { createXhr } = fakeXhrFactory((x) => x.ok());
  await assert.rejects(
    sendAttachment(envFor(createXhr, presignFetch(json(401, { error: 'Unauthorized' })).fetch), file, 'file-1'),
    (e) => /signed out/.test(e.message)
  );
});

test('a plan-limit refusal passes through untouched, so the upgrade dialog stays the only message', async () => {
  const { createXhr, log } = fakeXhrFactory((x) => x.ok());
  const refusal = new Error('plan limit');
  const env = envFor(createXhr, presignFetch(json(402, {})).fetch, {
    refusePlanLimit: async () => { throw refusal; },
  });
  await assert.rejects(sendAttachment(env, file, 'file-1'), (e) => e === refusal);
  assert.equal(log.requests.length, 0);
});
