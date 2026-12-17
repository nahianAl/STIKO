import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { THREE, withLocalNames } from '../three_env.mjs';
import { ThreeMFLoader } from 'three/examples/jsm/loaders/3MFLoader.js';
import { sceneToCopy } from '../scene_to_glb.mjs';
import { loadCopy } from '../load_copy.mjs';
import { readMesh } from '../read_mesh.mjs';
import { boxOff, compareCopy } from '../compare_copy.mjs';
import { primitiveMismatches, sceneSummary, worldSize } from '../describe.mjs';
import { meshCopyGeometry, meshCopyInfo } from '../../../lib/model/meshCopy.ts';
import { Z_UP_TO_Y_UP_X_ROTATION } from '../../../lib/model/upAxis.ts';
import { CUBE, CUBE_TRIANGLES, FAR_ORPHANS, cubeWithOrphan, farOrphanScene, richScene } from './scene_fixture.mjs';
import * as fixtures from './fixtures.mjs';

console.warn = console.info = () => {};
const dir = mkdtempSync(join(tmpdir(), 'mesh-write-'));
const lightsAndCameras = (summary) => summary.filter((o) => o.props && !o.attributes);
const glbJson = (glb) => {
  const b = Buffer.from(glb.buffer, glb.byteOffset, glb.byteLength);
  return JSON.parse(b.subarray(20, 20 + b.readUInt32LE(12)).toString('utf8'));
};

test('exact: the copy restores to the scene the loader built', async () => {
  const root = richScene();
  const copy = await sceneToCopy(root, { of: 'fbx' });
  assert.equal(copy.mode, 'exact');
  assert.equal(copy.missingImages, 0);
  const loaded = await loadCopy(copy.glb);
  assert.equal(meshCopyInfo(loaded.scene).of, 'fbx');
  assert.deepEqual(await sceneSummary(loaded.scene.children[0]), await sceneSummary(root));
});

// A merged copy writes line strips and loops as plain segments (joining strips would need
// KHR_mesh_primitive_restart, which GLTFLoader refuses); they draw the same, so the hashes treat them alike.
test('merged: the same triangles, segments and points, materials and hidden flags; lights stay', async () => {
  const root = richScene();
  const copy = await sceneToCopy(root, { of: 'fbx', maxExactTriangles: 0 });
  assert.equal(copy.mode, 'merged');
  const loaded = await loadCopy(copy.glb);
  const tol = 1e-6 * worldSize(root);
  assert.deepEqual(await primitiveMismatches(root, loaded.scene, tol), { original: 0, copy: 0 });
  assert.deepEqual(lightsAndCameras(await sceneSummary(loaded.scene)), lightsAndCameras(await sceneSummary(root)));
});

// A turned part under a parent scaled unevenly is drawn sheared. A glTF node holds only translation,
// rotation and scale, so flatten cannot carry that shear; a merged copy must still draw the same shape.
test('both modes: a turned part under an unevenly scaled parent keeps its sheared shape, mirrored or not', async () => {
  const make = () => {
    const root = new THREE.Group();
    const parent = new THREE.Group();
    parent.scale.set(1, 1, 3);
    parent.position.set(2, 0, 0);
    const part = new THREE.Mesh(new THREE.BoxGeometry(1, 2, 1), new THREE.MeshStandardMaterial());
    part.rotation.set(0.4, 0.3, 0);
    const mirrored = part.clone();
    mirrored.scale.x = -1;
    mirrored.position.x = 3;
    const outline = new THREE.LineSegments(new THREE.EdgesGeometry(part.geometry), new THREE.LineBasicMaterial());
    outline.rotation.copy(part.rotation);
    parent.add(part, mirrored, outline);
    root.add(parent);
    return root;
  };
  for (const [maxExactTriangles, mode, tolerance] of [[undefined, 'exact', 1e-7], [0, 'merged', 1e-6]]) {
    const root = make();
    const copy = await sceneToCopy(root, { of: 'fbx', maxExactTriangles });
    assert.equal(copy.mode, mode);
    const loaded = await loadCopy(copy.glb);
    const tol = tolerance * worldSize(root);
    assert.deepEqual(await primitiveMismatches(root, loaded.scene, tol), { original: 0, copy: 0 }, mode);
  }
});

