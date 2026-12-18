// The GLB and glTF gate's pieces at small sizes: make_big.mjs's four GLB and glTF kinds, copied by build_gltf.mjs
// and checked by compare_copy.mjs, as the gate runs them on Modal at full size (README "Fidelity gate").
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Document, NodeIO, WebIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS, EXTMeshoptCompression, KHRLightsPunctual } from '@gltf-transform/extensions';
import { quantize } from '@gltf-transform/functions';
import { MeshoptDecoder, MeshoptEncoder } from 'meshoptimizer';
import { MERGED_TOLERANCE, expectedParts, referenceGltf } from '../../mesh/compare_copy.mjs';
import { PARTS_LINE } from '../../../lib/model/glbCopy.ts';
import { optimizeGlb } from '../../../lib/model/optimizeGlb.ts';
import { OPTIMIZE_FIXTURES } from '../../../scripts/tests/helpers/optimizeGlbFixtures.mjs';

const at = (path) => fileURLToPath(new URL(path, import.meta.url));
const MAKE = at('../../mesh/gen/make_big.mjs');
const BUILD = at('../build_gltf.mjs');
const COMPARE = at('../../mesh/compare_copy.mjs');

const node = (...args) => spawnSync(process.execPath, args, { encoding: 'utf8' });
const dir = mkdtempSync(join(tmpdir(), 'gltf-gate-'));
test.after(() => rmSync(dir, { recursive: true, force: true }));

const made = new Map();

/**
 * make_big → build_gltf → compare_copy, as copy_core.gate_file runs them; `line` is the part line given to both.
 * Each file is made and copied once: a later test asking for it again gets the first run's result.
 */
function gate(kind, size, file, line) {
  if (!made.has(file)) made.set(file, run(kind, size, file, line));
  return made.get(file);
}

function run(kind, size, file, line) {
  const written = node(MAKE, kind, join(dir, file), String(size));
  assert.equal(written.status, 0, written.stderr);
  return copied(file, line);
}

/** build_gltf → compare_copy on a file already in `dir` (the format from its suffix), the part line given to both. */
function copied(file, line) {
  const src = join(dir, file);
  const copy = `${src}.copy.glb`;
  const flag = line === undefined ? [] : ['--parts-line', String(line)];
  const built = node(BUILD, src, copy, ...flag);
  assert.equal(built.status, 0, built.stderr);
  const compared = node(COMPARE, file.endsWith('.gltf') ? 'gltf' : 'glb', src, copy, ...flag);
  return { src, copy, build: JSON.parse(built.stdout), status: compared.status, compare: JSON.parse(compared.stdout) };
}

test('parts.glb: every named tile is a part, and the copy draws what the original draws', () => {
  const { build, status, compare } = gate('glb-parts', 2, 'parts.glb');
  assert.equal(status, 0, JSON.stringify(compare));
  assert.equal(compare.ok, true);
  assert.equal(compare.reference, 'three');
  assert.deepEqual(compare.parts, { expected: 3, markers: 3, dropped: null, line: PARTS_LINE });
  assert.equal(build.parts, 3);
  assert.equal(build.droppedParts, 0);
});

test('textured.glb: each tile has its own image, all kept', () => {
  const { status, compare } = gate('glb-textured', 2, 'textured.glb');
  assert.equal(status, 0, JSON.stringify(compare));
  assert.deepEqual(compare.materials, [3, 3]);
  assert.equal(compare.parts.markers, 3);
});

test('big.gltf: one base64 buffer, read as the browser reads it', () => {
  const { src, status, compare } = gate('gltf-big', 2, 'big.gltf');
  assert.equal(status, 0, JSON.stringify(compare));
  assert.equal(compare.format, 'gltf');
  const json = JSON.parse(readFileSync(src, 'utf8'));
  assert.equal(json.buffers.length, 1);
  assert.match(json.buffers[0].uri, /^data:application\/octet-stream;base64,/);
});

