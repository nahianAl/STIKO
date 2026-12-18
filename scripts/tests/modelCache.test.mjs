import { test } from 'node:test';
import assert from 'node:assert/strict';
import { selectEvictions, BUDGET_BYTES, MIN_RETAINED } from '../../lib/model/modelCache.ts';
import * as THREE from 'three';
import {
  registerModel,
  disposeTree,
  isRegisteredModel,
  resetModelCacheForTests,
  noteDownloadedBytes,
  cacheBytesFor,
} from '../../lib/model/modelCache.ts';

const MB = 1024 * 1024;
const e = (url, mb, lastUsed) => ({ url, bytes: mb * MB, lastUsed });

test('the defaults match the spec', () => {
  assert.equal(BUDGET_BYTES, 300 * MB);
  assert.equal(MIN_RETAINED, 2);
});

test('nothing is evicted when everything fits', () => {
  const entries = [e('a', 10, 3), e('b', 10, 2), e('c', 10, 1)];
  assert.deepEqual(selectEvictions(entries, 'a'), []);
});

test('an empty cache evicts nothing', () => {
  assert.deepEqual(selectEvictions([], 'a'), []);
});

test('the coldest entries go once the budget is blown', () => {
  const entries = [e('a', 100, 4), e('b', 100, 3), e('c', 100, 2), e('d', 100, 1)];
  // a + b + c = 300MB exactly, which fits. d does not.
  assert.deepEqual(selectEvictions(entries, 'a'), ['d']);
});

test('once over budget, every colder entry goes — no cherry-picking a small one', () => {
  // The fixture must leave real HEADROOM after the minRetained cutoff, or it cannot
  // tell the two algorithms apart. a+b retain 200MB of the 300MB budget, leaving
  // 100MB free. 'c' at 150MB does not fit, so it trips the cascade. 'd' at 50MB
  // WOULD fit in that headroom, so a "keep whatever still fits" implementation
  // retains it and returns ['c']; only the strictly-ordered cascade returns
  // ['c','d'].
  //
  // An earlier fixture here used 150/150/150/1 MB, where a+b came to EXACTLY the
  // budget. With zero headroom both algorithms return ['c','d'], so the test passed
  // against the very regression it existed to catch.
  const entries = [e('a', 100, 4), e('b', 100, 3), e('c', 150, 2), e('d', 50, 1)];
  assert.deepEqual(selectEvictions(entries, 'a'), ['c', 'd']);
});

test('the active model is never evicted, even when it is the coldest', () => {
  const entries = [e('a', 200, 1), e('b', 200, 4), e('c', 200, 3)];
  const evicted = selectEvictions(entries, 'a');
  assert.ok(!evicted.includes('a'), 'the active model must survive');
});

test('at least MIN_RETAINED entries survive even when both blow the budget', () => {
  // Two 400MB models are over budget together, but A -> B -> A must still be
  // instant, so both are kept.
  const entries = [e('a', 400, 2), e('b', 400, 1)];
  assert.deepEqual(selectEvictions(entries, 'a'), []);
});

test('a single model larger than the whole budget is still retained while active', () => {
  const entries = [e('huge', 900, 1)];
  assert.deepEqual(selectEvictions(entries, 'huge'), []);
});

test('the budget and floor are overridable', () => {
  const entries = [e('a', 10, 3), e('b', 10, 2), e('c', 10, 1)];
  assert.deepEqual(selectEvictions(entries, 'a', 15 * MB, 1), ['b', 'c']);
});

test('string byte counts from the BIGINT column do not defeat the budget', () => {
  // file_size is BIGINT, and pg-types parses int8 as a STRING. Passed through
  // unconverted, `retained += entry.bytes` concatenates instead of adding, the
  // running total becomes nonsense, and every entry past MIN_RETAINED is evicted —
  // silently collapsing a 300MB LRU to 2 entries. Fixtures elsewhere in this file
  // author their own numbers and cannot catch that.
  const asStrings = [
    { url: 'a', bytes: String(10 * MB), lastUsed: 5 },
    { url: 'b', bytes: String(10 * MB), lastUsed: 4 },
    { url: 'c', bytes: String(10 * MB), lastUsed: 3 },
    { url: 'd', bytes: String(10 * MB), lastUsed: 2 },
    { url: 'e', bytes: String(10 * MB), lastUsed: 1 },
  ];
  // 50MB total, far under the 300MB budget: nothing should be evicted.
  assert.deepEqual(selectEvictions(asStrings, 'a'), []);
});