// A part scaled to nothing, or flat along one axis, has a singular world matrix. flatten would split it into a
// NaN rotation and join would write NaN positions, and the viewer's <Center precise> would then put the whole
// model at NaN. Such a part is written in world space instead, where it draws as the original does.
test('both modes: a part scaled to nothing or flat draws as the original does, and no position is NaN', async () => {
  const cases = [
    ['scaled to nothing', (part) => part.scale.set(0, 0, 0)],
    ['flat', (part) => part.scale.set(1, 0, 1)],
    ['flat and turned', (part) => { part.scale.set(1, 0, 1); part.rotation.set(0.3, 0.2, 0.1); }],
  ];
  for (const [name, flatten] of cases) {
    for (const [maxExactTriangles, mode, tolerance] of [[undefined, 'exact', 1e-7], [0, 'merged', 1e-6]]) {
      const root = new THREE.Group();
      const material = new THREE.MeshStandardMaterial();
      const whole = new THREE.Mesh(new THREE.BoxGeometry(), material);
      const part = new THREE.Mesh(new THREE.BoxGeometry(), material);
      part.position.set(5, 0, 0);
      flatten(part);
      root.add(whole, part);
      const copy = await sceneToCopy(root, { of: 'fbx', maxExactTriangles });
      assert.equal(copy.mode, mode, name);
      const loaded = await loadCopy(copy.glb);
      let numbers = 0;
      let notNumbers = 0;
      loaded.scene.traverse((o) => {
        for (const attribute of Object.values(o.geometry?.attributes ?? {})) {
          for (const x of attribute.array) Number.isFinite(x) ? numbers++ : notNumbers++;
        }
      });
      assert.ok(numbers > 0, `${name}, ${mode}: the copy has geometry`);
      assert.equal(notNumbers, 0, `${name}, ${mode}: no NaN or infinite value in any attribute`);
      const box = new THREE.Box3().setFromObject(loaded.scene);
      assert.ok(box.min.toArray().concat(box.max.toArray()).every(Number.isFinite), `${name}, ${mode}: a finite bounding box`);
      const tol = tolerance * worldSize(root);
      assert.deepEqual(await primitiveMismatches(root, loaded.scene, tol), { original: 0, copy: 0 }, `${name}, ${mode}`);
    }
  }
});

// Baking the whole world matrix into float32 positions rounds at the scale of the world coordinates: a model
// 1e5 from the origin would lose about 0.01 per vertex. The part's own shape goes into its geometry; the
// translation goes on its node.
test('merged: a sheared part far from the origin keeps its shape to the gate’s tolerance', async () => {
  for (const offset of [0, 1e3, 1e5]) {
    const root = new THREE.Group();
    const site = new THREE.Group();
    site.position.set(offset, 0, offset);
    const parent = new THREE.Group();
    parent.scale.set(1, 1, 3); // the turned parts below are drawn sheared
    const material = new THREE.MeshStandardMaterial();
    for (let i = 0; i < 6; i++) {
      const part = new THREE.Mesh(new THREE.TorusGeometry(1, 0.3, 8, 16), material);
      part.position.set(i * 3, 0, 0);
      part.rotation.set(0.4, 0.3 + i * 0.1, 0);
      parent.add(part);
    }
    site.add(parent);
    root.add(site);
    const copy = await sceneToCopy(root, { of: 'fbx', maxExactTriangles: 0 });
    assert.equal(copy.mode, 'merged');
    const loaded = await loadCopy(copy.glb);
    const tol = 1e-6 * worldSize(root);
    assert.deepEqual(await primitiveMismatches(root, loaded.scene, tol), { original: 0, copy: 0 }, `offset ${offset}`);
  }
});

// glTF Transform's writer leaves out a translation, rotation or scale within 1e-5 of the default. A Blender
// FBX turns its models by about 3.8e-8 rad (its axis round trip): dropped, that turn moved two grazing ray
// hits of the seed's exact copy past the gate's tolerance. Every value must be written as it is.
const NEAR_DEFAULT = [
  ['turned 3.8e-8 rad', (o) => o.quaternion.set(-3.7748950632021654e-8, 0, 0, 0.9999999999999993)], // the Blender seed's
  ['moved 5e-6', (o) => o.position.set(5e-6, -5e-6, 2e-6)],
  ['scaled 1 + 5e-6', (o) => o.scale.setScalar(1 + 5e-6)],
];
const GREY = 0x888888;
const RED = 0xcc3333;

