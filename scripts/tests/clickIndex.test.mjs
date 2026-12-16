import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import {
  clickIndexEnabled,
  isIndexCandidate,
  planChunks,
  chunkView,
  chunkSource,
  collectIndexGeometries,
  registerClickIndex,
  getClickIndex,
  MIN_INDEX_TRIANGLES,
  CHUNK_TRIANGLES,
} from '../../lib/model/clickIndex.ts';

const knot = () => new THREE.TorusKnotGeometry(1, 0.35, 200, 32); // 12,800 triangles, indexed

test('the kill switch is on unless set to off', () => {
  assert.equal(clickIndexEnabled(undefined), true);
  assert.equal(clickIndexEnabled(''), true);
  assert.equal(clickIndexEnabled('on'), true);
  assert.equal(clickIndexEnabled('off'), false);
  assert.equal(clickIndexEnabled(' OFF '), false);
});

test('the default thresholds are the spec values', () => {
  assert.equal(MIN_INDEX_TRIANGLES, 100_000);
  assert.equal(CHUNK_TRIANGLES, 1_000_000);
});

test('candidates are plain meshes without morph targets', () => {
  const g = knot();
  assert.equal(isIndexCandidate(new THREE.Mesh(g)), true);
  assert.equal(isIndexCandidate(new THREE.InstancedMesh(g, undefined, 2)), false);
  assert.equal(isIndexCandidate(new THREE.SkinnedMesh(g)), false);
  assert.equal(isIndexCandidate(new THREE.Group()), false);
  assert.equal(isIndexCandidate(new THREE.LineSegments(g)), false);
  const morphed = knot();
  morphed.morphAttributes.position = [morphed.attributes.position.clone()];
  assert.equal(isIndexCandidate(new THREE.Mesh(morphed)), false);
});

test('small geometries get no plan', () => {
  assert.equal(planChunks(knot()), null); // 12,800 < 100,000
  assert.equal(planChunks(knot(), 20_000), null);
});

test('chunks cover every drawn triangle once, in order, none bigger than the chunk size', () => {
  const ranges = planChunks(knot(), 1_000, 3_000);
  assert.equal(ranges.length, 5);
  let next = 0;
  for (const r of ranges) {
    assert.equal(r.start, next);
    assert.ok(r.count > 0 && r.count <= 3_000);
    next = r.start + r.count;
  }
  assert.equal(next, 12_800);
});

test('a draw range limits the plan', () => {
  const g = knot();
  g.setDrawRange(300, 9_000); // triangles 100..3099
  const ranges = planChunks(g, 1_000, 2_000);
  assert.equal(ranges[0].start, 100);
  const last = ranges[ranges.length - 1];
  assert.equal(last.start + last.count, 3_100);
});

test('a draw range or group that is not whole triangles gets no plan', () => {
  const a = knot();
  a.setDrawRange(1, 3_000);
  assert.equal(planChunks(a, 1_000, 2_000), null);
  const b = knot();
  b.addGroup(0, 3_001, 0);
  assert.equal(planChunks(b, 1_000, 2_000), null);
});

test('a negative draw-range start gets no plan', () => {
  const g = knot();
  g.setDrawRange(-3, Infinity);
  assert.equal(planChunks(g, 1_000, 2_000), null);
});

test('an indexed chunk view shares the index array and the position attribute', () => {
  const g = knot();
  const view = chunkView(g, { start: 100, count: 50 });
  assert.equal(view.attributes.position, g.attributes.position);
  assert.equal(view.index.count, 150);
  assert.equal(view.index.array.buffer, g.index.array.buffer);
  assert.equal(view.index.getX(0), g.index.getX(300));
});

test('a non-indexed chunk view shares the position array, plain or interleaved', () => {
  const soup = knot().toNonIndexed();
  const view = chunkView(soup, { start: 10, count: 5 });
  assert.equal(view.index, null);
  assert.equal(view.attributes.position.count, 15);
  assert.equal(view.attributes.position.array.buffer, soup.attributes.position.array.buffer);
  assert.equal(view.attributes.position.getX(0), soup.attributes.position.getX(30));

  const p = soup.attributes.position;
  const packed = new Float32Array(p.count * 4);
  for (let i = 0; i < p.count; i++) packed.set([p.getX(i), p.getY(i), p.getZ(i), 7], i * 4);
  const interleaved = new THREE.BufferGeometry();
  interleaved.setAttribute('position', new THREE.InterleavedBufferAttribute(new THREE.InterleavedBuffer(packed, 4), 3, 0));
  const iv = chunkView(interleaved, { start: 10, count: 5 });
  assert.equal(iv.attributes.position.count, 15);
  assert.equal(iv.attributes.position.getZ(4), p.getZ(34));
  assert.equal(iv.attributes.position.data.array.buffer, packed.buffer);
});

