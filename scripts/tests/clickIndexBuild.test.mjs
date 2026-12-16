import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { buildChunkIndex, attachChunkIndex } from '../../lib/model/clickIndexBuild.ts';
import { chunkSource } from '../../lib/model/clickIndex.ts';

/** Triangle numbers three's own raycast hits on `geometry` with a double-sided material. */
function threeTriangles(geometry, ray) {
  const mesh = new THREE.Mesh(geometry, new THREE.MeshBasicMaterial({ side: THREE.DoubleSide }));
  const raycaster = new THREE.Raycaster(ray.origin, ray.direction);
  return raycaster.intersectObject(mesh).map((h) => h.faceIndex).sort((a, b) => a - b);
}

function bvhTriangles(bvh, ray) {
  return bvh.raycast(ray, THREE.DoubleSide).map((h) => h.faceIndex).sort((a, b) => a - b);
}

const rays = [
  new THREE.Ray(new THREE.Vector3(-3, 0.1, 0.05), new THREE.Vector3(1, 0, 0)),
  new THREE.Ray(new THREE.Vector3(0.2, -3, 0.3), new THREE.Vector3(0, 1, 0)),
  new THREE.Ray(new THREE.Vector3(0.05, 0.4, -3), new THREE.Vector3(0, 0, 1)),
  new THREE.Ray(new THREE.Vector3(2, 2, 2), new THREE.Vector3(-1, -1, -1).normalize()),
];

test('an indexed chunk finds the triangles three finds', () => {
  const knot = new THREE.TorusKnotGeometry(1, 0.35, 120, 24);
  const data = buildChunkIndex(knot.attributes.position.array.slice(), knot.index.array.slice());
  const view = new THREE.BufferGeometry();
  view.setAttribute('position', knot.attributes.position);
  view.setIndex(knot.index);
  const bvh = attachChunkIndex(view, data);
  for (const ray of rays) assert.deepEqual(bvhTriangles(bvh, ray), threeTriangles(knot, ray));
});

test('a non-indexed chunk is built without adding an index', () => {
  const soup = new THREE.TorusKnotGeometry(1, 0.35, 120, 24).toNonIndexed();
  const data = buildChunkIndex(soup.attributes.position.array.slice(), null);
  assert.equal(data.indirectBuffer.length, soup.attributes.position.count / 3);
  const view = new THREE.BufferGeometry();
  view.setAttribute('position', soup.attributes.position);
  const bvh = attachChunkIndex(view, data);
  assert.equal(view.index, null);
  for (const ray of rays) assert.deepEqual(bvhTriangles(bvh, ray), threeTriangles(soup, ray));
});

test('the serialised data survives a transfer, as it does between worker and page', () => {
  const knot = new THREE.TorusKnotGeometry(1, 0.35, 120, 24);
  const data = buildChunkIndex(knot.attributes.position.array.slice(), knot.index.array.slice());
  const moved = structuredClone(data, { transfer: [...data.roots, data.indirectBuffer.buffer] });
  const view = new THREE.BufferGeometry();
  view.setAttribute('position', knot.attributes.position);
  view.setIndex(knot.index);
  const bvh = attachChunkIndex(view, moved);
  for (const ray of rays) assert.deepEqual(bvhTriangles(bvh, ray), threeTriangles(knot, ray));
});

test('attaching never touches the view geometry index', () => {
  const knot = new THREE.TorusKnotGeometry(1, 0.35, 60, 12);
  const before = knot.index.array.slice();
  const data = buildChunkIndex(knot.attributes.position.array.slice(), knot.index.array.slice());
  attachChunkIndex(knot, data);
  assert.deepEqual(knot.index.array, before);
});

test('a compacted chunk builds the same BVH as one given every vertex', () => {
  const g = new THREE.TorusKnotGeometry(1, 0.3, 200, 32); // indexed, ~12.8k triangles
  const range = { start: 4000, count: 3000 };
  const compact = chunkSource(g, range);
  const full = {
    positions: Float32Array.from(g.attributes.position.array),
    index: Uint32Array.from(g.index.array.subarray(range.start * 3, (range.start + range.count) * 3)),
  };
  const a = buildChunkIndex(compact.positions, compact.index);
  const b = buildChunkIndex(full.positions, full.index);
  assert.equal(a.roots.length, b.roots.length);
  for (let i = 0; i < a.roots.length; i++) {
    assert.deepEqual(new Uint8Array(a.roots[i]), new Uint8Array(b.roots[i]), `root ${i}`);
  }
  assert.deepEqual(Array.from(a.indirectBuffer), Array.from(b.indirectBuffer));
});
