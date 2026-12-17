import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { buildChunkIndex, attachChunkIndex } from '../../lib/model/clickIndexBuild.ts';
import { chunkSource, chunkView } from '../../lib/model/clickIndex.ts';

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

test('a triangle with an index entry past the positions is skipped in the chunk, as three never hits it', () => {
  // T0 is drawn. T1 = (3, 4, 99): three reads vertex 99 as NaN and never hits T1, so the chunk's own arrays,
  // which the worker builds the BVH from, must not make a real triangle of 3, 4 and some other vertex.
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0, 10, 0, 0, 10, 1, 0]), 3));
  g.setIndex(new THREE.BufferAttribute(new Uint32Array([0, 1, 2, 3, 4, 99]), 1));
  const range = { start: 0, count: 2 };
  const source = chunkSource(g, range);
  assert.equal(source.index.length, 6, 'every triangle keeps its number');
  assert.equal(source.positions.length, 9, 'only the vertices of triangles three can hit');
  const own = new THREE.BufferGeometry();
  own.setAttribute('position', new THREE.BufferAttribute(source.positions, 3));
  own.setIndex(new THREE.BufferAttribute(source.index, 1));
  const data = () => buildChunkIndex(source.positions.slice(), source.index.slice());
  const across = new THREE.Ray(new THREE.Vector3(5, 0.2, -5), new THREE.Vector3(0, 0, 1)); // where (3, 4, 0) would be
  const onT0 = new THREE.Ray(new THREE.Vector3(0.2, 0.2, -5), new THREE.Vector3(0, 0, 1));
  for (const ray of [across, onT0]) {
    const expected = threeTriangles(g, ray);
    assert.deepEqual(bvhTriangles(attachChunkIndex(own, data()), ray), expected, 'the chunk’s own arrays');
    assert.deepEqual(bvhTriangles(attachChunkIndex(chunkView(g, range), data()), ray), expected, 'the view the page uses');
  }
  assert.deepEqual(threeTriangles(g, onT0), [0]);

  // A chunk with no triangle three can hit still builds, and proposes nothing.
  g.setIndex(new THREE.BufferAttribute(new Uint32Array([0, 1, 2, 97, 98, 99]), 1));
  const none = chunkSource(g, { start: 1, count: 1 });
  const view = chunkView(g, { start: 1, count: 1 });
  const bvh = attachChunkIndex(view, buildChunkIndex(none.positions, none.index));
  for (const ray of [across, onT0]) assert.deepEqual(bvhTriangles(bvh, ray), []);
});
