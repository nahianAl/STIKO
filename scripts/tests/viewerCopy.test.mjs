import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  copyKeepsPartKeys,
  offerViewerCopy,
  saveViewerCopy,
  wantViewerCopy,
} from '../../lib/model/viewerCopy.ts';
import { canSupplyViewerCopy } from '../../lib/capabilities.ts';

// ---------------------------------------------------------------------------------------------
// The hand-off between STEPLoader (which has the bytes) and ViewerContainer (which knows the file)
// ---------------------------------------------------------------------------------------------

test('a conversion nobody asked to keep is dropped, not held', () => {
  // A reviewer's tab must not retain every GLB it tessellated: nothing is registered, so the
  // offer is simply a no-op and the bytes go out of scope with the loader.
  assert.doesNotThrow(() => offerViewerCopy('https://r2/a.stp?sig=1', new ArrayBuffer(4)));
});

test('a registered saver receives the bytes exactly once', () => {
  const url = 'https://r2/once.stp?sig=1';
  const received = [];
  wantViewerCopy(url, (glb) => received.push(glb));

  const glb = new ArrayBuffer(8);
  offerViewerCopy(url, glb);
  offerViewerCopy(url, new ArrayBuffer(8));

  assert.equal(received.length, 1, 'a second conversion of the same file must not save twice');
  assert.equal(received[0], glb);
});

test('only the saver for that exact url is called', () => {
  const received = [];
  wantViewerCopy('https://r2/mine.stp?sig=1', () => received.push('mine'));
  offerViewerCopy('https://r2/other.stp?sig=1', new ArrayBuffer(4));
  assert.deepEqual(received, []);
  offerViewerCopy('https://r2/mine.stp?sig=1', new ArrayBuffer(4));
  assert.deepEqual(received, ['mine']);
});

test('withdrawing a registration stops the save', () => {
  const url = 'https://r2/withdrawn.stp?sig=1';
  const received = [];
  const withdraw = wantViewerCopy(url, () => received.push('saved'));
  withdraw();
  offerViewerCopy(url, new ArrayBuffer(4));
  assert.deepEqual(received, []);
});

test("an old registration's withdrawal does not remove a newer one for the same url", () => {
  // React runs the effect cleanup of the previous render AFTER the next effect may already have
  // registered (e.g. StrictMode's double invoke). The stale cleanup must not unregister it.
  const url = 'https://r2/reregistered.stp?sig=1';
  const received = [];
  const withdrawFirst = wantViewerCopy(url, () => received.push('first'));
  wantViewerCopy(url, () => received.push('second'));
  withdrawFirst();
  offerViewerCopy(url, new ArrayBuffer(4));
  assert.deepEqual(received, ['second']);
});

// ---------------------------------------------------------------------------------------------
// saveViewerCopy: sign, store, attach — and never throw
// ---------------------------------------------------------------------------------------------

/** A fake fetch that records calls and answers from a script keyed by `${method} ${url}`. */
function fakeHttp(script) {
  const calls = [];
  const http = async (url, init = {}) => {
    const method = init.method ?? 'GET';
    calls.push({ url, method, headers: init.headers ?? {}, body: init.body });
    const answer = script[`${method} ${url}`];
    if (answer instanceof Error) throw answer;
    if (!answer) return { ok: false, status: 404, json: async () => ({}) };
    return { ok: answer.status < 300, status: answer.status, json: async () => answer.body ?? {} };
  };
  return { http, calls };
}

test('saveViewerCopy signs a link for the exact size, stores the bytes, then attaches', async () => {
  const glb = new ArrayBuffer(1234);
  const { http, calls } = fakeHttp({
    'POST /api/files/f1/variant': { status: 200, body: { url: 'https://r2/put-here' } },
    'PUT https://r2/put-here': { status: 200 },
    'PUT /api/files/f1/variant': { status: 200, body: { attached: true } },
  });

  assert.equal(await saveViewerCopy('f1', glb, http), 'saved');

  assert.deepEqual(
    calls.map((c) => `${c.method} ${c.url}`),
    ['POST /api/files/f1/variant', 'PUT https://r2/put-here', 'PUT /api/files/f1/variant']
  );
  assert.deepEqual(JSON.parse(calls[0].body), { size: 1234 });
  // The link is signed for this content type; any other value is a 403 from storage.
  assert.equal(calls[1].headers['Content-Type'], 'model/gltf-binary');
  assert.equal(calls[1].body, glb);
});

