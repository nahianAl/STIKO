import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Document, NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS, EXTMeshoptCompression } from '@gltf-transform/extensions';
import { quantize } from '@gltf-transform/functions';
import { MeshoptDecoder, MeshoptEncoder } from 'meshoptimizer';
import { THREE } from '../../mesh/three_env.mjs';
import { loadCopy } from '../../mesh/load_copy.mjs';
import { FLOAT32_ROUNDOFF, boxOff, centringAllowance, vertexBoxes } from '../../mesh/compare_copy.mjs';
import { drawnItems, unmatchedItems } from '../../mesh/describe.mjs';
import { droppedPartsOf } from '../../../lib/model/glbCopy.ts';
import { PART_MARKER } from '../../../lib/model/partTree.ts';

const SCRIPT = fileURLToPath(new URL('../build_gltf.mjs', import.meta.url));
// A 2 × 2 PNG of four colours. Not one colour: optimizeGlb's prune turns a single-colour texture into a factor.
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAFklEQVR4nGOQk4v6/wyIGeSeARlADABIYAl1iERAQQAAAABJRU5ErkJggg==', 'base64');
const SECRET = 'secret-part-name';

await MeshoptDecoder.ready;
await MeshoptEncoder.ready;
const io = new NodeIO().registerExtensions(ALL_EXTENSIONS)
  .registerDependencies({ 'meshopt.decoder': MeshoptDecoder, 'meshopt.encoder': MeshoptEncoder });

/** `parts` named parts (the first named SECRET), each two triangles under its own node, sharing one textured material. */
function partsDoc(parts, { texture = false } = {}) {
  const doc = new Document();
  const buffer = doc.createBuffer();
  const material = doc.createMaterial('paint').setBaseColorFactor([0.8, 0.3, 0.2, 1]);
  if (texture) material.setBaseColorTexture(doc.createTexture('skin').setImage(new Uint8Array(PNG)).setMimeType('image/png'));
  const scene = doc.createScene('s');
  for (let p = 0; p < parts; p++) {
    const x = p * 2;
    const prim = doc.createPrimitive()
      .setAttribute('POSITION', doc.createAccessor().setType('VEC3').setBuffer(buffer)
        .setArray(new Float32Array([x, 0, 0, x + 1, 0, 0, x + 1, 1, 0, x, 1, 0])))
      .setAttribute('TEXCOORD_0', doc.createAccessor().setType('VEC2').setBuffer(buffer)
        .setArray(new Float32Array([0, 0, 1, 0, 1, 1, 0, 1])))
      .setIndices(doc.createAccessor().setType('SCALAR').setBuffer(buffer).setArray(new Uint16Array([0, 1, 2, 0, 2, 3])))
      .setMaterial(material);
    const name = p === 0 ? SECRET : `part_${p}`;
    scene.addChild(doc.createNode(name).setMesh(doc.createMesh(name).addPrimitive(prim)));
  }
  return doc;
}

/** A GLB made by hand from `json` and `bin`, for inputs glTF Transform will not write; `bom` starts its JSON with one. */
function glbOf(json, bin = Buffer.alloc(0), { bom = false } = {}) {
  const text = Buffer.concat([Buffer.from(bom ? [0xef, 0xbb, 0xbf] : []), Buffer.from(JSON.stringify(json))]);
  const jsonChunk = Buffer.concat([text, Buffer.alloc((4 - (text.length % 4)) % 4, 0x20)]);
  const binChunk = Buffer.concat([bin, Buffer.alloc((4 - (bin.length % 4)) % 4)]);
  const chunk = (type, data) => {
    const head = Buffer.alloc(8);
    head.writeUInt32LE(data.length, 0);
    head.writeUInt32LE(type, 4);
    return Buffer.concat([head, data]);
  };
  const body = Buffer.concat([chunk(0x4e4f534a, jsonChunk), ...(bin.length ? [chunk(0x004e4942, binChunk)] : [])]);
  const header = Buffer.alloc(12);
  header.write('glTF', 0, 'latin1');
  header.writeUInt32LE(2, 4);
  header.writeUInt32LE(12 + body.length, 8);
  return Buffer.concat([header, body]);
}