test('many.glb over the line: no markers, stikoParts says dropped with the count', () => {
  const { build, status, compare } = gate('glb-many', 30, 'many.glb', 20);
  assert.equal(status, 0, JSON.stringify(compare));
  assert.deepEqual(compare.parts, { expected: 30, markers: 0, dropped: 30, line: 20 });
  assert.equal(build.parts, 0);
  assert.equal(build.droppedParts, 30);
  assert.equal(build.primitives, 3); // one per material, joined across parts
});

test('many.glb under the line keeps every part', () => {
  const { status, compare } = gate('glb-many', 30, 'many-kept.glb');
  assert.equal(status, 0, JSON.stringify(compare));
  assert.deepEqual(compare.parts, { expected: 30, markers: 30, dropped: null, line: PARTS_LINE });
});

test('a copy made over the line fails the parts check at a line it is under', () => {
  const { src, copy } = gate('glb-many', 30, 'many.glb', 20);
  const compared = node(COMPARE, 'glb', src, copy);
  assert.equal(compared.status, 1);
  assert.deepEqual(JSON.parse(compared.stdout).failed, ['parts']);
});

test('another file\'s copy fails', () => {
  const { src } = gate('glb-parts', 2, 'parts.glb');
  const { copy } = gate('glb-textured', 2, 'textured.glb');
  const compared = node(COMPARE, 'glb', src, copy);
  assert.equal(compared.status, 1);
  const { failed } = JSON.parse(compared.stdout);
  assert.ok(failed.includes('items') && failed.includes('materials'), failed.join(','));
});

test('usage: a GLB takes --parts-line, a mesh format --stream', () => {
  for (const args of [['glb', 'a', 'b', '--stream'], ['obj', 'a', 'b', '--parts-line', '5'], ['glb', 'a', 'b', '--parts-line', 'x']]) {
    const r = node(COMPARE, ...args);
    assert.equal(r.status, 2, args.join(' '));
    assert.match(r.stderr, /^usage: compare_copy\.mjs /m); // after any warning Node prints first
  }
});

test('expectedParts counts what optimizeGlb stamps, on every optimizeGlb fixture', async () => {
  const io = new WebIO().registerExtensions(ALL_EXTENSIONS);
  for (const [name, build] of OPTIMIZE_FIXTURES) {
    const bytes = await io.writeBinary(build());
    const file = join(dir, `fixture-${name.replaceAll(' ', '-')}.glb`);
    writeFileSync(file, bytes);
    const { root } = await referenceGltf('glb', file);
    const input = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
    assert.equal(expectedParts(root), (await optimizeGlb(input)).stats.before.parts, name);
  }
});


// ---- Hand-made files: the centring box, quantized input, lights, names and UVs, the part line's edges ----

// Awaited in the tests, never at the top level: a top-level await here lets the runner finish the file, and
// remove `dir` (test.after), before the tests below are registered.
const meshoptReady = Promise.all([MeshoptDecoder.ready, MeshoptEncoder.ready]);
const nodeIo = new NodeIO().registerExtensions(ALL_EXTENSIONS)
  .registerDependencies({ 'meshopt.decoder': MeshoptDecoder, 'meshopt.encoder': MeshoptEncoder });

// A 2 × 2 PNG of four colours (not one: optimizeGlb's prune turns a single-colour texture into a factor).
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAFklEQVR4nGOQk4v6/wyIGeSeARlADABIYAl1iERAQQAAAABJRU5ErkJggg==', 'base64');

/** A quaternion turning `deg` degrees about `axis`. */
const turn = (deg, axis) => {
  const half = (deg * Math.PI) / 360;
  const length = Math.hypot(...axis);
  return [...axis.map((a) => (a / length) * Math.sin(half)), Math.cos(half)];
};

