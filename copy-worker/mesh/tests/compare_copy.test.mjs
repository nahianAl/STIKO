import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { constants as bufferConstants } from 'node:buffer';
import { THREE } from '../three_env.mjs';
import { OBJLoader } from 'three/examples/jsm/loaders/OBJLoader.js';
import { readMesh } from '../read_mesh.mjs';
import { sceneToCopy } from '../scene_to_glb.mjs';
import { loadCopy } from '../load_copy.mjs';
import { drawnItems, orderedMismatches, unmatchedItems } from '../describe.mjs';
import { compareCopy, isSizeLimit, referenceScene } from '../compare_copy.mjs';
import { meshCopyGeometry } from '../../../lib/model/meshCopy.ts';
import * as fixtures from './fixtures.mjs';

console.warn = console.info = console.error = () => {};
const dir = mkdtempSync(join(tmpdir(), 'mesh-gate-'));
const FIXTURES = [
  ['obj', fixtures.objText()], ['stl', fixtures.stlBinary()], ['ply', fixtures.plyBinary()],
  ['dae', fixtures.daeText()], ['3mf', fixtures.threeMf()], ['3mf', fixtures.threeMf(true)],
  ['3ds', fixtures.tds()], ['fbx', fixtures.fbxAscii()],
  // The materials extension, with and without the m: prefix most exporters write; attributes in single
  // quotes; a texture the file names but does not hold; ASCII and point-only PLY; ASCII and coloured STL.
  ['3mf', fixtures.threeMfMaterials('m:')], ['3mf', fixtures.threeMfMaterials('')], ['3mf', fixtures.threeMfQuoted()],
  ['dae', fixtures.daeText('tex.png')], ['ply', fixtures.plyAscii()], ['ply', fixtures.plyPoints()],
  ['stl', fixtures.stlAscii()], ['stl', fixtures.stlColoured()],
];
const MODES = [['exact', undefined], ['merged', 0]];

/** The worker's copy of an in-memory scene, opened as the viewer opens it. */
async function copyOf(scene, max, of = 'fbx') {
  return loadCopy((await sceneToCopy(scene, { of, maxExactTriangles: max })).glb);
}
const meshesOf = (root) => {
  const out = [];
  root.traverse((o) => { if (o.isMesh) out.push(o); });
  return out;
};

async function gate(format, path, maxExactTriangles) {
  const read = await readMesh(path, format);
  const copy = await sceneToCopy(read.root, { of: format, zUp: read.zUp, defaultMaterial: read.defaultMaterial, maxExactTriangles });
  return compareCopy(format, await referenceScene(format, path), await loadCopy(copy.glb), { maxExactTriangles });
}

test('in order, every item out of place counts; in any order, none does', async () => {
  const mesh = (order) => {
    const tris = [[0, 0, 0, 1, 0, 0, 0, 1, 0], [2, 0, 0, 3, 0, 0, 2, 1, 0]];
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(order.flatMap((k) => tris[k]), 3));
    return new THREE.Mesh(g, new THREE.MeshBasicMaterial());
  };
  const a = await drawnItems(mesh([0, 1]));
  const b = await drawnItems(mesh([1, 0]));
  assert.deepEqual(orderedMismatches(a, b, 1e-6), { original: 2, copy: 2 });
  assert.deepEqual(unmatchedItems(a, b, 1e-6), { original: 0, copy: 0 });
  assert.deepEqual(orderedMismatches(a, await drawnItems(mesh([0])), 1e-6), { original: 1, copy: 0 });
});

test('every fixture’s copy passes the gate, exact and merged', async () => {
  for (const [k, [format, data]] of FIXTURES.entries()) {
    const path = join(dir, `f${k}.${format}`);
    writeFileSync(path, data);
    for (const max of [undefined, 0]) {
      const result = await gate(format, path, max);
      assert.equal(result.ok, true, `fixture ${k}, ${format} (${max === 0 ? 'merged' : 'exact'}): ${JSON.stringify(result)}`);
      assert.deepEqual(result.failed, [], `fixture ${k}`);
      assert.equal(result.reference, 'three', format);
      assert.equal(result.fallback, null, format);
      assert.ok(result.triangles[0] > 0, `fixture ${k} draws triangles`);
    }
  }
});

test('a copy that differs fails, and so does a copy of another format', async () => {
  const a = join(dir, 'a.obj');
  const b = join(dir, 'b.obj');
  writeFileSync(a, fixtures.objText());
  writeFileSync(b, fixtures.objText().replace(/^v (\S+)/m, (_, x) => `v ${Number(x) + 0.25}`));
  const read = await readMesh(b, 'obj');
  const copy = await sceneToCopy(read.root, { of: 'obj' });
  const result = await compareCopy('obj', await referenceScene('obj', a), await loadCopy(copy.glb));
  assert.equal(result.ok, false);
  assert.ok(result.items.original > 0 && result.items.copy > 0, JSON.stringify(result.items));
  const other = await compareCopy('stl', await referenceScene('obj', a), await loadCopy(copy.glb));
  assert.equal(other.ok, false);
});