test('a refused signature stores nothing', async () => {
  const { http, calls } = fakeHttp({
    'POST /api/files/f1/variant': { status: 403, body: { error: 'Forbidden' } },
  });
  assert.equal(await saveViewerCopy('f1', new ArrayBuffer(4), http), 'refused');
  assert.equal(calls.length, 1);
});

test('a failed storage write is never attached', async () => {
  // Attaching first would point every viewer at an object that does not exist.
  const { http, calls } = fakeHttp({
    'POST /api/files/f1/variant': { status: 200, body: { url: 'https://r2/put-here' } },
    'PUT https://r2/put-here': { status: 403 },
  });
  assert.equal(await saveViewerCopy('f1', new ArrayBuffer(4), http), 'failed');
  assert.equal(calls.length, 2);
});

test('a refused attach is reported as refused', async () => {
  const { http } = fakeHttp({
    'POST /api/files/f1/variant': { status: 200, body: { url: 'https://r2/put-here' } },
    'PUT https://r2/put-here': { status: 200 },
    'PUT /api/files/f1/variant': { status: 409, body: { error: 'This file already has its copy' } },
  });
  assert.equal(await saveViewerCopy('f1', new ArrayBuffer(4), http), 'refused');
});

test('a network error resolves "failed" instead of throwing', async () => {
  // This runs after the model is already on screen; nothing it does may reach the viewer.
  const { http } = fakeHttp({ 'POST /api/files/f1/variant': new TypeError('Failed to fetch') });
  assert.equal(await saveViewerCopy('f1', new ArrayBuffer(4), http), 'failed');
});

test('a signing answer with no url is a failure, not a PUT to "undefined"', async () => {
  const { http, calls } = fakeHttp({ 'POST /api/files/f1/variant': { status: 200, body: {} } });
  assert.equal(await saveViewerCopy('f1', new ArrayBuffer(4), http), 'failed');
  assert.equal(calls.length, 1);
});

test('the file id is escaped into the path', async () => {
  const { http, calls } = fakeHttp({});
  await saveViewerCopy('a/../b', new ArrayBuffer(4), http);
  assert.equal(calls[0].url, '/api/files/a%2F..%2Fb/variant');
});

// ---------------------------------------------------------------------------------------------
// Which copies keep the geometry that part colours and calibrations were made on
// ---------------------------------------------------------------------------------------------

test('an OCCT copy keeps part keys: it IS the geometry the viewer already showed', () => {
  for (const name of ['a.stp', 'a.STEP', 'b.igs', 'b.iges', 'c.brep']) {
    assert.equal(copyKeepsPartKeys(name), true, name);
  }
});

test('an optimized GLB copy does not: merging may renumber parts', () => {
  for (const name of ['a.glb', 'a.gltf', 'a.stl', 'a.obj', 'a.sldprt', 'noext']) {
    assert.equal(copyKeepsPartKeys(name), false, name);
  }
});

// ---------------------------------------------------------------------------------------------
// Who may supply the copy everyone else is shown
// ---------------------------------------------------------------------------------------------

test('only the uploader, while still allowed to upload, may supply the copy', () => {
  assert.equal(canSupplyViewerCopy({ canUpload: true, isOwnUpload: true }), true);
  assert.equal(canSupplyViewerCopy({ canUpload: true, isOwnUpload: false }), false);
  assert.equal(canSupplyViewerCopy({ canUpload: false, isOwnUpload: true }), false);
  assert.equal(canSupplyViewerCopy({ canUpload: false, isOwnUpload: false }), false);
});
