import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Document, Property, WebIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import {
  PARTS_LINE, STIKO_PARTS, TOO_MANY_PARTS_NOTE, droppedPartsExtras, droppedPartsOf, partsPanelContent,
} from '../../lib/model/glbCopy.ts';
import { optimizeGlb } from '../../lib/model/optimizeGlb.ts';
import { PART_MARKER } from '../../lib/model/partTree.ts';
import { OPTIMIZE_FIXTURES } from './helpers/optimizeGlbFixtures.mjs';

test('the part line is 40,000 and the note is the spec\'s', () => {
  assert.equal(PARTS_LINE, 40_000);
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

test('optimizeGlb: the part line is a number of parts, 1 or more, or Infinity; anything else is a TypeError', async () => {
  const doc = OPTIMIZE_FIXTURES.find(([fixture]) => fixture === 'named parts')[1]();
  const glb = await new WebIO().writeBinary(doc);
  const input = glb.buffer.slice(glb.byteOffset, glb.byteOffset + glb.byteLength);
  for (const partsLine of [NaN, 0, -1, 0.5, -Infinity, '5']) {
    await assert.rejects(optimizeGlb(input, { partsLine }), TypeError, String(partsLine));
  }
  for (const partsLine of [1, 6, Infinity]) {
    assert.equal((await optimizeGlb(input, { partsLine })).stats.before.parts, 6, String(partsLine));
  }
});

/**
 * `copies` nodes side by side drawing one quad mesh, as dedup leaves every copy of a repeated part; named
 * `bolt_<k>` with `named`. With `morph`, as many again drawing one quad with a morph target, which join() leaves
 * alone (as it leaves a skinned or animated node).
 */
function repeatedDoc(copies, { named = false, morph = false } = {}) {
  const doc = new Document();
  const buffer = doc.createBuffer();
  const scene = doc.createScene('s');
  const vec3 = (values) => doc.createAccessor().setType('VEC3').setBuffer(buffer).setArray(new Float32Array(values));
  const quad = (material) => doc.createPrimitive().setAttribute('POSITION', vec3([0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0]))
    .setIndices(doc.createAccessor().setType('SCALAR').setBuffer(buffer).setArray(new Uint16Array([0, 1, 2, 0, 2, 3])))
    .setMaterial(material);
  const bolt = doc.createMesh('bolt').addPrimitive(quad(doc.createMaterial('steel').setBaseColorFactor([0.6, 0.6, 0.7, 1])));
  const flap = morph
    ? doc.createMesh('flap').setWeights([0.5]).addPrimitive(quad(doc.createMaterial('paint'))
      .addTarget(doc.createPrimitiveTarget().setAttribute('POSITION', vec3([0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1]))))
    : null;
  for (let k = 0; k < copies; k++) {
    scene.addChild(doc.createNode(named ? `bolt_${k}` : '').setMesh(bolt).setTranslation([2 * (k % 40), 0, 2 * Math.floor(k / 40)])
      .setRotation([0, Math.sin(k / 10), 0, Math.cos(k / 10)]));
    if (flap) scene.addChild(doc.createNode('').setMesh(flap).setTranslation([2 * k, 5, 0]));
  }
  return doc;
}

const bufferOf = (glb) => glb.buffer.slice(glb.byteOffset, glb.byteOffset + glb.byteLength);

/** What a tidied GLB draws, node by node: the world matrix, and each primitive's mode, vertices, indices and material. */
async function drawnBy(buffer) {
  const root = (await new WebIO().registerExtensions(ALL_EXTENSIONS).readBinary(new Uint8Array(buffer))).getRoot();
  return root.listNodes().filter((node) => node.getMesh()).map((node) => ({
    matrix: Array.from(node.getWorldMatrix()),
    primitives: node.getMesh().listPrimitives().map((p) => ({
      mode: p.getMode(),
      attributes: Object.fromEntries(p.listSemantics().map((semantic) => [semantic, Array.from(p.getAttribute(semantic).getArray())])),
      targets: p.listTargets().length,
      indices: Array.from(p.getIndices()?.getArray() ?? []),
      material: root.listMaterials().indexOf(p.getMaterial()),
    })),
  }));
}

test('optimizeGlb with a part line: many copies of one mesh are joined into what the browser\'s tidy-up draws', async () => {
  // The browser's pipeline (no line) is the one that shipped; with a line the copies get meshes of their own
  // first (unshareMeshes), which must change nothing that is drawn.
  const unnamed = bufferOf(await new WebIO().writeBinary(repeatedDoc(500)));
  const browser = await optimizeGlb(unnamed);
  assert.equal(browser.stats.after.primitives, 1);
  assert.equal(browser.stats.after.triangles, 1000);
  const expected = await drawnBy(browser.buffer);
  for (const [label, input, partsLine] of [
    ['unnamed, under the line', unnamed, PARTS_LINE],
    ['named, over the line', bufferOf(await new WebIO().writeBinary(repeatedDoc(500, { named: true }))), 100],
  ]) {
    const copy = await optimizeGlb(input, { partsLine });
    assert.deepEqual(
      [copy.stats.after.primitives, copy.stats.after.triangles, copy.stats.after.parts],
      [1, 1000, 0],
      label,
    );
    assert.deepEqual(await drawnBy(copy.buffer), expected, label);
  }
});

test('optimizeGlb with a part line: join is given no shared mesh, so its parent lookups grow with the copies, not their square', async () => {
  // Counted, not timed: every listParents() answer's length, which join() asks of a shared mesh once per node
  // that draws it. Twice the copies: about twice the count when each node has its own mesh, four times when shared.
  const looked = async (copies) => {
    const input = bufferOf(await new WebIO().writeBinary(repeatedDoc(copies)));
    const listParents = Property.prototype.listParents;
    let count = 0;
    Property.prototype.listParents = function counted() {
      const parents = listParents.call(this);
      count += parents.length;
      return parents;
    };
    try {
      await optimizeGlb(input, { partsLine: PARTS_LINE });
    } finally {
      Property.prototype.listParents = listParents;
    }
    return count;
  };
  const [thousand, twoThousand] = [await looked(1000), await looked(2000)];
  assert.ok(twoThousand < 3 * thousand, `${thousand} lookups at 1,000 copies, ${twoThousand} at 2,000`);
});

test('optimizeGlb with a part line: nodes join() leaves alone keep sharing their mesh, so the copy is not written once per node', async () => {
  const input = bufferOf(await new WebIO().writeBinary(repeatedDoc(200, { morph: true })));
  const browser = await optimizeGlb(input);
  const copy = await optimizeGlb(input, { partsLine: PARTS_LINE });
  const meshes = async (buffer) => (await new WebIO().readBinary(new Uint8Array(buffer))).getRoot().listMeshes().length;
  assert.equal(await meshes(browser.buffer), 2, 'the joined bolts, and the one flap all 200 nodes draw');
  assert.equal(await meshes(copy.buffer), 2);
  assert.equal(copy.buffer.byteLength, browser.buffer.byteLength);
  assert.deepEqual(await drawnBy(copy.buffer), await drawnBy(browser.buffer));
});