test('the command prints one JSON line with no names or paths, and exits 0 on a pass', () => {
  const src = join(dir, 'cli.obj');
  const glb = join(dir, 'cli.glb');
  writeFileSync(src, fixtures.objText());
  const node = (script, ...args) => spawnSync(process.execPath, [fileURLToPath(new URL(script, import.meta.url)), ...args], { encoding: 'utf8' });
  const build = node('../build_mesh.mjs', 'obj', src, glb);
  assert.equal(build.status, 0, build.stderr);
  const r = node('../compare_copy.mjs', 'obj', src, glb);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(r.stdout.trim().split('\n').length, 1);
  assert.equal(JSON.parse(r.stdout).ok, true);
  assert.deepEqual(JSON.parse(r.stdout).failed, []);
  assert.ok(!(r.stdout + r.stderr).includes('secret') && !(r.stdout + r.stderr).includes(dir));
});

test('a NaN or Infinity in the original fails the gate, whatever else matches (size)', async () => {
  // One bad coordinate makes the box's size NaN, so every tolerance is NaN and no comparison could fail.
  const make = (bad) => {
    const root = new THREE.Group();
    root.add(new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1, 3, 3, 3), new THREE.MeshStandardMaterial({ color: 0xff0000 })));
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute([bad, 0, 0, 1, 0, 0, 0, 1, 0], 3));
    root.add(new THREE.Mesh(g, new THREE.MeshStandardMaterial()));
    return root;
  };
  for (const bad of [NaN, Infinity]) {
    for (const [mode, max] of MODES) {
      const gltf = await copyOf(make(bad), max, 'obj');
      for (const m of meshesOf(gltf.scene)) if (m.material.color?.getHex() === 0xff0000) m.position.x += 10; // a wrong copy
      const result = await compareCopy('obj', { root: make(bad), by: 'three' }, gltf, { maxExactTriangles: max });
      assert.equal(result.ok, false, `${bad} ${mode}: ${JSON.stringify(result)}`);
      assert.ok(result.failed.includes('size'), `${bad} ${mode}: ${result.failed}`);
      assert.equal(result.size, 'NaN', 'the line says why'); // an Infinity becomes NaN in the box's transform
    }
  }
  // A flat nothing: a single point has no size either.
  const dot = () => new THREE.Points(new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute([1, 2, 3], 3)), new THREE.PointsMaterial());
  const result = await compareCopy('obj', { root: dot(), by: 'three' }, await copyOf(dot(), undefined, 'obj'));
  assert.deepEqual([result.ok, result.size, result.failed], [false, 0, ['size']]);
});

test('a NaN in the copy fails, in the items and in its own size', async () => {
  const path = join(dir, 'nan.obj');
  writeFileSync(path, fixtures.objText());
  for (const [mode, max] of MODES) {
    const read = await readMesh(path, 'obj');
    const gltf = await loadCopy((await sceneToCopy(read.root, { of: 'obj', maxExactTriangles: max })).glb);
    const mesh = meshesOf(gltf.scene)[0];
    mesh.geometry.attributes.position.setY(0, NaN);
    const result = await compareCopy('obj', await referenceScene('obj', path), gltf, { maxExactTriangles: max });
    assert.equal(result.ok, false, `${mode}: ${JSON.stringify(result)}`);
    assert.ok(result.items.original > 0 && result.items.copy > 0, `${mode}: ${JSON.stringify(result.items)}`);
    assert.ok(result.failed.includes('items') && result.failed.includes('copy size'), `${mode}: ${result.failed}`);
    assert.equal(result.copySize, 'NaN');
  }
});

test('an STL copy with normals fails: the viewer would draw it smooth, not flat (normals)', async () => {
  const path = join(dir, 'flat.stl');
  writeFileSync(path, fixtures.stlBinary());
  for (const [mode, max] of MODES) {
    for (const tamper of [false, true]) {
      const read = await readMesh(path, 'stl');
      const gltf = await loadCopy((await sceneToCopy(read.root, { of: 'stl', defaultMaterial: true, maxExactTriangles: max })).glb);
      if (tamper) meshCopyGeometry(gltf.scene).computeVertexNormals();
      const result = await compareCopy('stl', await referenceScene('stl', path), gltf, { maxExactTriangles: max });
      assert.equal(result.flat, !tamper, mode);
      assert.equal(result.ok, !tamper, `${mode}, normals added ${tamper}: ${JSON.stringify(result)}`);
      if (tamper) assert.ok(result.failed.includes('normals'), `${mode}: ${result.failed}`);
    }
  }
});