/** A primitive drawing the unit quad, with `uvs` as TEXCOORD_0 when given. */
function quad(doc, buffer, material, uvs = null, extra = []) {
  const prim = doc.createPrimitive()
    .setAttribute('POSITION', doc.createAccessor().setType('VEC3').setBuffer(buffer)
      .setArray(new Float32Array([0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0, ...extra])))
    .setIndices(doc.createAccessor().setType('SCALAR').setBuffer(buffer).setArray(new Uint16Array([0, 1, 2, 0, 2, 3])))
    .setMaterial(material);
  if (uvs) prim.setAttribute('TEXCOORD_0', doc.createAccessor().setType('VEC2').setBuffer(buffer).setArray(new Float32Array(uvs)));
  return prim;
}

/**
 * Two named quads, placed, turned and scaled by their nodes; with `orphan`, the second's POSITION has one vertex
 * more, thousands of units outside. Turned frames: the box's corners mix drawn and orphan coordinates, so the
 * corner the worker puts back cannot be stored exactly in float32 in any primitive's frame.
 */
function orphanDoc(orphan) {
  const doc = new Document();
  const buffer = doc.createBuffer();
  const material = doc.createMaterial('paint').setBaseColorFactor([0.8, 0.3, 0.2, 1]);
  const scene = doc.createScene('s');
  for (const [k, translation, scale, rotation] of [[0, [10, 0, 0], [1, 1, 1], turn(30, [0, 0, 1])], [1, [-4, 2, 0], [2, 2, 2], turn(45, [1, 1, 0])]]) {
    const prim = quad(doc, buffer, material, null, orphan && k === 1 ? [4000.3, -2500.7, 3000.1] : []);
    scene.addChild(doc.createNode(`part_${k}`).setTranslation(translation).setScale(scale).setRotation(rotation)
      .setMesh(doc.createMesh(`part_${k}`).addPrimitive(prim)));
  }
  return doc;
}

test('an orphan far outside what is drawn: the copy keeps the box the viewer centres on, segmented and joined', async () => {
  await meshoptReady;
  writeFileSync(join(dir, 'orphan.glb'), await nodeIo.writeBinary(orphanDoc(true)));
  for (const line of [undefined, 1]) {
    const { build, status, compare } = copied('orphan.glb', line);
    assert.equal(status, 0, JSON.stringify(compare));
    assert.ok(build.centringVertices >= 1, JSON.stringify(build));
    // The kept corner's float32 rounding at its distance is past the tolerance alone: centringAllowance passes it.
    assert.ok(compare.allBoxOff > MERGED_TOLERANCE * compare.size && compare.allBoxOff <= compare.allBoxLimit, JSON.stringify(compare));
    assert.deepEqual(compare.parts, line ? { expected: 2, markers: 0, dropped: 2, line: 1 } : { expected: 2, markers: 2, dropped: null, line: PARTS_LINE });
  }
  // A copy that lost the orphan draws the same, and is off where the viewer centres it: it fails.
  writeFileSync(join(dir, 'no-orphan.glb'), await nodeIo.writeBinary(orphanDoc(false)));
  const { copy } = copied('no-orphan.glb');
  const compared = node(COMPARE, 'glb', join(dir, 'orphan.glb'), copy);
  assert.equal(compared.status, 1);
  const line = JSON.parse(compared.stdout);
  assert.deepEqual(line.failed, ['copy size']);
  assert.ok(line.allBoxOff > line.allBoxLimit, compared.stdout);
});

