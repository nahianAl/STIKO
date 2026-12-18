import { test } from 'node:test';
import assert from 'node:assert/strict';
import { WebIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import {
  PARTS_LINE, STIKO_PARTS, TOO_MANY_PARTS_NOTE, droppedPartsExtras, droppedPartsOf, partsPanelContent,
} from '../../lib/model/glbCopy.ts';
import { optimizeGlb } from '../../lib/model/optimizeGlb.ts';
import { PART_MARKER } from '../../lib/model/partTree.ts';
import { OPTIMIZE_FIXTURES } from './helpers/optimizeGlbFixtures.mjs';

test('the part line starts at 10,000 and the note is the spec\'s', () => {
  assert.equal(PARTS_LINE, 10_000);
  assert.equal(STIKO_PARTS, 'stikoParts');
  assert.equal(TOO_MANY_PARTS_NOTE, 'This model has too many parts to list them here.');
});

test('stikoParts: written as { dropped: true, count } and read back', () => {
  assert.deepEqual(droppedPartsExtras(12_345), { stikoParts: { dropped: true, count: 12_345 } });
  assert.deepEqual(droppedPartsOf(droppedPartsExtras(12_345)), { dropped: true, count: 12_345 });
  assert.deepEqual(droppedPartsOf({ other: 1, ...droppedPartsExtras(0) }), { dropped: true, count: 0 });
});

test('stikoParts: anything else reads as no record', () => {
  for (const extras of [
    undefined, null, 'x', 7, {}, { stikoParts: null }, { stikoParts: 'yes' }, { stikoParts: { dropped: 'true', count: 3 } },
    { stikoParts: { dropped: true } }, { stikoParts: { dropped: true, count: '3' } }, { stikoParts: { dropped: true, count: 2.5 } },
    { stikoParts: { dropped: true, count: -1 } }, { stikoParts: { dropped: false, count: 3 } },
  ]) {
    assert.equal(droppedPartsOf(extras), null, JSON.stringify(extras));
  }
});

test('the Parts panel: the list when there are parts, the note when the copy dropped them, else nothing', () => {
  assert.equal(partsPanelContent(3, false), 'list');
  assert.equal(partsPanelContent(3, true), 'list');
  assert.equal(partsPanelContent(0, true), 'note');
  assert.equal(partsPanelContent(0, false), 'none');
});

async function optimized(name, options) {
  const doc = OPTIMIZE_FIXTURES.find(([fixture]) => fixture === name)[1]();
  const glb = await new WebIO().writeBinary(doc);
  const result = await optimizeGlb(glb.buffer.slice(glb.byteOffset, glb.byteOffset + glb.byteLength), options);
  const out = await new WebIO().registerExtensions(ALL_EXTENSIONS).readBinary(new Uint8Array(result.buffer));
  const markers = out.getRoot().listNodes().filter((node) => node.getExtras()[PART_MARKER] === true).length;
  return { stats: result.stats, markers };
}

test('optimizeGlb: at or under the part line a file keeps its parts', async () => {
  for (const options of [undefined, {}, { partsLine: 6 }, { partsLine: PARTS_LINE }]) {
    const { stats, markers } = await optimized('named parts', options);
    assert.equal(stats.before.parts, 6);
    assert.equal(stats.after.parts, 6);
    assert.equal(markers, 6);
    assert.equal(stats.after.primitives, 12, 'joined within each part only');
  }
});

test('optimizeGlb: over the part line a file is tidied as one without parts, and says how many it had', async () => {
  const { stats, markers } = await optimized('named parts', { partsLine: 5 });
  assert.equal(stats.before.parts, 6);
  assert.equal(stats.after.parts, 0);
  assert.equal(markers, 0);
  assert.equal(stats.after.primitives, 2, 'one per material, across parts');
  assert.equal(stats.after.triangles, stats.before.triangles);
});

test('optimizeGlb: same-named siblings count once against the line, as the panel counts them', async () => {
  assert.equal((await optimized('same-named siblings', { partsLine: 2 })).stats.after.parts, 2);
  const over = await optimized('same-named siblings', { partsLine: 1 });
  assert.equal(over.stats.before.parts, 2);
  assert.equal(over.markers, 0);
});
