import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import {
  MATERIAL_SKIP, MESH_COPY_SOURCES, MESH_COPY_VERSION, applyProps, buildMaterial, encodeGroups, meshCopyGeometry, meshCopyInfo,
  meshCopyPlugin, meshCopySource, recordMaterial, recordObject, recordProps, recordTexture, restoreMeshCopy,
} from '../../lib/model/meshCopy.ts';
import { browserTexture } from '../../lib/model/meshCopyTextures.ts';
import { MESH_COPY_FORMATS } from '../../lib/serverCopy.ts';

test('the copy sources are the server-copy mesh formats', () => {
  assert.deepEqual([...MESH_COPY_SOURCES], [...MESH_COPY_FORMATS]);
});

test('recordProps keeps only what differs from a fresh instance, under the public name', () => {
  const m = new THREE.MeshPhongMaterial({ color: 0x336699, shininess: 12, side: THREE.DoubleSide, flatShading: true, name: 'steel' });
  m.alphaTest = 0.5; // stored as _alphaTest behind an accessor
  m.opacity = NaN; // not finite: never recorded
  m.normalScale.set(2, -1);
  const props = recordProps(m, new THREE.MeshPhongMaterial(), MATERIAL_SKIP);
  assert.deepEqual(Object.keys(props).sort(), ['alphaTest', 'color', 'flatShading', 'name', 'normalScale', 'shininess', 'side']);
  assert.equal(props.alphaTest, 0.5);
  assert.deepEqual(props.color, { color: [m.color.r, m.color.g, m.color.b] });
  assert.deepEqual(props.normalScale, { vector: [2, -1] });
});

test('a material record rebuilds the same material, its textures by index', () => {
  const map = new THREE.Texture();
  const bump = new THREE.Texture();
  const m = new THREE.MeshPhongMaterial({ color: 0xff8800, specular: 0x222222, shininess: 80, map, bumpMap: bump, bumpScale: 3, transparent: true, opacity: 0.4 });
  const seen = [];
  const record = recordMaterial(m, (t) => { if (!seen.includes(t)) seen.push(t); return seen.indexOf(t); });
  assert.equal(record.type, 'MeshPhongMaterial');
  assert.deepEqual(record.maps, { map: 0, bumpMap: 1 });
  const textures = [new THREE.Texture(), new THREE.Texture()];
  const back = buildMaterial(JSON.parse(JSON.stringify(record)), textures);
  assert.ok(back instanceof THREE.MeshPhongMaterial);
  assert.equal(back.map, textures[0]);
  assert.equal(back.bumpMap, textures[1]);
  for (const key of ['shininess', 'bumpScale', 'transparent', 'opacity']) assert.equal(back[key], m[key], key);
  assert.deepEqual(back.color.toArray(), m.color.toArray());
  assert.deepEqual(back.specular.toArray(), m.specular.toArray());
});

test('line and point materials round-trip; an unknown type becomes MeshStandardMaterial', () => {
  for (const m of [new THREE.LineBasicMaterial({ color: 0x00ff00, linewidth: 2 }), new THREE.PointsMaterial({ size: 4, sizeAttenuation: false, vertexColors: true })]) {
    const back = buildMaterial(recordMaterial(m, () => 0), []);
    assert.equal(back.type, m.type);
    assert.deepEqual(recordMaterial(back, () => 0), recordMaterial(m, () => 0));
  }
  assert.equal(buildMaterial({ type: 'ShaderMaterial', props: { opacity: 0.5 }, maps: {} }, []).type, 'MeshStandardMaterial');
});

test('texture records keep wrap, flip, repeat and colour space; a data texture keeps its size', () => {
  const t = new THREE.Texture();
  Object.assign(t, { flipY: false, wrapS: THREE.RepeatWrapping, colorSpace: THREE.SRGBColorSpace, name: 'wood' });
  t.repeat.set(4, 2);
  assert.deepEqual(recordTexture(t, 'image', 'image/png'), {
    type: 'Texture', kind: 'image', image: null, mime: 'image/png',
    props: { name: 'wood', wrapS: THREE.RepeatWrapping, repeat: { vector: [4, 2] }, colorSpace: THREE.SRGBColorSpace, flipY: false },
  });
  const d = new THREE.DataTexture(new Uint8Array(16), 2, 2);
  d.flipY = true;
  const r = recordTexture(d, 'data', 'application/octet-stream');
  assert.equal(r.type, 'DataTexture');
  assert.equal(r.width, 2);
  assert.equal(r.height, 2);
  assert.equal(r.props.flipY, true);
});

test('groups encode with null for an endless count', () => {
  assert.deepEqual(encodeGroups([{ start: 0, count: 3, materialIndex: 1 }, { start: 3, count: Infinity, materialIndex: 0 }]), [[0, 3, 1], [3, null, 0]]);
});