/** The document as a .gltf whose buffers and images are data: URIs; `edit` may change the JSON first. */
async function gltfText(doc, edit = () => {}) {
  const { json, resources } = await io.writeJSON(doc);
  for (const item of [...(json.buffers ?? []), ...(json.images ?? [])]) {
    if (item.uri) item.uri = `data:application/octet-stream;base64,${Buffer.from(resources[item.uri]).toString('base64')}`;
  }
  edit(json);
  return JSON.stringify(json);
}

/** The document as GLB JSON + BIN, so a test can edit the JSON and pack it again (glbOf). */
async function glbParts(doc) {
  const glb = Buffer.from(await io.writeBinary(doc));
  const length = glb.readUInt32LE(12);
  const json = JSON.parse(glb.subarray(20, 20 + length).toString('utf8'));
  const bin = glb.subarray(20 + length + 8);
  return { json, bin };
}

const run = (name, data, ...args) => runWith([], name, data, ...args);

/** build_gltf.mjs on `data` saved as `name`, Node given `nodeArgs` first. */
function runWith(nodeArgs, name, data, ...args) {
  const dir = mkdtempSync(join(tmpdir(), 'build-gltf-'));
  try {
    const src = join(dir, name);
    writeFileSync(src, data);
    const out = join(dir, 'copy.glb');
    const p = spawnSync(process.execPath, [...nodeArgs, SCRIPT, src, out, ...args], { encoding: 'utf8' });
    let copy = null;
    try {
      copy = readFileSync(out);
    } catch {}
    return { status: p.status, stdout: p.stdout, stderr: p.stderr, copy };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

async function opened(copy) {
  const doc = await io.readBinary(new Uint8Array(copy));
  const nodes = doc.getRoot().listNodes();
  const triangles = nodes.reduce((sum, node) => sum + (node.getMesh()?.listPrimitives() ?? [])
    .reduce((s, p) => s + (p.getIndices()?.getCount() ?? p.getAttribute('POSITION').getCount()) / 3, 0), 0);
  return {
    doc,
    markers: nodes.filter((node) => node.getExtras()[PART_MARKER] === true).length,
    dropped: droppedPartsOf((doc.getRoot().getDefaultScene() ?? doc.getRoot().listScenes()[0]).getExtras()),
    required: doc.getRoot().listExtensionsRequired().map((e) => e.extensionName),
    triangles,
  };
}

const counts = (stdout) => JSON.parse(stdout.trim().split('\n').at(-1));

/** What three draws, triangle by triangle, as world positions only: no material, UV or normal is compared. */
async function drawnPositions(glb) {
  const items = await drawnItems((await loadCopy(new Uint8Array(glb))).scene, { normals: false });
  items.attr.fill(0);
  items.key.fill(0);
  return items;
}

/** The box the viewer centres a model on: <Center precise> is three's Box3#setFromObject(…, true) on GLTFLoader's scene. */
const centringBox = (scene) => new THREE.Box3().setFromObject(scene, true);

test('a GLB under the part line keeps its parts, compressed losslessly with meshopt', async () => {
  const r = run('in.glb', await io.writeBinary(partsDoc(5)));
  assert.equal(r.status, 0, r.stderr);
  const c = counts(r.stdout);
  assert.equal(c.parts, 5);
  assert.equal(c.droppedParts, 0);
  assert.equal(c.triangles, 10);
  assert.equal(c.glbBytes, r.copy.length);
  const copy = await opened(r.copy);
  assert.equal(copy.markers, 5);
  assert.equal(copy.dropped, null);
  assert.deepEqual(copy.required, ['EXT_meshopt_compression']);
  assert.equal(copy.triangles, 10);
});

test('over the part line the copy has no parts and its scene says how many it dropped', async () => {
  const r = run('in.glb', await io.writeBinary(partsDoc(5)), '--parts-line', '4');
  assert.equal(r.status, 0, r.stderr);
  assert.equal(counts(r.stdout).droppedParts, 5);
  assert.equal(counts(r.stdout).parts, 0);
  const copy = await opened(r.copy);
  assert.equal(copy.markers, 0);
  assert.deepEqual(copy.dropped, { dropped: true, count: 5 });
  assert.equal(copy.triangles, 10);
  assert.equal(copy.doc.getRoot().listMeshes().length, 1, 'joined across parts: one draw call for the one material');
});

test('a .gltf with data: URIs is copied, its image bytes kept', async () => {
  const r = run('in.gltf', await gltfText(partsDoc(3, { texture: true })));
  assert.equal(r.status, 0, r.stderr);
  const copy = await opened(r.copy);
  assert.equal(copy.markers, 3);
  const images = copy.doc.getRoot().listTextures().map((t) => Buffer.from(t.getImage()));
  assert.deepEqual(images, [PNG]);
});

test('a .gltf that starts with a UTF-8 BOM is copied: the browser\'s TextDecoder drops the BOM, and so does the worker', async () => {
  const text = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(await gltfText(partsDoc(3)))]);
  const r = run('in.gltf', text);
  assert.equal(r.status, 0, r.stderr);
  assert.equal((await opened(r.copy)).markers, 3);
});

