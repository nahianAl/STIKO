import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Document, PropertyType, WebIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { dedup, weld } from '@gltf-transform/functions';
import { fastDedup, hashBytes, unshareAccessors } from '../../lib/model/fastDedup.ts';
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

// fastDedup(types) hands dedup() the other types only: the linear pass has merged the accessors, and an ACCESSOR
// in the list must not bring dedup()'s quadratic accessor step back.
for (const [name, build] of OPTIMIZE_FIXTURES) {
  test(`fastDedup([ACCESSOR, MESH, SKIN]) writes what fastDedup([MESH, SKIN]) writes: ${name}`, async () => {
    const types = [PropertyType.MESH, PropertyType.SKIN];
    const without = await bytesAfter(build, fastDedup(types));
    assert.ok((await bytesAfter(build, fastDedup([PropertyType.ACCESSOR, ...types]))).equals(without));
    assert.ok((await bytesAfter(build, fastDedup([PropertyType.ACCESSOR]))).equals(await bytesAfter(build, fastDedup([]))));
  });
}

test('an ACCESSOR in the list does not run glTF Transform\'s accessor step', async () => {
  const merged = async (...transforms) => {
    const doc = OPTIMIZE_FIXTURES.find(([name]) => name === 'indexed named quads')[1]();
    const messages = [];
    doc.setLogger({ debug: (m) => messages.push(String(m)), info() {}, warn() {}, error() {} });
    await doc.transform(...transforms);
    return messages.filter((m) => /Merged \d+ of \d+ accessors/.test(m)).length;
  };
  assert.equal(await merged(dedup()), 1, 'the probe sees dedup()\'s accessor step');
  assert.equal(await merged(fastDedup([PropertyType.ACCESSOR, PropertyType.MESH])), 0);
  assert.equal(await merged(fastDedup([PropertyType.ACCESSOR])), 0);
});

/** Document with one primitive per Uint32 index array, in order. */
function primitivesIndexedBy(...arrays) {
  const doc = new Document();
  const buffer = doc.createBuffer();
  const mesh = doc.createMesh('m');
  const accessors = arrays.map((array) => doc.createAccessor().setType('SCALAR').setArray(array).setBuffer(buffer));
  for (const accessor of accessors) mesh.addPrimitive(doc.createPrimitive().setIndices(accessor));
  return { doc, mesh, accessors };
}

// FNV-1a over 32-bit words: h = imul(h ^ word, prime), seeded with 0x811c9dc5 ^ byteLength. For two words,
// (a, b) and (a2, b2) collide when imul(seed ^ a) ^ b == imul(seed ^ a2) ^ b2.
function collidingWords() {
  const prime = 0x01000193;
  const seed = (0x811c9dc5 ^ 8) | 0;
  const [a, b, a2] = [1, 2, 3];
  const b2 = (Math.imul(seed ^ a, prime) ^ b ^ Math.imul(seed ^ a2, prime)) >>> 0;
  return [new Uint32Array([a, b]), new Uint32Array([a2, b2])];
}

test('two different arrays with the same hash are not merged; a later copy of the second merges into it', async () => {
  const [x, y] = collidingWords();
  const bytes = (array) => new Uint8Array(array.buffer, array.byteOffset, array.byteLength);
  assert.equal(hashBytes(bytes(x)), hashBytes(bytes(y)), 'the pair collides (if the hash changed, find a new pair)');
  assert.notDeepEqual([...x], [...y]);
  const { doc, mesh, accessors } = primitivesIndexedBy(x, y, new Uint32Array(y));
  await doc.transform(fastDedup([]));
  // Positions in `accessors`, not the accessors themselves: a failed deepEqual on glTF Transform properties never finishes printing.
  const drawn = mesh.listPrimitives().map((p) => accessors.indexOf(p.getIndices()));
  assert.deepEqual(drawn, [0, 1, 1]);
  assert.deepEqual(doc.getRoot().listAccessors().map((a) => accessors.indexOf(a)), [0, 1]);
  assert.deepEqual([...accessors[0].getArray()], [...x]);
  assert.deepEqual([...accessors[1].getArray()], [...y]);
});