test('a quantized GLB compressed with meshopt (gltfpack-style) is copied, and the copy draws what three draws from it', async () => {
  // make_big's parts.glb, one material textured so its UVs are compared too, quantized (KHR_mesh_quantization).
  await meshoptReady;
  const { src } = gate('glb-parts', 2, 'parts.glb');
  const doc = await nodeIo.read(src);
  doc.getRoot().listMaterials()[0].setBaseColorTexture(doc.createTexture('skin').setImage(new Uint8Array(PNG)).setMimeType('image/png'));
  await doc.transform(quantize());
  const { QUANTIZE, FILTER } = EXTMeshoptCompression.EncoderMethod;
  const meshopt = doc.createExtension(EXTMeshoptCompression).setRequired(true);
  for (const method of [QUANTIZE, FILTER]) {
    meshopt.setEncoderOptions({ method });
    const bytes = await nodeIo.writeBinary(doc);
    const file = `quantized-${method}.glb`;
    writeFileSync(join(dir, file), bytes);
    // Really quantized and compressed: both extensions required, no position stored as floats.
    const length = new DataView(bytes.buffer, bytes.byteOffset).getUint32(12, true);
    const json = JSON.parse(Buffer.from(bytes.buffer, bytes.byteOffset + 20, length).toString('utf8'));
    assert.deepEqual([...json.extensionsRequired].sort(), ['EXT_meshopt_compression', 'KHR_mesh_quantization']);
    const positions = json.meshes.flatMap((m) => m.primitives.map((p) => json.accessors[p.attributes.POSITION]));
    assert.ok(positions.length === 3 && positions.every((a) => a.componentType !== 5126), method);

    // Segmented, then joined: flatten bakes quantize's node scale and offset into the copy's world floats.
    for (const line of [undefined, 1]) {
      const { status, compare } = copied(file, line);
      assert.equal(status, 0, `${method} ${line}: ${JSON.stringify(compare)}`);
      assert.equal(compare.reference, 'three');
      assert.deepEqual(compare.items, { original: 0, copy: 0 });
      assert.equal(compare.parts.markers, line ? 0 : 3);
    }
  }
});

/** The light nodes three builds from a GLB, in traversal order, by name. */
async function lightNames(path) {
  const names = [];
  (await referenceGltf('glb', path)).root.traverse((o) => { if (o.isLight) names.push(o.name); });
  return names;
}

test('parts.glb\'s light is kept, segmented and joined; a copy that lost it fails with lights', async () => {
  await meshoptReady;
  const { src, compare } = gate('glb-parts', 2, 'parts.glb');
  assert.equal(compare.lights, 'same');
  assert.deepEqual(await lightNames(src), ['lamp']);
  // Joined: flatten takes the lamp out of its turned, placed parent.
  copyFileSync(src, join(dir, 'lit.glb'));
  const joined = copied('lit.glb', 1);
  assert.equal(joined.status, 0, JSON.stringify(joined.compare));
  assert.equal(joined.compare.lights, 'same');
  // The same file without its light, copied: it draws the same, but its light is gone.
  const doc = await nodeIo.read(src);
  doc.getRoot().listNodes().find((n) => n.getExtension('KHR_lights_punctual')).dispose();
  writeFileSync(join(dir, 'unlit.glb'), await nodeIo.writeBinary(doc));
  const { copy } = copied('unlit.glb');
  const compared = node(COMPARE, 'glb', src, copy);
  assert.equal(compared.status, 1);
  assert.deepEqual(JSON.parse(compared.stdout).failed, ['lights']);
});

/**
 * Two named quads and two point lights: lamp_a on a turned node under a turned, placed parent, listed between the
 * quads; lamp_b at the root, last. `moved` puts lamp_b somewhere else.
 */
function twoLightsDoc(moved = false) {
  const doc = new Document();
  const buffer = doc.createBuffer();
  const lights = doc.createExtension(KHRLightsPunctual);
  const material = doc.createMaterial('paint').setBaseColorFactor([0.8, 0.3, 0.2, 1]);
  const scene = doc.createScene('s');
  const lamp = (name, color, intensity) => doc.createNode(name)
    .setExtension('KHR_lights_punctual', lights.createLight(name).setType('point').setColor(color).setIntensity(intensity));
  scene.addChild(doc.createNode('part_0').setMesh(doc.createMesh('part_0').addPrimitive(quad(doc, buffer, material))));
  scene.addChild(doc.createNode('rig').setTranslation([3, 1, 2]).setRotation(turn(30, [0, 0, 1]))
    .addChild(lamp('lamp_a', [1, 0.5, 0.5], 40).setTranslation([1, 2, 3]).setRotation(turn(45, [1, 0, 0]))));
  scene.addChild(doc.createNode('part_1').setTranslation([2, 0, 0]).setMesh(doc.createMesh('part_1').addPrimitive(quad(doc, buffer, material))));
  scene.addChild(lamp('lamp_b', [0.5, 0.5, 1], 60).setTranslation(moved ? [0, 9, 4] : [0, 5, 4]));
  return doc;
}