/** Lights in each of the places a merged copy's flatten can put them. */
function lit(where, k = 1) {
  const root = new THREE.Group();
  root.add(new THREE.Mesh(new THREE.BoxGeometry(4, 4, 4, 2, 2, 2), new THREE.MeshStandardMaterial()));
  const parent = new THREE.Group();
  parent.position.set(1, 2, 3);
  root.add(parent);
  if (where === 'turned') parent.rotation.set(0.3 * k, 0.2, 0.1 * k);
  if (where === 'sheared') {
    parent.scale.set(3, 1, 1);
    const turned = new THREE.Group();
    turned.rotation.z = Math.PI / 4;
    parent.add(turned);
    turned.add(new THREE.Object3D()); // the light goes in here
  }
  if (where === 'hidden') parent.visible = false;
  if (where === 'flattened') parent.scale.set(0, 0, 0);
  const holder = where === 'sheared' ? parent.children[0] : parent;
  const sun = new THREE.DirectionalLight(0xffeedd, 2);
  sun.name = 'sun';
  sun.position.set(1, 1, 5);
  sun.rotation.set(0.01 * k, 0.1 * k, 0);
  const aim = new THREE.Object3D();
  aim.position.set(0.5, -0.5, 0);
  sun.target = aim;
  holder.add(sun, aim);
  const bulb = new THREE.PointLight(0xffffff, 1);
  bulb.position.set(k, 2 * k, -k);
  bulb.rotation.set(-Math.PI / 2 + 0.01 * k, 0.1 * k, 0);
  root.add(bulb);
  return root;
}

test('lights: a merged copy’s rounding passes; a moved light and the known differences do not', async () => {
  for (let k = 0; k < 12; k++) {
    for (const [mode, max] of MODES) {
      const result = await compareCopy('fbx', { root: lit('turned', k), by: 'three' }, await copyOf(lit('turned', k), max), { maxExactTriangles: max });
      assert.equal(result.lights, 'same', `turned lights, k ${k}, ${mode}: ${JSON.stringify(result)}`);
      assert.equal(result.ok, true, `k ${k}, ${mode}: ${result.failed}`);
    }
  }
  const moved = async (max, by) => {
    const gltf = await copyOf(lit('turned', 3), max);
    let bulb;
    gltf.scene.traverse((o) => { if (o.isPointLight) bulb = o; });
    bulb.position.x += by;
    return compareCopy('fbx', { root: lit('turned', 3), by: 'three' }, gltf, { maxExactTriangles: max });
  };
  for (const [mode, max] of MODES) {
    const result = await moved(max, 1e-3);
    assert.equal(result.lights, 'differ', `a light moved by 1e-3, ${mode}`);
    assert.ok(result.failed.includes('lights'));
  }
  for (const where of ['sheared', 'hidden', 'flattened']) {
    const exact = await compareCopy('fbx', { root: lit(where), by: 'three' }, await copyOf(lit(where), undefined), {});
    assert.equal(exact.lights, 'same', `${where}, exact: the tree is kept`);
    const merged = await compareCopy('fbx', { root: lit(where), by: 'three' }, await copyOf(lit(where), 0), { maxExactTriangles: 0 });
    assert.equal(merged.lights, 'differ', `${where}, merged: a known difference stays one`);
    assert.equal(merged.ok, false, where);
  }
});

