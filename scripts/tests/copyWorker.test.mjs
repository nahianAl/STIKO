import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { WebIO, Primitive } from '@gltf-transform/core';
import { buildGlbDocument, stepToGlb } from '../../lib/model/stepToGlb.ts';
import { EXIT_EMPTY, buildMesh, buildWireframe, dumpToResult } from '../../copy-worker/build_glb.mjs';
import { compareOne, firstDifference } from '../../copy-worker/fidelity.mjs';

const BUILD = path.join(process.cwd(), 'copy-worker/build_glb.mjs');
const WIRE = path.join(process.cwd(), 'copy-worker/tests/fixtures/wire.stp');
const CUBE = path.join(process.cwd(), 'node_modules/occt-import-js/test/testfiles/simple-basic-cube/cube.stp');
const locateFile = (p) => path.join(process.cwd(), 'node_modules/occt-import-js/dist/', p);
const tmp = () => mkdtempSync(path.join(tmpdir(), 'copyw-'));

/** A dump as cad_read.py writes it: one named, coloured triangle under an unnamed root. */
function writeDump(dir) {
  const pos = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]);
  const nrm = new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]);
  const idx = new Uint32Array([0, 1, 2]);
  const bin = Buffer.concat([Buffer.from(pos.buffer), Buffer.from(nrm.buffer), Buffer.from(idx.buffer)]);
  const meta = {
    root: { name: '', meshes: [], children: [{ name: 'tri', meshes: [0], children: [] }] },
    meshes: [{ name: 'tri', color: [0.5, 0.25, 1], nv: 3, ni: 3, pos: 0, nrm: 36, idx: 72 }],
  };
  writeFileSync(path.join(dir, 'dump.json'), JSON.stringify(meta));
  writeFileSync(path.join(dir, 'dump.bin'), bin);
  return { meta, bin, pos, nrm, idx };
}

test('a dump becomes exactly the GLB buildGlbDocument makes from the same result', async () => {
  const dir = tmp();
  const { meta, pos, nrm, idx } = writeDump(dir);
  await buildMesh(path.join(dir, 'dump'), path.join(dir, 'out.glb'));
  const direct = await buildGlbDocument({
    success: true,
    root: meta.root,
    meshes: [{ name: 'tri', color: [0.5, 0.25, 1], attributes: { position: { array: pos }, normal: { array: nrm } }, index: { array: idx }, brep_faces: [] }],
  });
  assert.deepEqual(new Uint8Array(readFileSync(path.join(dir, 'out.glb'))), direct);
});

test('dumpToResult reads views of the one buffer', () => {
  const dir = tmp();
  const { meta, bin } = writeDump(dir);
  const result = dumpToResult(meta, new Uint8Array(bin));
  assert.deepEqual(Array.from(result.meshes[0].attributes.position.array), [0, 0, 0, 1, 0, 0, 0, 1, 0]);
  assert.deepEqual(Array.from(result.meshes[0].index.array), [0, 1, 2]);
  assert.deepEqual(result.meshes[0].color, [0.5, 0.25, 1]);
});

test('a curve-only STEP becomes the browser fallback; a STEP without curves builds nothing', async () => {
  const dir = tmp();
  assert.equal(await buildWireframe(WIRE, path.join(dir, 'wire.glb')), true);
  const doc = await new WebIO().readBinary(new Uint8Array(readFileSync(path.join(dir, 'wire.glb'))));
  assert.equal(doc.getRoot().listMeshes()[0].listPrimitives()[0].getMode(), Primitive.Mode.LINE_STRIP);
  const empty = path.join(dir, 'empty.step');
  writeFileSync(empty, 'ISO-10303-21;\nHEADER;\nENDSEC;\nDATA;\nENDSEC;\nEND-ISO-10303-21;\n');
  assert.equal(await buildWireframe(empty, path.join(dir, 'none.glb')), false);
  assert.equal(existsSync(path.join(dir, 'none.glb')), false);
});

test('the CLI answers 3 for no curves and 64 for bad usage', () => {
  const dir = tmp();
  const empty = path.join(dir, 'empty.step');
  writeFileSync(empty, 'ISO-10303-21;\nHEADER;\nENDSEC;\nDATA;\nENDSEC;\nEND-ISO-10303-21;\n');
  assert.equal(spawnSync(process.execPath, [BUILD, 'wireframe', empty, path.join(dir, 'x.glb')]).status, EXIT_EMPTY);
  assert.equal(spawnSync(process.execPath, [BUILD, 'nonsense']).status, 64);
  assert.equal(spawnSync(process.execPath, [BUILD, 'wireframe', WIRE, path.join(dir, 'w.glb')]).status, 0);
});

test('the fidelity check passes the browser conversion against itself, and names the first tree difference', async () => {
  const dir = tmp();
  const glb = await stepToGlb(new Uint8Array(readFileSync(CUBE)), { locateFile });
  writeFileSync(path.join(dir, 'cube.stp.glb'), glb);
  const same = await compareOne(CUBE, path.join(dir, 'cube.stp.glb'));
  assert.equal(same.ok, true);
  assert.equal(same.tree, 'same');

  const doc = await new WebIO().readBinary(glb);
  doc.getRoot().listNodes()[0].setName('renamed');
  writeFileSync(path.join(dir, 'renamed.glb'), await new WebIO().writeBinary(doc));
  const different = await compareOne(CUBE, path.join(dir, 'renamed.glb'));
  assert.equal(different.ok, false);
  assert.match(different.tree, /renamed/);
  assert.equal(firstDifference([1, [2, 3]], [1, [2, 3]]), null);
  assert.match(firstDifference([1, [2, 3]], [1, [2, 4]]), /\/1\/1/);
});
