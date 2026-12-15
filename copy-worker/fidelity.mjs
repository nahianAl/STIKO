/**
 * The copy worker's fidelity gate (spec: "Fidelity gate"). For every STEP / IGES / BREP original in
 * <originals>, the browser's own conversion (stepToGlb with occt-import-js) is compared with the
 * worker's copy <copies>/<original name>.glb:
 *   - part tree: node names, nesting, order, part markers, primitives per node and their colours: IDENTICAL
 *   - bounding box: within the linear deflection, 3% of the average side
 *   - triangle count: within 5%
 * One JSON line per file, then a summary; exit 1 if any file fails. Run from the repo root:
 *   node copy-worker/fidelity.mjs <originals-dir> <copies-dir>
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { WebIO } from '@gltf-transform/core';
import { STEP_TESSELLATION, stepToGlb } from '../lib/model/stepToGlb.ts';
import { PART_MARKER } from '../lib/model/partTree.ts';
import { occtFormatOf } from '../lib/storageKeys.ts';

export const TRIANGLE_TOLERANCE = 0.05;
const TRIANGLES = 4;
const io = new WebIO();
const locateFile = (p) => path.join(process.cwd(), 'node_modules/occt-import-js/dist/', p);
const round = (v) => Math.round(v * 1000) / 1000;

/** Everything part keys and part colours depend on, in order. */
export function treeOf(node) {
  const mesh = node.getMesh();
  return {
    name: node.getName(),
    part: node.getExtras()?.[PART_MARKER] === true,
    primitives: mesh
      ? mesh.listPrimitives().map((p) => ({ mode: p.getMode(), color: p.getMaterial()?.getBaseColorFactor().map(round) ?? null }))
      : [],
    children: node.listChildren().map(treeOf),
  };
}

export function sceneTree(doc) {
  return doc.getRoot().listScenes()[0].listChildren().map(treeOf);
}

/** Triangles, and the box around every position. These GLBs carry no node transforms. */
export function measure(doc) {
  let triangles = 0;
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (const mesh of doc.getRoot().listMeshes()) {
    for (const p of mesh.listPrimitives()) {
      const position = p.getAttribute('POSITION');
      if (p.getMode() === TRIANGLES) triangles += (p.getIndices()?.getCount() ?? position?.getCount() ?? 0) / 3;
      const a = position?.getArray();
      if (!a) continue;
      for (let i = 0; i < a.length; i += 3) {
        for (let k = 0; k < 3; k++) {
          if (a[i + k] < min[k]) min[k] = a[i + k];
          if (a[i + k] > max[k]) max[k] = a[i + k];
        }
      }
    }
  }
  return { triangles, min, max };
}

/** Where two trees first differ, as a path and both values; null when they are the same. */
export function firstDifference(a, b, where = '') {
  if (JSON.stringify(a) === JSON.stringify(b)) return null;
  if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length !== b.length) return `${where || '/'}: ${a.length} vs ${b.length} entries`;
    for (let i = 0; i < a.length; i++) {
      const d = firstDifference(a[i], b[i], `${where}/${i}`);
      if (d) return d;
    }
  } else if (a && b && typeof a === 'object' && typeof b === 'object') {
    for (const k of Object.keys(a)) {
      const d = firstDifference(a[k], b[k], `${where}.${k}`);
      if (d) return d;
    }
  }
  return `${where || '/'}: ${JSON.stringify(a)?.slice(0, 120)} vs ${JSON.stringify(b)?.slice(0, 120)}`;
}

export async function compareOne(originalPath, copyPath) {
  const name = path.basename(originalPath);
  const format = occtFormatOf(name) ?? 'step';
  const browser = await io.readBinary(await stepToGlb(new Uint8Array(readFileSync(originalPath)), { locateFile, format }));
  const copy = await io.readBinary(new Uint8Array(readFileSync(copyPath)));
  const treeDifference = firstDifference(sceneTree(browser), sceneTree(copy));
  const b = measure(browser);
  const c = measure(copy);
  const side = (b.max[0] - b.min[0] + (b.max[1] - b.min[1]) + (b.max[2] - b.min[2])) / 3;
  const tolerance = side * STEP_TESSELLATION.linearDeflection;
  const bboxDelta = Math.max(...[0, 1, 2].flatMap((k) => [Math.abs(b.min[k] - c.min[k]), Math.abs(b.max[k] - c.max[k])]));
  const triangleChange = b.triangles ? Math.abs(c.triangles - b.triangles) / b.triangles : c.triangles ? 1 : 0;
  return {
    file: name,
    ok: treeDifference === null && bboxDelta <= tolerance && triangleChange <= TRIANGLE_TOLERANCE,
    tree: treeDifference ?? 'same',
    browserTriangles: b.triangles,
    copyTriangles: c.triangles,
    triangleChangePct: Number((triangleChange * 100).toFixed(2)),
    bboxDelta: Number(bboxDelta.toPrecision(4)),
    tolerance: Number(tolerance.toPrecision(4)),
  };
}

async function main([originals, copies]) {
  if (!originals || !copies) {
    console.error('usage (from the repo root): node copy-worker/fidelity.mjs <originals-dir> <copies-dir>');
    return 64;
  }
  let failed = 0;
  for (const name of readdirSync(originals).sort()) {
    if (!occtFormatOf(name)) continue;
    const copy = path.join(copies, `${name}.glb`);
    let result;
    if (!existsSync(copy)) {
      result = { file: name, ok: false, tree: 'no copy' };
    } else {
      try {
        result = await compareOne(path.join(originals, name), copy);
      } catch (err) {
        result = { file: name, ok: false, error: String(err?.message ?? err) };
      }
    }
    if (!result.ok) failed++;
    console.log(JSON.stringify(result));
  }
  console.log(JSON.stringify({ summary: true, failed }));
  return failed ? 1 : 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).then((code) => {
    process.exitCode = code;
  });
}