/**
 * A model nudged by `nudge`, holding two copies of one part (a merged copy joins both onto the first's
 * node) and a sun aimed at a point (recorded objects), and a part drawn sheared, moved by the nudge's
 * translation (a merged copy writes it on a world-space node holding only that translation).
 */
function nudgedScene(nudge) {
  const root = new THREE.Group();
  const model = new THREE.Group();
  nudge(model);
  const box = new THREE.BoxGeometry(2, 1, 1.5);
  const grey = new THREE.MeshStandardMaterial({ color: GREY });
  const first = new THREE.Mesh(box, grey);
  const second = new THREE.Mesh(box, grey);
  second.position.set(0, 1.5, 0);
  const aim = new THREE.Object3D();
  aim.position.set(1, -1, 1);
  const sun = new THREE.DirectionalLight(0xffffff, 2);
  sun.position.set(0, 0, 0); // its world place is the model's alone
  sun.target = aim;
  model.add(first, second, sun, aim);
  const stretched = new THREE.Group();
  stretched.scale.set(1, 1, 3);
  const part = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial({ color: RED }));
  nudge(part);
  part.rotation.set(0.4, 0.3, 0); // turned under an uneven scale: drawn sheared
  stretched.add(part);
  root.add(model, stretched);
  return { root, first, part };
}

test('exact: a translation, rotation or scale within 1e-5 of the default is kept bit for bit', async () => {
  for (const [name, nudge] of NEAR_DEFAULT) {
    const { root } = nudgedScene(nudge);
    const copy = await sceneToCopy(root, { of: 'fbx' });
    assert.equal(copy.mode, 'exact', name);
    const loaded = await loadCopy(copy.glb);
    // Every object's world matrix, the sun's target's too, compared bit for bit.
    assert.deepEqual(await sceneSummary(loaded.scene.children[0]), await sceneSummary(root), name);
  }
});

// A merged copy's nodes hold world transforms that flatten computed in float64, so they agree with three's
// to float64 rounding (2e-16 here), not bit for bit; a dropped value is off by 3.8e-8 to 5e-6.
test('merged: a near-default transform on a light, its target, joined copies of a part and a sheared part is kept', async () => {
  const close = (a, b, label) => {
    assert.equal(a.length, b.length, label);
    a.forEach((x, k) => assert.ok(Math.abs(x - b[k]) <= 1e-12, `${label}: element ${k} is ${x} in the copy, ${b[k]} in the original`));
  };
  for (const [name, nudge] of NEAR_DEFAULT) {
    const { root, first, part } = nudgedScene(nudge);
    const copy = await sceneToCopy(root, { of: 'fbx', maxExactTriangles: 0 });
    assert.equal(copy.mode, 'merged', name);
    const loaded = await loadCopy(copy.glb);
    const original = lightsAndCameras(await sceneSummary(root));
    const copied = lightsAndCameras(await sceneSummary(loaded.scene));
    assert.deepEqual(copied.map((o) => [o.type, o.props]), original.map((o) => [o.type, o.props]), name);
    original.forEach((o, i) => {
      close(copied[i].matrixWorld, o.matrixWorld, `${name}, the sun`);
      close(copied[i].target, o.target, `${name}, the sun's target`);
    });
    const meshes = (color) => {
      const found = [];
      loaded.scene.traverse((o) => { if (o.isMesh && o.material.color.getHex() === color) found.push(o); });
      return found;
    };
    const joined = meshes(GREY);
    assert.equal(joined.length, 1, `${name}: both copies of the part are joined`);
    close(joined[0].matrixWorld.toArray(), first.matrixWorld.toArray(), `${name}, the joined part's node`);
    const sheared = meshes(RED);
    assert.equal(sheared.length, 1, name);
    const place = new THREE.Vector3().setFromMatrixPosition(part.matrixWorld);
    close(sheared[0].matrixWorld.toArray(), new THREE.Matrix4().makeTranslation(place).toArray(), `${name}, the sheared part's node`);
    const tol = 1e-6 * worldSize(root);
    assert.deepEqual(await primitiveMismatches(root, loaded.scene, tol), { original: 0, copy: 0 }, name);
  }
});

