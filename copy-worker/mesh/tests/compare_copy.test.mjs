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

/** Four boxes, spread out; and, tilted under turned parents, spheres whose boxes are larger than they are. */
function spread(tilted = false) {
  const root = new THREE.Group();
  for (let k = 0; k < 4; k++) {
    const m = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1, 4, 4, 4), new THREE.MeshStandardMaterial({ color: 0x223344 * (k + 1) }));
    m.position.set(3 * k, k, -k);
    root.add(m);
  }
  if (tilted) {
    const parent = new THREE.Group();
    parent.rotation.set(0.5, 0.3, 0.7);
    parent.position.set(-6, 1, 2);
    // Two balls of one material (a merged copy joins them, and bakes their turns into its vertices) and one
    // of its own (a merged copy leaves it a node of its own).
    const shared = new THREE.MeshStandardMaterial({ color: 0x884422 });
    for (const [k, material] of [shared, shared, new THREE.MeshStandardMaterial({ color: 0x228844 })].entries()) {
      const ball = new THREE.Mesh(new THREE.SphereGeometry(1.5, 16, 12), material);
      ball.rotation.set(0.9 + k, 0.2 * k, 0.4);
      ball.position.set(5 * k, 0, 0);
      parent.add(ball);
    }
    root.add(parent);
  }
  return root;
}

test('the copy’s size: a stored box that is wrong fails in both modes, as does a copy of another size (copy size)', async () => {
  // The viewer frames and culls with the box GLTFLoader stored, so it has to be the box of the vertices.
  const tampers = {
    'a stored box 1000 times too big': (g) => { for (const m of meshesOf(g.scene)) { m.geometry.computeBoundingBox(); m.geometry.boundingBox.min.multiplyScalar(1000); m.geometry.boundingBox.max.multiplyScalar(1000); } },
    'a stored box shifted, same size': (g) => { for (const m of meshesOf(g.scene)) { m.geometry.computeBoundingBox(); m.geometry.boundingBox.translate(new THREE.Vector3(0.01, 0, 0)); } },
    'one stored box a little too big': (g) => { const m = meshesOf(g.scene)[0]; m.geometry.computeBoundingBox(); m.geometry.boundingBox.max.addScalar(0.01); },
    'a stored box shrunk to a point': (g) => { for (const m of meshesOf(g.scene)) m.geometry.boundingBox = new THREE.Box3(new THREE.Vector3(), new THREE.Vector3()); },
    'the whole copy twice the size': (g) => { g.scene.scale.setScalar(2); },
  };
  for (const [mode, max] of MODES) {
    const control = await compareCopy('obj', { root: spread(), by: 'three' }, await copyOf(spread(), max, 'obj'), { maxExactTriangles: max });
    assert.equal(control.ok, true, `${mode}: ${JSON.stringify(control)}`);
    for (const [name, tamper] of Object.entries(tampers)) {
      const gltf = await copyOf(spread(), max, 'obj');
      tamper(gltf);
      const result = await compareCopy('obj', { root: spread(), by: 'three' }, gltf, { maxExactTriangles: max });
      assert.equal(result.ok, false, `${name}, ${mode}: ${JSON.stringify(result)}`);
      assert.ok(result.failed.includes('copy size'), `${name}, ${mode}: ${result.failed}`);
    }
    // The number of meshes whose stored box is wrong is on the line: none for the control.
    const gltf = await copyOf(spread(), max, 'obj');
    tampers['a stored box shifted, same size'](gltf);
    const shifted = await compareCopy('obj', { root: spread(), by: 'three' }, gltf, { maxExactTriangles: max });
    assert.equal(shifted.boundsOff, meshesOf(gltf.scene).length, mode);
    assert.equal(control.boundsOff, 0, mode);
  }
});