test('lights are matched in any order (a joined copy lists a light from under a parent last); a moved light fails', async () => {
  await meshoptReady;
  writeFileSync(join(dir, 'two-lights.glb'), await nodeIo.writeBinary(twoLightsDoc()));
  for (const line of [undefined, 1]) {
    const { status, compare } = copied('two-lights.glb', line);
    assert.equal(status, 0, `${line}: ${JSON.stringify(compare)}`);
    assert.equal(compare.lights, 'same');
    // flatten (joined only) moves lamp_a out of its parent to the end of the scene.
    assert.deepEqual(await lightNames(join(dir, 'two-lights.glb.copy.glb')), line ? ['lamp_b', 'lamp_a'] : ['lamp_a', 'lamp_b']);
  }
  assert.deepEqual(await lightNames(join(dir, 'two-lights.glb')), ['lamp_a', 'lamp_b']);
  writeFileSync(join(dir, 'moved-light.glb'), await nodeIo.writeBinary(twoLightsDoc(true)));
  const { copy } = copied('moved-light.glb', 1);
  const compared = node(COMPARE, 'glb', join(dir, 'two-lights.glb'), copy, '--parts-line', '1');
  assert.equal(compared.status, 1);
  assert.deepEqual(JSON.parse(compared.stdout).failed, ['lights']);
});

/**
 * Three named quads with UVs. part_0 and part_1 are drawn with materials that differ only in their names, each
 * with its own texture of the same image bytes, also named apart: the copy's dedup merges both pairs. part_2's
 * material has no map, so nothing reads its UVs: the copy's prune drops them. `uv` gives part `uv.part` other UVs.
 */
function twinsDoc(uv = null) {
  const doc = new Document();
  const buffer = doc.createBuffer();
  const scene = doc.createScene('s');
  const textured = ['red_1', 'red_2'].map((name, k) => doc.createMaterial(name).setBaseColorFactor([0.8, 0.1, 0.1, 1])
    .setBaseColorTexture(doc.createTexture(`skin_${k}`).setImage(new Uint8Array(PNG)).setMimeType('image/png')));
  const plain = doc.createMaterial('plain').setBaseColorFactor([0.1, 0.6, 0.2, 1]);
  [...textured, plain].forEach((material, k) => {
    const prim = quad(doc, buffer, material, uv?.part === k ? uv.uvs : [0, 0, 1, 0, 1, 1, 0, 1]);
    scene.addChild(doc.createNode(`part_${k}`).setTranslation([k * 2, 0, 0]).setMesh(doc.createMesh(`part_${k}`).addPrimitive(prim)));
  });
  return doc;
}

test('equal materials and textures under other names, and UVs no map reads: the copy merges and drops them, and passes', async () => {
  await meshoptReady;
  writeFileSync(join(dir, 'twins.glb'), await nodeIo.writeBinary(twinsDoc()));
  const { copy, status, compare } = copied('twins.glb');
  assert.equal(status, 0, JSON.stringify(compare));
  assert.deepEqual(compare.materials, [2, 2]);
  // What the copy did: 3 materials and 2 textures became 2 and 1, and part_2 lost its UVs.
  const root = (await nodeIo.read(copy)).getRoot();
  assert.deepEqual([root.listMaterials().length, root.listTextures().length], [2, 1]);
  const uvSets = Object.fromEntries(root.listNodes().filter((n) => n.getMesh())
    .map((n) => [n.getName(), n.getMesh().listPrimitives()[0].listSemantics().includes('TEXCOORD_0')]));
  assert.deepEqual(uvSets, { part_0: true, part_1: true, part_2: false });
});