// flatten splits a world matrix scaled to nothing into NaN. JSON has no NaN: the writer leaves such a value
// out, and writing node transforms exactly must too, or the copy would hold nulls where glTF needs numbers.
test('both modes: a node under a parent scaled to nothing gets no null in its transform', async () => {
  for (const maxExactTriangles of [undefined, 0]) {
    const root = new THREE.Group();
    const gone = new THREE.Group();
    gone.scale.set(0, 0, 0);
    gone.position.set(1, 0, 0);
    const sun = new THREE.DirectionalLight();
    sun.position.set(0, 2, 0);
    const empty = new THREE.Group();
    empty.rotation.set(0.3, 0, 0);
    gone.add(sun, empty);
    root.add(new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial()), gone);
    const copy = await sceneToCopy(root, { of: 'fbx', maxExactTriangles });
    for (const node of glbJson(copy.glb).nodes) {
      for (const key of ['translation', 'rotation', 'scale']) {
        assert.ok((node[key] ?? []).every(Number.isFinite), `${copy.mode}: ${key} ${JSON.stringify(node[key])}`);
      }
    }
  }
});

test('the comparison sees a moved triangle and a missing one, and allows rounding', async () => {
  const make = (shift, drop = false, flip = false) => {
    const positions = [0, 0, 0, 1, 0, 0, 0, 1, 0, 2, 0, 0, 3, 0, 0, 2, 1, 0];
    positions[3] += shift;
    const kept = drop ? positions.slice(0, 9) : positions;
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(kept, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(kept.map((_, k) => (k % 3 === 2 ? (flip ? -1 : 1) : 0)), 3));
    return new THREE.Mesh(g, new THREE.MeshBasicMaterial());
  };
  const tol = 1e-5;
  assert.deepEqual(await primitiveMismatches(make(0), make(tol / 2), tol), { original: 0, copy: 0 });
  assert.deepEqual(await primitiveMismatches(make(0), make(tol * 4), tol), { original: 1, copy: 1 });
  assert.deepEqual(await primitiveMismatches(make(0), make(0, true), tol), { original: 1, copy: 0 });
  // Normals: compared unless switched off (STL copies drop theirs on purpose).
  assert.deepEqual(await primitiveMismatches(make(0), make(0, false, true), tol), { original: 2, copy: 2 });
  assert.deepEqual(await primitiveMismatches(make(0), make(0, false, true), tol, { normals: false }), { original: 0, copy: 0 });
});

test('a skinned mesh is copied in the pose it is drawn in', async () => {
  const root = richScene();
  root.updateMatrixWorld(true);
  const skin = root.getObjectByName('skinned');
  const v = new THREE.Vector3();
  const expected = [];
  for (let i = 0; i < skin.geometry.attributes.position.count; i++) {
    expected.push(...skin.applyBoneTransform(i, v.fromBufferAttribute(skin.geometry.attributes.position, i)).toArray().map(Math.fround));
  }
  const loaded = await loadCopy((await sceneToCopy(root, { of: 'fbx' })).glb);
  const baked = loaded.scene.getObjectByName('skinned');
  assert.equal(baked.isSkinnedMesh, undefined);
  assert.equal(baked.geometry.getAttribute('skinIndex'), undefined);
  assert.deepEqual(Array.from(baked.geometry.attributes.position.array), expected);
});

test('3MF: the copy carries the viewer’s upright turn', async () => {
  const src = join(dir, 'a.3mf');
  writeFileSync(src, fixtures.threeMf());
  const read = await readMesh(src, '3mf');
  const loaded = await loadCopy((await sceneToCopy(read.root, { of: '3mf', zUp: read.zUp })).glb);
  const reference = withLocalNames(() => new ThreeMFLoader().parse(new Uint8Array(fixtures.threeMf()).buffer));
  reference.rotation.x = Z_UP_TO_Y_UP_X_ROTATION; // what ModelViewerInner does to a 3MF original
  // Under an identity parent, as the copy's root is under GLTFLoader's scene: multiplying by it turns the
  // turn's -0 matrix entries into 0, which deepEqual tells apart.
  new THREE.Group().add(reference);
  // GLTFLoader rebuilds the angle from the stored quaternion, so it is equal only to rounding; the
  // matrices compared below come from the same quaternion and are exact.
  assert.ok(Math.abs(loaded.scene.children[0].rotation.x - Z_UP_TO_Y_UP_X_ROTATION) < 1e-12);
  assert.deepEqual(await sceneSummary(loaded.scene.children[0]), await sceneSummary(reference));
});