test('the reference: three’s own loader, a stand-in forced or by size; any other stand-in fails', async () => {
  // The errors V8 and Node really throw at their limits, and others that are not.
  let tooLong;
  try { Buffer.allocUnsafe(bufferConstants.MAX_STRING_LENGTH + 1).toString('utf8'); } catch (e) { tooLong = e; }
  const thrown = (fn) => { try { fn(); } catch (e) { return e; } return null; };
  assert.equal(isSizeLimit(tooLong), true, 'Buffer#toString past the string limit');
  assert.equal(isSizeLimit(thrown(() => 'x'.repeat(2 ** 30))), true, 'a string past the limit');
  assert.equal(isSizeLimit(thrown(() => new Array(2 ** 32))), true, 'an array past the limit');
  const deep = () => deep();
  for (const e of [thrown(deep), new TypeError('x'), new Error('x'), new RangeError('Array buffer allocation failed'), null]) {
    assert.equal(isSizeLimit(e), false, String(e?.message));
  }

  const path = join(dir, 'ref.obj');
  writeFileSync(path, fixtures.objText());
  const read = await readMesh(path, 'obj');
  const glb = (await sceneToCopy(read.root, { of: 'obj' })).glb;
  const own = OBJLoader.prototype.parse;
  const run = async (parse, options) => {
    if (parse) OBJLoader.prototype.parse = parse;
    try {
      const reference = await referenceScene('obj', path, options);
      return compareCopy('obj', reference, await loadCopy(glb));
    } finally {
      OBJLoader.prototype.parse = own;
    }
  };
  const three = await run();
  assert.deepEqual([three.reference, three.fallback, three.ok], ['three', null, true]);
  const forced = await run(null, { stream: true });
  assert.deepEqual([forced.reference, forced.fallback, forced.ok], ['stream', 'forced', true]);
  const limit = await run(() => 'x'.repeat(2 ** 30));
  assert.deepEqual([limit.reference, limit.fallback, limit.ok], ['stream', 'size limit (RangeError)', true]);
  const node = await run(() => { throw tooLong; });
  assert.deepEqual([node.fallback, node.ok], ['size limit (Error ERR_STRING_TOO_LONG)', true]);
  const broken = await run(() => { throw new TypeError('a name from the file'); });
  assert.deepEqual([broken.reference, broken.fallback, broken.ok, broken.failed], ['stream', 'TypeError', false, ['reference']]);
  assert.ok(!JSON.stringify(broken).includes('a name from the file'));
  const nothing = await run(() => null);
  assert.deepEqual([nothing.fallback, nothing.ok, nothing.failed], ['no scene', false, ['reference']]);
});

/** A mesh drawn in two groups, the second with material slot 1. */
function slotted(empty) {
  const g = new THREE.BoxGeometry(2, 2, 2, 2, 2, 2);
  const half = g.index.count / 2;
  g.clearGroups();
  g.addGroup(0, half, 0);
  g.addGroup(half, half, 1);
  const root = new THREE.Group();
  root.add(new THREE.Mesh(g, [new THREE.MeshStandardMaterial({ color: 0x3333cc }), empty ? undefined : new THREE.MeshStandardMaterial({ color: 0x33cc33 })]));
  return root;
}

test('an empty material slot: never a crash; a copy that empties one fails, a copy that keeps one passes', async () => {
  for (const [mode, max] of MODES) {
    const kept = await compareCopy('fbx', { root: slotted(true), by: 'three' }, await copyOf(slotted(true), max), { maxExactTriangles: max });
    assert.equal(kept.ok, true, `${mode}: ${JSON.stringify(kept)}`);
    assert.ok(kept.rays.hits > 0, mode);
  }
  const gltf = await copyOf(slotted(false), undefined);
  meshesOf(gltf.scene)[0].material[1] = undefined;
  const emptied = await compareCopy('fbx', { root: slotted(false), by: 'three' }, gltf, {});
  assert.equal(emptied.ok, false, JSON.stringify(emptied));
  assert.ok(emptied.failed.includes('triangles') && emptied.failed.includes('items'), String(emptied.failed));
});

test('every component of a colour and of each UV set counts: alpha, and the second UV set', async () => {
  const make = () => {
    const g = new THREE.BoxGeometry(1, 1, 1, 4, 4, 4);
    const n = g.attributes.position.count;
    const c = new Float32Array(n * 4);
    for (let i = 0; i < n; i++) c.set([i / n, 0.5, 1 - i / n, 0.25 + 0.5 * (i % 2)], 4 * i);
    g.setAttribute('color', new THREE.BufferAttribute(c, 4));
    g.setAttribute('uv1', g.attributes.uv.clone());
    const root = new THREE.Group();
    root.add(new THREE.Mesh(g, new THREE.MeshStandardMaterial({ vertexColors: true, transparent: true })));
    return root;
  };
  const tampers = {
    'alpha': (g) => { const c = g.attributes.color; for (let i = 0; i < c.count; i++) c.setW(i, 1); },
    'second UV set': (g) => { const u = g.attributes.uv1; for (let i = 0; i < u.count; i++) u.setXY(i, 0.5, 0.5); },
  };
  for (const [mode, max] of MODES) {
    const control = await compareCopy('dae', { root: make(), by: 'three' }, await copyOf(make(), max, 'dae'), { maxExactTriangles: max });
    assert.equal(control.ok, true, `${mode}: ${JSON.stringify(control)}`);
    for (const [name, tamper] of Object.entries(tampers)) {
      const gltf = await copyOf(make(), max, 'dae');
      tamper(meshesOf(gltf.scene)[0].geometry);
      const result = await compareCopy('dae', { root: make(), by: 'three' }, gltf, { maxExactTriangles: max });
      assert.equal(result.ok, false, `${name}, ${mode}`);
      assert.ok(result.items.original > 0, `${name}, ${mode}`);
    }
  }
});