test('a GLB whose JSON chunk starts with a UTF-8 BOM is copied: three\'s GLTFLoader and glTF Transform decode it with TextDecoder, which drops the BOM', async () => {
  const { json, bin } = await glbParts(partsDoc(3));
  const r = run('in.glb', glbOf(json, bin, { bom: true }));
  assert.equal(r.status, 0, r.stderr);
  assert.equal(counts(r.stdout).parts, 3);
  assert.equal((await opened(r.copy)).markers, 3);
});

test('an input already compressed with meshopt is decoded, then copied', async () => {
  const doc = partsDoc(4);
  doc.createExtension(EXTMeshoptCompression).setRequired(true)
    .setEncoderOptions({ method: EXTMeshoptCompression.EncoderMethod.QUANTIZE });
  const r = run('in.glb', await io.writeBinary(doc));
  assert.equal(r.status, 0, r.stderr);
  const copy = await opened(r.copy);
  assert.equal(copy.markers, 4);
  assert.equal(copy.triangles, 8);
});

test('a quantized GLB (KHR_mesh_quantization) is copied as floats, drawing what three draws from the original', async () => {
  const doc = partsDoc(3);
  doc.getRoot().listNodes()[1].setTranslation([0.25, -3, 7]).setScale([3, 3, 3]);
  await doc.transform(quantize());
  const original = Buffer.from(await io.writeBinary(doc));
  const { json } = await glbParts(doc);
  // Really quantized: the extension is required and no position is stored as floats.
  assert.ok(json.extensionsRequired.includes('KHR_mesh_quantization'));
  const positions = json.meshes.flatMap((m) => m.primitives.map((p) => json.accessors[p.attributes.POSITION]));
  assert.ok(positions.length > 0 && positions.every((a) => a.componentType !== 5126), 'positions are integers');

  // Segmented (parts kept), then joined (over the line: flatten and join put the floats in world space).
  for (const line of [[], ['--parts-line', '1']]) {
    const r = run('in.glb', original, ...line);
    assert.equal(r.status, 0, r.stderr);
    const copy = await opened(r.copy);
    assert.deepEqual(copy.required, ['EXT_meshopt_compression']);
    assert.ok(!copy.doc.getRoot().listExtensionsUsed().some((e) => e.extensionName === 'KHR_mesh_quantization'));
    for (const mesh of copy.doc.getRoot().listMeshes()) {
      for (const prim of mesh.listPrimitives()) assert.ok(prim.getAttribute('POSITION').getArray() instanceof Float32Array);
    }
    assert.equal(copy.markers, line.length ? 0 : 3);
    assert.equal(copy.triangles, 6);

    // three divides a normalized integer as the dequantized float32 holds it; the copy's floats are rounded to
    // float32 once (and once more where a joined copy puts them in world space): a few float32 steps at the
    // model's largest coordinate, nothing more.
    const a = await drawnPositions(original);
    const b = await drawnPositions(r.copy);
    const extent = Math.max(...a.pos.map(Math.abs));
    assert.equal(b.n, a.n);
    assert.deepEqual(unmatchedItems(a, b, 4 * FLOAT32_ROUNDOFF * extent), { original: 0, copy: 0 }, line.join(' '));
  }
});

