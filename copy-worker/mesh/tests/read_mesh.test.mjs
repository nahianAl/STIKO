import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { THREE } from '../three_env.mjs';
import { OBJLoader } from 'three/examples/jsm/loaders/OBJLoader.js';
import { STLLoader } from 'three/examples/jsm/loaders/STLLoader.js';
import { PLYLoader } from 'three/examples/jsm/loaders/PLYLoader.js';
import { ColladaLoader } from 'three/examples/jsm/loaders/ColladaLoader.js';
import { ThreeMFLoader } from 'three/examples/jsm/loaders/3MFLoader.js';
import { FBXLoader } from 'three/examples/jsm/loaders/FBXLoader.js';
import { TDSLoader } from 'three/examples/jsm/loaders/TDSLoader.js';
import { readMesh } from '../read_mesh.mjs';
import { expandedPositions, sceneSummary } from '../describe.mjs';
import * as fixtures from './fixtures.mjs';

console.warn = console.info = () => {}; // the loaders' own chatter
const files = {};
let dir;
before(() => {
  dir = mkdtempSync(join(tmpdir(), 'mesh-read-'));
  const put = (name, data) => writeFileSync((files[name] = join(dir, name)), data);
  put('a.obj', fixtures.objText());
  put('b.stl', fixtures.stlBinary());
  put('c.stl', fixtures.stlAscii());
  put('d.ply', fixtures.plyAscii());
  put('e.ply', fixtures.plyBinary());
  put('f.ply', fixtures.plyPoints());
  put('g.dae', fixtures.daeText());
  put('h.3mf', fixtures.threeMf());
  put('i.3mf', fixtures.threeMf(true));
  put('j.3ds', fixtures.tds());
  put('k.fbx', fixtures.fbxAscii());
});
const bytes = (name) => { const b = readFileSync(files[name]); return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength); };
const text = (name) => readFileSync(files[name], 'utf8');
const drawn = (summary) => summary.filter((o) => o.attributes).length;
async function same(ours, three) {
  const a = await sceneSummary(ours);
  assert.ok(drawn(a) > 0, 'the fixture has something to draw');
  assert.deepEqual(a, await sceneSummary(three));
}

test('OBJ: the streaming reader builds what OBJLoader builds', async () => {
  const r = await readMesh(files['a.obj'], 'obj');
  assert.deepEqual([r.zUp, r.defaultMaterial], [false, false]);
  await same(r.root, new OBJLoader().parse(text('a.obj')));
});

test('DAE: the streaming reader builds what ColladaLoader builds', async () => {
  await same((await readMesh(files['g.dae'], 'dae')).root, new ColladaLoader().parse(text('g.dae'), '').scene);
});

test('3MF: the streaming reader builds what ThreeMFLoader builds; a coloured file falls back to it', async () => {
  for (const name of ['h.3mf', 'i.3mf']) {
    const r = await readMesh(files[name], '3mf');
    assert.equal(r.zUp, true, name);
    await same(r.root, new ThreeMFLoader().parse(bytes(name)));
  }
});

test('PLY: the streaming reader builds what PLYLoader builds, plus the viewer’s normals', async () => {
  for (const name of ['d.ply', 'e.ply', 'f.ply']) {
    const r = await readMesh(files[name], 'ply');
    assert.equal(r.defaultMaterial, true, name);
    const g = new PLYLoader().parse(bytes(name));
    g.computeVertexNormals();
    await same(new THREE.Mesh(r.root.geometry), new THREE.Mesh(g));
  }
});

test('STL: welded, without normals, the same triangles in the same order', async () => {
  for (const name of ['b.stl', 'c.stl']) {
    const r = await readMesh(files[name], 'stl');
    const g = r.root.geometry;
    assert.equal(r.defaultMaterial, true, name);
    assert.equal(g.getAttribute('normal'), undefined, name);
    assert.ok(g.index && g.attributes.position.count < g.index.count, `${name}: corners are shared`);
    assert.deepEqual(expandedPositions(g), Array.from(new STLLoader().parse(bytes(name)).attributes.position.array), name);
  }
});

test('FBX and 3DS: three’s own loaders', async () => {
  await same((await readMesh(files['k.fbx'], 'fbx')).root, new FBXLoader().parse(bytes('k.fbx'), ''));
  await same((await readMesh(files['j.3ds'], '3ds')).root, new TDSLoader().parse(bytes('j.3ds'), ''));
});

test('a file its loader rejects throws', async () => {
  writeFileSync(join(dir, 'bad.fbx'), 'not an fbx');
  await assert.rejects(readMesh(join(dir, 'bad.fbx'), 'fbx'));
});
