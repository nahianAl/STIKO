import { test } from 'node:test';
import assert from 'node:assert/strict';
import { THREE } from '../three_env.mjs';
import { rowHash, weldExact } from '../weld.mjs';
import { expandedPositions } from '../describe.mjs';

test('weldExact joins only identical corners, keeps triangle order and groups, and keeps -0 apart from 0', () => {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute([0, 0, 0, 1, 0, 0, 0, 1, 0, 1, 0, 0, 0, 1, 0, 1, 1, 0, 0, 0, 0, -0, 0, 0, 1, 1, 0], 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute([1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 0, 0, 0, 1, 1, 1, 1, 1, 1], 3));
  g.addGroup(0, 6, 0);
  g.addGroup(6, 3, 1);
  const w = weldExact(g);
  // corners: (0,0,0 white) (1,0,0 white) (0,1,0 white) (1,1,0 white) (0,0,0 black) (-0,0,0 white)
  assert.equal(w.attributes.position.count, 6);
  assert.deepEqual(Array.from(w.index.array), [0, 1, 2, 1, 2, 3, 4, 5, 3]);
  assert.deepEqual(expandedPositions(w), Array.from(g.attributes.position.array));
  assert.deepEqual(w.groups, g.groups);
});

/** An n × n grid of unit squares in z = 0, two triangles each, every corner its own: STL's layout. */
function grid(n) {
  const p = [];
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < n; j++) for (const [a, b] of [[i, j], [i + 1, j], [i, j + 1], [i + 1, j], [i + 1, j + 1], [i, j + 1]]) p.push(a, b, 0);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(p, 3));
  return g;
}

test('weldExact spreads integer coordinates over its table: the hash is mixed before its low bits are kept', () => {
  // Whole numbers below 256 have floats whose low 16 bits are zero; without a final mix every one of these
  // corners lands in the same slot, and the linear probing turns the weld quadratic.
  const n = 64;
  const bits = new Uint32Array(new Float32Array(grid(n - 1).attributes.position.array).buffer);
  const corners = new Map();
  for (let r = 0; r < bits.length / 3; r++) corners.set(`${bits[3 * r]},${bits[3 * r + 1]}`, 3 * r);
  assert.equal(corners.size, n * n);
  const mask = 2 * n * n - 1; // a table twice the size of the keys, as weldExact sizes its own
  const slots = new Set([...corners.values()].map((start) => rowHash(bits, start, 3) & mask));
  assert.ok(slots.size >= 0.6 * corners.size, `${corners.size} corners share ${slots.size} slots`);
});

test('weldExact on an integer grid: each point once, the same triangles in the same order', () => {
  const g = grid(40);
  const w = weldExact(g);
  assert.equal(w.attributes.position.count, 41 * 41);
  assert.deepEqual(expandedPositions(w), Array.from(g.attributes.position.array));
});