/** A model whose disposals are observable. three fires a 'dispose' event on each. */
function fakeModel(fired) {
  const geometry = new THREE.BufferGeometry();
  const texture = new THREE.Texture();
  const material = new THREE.MeshStandardMaterial({ map: texture });
  geometry.addEventListener('dispose', () => fired.push('geometry'));
  material.addEventListener('dispose', () => fired.push('material'));
  texture.addEventListener('dispose', () => fired.push('texture'));
  const root = new THREE.Group();
  root.add(new THREE.Mesh(geometry, material));
  return root;
}

test('disposeTree releases geometry, material and texture', () => {
  const fired = [];
  disposeTree(fakeModel(fired));
  assert.deepEqual(fired.sort(), ['geometry', 'material', 'texture']);
});

test('disposeTree survives a root with no geometry or material', () => {
  assert.doesNotThrow(() => disposeTree(new THREE.Group()));
});

test('disposeTree unwraps the GLTF/Collada wrapper, which has no traverse of its own', () => {
  // GLTFLoader resolves to { scene, scenes, animations, cameras, asset, parser,
  // userData } — a plain object with neither traverse() nor dispose(). Passed
  // straight through, it frees NOTHING. This is the most important disposal case
  // in the app: every optimized viewer variant is written as .glb.
  const fired = [];
  const geometry = new THREE.BufferGeometry();
  const material = new THREE.MeshBasicMaterial();
  geometry.addEventListener('dispose', () => fired.push('geometry'));
  material.addEventListener('dispose', () => fired.push('material'));
  const scene = new THREE.Group();
  scene.add(new THREE.Mesh(geometry, material));

  disposeTree({ scene, scenes: [scene], animations: [], asset: {}, userData: {} });

  assert.deepEqual(fired.sort(), ['geometry', 'material']);
});

test('disposeTree releases a bare BufferGeometry, which STL and PLY loaders return', () => {
  // STLLoader and PLYLoader resolve to a BufferGeometry, not an Object3D: it has
  // dispose() but no traverse(), so it takes the early-return branch. A THREE.Group
  // does NOT cover this — a Group has traverse() and never reaches that path. Without
  // a test here, deleting the branch frees nothing on exactly the heaviest files in
  // the bucket, where .stl runs to 94 MB.
  let fired = false;
  const geometry = new THREE.BufferGeometry();
  geometry.addEventListener('dispose', () => { fired = true; });
  disposeTree(geometry);
  assert.ok(fired, 'a bare BufferGeometry must be disposed');
});

test('disposeTree handles an array of materials', () => {
  const fired = [];
  const geometry = new THREE.BufferGeometry();
  const a = new THREE.MeshBasicMaterial();
  const b = new THREE.MeshBasicMaterial();
  a.addEventListener('dispose', () => fired.push('a'));
  b.addEventListener('dispose', () => fired.push('b'));
  const root = new THREE.Group();
  root.add(new THREE.Mesh(geometry, [a, b]));
  disposeTree(root);
  assert.deepEqual(fired.sort(), ['a', 'b']);
});

test('registering under budget evicts and disposes nothing', () => {
  resetModelCacheForTests();
  const cleared = [];
  const fired = [];
  for (const url of ['a', 'b', 'c']) {
    registerModel({
      url,
      loader: 'GLTFLoader',
      root: fakeModel(fired),
      bytes: 10 * MB,
      clearLoaderCache: (loader, u) => cleared.push(u),
    });
  }
  assert.deepEqual(cleared, []);
  assert.deepEqual(fired, []);
});

test('registering over budget clears and disposes the coldest', () => {
  resetModelCacheForTests();
  const cleared = [];
  const fired = [];
  for (const url of ['a', 'b', 'c', 'd']) {
    registerModel({
      url,
      loader: 'GLTFLoader',
      root: fakeModel(fired),
      bytes: 100 * MB,
      clearLoaderCache: (loader, u) => cleared.push(u),
    });
  }
  // On registering 'd': a,b,c,d = 400MB. Newest three fit in 300MB; 'a' does not.
  assert.deepEqual(cleared, ['a']);
  assert.deepEqual(fired.sort(), ['geometry', 'material', 'texture']);
});