test('the copy keeps the box the viewer centres on: an orphan vertex far outside what is drawn', async () => {
  // Two placed parts; the second's POSITION has one vertex more than its index names, which weld drops. Then
  // the same with the first part's mesh drawn by two more nodes: the corner put back must not be drawn at each.
  for (const instanced of [false, true]) {
    const doc = partsDoc(2);
    const [first, second] = doc.getRoot().listNodes();
    first.setTranslation([10, 0, 0]);
    second.setTranslation([-4, 2, 0]).setScale([2, 2, 2]);
    const prim = second.getMesh().listPrimitives()[0];
    for (const [semantic, extra] of [['POSITION', [40, -25, 30]], ['TEXCOORD_0', [0, 0]]]) {
      const accessor = prim.getAttribute(semantic);
      accessor.setArray(new Float32Array([...accessor.getArray(), ...extra]));
    }
    if (instanced) {
      for (const [k, at] of [[1, [30, 50, -20]], [2, [60, 100, -40]]]) {
        doc.getRoot().listScenes()[0].addChild(doc.createNode(`bolt_${k}`).setMesh(first.getMesh()).setTranslation(at));
      }
    }
    const original = Buffer.from(await io.writeBinary(doc));
    const before = (await loadCopy(new Uint8Array(original))).scene;
    const { all, drawn } = vertexBoxes(before, true);
    assert.ok(boxOff(all, drawn) > 10, 'the orphan moves the centre: a copy without it would fail');

    // Segmented (parts kept), then joined (over the line: flatten and join).
    for (const line of [[], ['--parts-line', '1']]) {
      const r = run('in.glb', original, ...line);
      assert.equal(r.status, 0, r.stderr);
      assert.ok(counts(r.stdout).centringVertices >= 1, r.stdout);
      assert.equal((await opened(r.copy)).markers, line.length ? 0 : instanced ? 4 : 2);
      const after = (await loadCopy(new Uint8Array(r.copy))).scene;
      const off = boxOff(centringBox(before), centringBox(after));
      assert.ok(off <= centringAllowance(all, drawn), `instanced ${instanced} ${line.join(' ')}: ${off} > ${centringAllowance(all, drawn)}`);
    }
  }
});