test('STL and PLY copies hold one mesh and no material records', async () => {
  for (const [format, data] of [['stl', fixtures.stlBinary()], ['ply', fixtures.plyBinary()]]) {
    const src = join(dir, `a.${format}`);
    writeFileSync(src, data);
    const read = await readMesh(src, format);
    const copy = await sceneToCopy(read.root, { of: format, defaultMaterial: read.defaultMaterial });
    const loaded = await loadCopy(copy.glb);
    const info = meshCopyInfo(loaded.scene);
    assert.deepEqual([info.of, info.materials.length, info.textures.length], [format, 0, 0], format);
    const geometry = meshCopyGeometry(loaded.scene);
    assert.equal(geometry.hasAttribute('normal'), format === 'ply', format);
    assert.deepEqual(Array.from(geometry.attributes.position.array), Array.from(read.root.geometry.attributes.position.array), format);
  }
});

// The viewer centres a model on the box of EVERY vertex (<Center precise> in ModelViewerInner: three's
// Box3#setFromObject(…, true)), drawn or not, and stores pins, measurements and markup around that centre.
// A merged copy's weld and join drop the vertices nothing draws, so the writer must keep that box. It is
// measured as the gate measures it: boxOff (centre and size on each axis), and the gate's own check.
const centringBox = (object) => {
  object.updateMatrixWorld(true);
  return new THREE.Box3().setFromObject(object, true);
};

/**
 * Turned and moved parts, each with vertices nothing draws, far off: a cube with an orphan; a part whose
 * second group has no material (three draws nothing there); points with an orphan; and a hidden part.
 */
function undrawnScene(far = [40, 3, -7]) {
  const root = new THREE.Group();
  const parent = cubeWithOrphan([5, -2, 1], far);
  root.add(parent);
  const slotted = new THREE.BufferGeometry();
  slotted.setAttribute('position', new THREE.Float32BufferAttribute([0, 0, 2, 1, 0, 2, 0, 1, 2, -30, 0, 2, -30, 1, 2, -29, 0, 2], 3));
  slotted.setIndex([0, 1, 2, 3, 4, 5]);
  slotted.addGroup(0, 3, 0);
  slotted.addGroup(3, 3, 1);
  const part = new THREE.Mesh(slotted, [new THREE.MeshStandardMaterial({ color: 0x44aa44 }), undefined]);
  part.rotation.set(0, 0.2, 0.7);
  parent.add(part);
  const dots = new THREE.BufferGeometry();
  dots.setAttribute('position', new THREE.Float32BufferAttribute([0, 0, 3, 1, 0, 3, 0, 1, 3, 0, 25, 3], 3));
  dots.setIndex([0, 1, 2]);
  root.add(new THREE.Points(dots, new THREE.PointsMaterial({ size: 0.1 })));
  const hidden = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial());
  hidden.position.set(0, -12, 0);
  hidden.visible = false;
  root.add(hidden);
  return root;
}

