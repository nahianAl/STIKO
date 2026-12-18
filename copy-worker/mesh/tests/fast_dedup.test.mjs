import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Document } from '@gltf-transform/core';
import { join } from '@gltf-transform/functions';
import { unshareMeshes } from '../../../lib/model/fastDedup.ts';

/** One triangle mesh drawn by `copies` nodes side by side, as dedup leaves every copy of one part. */
function copiesOfOnePart(copies) {
  const doc = new Document();
  const buffer = doc.createBuffer();
  const position = doc.createAccessor().setType('VEC3').setArray(new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0])).setBuffer(buffer);
  const indices = doc.createAccessor().setType('SCALAR').setArray(new Uint32Array([0, 1, 2])).setBuffer(buffer);
  const primitive = doc.createPrimitive().setAttribute('POSITION', position).setIndices(indices).setMaterial(doc.createMaterial());
  const mesh = doc.createMesh().addPrimitive(primitive);
  const scene = doc.createScene();
  for (let i = 0; i < copies; i++) scene.addChild(doc.createNode().setMesh(mesh).setTranslation([2 * i, 0, i]));
  return doc;
}

/** What each node draws, in node order. */
function drawn(doc) {
  return doc.getRoot().listNodes().filter((n) => n.getMesh()?.listPrimitives().length).map((n) => ({
    matrix: n.getMatrix(),
    primitives: n.getMesh().listPrimitives().map((p) => ({
      mode: p.getMode(),
      position: Array.from(p.getAttribute('POSITION').getArray()),
      indices: Array.from(p.getIndices().getArray()),
      material: doc.getRoot().listMaterials().indexOf(p.getMaterial()),
    })),
  }));
}

test('unshareMeshes: each node gets a mesh, primitives and accessors of its own, on the same typed arrays', async () => {
  const doc = copiesOfOnePart(3);
  await doc.transform(unshareMeshes());
  const primitives = doc.getRoot().listNodes().map((n) => n.getMesh().listPrimitives());
  assert.equal(new Set(doc.getRoot().listNodes().map((n) => n.getMesh())).size, 3);
  assert.deepEqual(primitives.map((list) => list.length), [1, 1, 1]);
  const flat = primitives.flat();
  assert.equal(new Set(flat).size, 3);
  assert.equal(new Set(flat.map((p) => p.getAttribute('POSITION'))).size, 3);
  assert.equal(new Set(flat.map((p) => p.getIndices())).size, 3);
  assert.equal(new Set(flat.map((p) => p.getAttribute('POSITION').getArray())).size, 1, 'no vertex data is copied');
  assert.equal(new Set(flat.map((p) => p.getMaterial())).size, 1);
});

test('unshareMeshes: join() makes the same from it', async () => {
  const plain = copiesOfOnePart(5);
  await plain.transform(join({ keepNamed: false, cleanup: false }));
  const unshared = copiesOfOnePart(5);
  await unshared.transform(unshareMeshes(), join({ keepNamed: false, cleanup: false }));
  assert.deepEqual(drawn(unshared), drawn(plain));
  assert.equal(drawn(plain).length, 1, 'the five copies were joined');
});