test('the copy’s size: a turned curved part, whose box is larger than its vertices, still passes', async () => {
  // An exact copy keeps the loader's nodes, so its boxes are the original's. A merged copy joins parts
  // into one node's frame, where a turned curved part's box is another box (23.6 against 23.2 here, so
  // larger than the original's): what has to agree is the box of the vertices. Both draw the same part.
  for (const [mode, max] of MODES) {
    const original = spread(true);
    original.updateMatrixWorld(true);
    const loose = new THREE.Box3().setFromObject(original).getSize(new THREE.Vector3()).length();
    const tight = new THREE.Box3().setFromObject(original, true).getSize(new THREE.Vector3()).length();
    assert.ok(loose - tight > 1e-3 * loose, `the scene has boxes larger than its vertices: ${loose} against ${tight}`);
    const result = await compareCopy('obj', { root: spread(true), by: 'three' }, await copyOf(spread(true), max, 'obj'), { maxExactTriangles: max });
    assert.equal(result.ok, true, `${mode}: ${JSON.stringify(result)}`);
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

/** Lights and a camera at a large size (the box's diagonal is about 7e6), one of each kind that carries an aim or a panel. */
function litBig(scale = 1e6) {
  const root = new THREE.Group();
  root.add(new THREE.Mesh(new THREE.BoxGeometry(4 * scale, 4 * scale, 4 * scale, 2, 2, 2), new THREE.MeshStandardMaterial()));
  const sun = new THREE.DirectionalLight(0xffeedd, 2);
  sun.name = 'sun';
  sun.position.set(scale, scale, 5 * scale);
  const spot = new THREE.SpotLight(0xffffff, 3, 0, 0.4, 0.2, 2);
  spot.name = 'spot';
  spot.position.set(-scale, 2 * scale, scale);
  const aim = new THREE.Object3D();
  aim.position.set(0.5 * scale, 0, 0);
  spot.target = aim;
  const bulb = new THREE.PointLight(0xffffff, 1);
  bulb.name = 'bulb';
  bulb.position.set(scale, -scale, scale);
  const area = new THREE.RectAreaLight(0xffffff, 5, 2, 1); // a panel: its turn is drawn
  area.name = 'area';
  area.position.set(0, 0, 3 * scale);
  area.rotation.set(0.2, -0.4, 0.1);
  const camera = new THREE.PerspectiveCamera(45, 1, 0.1, 1000);
  camera.name = 'cam';
  camera.position.set(0, 0, 10 * scale);
  root.add(sun, spot, aim, bulb, area, camera);
  return root;
}

test('lights: a turn or a scale is judged as a unit axis and a relative length, not by the size of the model', async () => {
  const tampers = {
    'a turned sun': (l) => { l.sun.rotation.x += 1e-4; },
    'a turned spot': (l) => { l.spot.rotation.y += 1e-4; },
    'a turned bulb': (l) => { l.bulb.rotation.z += 1e-4; },
    'a turned panel (RectAreaLight)': (l) => { l.area.rotation.y += 1e-4; },
    'a turned camera': (l) => { l.cam.rotation.y += 1e-4; },
    'a scaled sun': (l) => { l.sun.scale.multiplyScalar(1.0001); },
    'a scaled bulb': (l) => { l.bulb.scale.set(0.2, 0.2, 0.2); },
    'a panel scaled on one axis': (l) => { l.area.scale.x *= 1.0001; },
    'a turn of a quarter, and a scale of 3': (l) => { l.sun.rotation.x += Math.PI / 2; l.sun.scale.set(3, 3, 3); },
  };
  const lightsOf = (gltf) => {
    const out = {};
    gltf.scene.traverse((o) => { if (o.isLight || o.isCamera) out[o.name] = o; });
    return out;
  };
  for (const [mode, max] of MODES) {
    const check = async (tamper) => {
      const gltf = await copyOf(litBig(), max);
      tamper?.(lightsOf(gltf));
      return compareCopy('fbx', { root: litBig(), by: 'three' }, gltf, { maxExactTriangles: max });
    };
    const control = await check();
    assert.equal(control.lights, 'same', `${mode}: ${JSON.stringify(control)}`);
    assert.equal(control.ok, true, `${mode}: ${control.failed}`);
    assert.ok(control.size > 6e6, `a large model: ${control.size}`);
    // A turn and a scale far below any of these still pass: they are inside 1e-6.
    const tiny = await check((l) => { l.area.rotation.y += 1e-8; l.sun.scale.multiplyScalar(1 + 1e-8); });
    assert.equal(tiny.lights, 'same', `${mode}, a turn of 1e-8: ${JSON.stringify(tiny)}`);
    for (const [name, tamper] of Object.entries(tampers)) {
      const result = await check(tamper);
      assert.equal(result.lights, 'differ', `${name}, ${mode}`);
      assert.ok(result.failed.includes('lights'), `${name}, ${mode}: ${result.failed}`);
    }
  }
});

test('the reference: three’s own loader, a stand-in forced or by size; any other stand-in fails', async () => {
  // The errors V8 and Node really throw at their limits, and others that are not.
  let tooLong;
  try { Buffer.allocUnsafe(bufferConstants.MAX_STRING_LENGTH + 1).toString('utf8'); } catch (e) { tooLong = e; }
  const thrown = (fn) => { try { fn(); } catch (e) { return e; } return null; };
  assert.equal(isSizeLimit(tooLong), true, 'Buffer#toString past the string limit');
  assert.equal(isSizeLimit(thrown(() => 'x'.repeat(2 ** 30))), true, 'a string past the limit');
  // Only a string too long is a size limit, for a file of 520 MiB or less. An array or typed array length
  // error also comes from a negative length and from a view past its buffer's end (the classic truncated-file
  // loader bug), and such a line would compare the worker's reader with itself.
  const notLimits = {
    'an array past the limit': () => new Array(2 ** 32),
    'a negative typed array length': () => new Float32Array(-3),
    'a view past its buffer’s end': () => new Uint8Array(new ArrayBuffer(8), 0, 99),
    'a negative array length': () => new Array(-1),
    'a negative array length set': () => { const a = []; a.length = -1; },
  };
  for (const [what, fn] of Object.entries(notLimits)) {
    const e = thrown(fn);
    assert.ok(e instanceof RangeError, `${what} throws a RangeError`);
    assert.equal(isSizeLimit(e), false, what);
  }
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
  // Each of those RangeErrors, thrown from the loader, fails the line: the stand-in is no true reference.
  for (const [what, fn] of Object.entries(notLimits)) {
    const line = await run(fn);
    assert.deepEqual([line.reference, line.fallback, line.ok, line.failed], ['stream', 'RangeError', false, ['reference']], what);
  }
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
