import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { buildClickIndex } from '../../lib/model/runClickIndex.ts';
import { getClickIndex } from '../../lib/model/clickIndex.ts';
import { buildChunkIndex } from '../../lib/model/clickIndexBuild.ts';

const SMALL = { minTriangles: 1_000, chunkTriangles: 3_000 };

/**
 * A worker that builds inline on a microtask. `failAt` replies ok:false for those message numbers;
 * `crashAt` fires onerror instead. `seen` records, at each post, the index length and the states of
 * `watch`'s chunks.
 */
function fakeWorkers({ failAt = [], crashAt = -1, watch = null } = {}) {
  const made = [];
  const createWorker = () => {
    let n = 0;
    const w = {
      onmessage: null, onerror: null, onmessageerror: null, terminated: false, seen: [],
      postMessage(msg) {
        const at = n++;
        w.seen.push({ indexLength: msg.index?.length ?? msg.positions.length / 3, states: watch ? getClickIndex(watch).chunks.map((c) => c.state) : null });
        queueMicrotask(() => {
          if (w.terminated) return;
          if (at === crashAt) return w.onerror?.({ message: 'boom' });
          if (failAt.includes(at)) return w.onmessage?.({ data: { ok: false, error: 'nope' } });
          w.onmessage?.({ data: { ok: true, ...buildChunkIndex(msg.positions, msg.index) } });
        });
      },
      terminate() { w.terminated = true; },
    };
    made.push(w);
    return w;
  };
  return { createWorker, made };
}

const big = () => new THREE.TorusKnotGeometry(1, 0.35, 200, 32); // 12,800 triangles: 5 chunks
const small = () => new THREE.TorusKnotGeometry(1, 0.35, 100, 16); // 3,200 triangles: 2 chunks

test('builds every chunk, bigger geometries first, then stops the worker', async () => {
  const a = small();
  const b = big();
  const { createWorker, made } = fakeWorkers();
  await buildClickIndex([a, b], { ...SMALL, createWorker }).promise;
  for (const g of [a, b]) assert.ok(getClickIndex(g).chunks.every((c) => c.state === 'built' && c.bvh));
  assert.equal(made.length, 1);
  assert.equal(made[0].terminated, true);
  assert.equal(made[0].seen.length, 7);
  assert.ok(made[0].seen[0].indexLength > made[0].seen[6].indexLength); // big's chunks went first
});

test('chunks attach one at a time', async () => {
  const g = big();
  const { createWorker, made } = fakeWorkers({ watch: g });
  await buildClickIndex([g], { ...SMALL, createWorker }).promise;
  assert.deepEqual(made[0].seen[1].states, ['built', 'building', 'pending', 'pending', 'pending']);
});

test('a failed chunk falls back and the rest still build', async () => {
  const g = big();
  const warn = console.warn;
  console.warn = () => {};
  try {
    const { createWorker } = fakeWorkers({ failAt: [1] });
    await buildClickIndex([g], { ...SMALL, createWorker }).promise;
  } finally {
    console.warn = warn;
  }
  assert.deepEqual(getClickIndex(g).chunks.map((c) => c.state), ['built', 'failed', 'built', 'built', 'built']);
  assert.equal(getClickIndex(g).chunks[1].bvh, null);
});

test('a dead worker ends the queue and leaves unbuilt chunks pending', async () => {
  const g = big();
  const warn = console.warn;
  console.warn = () => {};
  let made;
  try {
    const fake = fakeWorkers({ crashAt: 1 });
    made = fake.made;
    await buildClickIndex([g], { ...SMALL, createWorker: fake.createWorker }).promise;
  } finally {
    console.warn = warn;
  }
  assert.deepEqual(getClickIndex(g).chunks.map((c) => c.state), ['built', 'pending', 'pending', 'pending', 'pending']);
  assert.equal(made[0].terminated, true);
});

test('cancel stops the worker and returns the chunk in flight to pending', async () => {
  const g = big();
  const { createWorker, made } = fakeWorkers();
  const job = buildClickIndex([g], { ...SMALL, createWorker });
  job.cancel();
  await job.promise;
  assert.equal(made[0].terminated, true);
  assert.ok(getClickIndex(g).chunks.every((c) => c.state === 'pending'));
});

test('a later job builds only what is left, and nothing at all when everything is built', async () => {
  const g = big();
  const first = fakeWorkers({ crashAt: 2 });
  const warn = console.warn;
  console.warn = () => {};
  try {
    await buildClickIndex([g], { ...SMALL, createWorker: first.createWorker }).promise;
  } finally {
    console.warn = warn;
  }
  const second = fakeWorkers();
  await buildClickIndex([g], { ...SMALL, createWorker: second.createWorker }).promise;
  assert.equal(second.made[0].seen.length, 3);
  assert.ok(getClickIndex(g).chunks.every((c) => c.state === 'built'));
  const third = fakeWorkers();
  await buildClickIndex([g], { ...SMALL, createWorker: third.createWorker }).promise;
  assert.equal(third.made.length, 0);
});

test('no worker support leaves the geometry registered with nothing built', async () => {
  const g = big();
  const warn = console.warn;
  console.warn = () => {};
  try {
    await buildClickIndex([g], { ...SMALL, createWorker: () => null }).promise;
  } finally {
    console.warn = warn;
  }
  assert.ok(getClickIndex(g).chunks.every((c) => c.state === 'pending'));
});

test('geometries under the threshold are ignored', async () => {
  const g = big();
  const { createWorker, made } = fakeWorkers();
  await buildClickIndex([g], { createWorker }).promise; // default 100,000 threshold
  assert.equal(getClickIndex(g), null);
  assert.equal(made.length, 0);
});

test('a geometry that cannot be planned is skipped with a warning, and the rest still build', async (t) => {
  const bad = big();
  bad.getAttribute = () => { throw new Error('exotic geometry'); };
  const good = small();
  const warn = t.mock.method(console, 'warn', () => {});
  const { createWorker } = fakeWorkers();
  await buildClickIndex([bad, good], { ...SMALL, createWorker }).promise;
  assert.ok(getClickIndex(good).chunks.every((c) => c.state === 'built'));
  assert.equal(warn.mock.callCount(), 1);
  assert.ok(warn.mock.calls[0].arguments[0].startsWith('[click-index]'));
});