test('both modes: the copy keeps the box the viewer centres on, vertices nothing draws included', async () => {
  // A PLY cube and a vertex no face uses, at x = 50: the viewer draws the copy's one geometry (meshCopyGeometry).
  const src = join(dir, 'orphan.ply');
  const v = [...CUBE, [50, 0, 0]];
  const faces = Array.from({ length: 12 }, (_, t) => `3 ${CUBE_TRIANGLES.slice(3 * t, 3 * t + 3).join(' ')}`);
  writeFileSync(src, `ply\nformat ascii 1.0\nelement vertex ${v.length}\nproperty float x\nproperty float y\nproperty float z\nelement face 12\nproperty list uchar int vertex_indices\nend_header\n${v.map((p) => p.join(' ')).join('\n')}\n${faces.join('\n')}\n`);
  for (const max of [undefined, 0]) {
    const read = await readMesh(src, 'ply');
    const original = centringBox(new THREE.Mesh(read.root.geometry));
    const copy = await sceneToCopy(read.root, { of: 'ply', defaultMaterial: true, maxExactTriangles: max });
    const box = centringBox(new THREE.Mesh(meshCopyGeometry((await loadCopy(copy.glb)).scene)));
    assert.deepEqual(box.getCenter(new THREE.Vector3()).toArray(), [25, 0.5, 0.5], `${copy.mode}: the centre`);
    assert.equal(boxOff(box, original), 0, copy.mode);
  }
  // Any other format: the whole scene, as GLTFLoader builds it, under turned and moved nodes; stood upright
  // too; with the orphan near, and far off in a turned frame, where a merged copy stores its corner as float32
  // at the orphan's distance (the gate allows that, and no more: centringAllowance). The gate passes every
  // copy, so what the copy adds is drawn by nothing (items) and the box is kept (copy size).
  const scenes = [
    ...FAR_ORPHANS.flatMap((far) => [false, true].map((zUp) => [`undrawn ${far}, zUp ${zUp}`, () => undrawnScene(far), zUp])),
    ...FAR_ORPHANS.map((far) => [`far orphan ${far}`, () => farOrphanScene(far), false]),
  ];
  for (const [label, make, zUp] of scenes) {
    for (const max of [undefined, 0]) {
      const original = make();
      if (zUp) original.rotation.x = Z_UP_TO_Y_UP_X_ROTATION;
      const of = zUp ? '3mf' : 'fbx';
      const copy = await sceneToCopy(make(), { of, zUp, maxExactTriangles: max });
      const result = await compareCopy(of, { root: original, by: 'three' }, await loadCopy(copy.glb), { maxExactTriangles: max });
      assert.deepEqual(result.failed, [], `${label}, ${copy.mode}: ${JSON.stringify(result)}`);
      assert.ok(result.allBoxOff <= result.allBoxLimit, `${label}, ${copy.mode}: off by ${result.allBoxOff}, limit ${result.allBoxLimit}`);
    }
  }
  // Unindexed points alone, whose second range no material draws: the merged copy leaves that range out, and
  // its points (indexed by join) keep the corner as a vertex their index never names.
  const points = () => {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute([0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 30], 3));
    g.addGroup(0, 3, 0);
    g.addGroup(3, 1, 1);
    const root = new THREE.Group();
    root.add(new THREE.Points(g, [new THREE.PointsMaterial({ size: 0.1 }), undefined]));
    return root;
  };
  // Points have no triangles, so only a budget under 0 makes their copy merged.
  for (const [mode, max] of [['exact', undefined], ['merged', -1]]) {
    const original = points();
    const expected = centringBox(original);
    const copy = await sceneToCopy(points(), { of: 'fbx', maxExactTriangles: max });
    assert.equal(copy.mode, mode);
    const loaded = await loadCopy(copy.glb);
    assert.equal(boxOff(centringBox(loaded.scene), expected), 0, `points, ${mode}`);
    assert.deepEqual(await primitiveMismatches(original, loaded.scene, 1e-6), { original: 0, copy: 0 }, `points, ${mode}`);
  }
});

// The reader (applyProps) sets a recorded key its target lacks only if it is one of two, each of its own kind:
// ABSENT in lib/model/meshCopy.ts, which does not export it, so it is repeated here. The writer (recordProps)
// records EVERY own plain key that differs from a fresh instance, so a loader that left any other on its
// objects would be recorded and then dropped on every restore. Copies of every fixture scene, in both modes:
// each key recorded where the restore target has none is one of the two, of its kind.
const ABSENT = { ID: 'number', flatShading: 'boolean' };

