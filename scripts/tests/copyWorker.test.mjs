import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { WebIO, Primitive } from '@gltf-transform/core';
import { buildGlbDocument, stepToGlb } from '../../lib/model/stepToGlb.ts';
import { EXIT_BROWSER_FAILED, EXIT_EMPTY, buildBrowser, buildMesh, buildWireframe, dumpToResult, emptyParts } from '../../copy-worker/build_glb.mjs';
import { compareOne, firstDifference } from '../../copy-worker/fidelity.mjs';

const BUILD = path.join(process.cwd(), 'copy-worker/build_glb.mjs');
const WIRE = path.join(process.cwd(), 'copy-worker/tests/fixtures/wire.stp');
const CUBE = path.join(process.cwd(), 'node_modules/occt-import-js/test/testfiles/simple-basic-cube/cube.stp');
const IGES = path.join(process.cwd(), 'node_modules/occt-import-js/test/testfiles/cube-10x10mm/Cube 10x10.igs');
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

test("browser mode is the browser's own conversion, byte for byte", async () => {
  const dir = tmp();
  const input = path.join(dir, 'input.step');
  writeFileSync(input, readFileSync(CUBE));
  assert.equal(await buildBrowser(input, path.join(dir, 'out.glb')), true);
  const direct = await stepToGlb(new Uint8Array(readFileSync(CUBE)), { locateFile });
  assert.deepEqual(new Uint8Array(readFileSync(path.join(dir, 'out.glb'))), direct);
});

test("browser mode keeps the browser's curve-only fallback, and fails without writing a file", async () => {
  const dir = tmp();
  const wire = path.join(dir, 'input.step');
  writeFileSync(wire, readFileSync(WIRE));
  assert.equal(await buildBrowser(wire, path.join(dir, 'wire.glb')), true);
  const doc = await new WebIO().readBinary(new Uint8Array(readFileSync(path.join(dir, 'wire.glb'))));
  assert.equal(doc.getRoot().listMeshes()[0].listPrimitives()[0].getMode(), Primitive.Mode.LINE_STRIP);
  const junk = path.join(dir, 'junk.step');
  writeFileSync(junk, 'not a step file');
  assert.equal(await buildBrowser(junk, path.join(dir, 'junk.glb')), false);
  assert.equal(existsSync(path.join(dir, 'junk.glb')), false);
});

/** An OcctResult part as occt-import-js returns it; with no points when `empty`, as after running out of memory. */
function part(name, empty) {
  return {
    name,
    attributes: { position: { array: new Float32Array(empty ? [] : [0, 0, 0, 1, 0, 0, 0, 1, 0]) } },
    index: { array: new Uint32Array(empty ? [] : [0, 1, 2]) },
    brep_faces: [],
  };
}
const twoParts = (secondEmpty) => ({
  success: true,
  root: { name: '', meshes: [], children: [{ name: 'a', meshes: [0], children: [] }, { name: 'b', meshes: [1], children: [] }] },
  meshes: [part('a', false), part('b', secondEmpty)],
});

test('emptyParts counts the parts with no points, in the GLB the browser converter builds', async () => {
  assert.deepEqual(emptyParts(await buildGlbDocument(twoParts(true))), { empty: 1, total: 2 });
  assert.deepEqual(emptyParts(await buildGlbDocument(twoParts(false))), { empty: 0, total: 2 });
  assert.equal(emptyParts(await stepToGlb(new Uint8Array(readFileSync(CUBE)), { locateFile })).empty, 0);
  const wire = await stepToGlb(new Uint8Array(readFileSync(WIRE)), { locateFile });
  assert.equal(emptyParts(wire).empty, 0, 'the curve-only fallback draws lines: not empty');
});

test('browser mode fails, without writing a file, when the converter leaves any part empty', async () => {
  // occt-import-js answers success with every part empty when meshing runs out of its 2 GiB of memory.
  const dir = tmp();
  const input = path.join(dir, 'input.brep');
  writeFileSync(input, 'bytes the fake converter ignores');
  const out = path.join(dir, 'out.glb');
  assert.equal(await buildBrowser(input, out, async () => buildGlbDocument(twoParts(true))), false);
  assert.equal(existsSync(out), false);
  assert.equal(await buildBrowser(input, out, async () => buildGlbDocument(twoParts(false))), true);
  assert.deepEqual(new Uint8Array(readFileSync(out)), await buildGlbDocument(twoParts(false)));
});

test('the browser-mode CLI answers 0, or 4 when the browser converter fails', () => {
  const dir = tmp();
  const iges = path.join(dir, 'input.iges');
  writeFileSync(iges, readFileSync(IGES));
  assert.equal(spawnSync(process.execPath, [BUILD, 'browser', iges, path.join(dir, 'i.glb')]).status, 0);
  const junk = path.join(dir, 'input.brep');
  writeFileSync(junk, 'not a brep file');
  assert.equal(spawnSync(process.execPath, [BUILD, 'browser', junk, path.join(dir, 'j.glb')]).status, EXIT_BROWSER_FAILED);
});

test('the fidelity check fails a copy that moved, and one that lost triangles', async () => {
  const dir = tmp();
  const glb = await stepToGlb(new Uint8Array(readFileSync(CUBE)), { locateFile });

  const moved = await new WebIO().readBinary(glb);
  for (const mesh of moved.getRoot().listMeshes()) {
    for (const p of mesh.listPrimitives()) {
      const a = p.getAttribute('POSITION').getArray().slice();
      for (let i = 0; i < a.length; i += 3) a[i] += 1000;
      p.getAttribute('POSITION').setArray(a);
    }
  }
  writeFileSync(path.join(dir, 'moved.glb'), await new WebIO().writeBinary(moved));
  const m = await compareOne(CUBE, path.join(dir, 'moved.glb'));
  assert.equal(m.tree, 'same');
  assert.equal(m.ok, false);
  assert.ok(m.bboxDelta > m.tolerance);

  const thinned = await new WebIO().readBinary(glb);
  const indices = thinned.getRoot().listMeshes()[0].listPrimitives()[0].getIndices();
  indices.setArray(indices.getArray().slice(0, indices.getCount() - 6));
  writeFileSync(path.join(dir, 'thinned.glb'), await new WebIO().writeBinary(thinned));
  const t = await compareOne(CUBE, path.join(dir, 'thinned.glb'));
  assert.equal(t.tree, 'same');
  assert.equal(t.ok, false);
  assert.ok(t.triangleChangePct > 5);
});