test('the worker input is private copies in float32', () => {
  const g = knot();
  const src = chunkSource(g, { start: 100, count: 50 });
  assert.ok(src.positions instanceof Float32Array);
  assert.ok(src.index instanceof Uint32Array);
  assert.equal(src.index.length, 150);
  assert.notEqual(src.positions.buffer, g.attributes.position.array.buffer);
  assert.notEqual(src.index.buffer, g.index.array.buffer);
  // Only the vertices these 50 triangles use, each once, numbered in order of first use.
  const used = new Set();
  for (let i = 300; i < 450; i++) used.add(g.index.getX(i));
  assert.equal(src.positions.length, used.size * 3);
  assert.ok(src.positions.length < g.attributes.position.count * 3);
  for (let k = 0; k < 150; k++) {
    const v = g.index.getX(300 + k);
    const local = src.index[k];
    assert.equal(src.positions[local * 3], g.attributes.position.getX(v));
    assert.equal(src.positions[local * 3 + 1], g.attributes.position.getY(v));
    assert.equal(src.positions[local * 3 + 2], g.attributes.position.getZ(v));
  }
  assert.equal(src.index[0], 0);

  const soup = knot().toNonIndexed();
  const s2 = chunkSource(soup, { start: 10, count: 5 });
  assert.equal(s2.index, null);
  assert.equal(s2.positions.length, 45);
  assert.equal(s2.positions[0], soup.attributes.position.getX(30));

  const quantized = new THREE.BufferGeometry();
  quantized.setAttribute('position', new THREE.BufferAttribute(new Int16Array([32767, 0, 0, 0, 32767, 0, 0, 0, 32767]), 3, true));
  const s3 = chunkSource(quantized, { start: 0, count: 1 });
  assert.equal(s3.positions[0], 1);
});

test('an indexed chunk over interleaved or quantized positions reads them the way three does', () => {
  // Two triangles over four vertices; the chunk is the second triangle only (vertices 1, 3, 2).
  const index = new Uint16Array([0, 1, 2, 1, 3, 2]);
  const interleaved = new THREE.BufferGeometry();
  const buffer = new THREE.InterleavedBuffer(new Float32Array([
    0, 0, 0, 9, 1, 0, 0, 9, 0, 1, 0, 9, 1, 1, 0, 9,
  ]), 4);
  interleaved.setAttribute('position', new THREE.InterleavedBufferAttribute(buffer, 3, 0));
  interleaved.setIndex(new THREE.BufferAttribute(index, 1));
  const a = chunkSource(interleaved, { start: 1, count: 1 });
  assert.ok(a.index instanceof Uint32Array);
  assert.deepEqual(Array.from(a.index), [0, 1, 2]);
  assert.deepEqual(Array.from(a.positions), [1, 0, 0, 1, 1, 0, 0, 1, 0]);

  const quantized = new THREE.BufferGeometry();
  quantized.setAttribute('position', new THREE.BufferAttribute(new Int16Array([
    0, 0, 0, 32767, 0, 0, 0, 32767, 0, 32767, 32767, 0,
  ]), 3, true));
  quantized.setIndex(new THREE.BufferAttribute(index, 1));
  const b = chunkSource(quantized, { start: 1, count: 1 });
  assert.deepEqual(Array.from(b.index), [0, 1, 2]);
  assert.deepEqual(Array.from(b.positions), [1, 0, 0, 1, 1, 0, 0, 1, 0]);
});

test('collecting finds each candidate geometry once and skips the rest', () => {
  const shared = knot();
  const root = new THREE.Group();
  root.add(new THREE.Mesh(shared), new THREE.Mesh(shared), new THREE.InstancedMesh(knot(), undefined, 2));
  const found = collectIndexGeometries(root);
  assert.equal(found.length, 1);
  assert.equal(found[0], shared);
  const lone = knot();
  assert.deepEqual(collectIndexGeometries(lone), [lone]);
});

test('registering is idempotent and starts every chunk pending', () => {
  const g = knot();
  assert.equal(getClickIndex(g), null);
  const entry = registerClickIndex(g, planChunks(g, 1_000, 3_000));
  assert.equal(registerClickIndex(g, [{ start: 0, count: 1 }]), entry);
  assert.equal(getClickIndex(g), entry);
  assert.equal(entry.triangles, 12_800);
  assert.equal(entry.chunks.length, 5);
  assert.ok(entry.chunks.every((c) => c.state === 'pending' && c.bvh === null && c.view.isBufferGeometry));
  assert.ok(entry.probe.isMesh);
});
