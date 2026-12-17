import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { configureCopyLoader, openedModel } from '../../lib/model/meshCopyLoader.ts';

const copyScene = (of, child) => {
  const scene = new THREE.Group();
  scene.userData.stikoCopy = { version: 1, of, materials: [], textures: [] };
  scene.add(child);
  return scene;
};

test('a GLTFLoader is set up for copies once, however often useLoader hands it over', () => {
  // react-three-fiber 8 keeps one loader per class and calls the extensions callback on every load.
  const loader = new GLTFLoader();
  const before = loader.pluginCallbacks.length;
  configureCopyLoader(loader);
  configureCopyLoader(loader);
  assert.equal(loader.pluginCallbacks.length, before + 1);
  assert.ok(loader.meshoptDecoder, 'meshopt decoder set');
});

test('an STL or PLY copy is drawn from its one geometry', () => {
  for (const of of ['stl', 'ply']) {
    const geometry = new THREE.BufferGeometry();
    const opened = openedModel({ scene: copyScene(of, new THREE.Mesh(geometry)) });
    assert.equal(opened.copyOf, of);
    assert.equal(opened.data, geometry);
  }
});

test('other copies, ordinary GLBs and other loaders’ results pass through as loaded', () => {
  const obj = { scene: copyScene('obj', new THREE.Group()) };
  assert.deepEqual([openedModel(obj).copyOf, openedModel(obj).data === obj], ['obj', true]);
  const plain = { scene: new THREE.Group() };
  assert.deepEqual([openedModel(plain).copyOf, openedModel(plain).data === plain], [null, true]);
  const stlOriginal = new THREE.BufferGeometry(); // STLLoader resolves a geometry, not a GLTF
  assert.deepEqual([openedModel(stlOriginal).copyOf, openedModel(stlOriginal).data === stlOriginal], [null, true]);
  // A crafted STL or PLY marker on a scene with no mesh has no geometry to draw: shown as the plain GLB it
  // is (empty), never handed to the STL branch, which would throw a TypeError on it.
  for (const of of ['stl', 'ply']) {
    const empty = { scene: copyScene(of, new THREE.Group()) };
    assert.deepEqual([openedModel(empty).copyOf, openedModel(empty).data === empty], [null, true], of);
  }
  const stale = { scene: copyScene('stl', new THREE.Mesh()) };
  stale.scene.userData.stikoCopy.version = 2; // a layout this viewer does not know: shown as plain GLB
  assert.equal(openedModel(stale).copyOf, null);
});