test('the box kept with morph targets: a target gets a zero delta for the corner, which stays put under any weight', async () => {
  // Part a, first in the scene: a quad with a POSITION target and a default weight of 0.5. Part b: a quad and
  // an orphan far outside. The corner goes on b, which has no target; when b has one too (allTargeted), on a.
  for (const allTargeted of [false, true]) {
    const doc = new Document();
    const buffer = doc.createBuffer();
    const material = doc.createMaterial('m');
    const scene = doc.createScene('s');
    const vec3 = (values) => doc.createAccessor().setType('VEC3').setBuffer(buffer).setArray(new Float32Array(values));
    const quad = () => doc.createAccessor().setType('SCALAR').setBuffer(buffer).setArray(new Uint16Array([0, 1, 2, 0, 2, 3]));
    const a = doc.createPrimitive().setAttribute('POSITION', vec3([0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0])).setIndices(quad())
      .setMaterial(material).addTarget(doc.createPrimitiveTarget().setAttribute('POSITION', vec3([0, 0, 0.1, 0, 0, 0.1, 0, 0, 0.1, 0, 0, 0.1])));
    scene.addChild(doc.createNode('a').setMesh(doc.createMesh('a').addPrimitive(a).setWeights([0.5])));
    const b = doc.createPrimitive().setAttribute('POSITION', vec3([3, 0, 0, 4, 0, 0, 4, 1, 0, 3, 1, 0, 40, -25, 30])).setIndices(quad())
      .setMaterial(material);
    const meshB = doc.createMesh('b').addPrimitive(b);
    if (allTargeted) {
      // Moves one corner inwards only: what is drawn stays inside the box POSITION alone gives.
      b.addTarget(doc.createPrimitiveTarget().setAttribute('POSITION', vec3([0, 0, 0, 0, 0, 0, -0.5, -0.5, 0, 0, 0, 0, 0, 0, 0])));
      meshB.setWeights([0.5]);
    }
    scene.addChild(doc.createNode('b').setMesh(meshB));
    const original = Buffer.from(await io.writeBinary(doc));

    const r = run('in.glb', original);
    assert.equal(r.status, 0, r.stderr);
    const kept = counts(r.stdout).centringVertices;
    assert.ok(kept >= 1, r.stdout);
    const copy = await opened(r.copy);
    const vertices = {};
    for (const node of copy.doc.getRoot().listNodes()) {
      for (const prim of node.getMesh()?.listPrimitives() ?? []) {
        const count = prim.getAttribute('POSITION').getCount();
        vertices[node.getName()] = count;
        for (const target of prim.listTargets()) {
          for (const semantic of target.listSemantics()) assert.equal(target.getAttribute(semantic).getCount(), count, `${semantic} target`);
        }
      }
    }
    assert.deepEqual(vertices, allTargeted ? { a: 4 + kept, b: 4 } : { a: 4, b: 4 + kept });

    const before = (await loadCopy(new Uint8Array(original))).scene;
    const { all, drawn } = vertexBoxes(before, true);
    const box = centringBox((await loadCopy(new Uint8Array(r.copy))).scene);
    assert.ok([...box.min.toArray(), ...box.max.toArray()].every(Number.isFinite), `allTargeted ${allTargeted}: a finite box`);
    const off = boxOff(centringBox(before), box);
    assert.ok(off <= centringAllowance(all, drawn), `allTargeted ${allTargeted}: ${off} > ${centringAllowance(all, drawn)}`);
  }
});

test('refused with exit 2: an external buffer, an external image, Draco and GPU instancing (even only used), KTX2, and not glTF', async () => {
  const external = await gltfText(partsDoc(2), (json) => { json.buffers[0].uri = 'model.bin'; });
  const { json, bin } = await glbParts(partsDoc(2, { texture: true }));
  const image = glbOf({ ...json, images: [{ uri: 'skin.png' }] }, bin);
  const draco = glbOf({ ...json, extensionsUsed: ['KHR_draco_mesh_compression'], extensionsRequired: ['KHR_draco_mesh_compression'] }, bin);
  // three's GLTFLoader throws on Draco in extensionsUsed when it has no DRACOLoader, required or not.
  const dracoUsed = glbOf({ ...json, extensionsUsed: ['KHR_draco_mesh_compression'] }, bin);
  const ktx2 = glbOf({ ...json, extensionsUsed: ['KHR_texture_basisu'], extensionsRequired: ['KHR_texture_basisu'] }, bin);
  const instanced = await gltfText(partsDoc(2), (j) => { j.extensionsUsed = ['EXT_mesh_gpu_instancing']; j.extensionsRequired = ['EXT_mesh_gpu_instancing']; });
  // Instancing only used: three's GLTFLoader draws the instances, which neither the tidy-up nor the gate looks at.
  const instancedUsed = glbOf({ ...json, extensionsUsed: ['EXT_mesh_gpu_instancing'] }, bin);
  for (const [name, data, reason] of [
    ['in.gltf', external, 'external'], ['in.glb', image, 'external'], ['in.glb', draco, 'extension'],
    ['in.glb', dracoUsed, 'extension'], ['in.glb', ktx2, 'extension'],
    ['in.gltf', instanced, 'extension'], ['in.glb', instancedUsed, 'extension'], ['in.glb', Buffer.from('not a model at all'), 'not-gltf'],
    ['in.gltf', '{"asset":{"version":"1.0"}}', 'not-gltf'], ['in.gltf', '{ nope', 'not-gltf'],
  ]) {
    const r = run(name, data);
    assert.equal(r.status, 2, `${reason}: ${r.stderr}`);
    assert.equal(r.stderr, `refused: ${reason}\n`);
    assert.equal(r.copy, null);
  }
});

