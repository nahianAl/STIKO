import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { THREE } from '../three_env.mjs';
import { readMesh } from '../read_mesh.mjs';
import { sceneToCopy } from '../scene_to_glb.mjs';
import { loadCopy } from '../load_copy.mjs';
import { drawnItems, orderedMismatches, unmatchedItems } from '../describe.mjs';
import { compareCopy, referenceScene } from '../compare_copy.mjs';
import * as fixtures from './fixtures.mjs';

console.warn = console.info = () => {};
const dir = mkdtempSync(join(tmpdir(), 'mesh-gate-'));
const FIXTURES = [
  ['obj', fixtures.objText()], ['stl', fixtures.stlBinary()], ['ply', fixtures.plyBinary()],
  ['dae', fixtures.daeText()], ['3mf', fixtures.threeMf()], ['3mf', fixtures.threeMf(true)],
  ['3ds', fixtures.tds()], ['fbx', fixtures.fbxAscii()],
];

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
      assert.equal(result.ok, true, `${format} (${max === 0 ? 'merged' : 'exact'}): ${JSON.stringify(result)}`);
      assert.equal(result.reference, 'three', format);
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
  assert.ok(!(r.stdout + r.stderr).includes('secret') && !(r.stdout + r.stderr).includes(dir));
});