test('every key a copy records where its target has none is one the reader accepts, of its kind', async () => {
  const scenes = [
    ['rich scene', richScene],
    ...FAR_ORPHANS.flatMap((far) => [[`undrawn ${far}`, () => undrawnScene(far)], [`far orphan ${far}`, () => farOrphanScene(far)]]),
  ];
  const files = fixtures.FIXTURE_FILES.map(([format, data], k) => {
    const src = join(dir, `absent-${k}.${format}`);
    writeFileSync(src, data);
    return [`${format} file ${k}`, format, src];
  });
  const seen = new Set();
  const strays = [];
  const check = (where, props, fresh) => {
    for (const [key, value] of Object.entries(props ?? {})) {
      if (key in fresh) continue;
      seen.add(key);
      if (!Object.hasOwn(ABSENT, key) || ABSENT[key] !== typeof value) strays.push(`${where}: ${key} is a ${typeof value}`);
    }
  };
  for (const max of [undefined, 0]) {
    const copies = [];
    for (const [label, make] of scenes) copies.push([label, await sceneToCopy(make(), { of: 'fbx', maxExactTriangles: max })]);
    for (const [label, of, src] of files) {
      const read = await readMesh(src, of);
      copies.push([label, await sceneToCopy(read.root, { of, zUp: read.zUp, defaultMaterial: read.defaultMaterial, maxExactTriangles: max })]);
    }
    for (const [label, copy] of copies) {
      const where = `${label}, ${copy.mode}`;
      const loaded = await loadCopy(copy.glb);
      const info = meshCopyInfo(loaded.scene);
      for (const m of info.materials) check(`${where}, ${m.type}`, m.props, new (THREE[m.type] ?? THREE.MeshStandardMaterial)());
      for (const t of info.textures) check(`${where}, ${t.type}`, t.props, new THREE[t.type === 'DataTexture' ? 'DataTexture' : 'Texture']());
      // A node's target is the object GLTFLoader built, of the class it now has (restoring sets props, not classes).
      loaded.scene.traverse((o) => { if (o.userData.stikoProps) check(`${where}, ${o.type} node`, o.userData.stikoProps, new o.constructor()); });
      for (const n of glbJson(copy.glb).nodes ?? []) {
        const record = n.extras?.stikoObject;
        if (record) check(`${where}, ${record.type}`, record.props, new THREE[record.type]());
      }
    }
  }
  assert.deepEqual(strays, []);
  // Not vacuous: the fixtures do record both, so a writer that stopped would be noticed here, not silently pass.
  assert.deepEqual([...seen].sort(), Object.keys(ABSENT).sort());
});

test('an image that never reached the loader is recorded as none, and counted', async () => {
  const lost = new THREE.TextureLoader().load('next-to-the-file.png');
  const root = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshPhongMaterial({ map: lost }));
  const copy = await sceneToCopy(root, { of: 'obj' });
  assert.equal(copy.missingImages, 1);
  const info = meshCopyInfo((await loadCopy(copy.glb)).scene);
  assert.deepEqual([info.textures[0].kind, info.textures[0].image], ['none', null]);
});

// FBXLoader makes a texture, with its own source, for each FBX Texture node, so two materials that use
// one embedded image (one Video) hold it twice; so do two 3MF texture2dgroups of one texture2d.
test('the same image bytes are stored once, however many sources the loader made of them', async () => {
  const [first, second] = [0, 1].map(() => new THREE.TextureLoader().load(fixtures.pngDataUrl()));
  assert.notEqual(first.source, second.source);
  second.flipY = false;
  const root = new THREE.Group();
  root.add(new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshPhongMaterial({ map: first })));
  root.add(new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshLambertMaterial({ map: second })));
  root.children[1].position.set(3, 0, 0);
  const copy = await sceneToCopy(root, { of: 'fbx' });
  const json = glbJson(copy.glb);
  assert.equal(json.images.length, 1);
  assert.deepEqual(json.scenes[0].extras.stikoCopy.textures.map((t) => t.image), [0, 0]);
  const loaded = await loadCopy(copy.glb);
  assert.deepEqual(await sceneSummary(loaded.scene.children[0]), await sceneSummary(root));
});

test('lossless meshopt compression, no quantization, one image per source', async () => {
  const json = glbJson((await sceneToCopy(richScene(), { of: 'fbx' })).glb);
  assert.ok(json.extensionsRequired.includes('EXT_meshopt_compression'));
  assert.ok(!(json.extensionsUsed ?? []).includes('KHR_mesh_quantization'));
  assert.equal(json.images.length, 2);
  assert.equal(json.scenes[0].extras.stikoCopy.textures.length, 3);
  assert.ok(!JSON.stringify(json.materials ?? []).includes('baseColorTexture'), 'no glTF material uses an image');
});
