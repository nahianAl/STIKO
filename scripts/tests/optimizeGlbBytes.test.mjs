import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { WebIO } from '@gltf-transform/core';
import { optimizeGlb } from '../../lib/model/optimizeGlb.ts';
import { OPTIMIZE_FIXTURES } from './helpers/optimizeGlbFixtures.mjs';

// optimizeGlb's output, byte for byte, as glTF Transform's own dedup() made it: sha256 of the GLB each fixture
// gives, recorded 2026-12-18 on main 48cb44d (glTF Transform 4.4.2). The linear steps (lib/model/fastDedup.ts)
// must not change one byte. A new glTF Transform version may: record them again then, from the old steps.
const EXPECTED = {
  'unnamed fragments': 'e93ddd0caafe8b754239e016e0448f4618a8a82871a0bb53ead90c4930aa6dbe',
  'one material': '5ce4e0ac1a17686b8ce51cd04e448037a2cd06107b613f99852f9bbb902ccf0c',
  'line strips': '5e79cdb797674e9d8ad77bcb493a9ea0a4a33986208ff569c6bc51d6492a6515',
  'named parts': '47e10118a4906219893306d6554e9bbd455c28d20b0cd729617b97fdb26c0530',
  'same-named siblings': 'fcc9a7b825aa6b35137de56e5a45545e07817405e85d9f046ca5906c01248199',
  'named ancestor': '865fd7c300f17a4f20538813a824a7ee975aa0fa7b2c361444dbf0a231bd4afd',
  'repeated bolts': 'b379dc300b5b7c32ff0f6f16489a628495f3f3c75a32a4da5cc0e7d08e904761',
  'lines and triangles in a part': 'be7b08a489170fdeaa74732dec07d576a17c0520287a1e22271ceb6f3f0edd6f',
  'indexed named quads': 'cf9d32d9edfb153d4dbf9c87c9134ec204dcceff8974931bf7cc6a01e6c2ed01',
  'unnamed indexed with points': '319dc19883d8b440ab5484d40aca83d474f8081f9cdcebc47b67746c4179e3c5',
  'animated and sparse': 'e4934910242a0cd9cafb8639e74f256cc6359dba8ad958e28344e6f207dfcf6d',
  // Recorded 2026-12-18 from optimizeGlb at 7622de7 (before the linear steps), not from the code under test.
  'sparse shared by parts': 'b283a019d15a98b4bf147e3ae6c758498e8ae849ef92f186954da4720b20f659',
};

test('every fixture has a recorded output', () => {
  assert.deepEqual(OPTIMIZE_FIXTURES.map(([name]) => name), Object.keys(EXPECTED));
});

for (const [name, build] of OPTIMIZE_FIXTURES) {
  test(`optimizeGlb's output is byte for byte what it was: ${name}`, async () => {
    const glb = await new WebIO().writeBinary(build());
    const { buffer } = await optimizeGlb(glb.buffer.slice(glb.byteOffset, glb.byteOffset + glb.byteLength));
    assert.equal(createHash('sha256').update(new Uint8Array(buffer)).digest('hex'), EXPECTED[name]);
  });
}