test('nothing to draw: exit 3', async () => {
  const doc = new Document();
  doc.createScene('s').addChild(doc.createNode(SECRET));
  const r = run('in.glb', await io.writeBinary(doc));
  assert.equal(r.status, 3, r.stderr);
  assert.equal(r.stderr, 'no displayable geometry\n');
});

test('an allocation that fails while reading is not a verdict: a RangeError exits 1, any other error still 2', async () => {
  // Injected, not caused: a preload makes reading the input throw, as V8 does when an allocation fails.
  const failing = (Class) => {
    const code = `import fs from 'node:fs';
      import { syncBuiltinESMExports } from 'node:module';
      const read = fs.readFileSync;
      fs.readFileSync = (path, ...rest) => {
        if (String(path).endsWith('in.glb')) throw new ${Class}('Array buffer allocation failed');
        return read(path, ...rest);
      };
      syncBuiltinESMExports();`;
    return ['--import', `data:text/javascript;base64,${Buffer.from(code).toString('base64')}`];
  };
  const glb = await io.writeBinary(partsDoc(2));
  const memory = runWith(failing('RangeError'), 'in.glb', glb);
  assert.deepEqual([memory.status, memory.stderr, memory.copy], [1, 'reader failed: RangeError\n', null]);
  const other = runWith(failing('Error'), 'in.glb', glb);
  assert.deepEqual([other.status, other.stderr, other.copy], [2, 'unreadable: Error\n', null]);
});

test('usage: exit 64', () => {
  for (const args of [
    [], ['only.glb'], ['in.obj', 'out.glb'], ['in.glb', 'out.glb', '--parts-line'], ['in.glb', 'out.glb', '--parts-line', 'x'],
    ['in.glb', 'out.glb', '--parts-line', '0'], ['in.glb', 'out.glb', '--other', '3'],
  ]) {
    const p = spawnSync(process.execPath, [SCRIPT, ...args], { encoding: 'utf8' });
    assert.equal(p.status, 64, args.join(' '));
  }
});

test('no name, path or file content in the output, whatever happens', async () => {
  const runs = [
    run('in.glb', await io.writeBinary(partsDoc(3))),
    run('in.glb', await io.writeBinary(partsDoc(3)), '--parts-line', '1'),
    run('in.gltf', await gltfText(partsDoc(2), (json) => { json.buffers[0].uri = `${SECRET}.bin`; })),
  ];
  for (const r of runs) {
    assert.ok(!`${r.stdout}${r.stderr}`.includes('secret'), `${r.stdout}${r.stderr}`);
    assert.ok(!`${r.stdout}${r.stderr}`.includes('build-gltf-'), 'no path');
  }
  const line = counts(runs[0].stdout);
  assert.deepEqual(Object.keys(line), [
    'parts', 'droppedParts', 'primitivesBefore', 'primitives', 'triangles', 'lineIndices', 'centringVertices',
    'glbBytes', 'seconds', 'peakRssGiB',
  ]);
  for (const value of Object.values(line)) assert.equal(typeof value, 'number');
});