test('re-registering an existing url refreshes it instead of duplicating it', () => {
  resetModelCacheForTests();
  const cleared = [];
  const fired = [];
  const reg = (url) =>
    registerModel({
      url,
      loader: 'GLTFLoader',
      root: fakeModel(fired),
      bytes: 100 * MB,
      clearLoaderCache: (loader, u) => cleared.push(u),
    });
  // a -> b -> c -> a. The revisit to 'a' makes it the newest, so the next
  // registration must drop 'b', the coldest — not 'a'.
  reg('a'); reg('b'); reg('c'); reg('a'); reg('d');
  assert.ok(!cleared.includes('a'), 'a was revisited and must not be evicted');
  assert.deepEqual(cleared, ['b']);
});

test('the model just registered is never the one evicted', () => {
  resetModelCacheForTests();
  const cleared = [];
  const fired = [];
  registerModel({
    url: 'huge',
    loader: 'GLTFLoader',
    root: fakeModel(fired),
    bytes: 900 * MB,
    clearLoaderCache: (loader, u) => cleared.push(u),
  });
  assert.deepEqual(cleared, []);
});

test('isRegisteredModel tells a model that loaded from one that never did', () => {
  // The viewer's failure path drops useLoader's cached REJECTION so a reopen retries, but must
  // never clear an entry the LRU owns: that would leak its GPU memory on the next register.
  resetModelCacheForTests();
  assert.equal(isRegisteredModel('loaded'), false);
  registerModel({ url: 'loaded', loader: 'L', root: {}, bytes: MB, clearLoaderCache: () => {} });
  assert.equal(isRegisteredModel('loaded'), true);
  assert.equal(isRegisteredModel('failed'), false);
});

test('an evicted model is no longer registered', () => {
  resetModelCacheForTests();
  const clear = () => {};
  registerModel({ url: 'old', loader: 'L', root: {}, bytes: 200 * MB, clearLoaderCache: clear });
  registerModel({ url: 'mid', loader: 'L', root: {}, bytes: 200 * MB, clearLoaderCache: clear });
  registerModel({ url: 'new', loader: 'L', root: {}, bytes: 200 * MB, clearLoaderCache: clear });
  assert.equal(isRegisteredModel('old'), false);
  assert.equal(isRegisteredModel('new'), true);
});

test('a copy is counted at the bytes its loader downloaded, not at the original file size', () => {
  resetModelCacheForTests();
  for (const loaded of [10 * MB, 40 * MB, 25 * MB]) noteDownloadedBytes('copy', loaded); // progress, then a stray smaller event
  assert.equal(cacheBytesFor('copy', 500 * MB), 40 * MB);
  assert.equal(cacheBytesFor('original', 80 * MB), 80 * MB, 'no progress: the file size');
  assert.equal(cacheBytesFor('original', String(80 * MB)), 80 * MB, 'a BIGINT string is a number');
  for (const bad of [0, -5, NaN, Infinity]) noteDownloadedBytes('odd', bad);
  assert.equal(cacheBytesFor('odd', 7), 7);
});

test('three 100 MB copies of 500 MB originals fit the budget together', () => {
  resetModelCacheForTests();
  const cleared = [];
  for (const url of ['a', 'b', 'c']) {
    noteDownloadedBytes(url, 100 * MB);
    registerModel({ url, loader: 'L', root: {}, bytes: cacheBytesFor(url, 500 * MB), clearLoaderCache: (l, u) => cleared.push(u) });
  }
  assert.deepEqual(cleared, []);
});

test('an evicted url forgets its download, so a reopen counts afresh', () => {
  resetModelCacheForTests();
  noteDownloadedBytes('old', 200 * MB);
  const clear = () => {};
  for (const url of ['old', 'mid', 'new']) registerModel({ url, loader: 'L', root: {}, bytes: cacheBytesFor(url, 200 * MB), clearLoaderCache: clear });
  assert.equal(isRegisteredModel('old'), false);
  assert.equal(cacheBytesFor('old', 3), 3);
});
