import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PropertyType, WebIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { dedup, weld } from '@gltf-transform/functions';
import { fastDedup, unshareAccessors } from '../../lib/model/fastDedup.ts';
import { OPTIMIZE_FIXTURES } from './helpers/optimizeGlbFixtures.mjs';

const io = new WebIO().registerExtensions(ALL_EXTENSIONS);
const bytesAfter = async (build, ...transforms) => {
  const doc = build();
  await doc.transform(...transforms);
  return Buffer.from(await io.writeBinary(doc));
};

for (const [name, build] of OPTIMIZE_FIXTURES) {
  test(`fastDedup() writes what dedup() writes: ${name}`, async () => {
    assert.ok((await bytesAfter(build, fastDedup())).equals(await bytesAfter(build, dedup())));
  });

  test(`fastDedup([MESH, SKIN]) writes what dedup({ ACCESSOR, MESH, SKIN }) writes: ${name}`, async () => {
    const types = [PropertyType.MESH, PropertyType.SKIN];
    const theirs = await bytesAfter(build, dedup({ propertyTypes: [PropertyType.ACCESSOR, ...types] }));
    assert.ok((await bytesAfter(build, fastDedup(types))).equals(theirs));
  });

  test(`unshareAccessors() before weld() changes nothing weld() writes: ${name}`, async () => {
    const plain = await bytesAfter(build, fastDedup(), weld());
    assert.ok((await bytesAfter(build, fastDedup(), unshareAccessors(), weld())).equals(plain));
  });
}

test('one index accessor drawn by many primitives: each gets its own after unshareAccessors, on the same array', async () => {
  const doc = OPTIMIZE_FIXTURES.find(([name]) => name === 'indexed named quads')[1]();
  await doc.transform(fastDedup());
  const primitives = doc.getRoot().listMeshes().flatMap((mesh) => mesh.listPrimitives());
  assert.equal(new Set(primitives.map((p) => p.getIndices())).size, 1, 'dedup left one index accessor');
  await doc.transform(unshareAccessors());
  assert.equal(new Set(primitives.map((p) => p.getIndices())).size, primitives.length);
  assert.equal(new Set(primitives.map((p) => p.getIndices().getArray())).size, 1, 'no index data is copied');
});