test('a light records its props and where it points', () => {
  const light = new THREE.SpotLight(0xffffff, 7, 0, 0.3);
  const aim = new THREE.Object3D();
  light.target = aim;
  assert.deepEqual(recordObject(light, (t) => (t === aim ? 4 : null)), { type: 'SpotLight', props: { intensity: 7, angle: 0.3 }, target: { node: 4 } });
  const sun = new THREE.DirectionalLight();
  sun.target.position.set(1, 2, 3);
  sun.target.updateMatrixWorld();
  assert.deepEqual(recordObject(sun, () => null).target, { matrixWorld: sun.target.matrixWorld.toArray() });
});

/** A scene as GLTFLoader hands one over, before restoring. */
function loadedCopy() {
  const scene = new THREE.Group();
  scene.userData.stikoCopy = {
    version: MESH_COPY_VERSION, of: 'fbx',
    textures: [{ type: 'Texture', kind: 'image', image: 0, mime: 'image/png', props: { flipY: false } }],
    materials: [
      { type: 'MeshPhongMaterial', props: { shininess: 5 }, maps: { map: 0 } },
      { type: 'MeshLambertMaterial', props: { color: { color: [1, 0, 0] } }, maps: {} },
      { type: 'LineBasicMaterial', props: {}, maps: {} },
    ],
  };
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(new Array(18).fill(0), 3));
  const body = new THREE.Mesh(geometry, new THREE.MeshStandardMaterial());
  body.name = 'body_1'; // GLTFLoader's unique name
  Object.assign(body.userData, { name: 'body', stikoMaterials: [0, 1], stikoMaterialArray: true, stikoGroups: [[0, 3, 0], [3, null, 1]], stikoProps: { castShadow: true } });
  const twin = new THREE.Mesh(geometry, new THREE.MeshStandardMaterial());
  twin.name = 'mesh_1';
  twin.userData.stikoMaterials = [1];
  const hidden = new THREE.Group();
  hidden.userData.stikoHidden = true;
  const placeholder = new THREE.MeshStandardMaterial();
  placeholder.userData = { stikoMaterial: 1, stikoHidden: true };
  const merged = new THREE.Mesh(new THREE.BufferGeometry(), placeholder);
  const line = new THREE.LineSegments(new THREE.BufferGeometry(), new THREE.LineBasicMaterial());
  line.userData.stikoMaterials = [2];
  const lamp = new THREE.Object3D();
  lamp.position.set(1, 2, 3);
  lamp.userData.stikoObject = { type: 'SpotLight', props: { intensity: 7, angle: 0.3 }, target: { node: 4 } };
  lamp.add(new THREE.Object3D());
  const aim = new THREE.Object3D();
  aim.userData.stikoId = 4;
  scene.add(body, twin, hidden, merged, line, lamp, aim);
  return { scene, body, twin, hidden, merged, line, aim, geometry };
}

test('restoreMeshCopy rebuilds materials, groups, names, hidden flags and lights, once', () => {
  const { scene, body, twin, hidden, merged, line, aim, geometry } = loadedCopy();
  const texture = new THREE.Texture();
  assert.equal(restoreMeshCopy(scene, [texture]), true);
  assert.equal(restoreMeshCopy(scene, [texture]), false);
  assert.ok(Array.isArray(body.material));
  assert.deepEqual(body.material.map((m) => m.type), ['MeshPhongMaterial', 'MeshLambertMaterial']);
  assert.equal(body.material[0].map, texture);
  assert.equal(body.material[0].shininess, 5);
  assert.equal(body.name, 'body');
  assert.equal(body.castShadow, true);
  assert.deepEqual(geometry.groups, [{ start: 0, count: 3, materialIndex: 0 }, { start: 3, count: Infinity, materialIndex: 1 }]);
  assert.equal(twin.material, body.material[1], 'one material per record');
  assert.equal(twin.name, '');
  assert.equal(hidden.visible, false);
  assert.equal(merged.material, body.material[1]);
  assert.equal(merged.visible, false);
  assert.equal(line.material.type, 'LineBasicMaterial');
  const spot = scene.children.find((o) => o.type === 'SpotLight');
  assert.ok(spot, 'the light took its node’s place');
  assert.equal(scene.children.indexOf(spot), 5);
  assert.deepEqual(spot.position.toArray(), [1, 2, 3]);
  assert.equal(spot.intensity, 7);
  assert.equal(spot.target, aim);
  assert.equal(spot.children.length, 1);
});

test('only a version-1 copy of a known format counts', () => {
  const s = new THREE.Group();
  assert.equal(meshCopyInfo(s), null);
  s.userData.stikoCopy = { version: 2, of: 'obj', materials: [], textures: [] };
  assert.equal(meshCopyInfo(s), null);
  s.userData.stikoCopy = { version: 1, of: 'glb', materials: [], textures: [] };
  assert.equal(meshCopyInfo(s), null);
  s.userData.stikoCopy = { version: 1, of: 'stl', materials: [], textures: [] };
  assert.equal(meshCopySource({ scene: s }), 'stl');
  assert.equal(meshCopySource(new THREE.BufferGeometry()), null);
  assert.equal(meshCopySource(null), null);
  const g = new THREE.BufferGeometry();
  s.add(new THREE.Group().add(new THREE.Mesh(g)));
  assert.equal(meshCopyGeometry(s), g);
});