test('a changed UV that a map reads fails; a changed UV that no map reads does not', async () => {
  await meshoptReady;
  writeFileSync(join(dir, 'twins.glb'), await nodeIo.writeBinary(twinsDoc()));
  const moved = [0, 0, 1, 0, 1, 1, 0, 0.5];
  for (const [part, failed] of [[0, ['items']], [2, []]]) {
    const file = `twins-uv-${part}.glb`;
    writeFileSync(join(dir, file), await nodeIo.writeBinary(twinsDoc({ part, uvs: moved })));
    const { copy } = copied(file);
    const compared = node(COMPARE, 'glb', join(dir, 'twins.glb'), copy);
    assert.equal(compared.status, failed.length ? 1 : 0, `part ${part}: ${compared.stdout}`);
    assert.deepEqual(JSON.parse(compared.stdout).failed, failed);
  }
});

test('parts at the line\'s edges: exactly at the line every part keeps its marker; a single part gets none', () => {
  const atLine = gate('glb-many', 30, 'many-at-line.glb', 30);
  assert.equal(atLine.status, 0, JSON.stringify(atLine.compare));
  assert.deepEqual(atLine.compare.parts, { expected: 30, markers: 30, dropped: null, line: 30 });
  const one = gate('glb-many', 1, 'one.glb');
  assert.equal(one.status, 0, JSON.stringify(one.compare));
  assert.deepEqual(one.compare.parts, { expected: 1, markers: 0, dropped: null, line: PARTS_LINE });
});

test('a .gltf that starts with a UTF-8 BOM is read as the browser reads it', () => {
  // The browser's GLTFLoader decodes the bytes with TextDecoder, which drops the BOM.
  const { src, copy } = gate('gltf-big', 2, 'big.gltf');
  const bom = join(dir, 'bom.gltf');
  writeFileSync(bom, Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), readFileSync(src)]));
  const compared = node(COMPARE, 'gltf', bom, copy);
  assert.equal(compared.status, 0, `${compared.stderr}${compared.stdout}`);
});

/**
 * `copies` named bolts and as many named nuts, each set drawing ONE shared mesh (as a CAD assembly's repeated parts
 * are once dedup has run), placed, turned and scaled apart. None of make_big's gate files shares a mesh.
 */
function repeatedDoc(copies) {
  const doc = new Document();
  const buffer = doc.createBuffer();
  const scene = doc.createScene('s');
  const shared = (name, color, uvs) => doc.createMesh(name)
    .addPrimitive(quad(doc, buffer, doc.createMaterial(name).setBaseColorFactor(color), uvs));
  const bolt = shared('bolt', [0.6, 0.6, 0.7, 1], null);
  const nut = shared('nut', [0.8, 0.5, 0.1, 1], [0, 0, 1, 0, 1, 1, 0, 1]);
  nut.listPrimitives()[0].getMaterial().setBaseColorTexture(doc.createTexture('grain').setImage(new Uint8Array(PNG)).setMimeType('image/png'));
  for (let k = 0; k < copies; k++) {
    const at = [2 * (k % 50), 0, 2 * Math.floor(k / 50)];
    scene.addChild(doc.createNode(`bolt_${k}`).setMesh(bolt).setTranslation(at).setRotation(turn(7 * k, [0, 1, 0])));
    scene.addChild(doc.createNode(`nut_${k}`).setMesh(nut).setTranslation([at[0], 3, at[2]]).setScale([1 + (k % 3), 1, 1]));
  }
  return doc;
}

test('repeated meshes over the line: thousands of copies of two shared meshes are joined, drawing what the original draws', async () => {
  await meshoptReady;
  writeFileSync(join(dir, 'repeated.glb'), await nodeIo.writeBinary(repeatedDoc(1000)));
  const { build, status, compare } = copied('repeated.glb', 100);
  assert.equal(status, 0, JSON.stringify(compare));
  assert.equal(compare.reference, 'three');
  assert.deepEqual(compare.items, { original: 0, copy: 0 });
  assert.deepEqual(compare.triangles, [4000, 4000]);
  assert.deepEqual(compare.parts, { expected: 2000, markers: 0, dropped: 2000, line: 100 });
  assert.equal(build.primitives, 2); // one per material, every copy joined
});
