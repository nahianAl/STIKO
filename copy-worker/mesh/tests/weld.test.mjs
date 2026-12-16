import { test } from 'node:test';
import assert from 'node:assert/strict';
import { THREE } from '../three_env.mjs';
import { weldExact } from '../weld.mjs';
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