test('the GLTFLoader plugin hands each texture its image bytes, then restores the scene', async () => {
  const scene = new THREE.Group();
  scene.userData.stikoCopy = {
    version: 1, of: 'obj',
    materials: [{ type: 'MeshPhongMaterial', props: {}, maps: { map: 0, emissiveMap: 1 } }],
    textures: [
      { type: 'Texture', kind: 'image', image: 1, mime: 'image/jpeg', props: { flipY: false, wrapT: THREE.MirroredRepeatWrapping } },
      { type: 'Texture', kind: 'none', image: null, mime: '', props: {} },
    ],
  };
  const mesh = new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshStandardMaterial());
  mesh.userData.stikoMaterials = [0];
  scene.add(mesh);
  const asked = [];
  const parser = {
    json: { images: [{ bufferView: 0 }, { bufferView: 3 }] },
    getDependency: async (type, index) => { asked.push([type, index]); return new Uint8Array([9, 8, 7]).buffer; },
  };
  const made = [];
  const plugin = meshCopyPlugin((record, bytes) => { made.push([record.kind, bytes && [...bytes]]); return new THREE.Texture(); })(parser);
  assert.equal(plugin.name, 'STIKO_mesh_copy');
  await plugin.afterRoot({ scene });
  assert.deepEqual(asked, [['bufferView', 3]]);
  assert.deepEqual(made, [['image', [9, 8, 7]], ['none', null]]);
  assert.equal(mesh.material.type, 'MeshPhongMaterial');
  assert.equal(mesh.material.map.flipY, false);
  assert.equal(mesh.material.map.wrapT, THREE.MirroredRepeatWrapping);
  const plain = new THREE.Group();
  await plugin.afterRoot({ scene: plain }); // not a copy: untouched
  assert.equal(plain.userData.stikoRestored, undefined);
});

test('browserTexture: raw pixels become a DataTexture of the recorded type; no pixels, an empty texture of the same class', async () => {
  const floats = new Float32Array([0.5, 1, 0, 1]);
  const t = await browserTexture(
    { type: 'DataTexture', kind: 'data', image: 0, mime: 'application/octet-stream', props: { type: THREE.FloatType }, width: 1, height: 1 },
    new Uint8Array(floats.buffer)
  );
  assert.ok(t.isDataTexture);
  assert.ok(t.image.data instanceof Float32Array);
  assert.deepEqual([...t.image.data], [0.5, 1, 0, 1]);
  assert.equal(t.image.width, 1);
  assert.ok((await browserTexture({ type: 'DataTexture', kind: 'none', image: null, mime: '', props: {} }, null)).isDataTexture);
  const plain = await browserTexture({ type: 'Texture', kind: 'none', image: null, mime: '', props: {} }, null);
  assert.ok(plain.isTexture && !plain.isDataTexture);
});

test('a crafted record type that is an Object.prototype name falls back like an unlisted type', () => {
  const fallback = buildMaterial({ type: 'ShaderMaterial', props: {}, maps: {} }, []);
  for (const type of ['constructor', 'toString', 'hasOwnProperty', '__proto__']) {
    const m = buildMaterial({ type, props: {}, maps: {} }, []);
    assert.equal(m.constructor, fallback.constructor, type);
    assert.equal(m.type, 'MeshStandardMaterial', type);
  }
  // An object record of such a type becomes a plain Object3D, as an unlisted one does.
  const scene = new THREE.Group();
  scene.userData.stikoCopy = { version: 1, of: 'obj', materials: [], textures: [] };
  const node = new THREE.Object3D();
  node.userData.stikoObject = { type: 'constructor', props: {} };
  scene.add(node);
  assert.equal(restoreMeshCopy(scene, []), true);
  assert.equal(scene.children[0].type, 'Object3D');
});

test('applyProps skips __proto__, constructor and prototype keys', () => {
  const target = {};
  const props = JSON.parse('{"__proto__": {"color": 1}, "constructor": {"vector": [1, 2]}, "prototype": 5, "name": "x"}');
  assert.ok(Object.hasOwn(props, '__proto__'), 'the crafted key is an own property');
  applyProps(target, props);
  assert.equal(Object.getPrototypeOf(target), Object.prototype);
  assert.equal(Object.hasOwn(target, 'constructor'), false);
  assert.equal(Object.hasOwn(target, 'prototype'), false);
  assert.equal(target.name, 'x');
});

test('a copy whose materials or textures are not arrays is not a copy', () => {
  const s = new THREE.Group();
  s.userData.stikoCopy = { version: 1, of: 'obj', materials: {}, textures: [] };
  assert.equal(meshCopyInfo(s), null);
  s.userData.stikoCopy = { version: 1, of: 'obj', materials: [], textures: 'x' };
  assert.equal(meshCopyInfo(s), null);
  s.userData.stikoCopy = { version: 1, of: 'obj', materials: [], textures: [] };
  assert.notEqual(meshCopyInfo(s), null);
});
