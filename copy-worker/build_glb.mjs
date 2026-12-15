/**
 * The copy worker's GLB step (spec: docs/superpowers/specs/2026-12-13-step-server-copies-design.md).
 * Builds the copy with the app's OWN code, never a re-implementation: the same buildGlbDocument the
 * browser's STEPLoader runs, and for a curve-only STEP file the same wireframe fallback.
 *
 *   node build_glb.mjs mesh <prefix> <out.glb>         cad_read.py's <prefix>.json + .bin → GLB
 *   node build_glb.mjs wireframe <in.step> <out.glb>   the file's curves → GLB; exit 3 if it has none
 *   node build_glb.mjs browser <input> <out.glb>        the browser's own converter; exit 4 if it fails
 *
 * Runs under Node's own type stripping (Node 24 in the worker image; the app's Node locally), so it
 * imports the app's .ts files as they are. The worker image puts it and lib/model/ at the same
 * relative paths as here (copy-worker/app.py).
 */
import { closeSync, fstatSync, openSync, readFileSync, readSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { buildGlbDocument, buildWireframeDocument, stepToGlb } from '../lib/model/stepToGlb.ts';
import { extractWireframe } from '../lib/model/stepWireframe.ts';

export const EXIT_EMPTY = 3;
const EXIT_USAGE = 64;
/** browser mode: the browser's own converter could not make the copy (copy_core then uses the OCP reader). */
export const EXIT_BROWSER_FAILED = 4;
const FORMAT_BY_SUFFIX = { '.step': 'step', '.iges': 'iges', '.brep': 'brep' };
// occt-import-js.wasm sits beside its JS, wherever node_modules is: the repo locally, /root/app in the worker image.
const OCCT_DIST = path.dirname(createRequire(import.meta.url).resolve('occt-import-js'));

/** cad_read.py's table → the OcctResult shape buildGlbDocument takes. The arrays are views of one buffer. */
export function dumpToResult(meta, bin) {
  const { buffer, byteOffset } = bin;
  const f32 = (offset, count) => new Float32Array(buffer, byteOffset + offset, count);
  return {
    success: true,
    root: meta.root,
    meshes: meta.meshes.map((m) => ({
      name: m.name,
      ...(m.color ? { color: m.color } : {}),
      attributes: {
        position: { array: f32(m.pos, m.nv * 3) },
        ...(m.nv ? { normal: { array: f32(m.nrm, m.nv * 3) } } : {}),
      },
      index: { array: new Uint32Array(buffer, byteOffset + m.idx, m.ni) },
      brep_faces: [],
    })),
  };
}

/** <prefix>.json and <prefix>.bin. The binary is read in 1 GiB steps into a fresh, aligned buffer. */
export function readDump(prefix) {
  const meta = JSON.parse(readFileSync(`${prefix}.json`, 'utf8'));
  const fd = openSync(`${prefix}.bin`, 'r');
  try {
    const size = fstatSync(fd).size;
    const bin = new Uint8Array(size);
    for (let offset = 0; offset < size; ) {
      const read = readSync(fd, bin, offset, Math.min(1 << 30, size - offset), offset);
      if (read === 0) throw new Error(`${prefix}.bin ended early`);
      offset += read;
    }
    return { meta, bin };
  } finally {
    closeSync(fd);
  }
}

export async function buildMesh(prefix, out) {
  const { meta, bin } = readDump(prefix);
  writeFileSync(out, await buildGlbDocument(dumpToResult(meta, bin)));
}

/** The browser's curve-only fallback (stepToGlb): latin1, so any byte decodes. False, and no file, when there are no curves. */
export async function buildWireframe(stepPath, out) {
  const wireframe = extractWireframe(new TextDecoder('latin1').decode(readFileSync(stepPath)));
  if (!wireframe.polylines.length) return false;
  writeFileSync(out, await buildWireframeDocument(wireframe));
  return true;
}

/**
 * The browser's own conversion: stepToGlb, i.e. occt-import-js 0.0.23 in WASM (OpenCascade 7.6.1, 2 GiB
 * memory), its tessellation and its curve-only fallback. So a copy of any file the browser can open is
 * exactly what the browser makes. copy_core saves the input as input.step / .iges / .brep, so the suffix
 * names the reader. False, and no file, when the converter fails for any reason: never a verdict.
 *
 * Also false when it leaves any part empty. When meshing runs out of its 2 GiB, occt-import-js still answers
 * success, with parts that have no points: a copy that shows nothing (measured 2026-12-15 on a 26 MB BREP of
 * 90 parts). The OCP reader has no such ceiling. `convert` is for tests.
 */
export async function buildBrowser(input, out, convert = stepToGlb) {
  const format = FORMAT_BY_SUFFIX[path.extname(input).toLowerCase()];
  if (!format) throw new Error(`not an input.step, .iges or .brep file: ${input}`);
  let glb;
  try {
    glb = await convert(new Uint8Array(readFileSync(input)), { locateFile: (p) => path.join(OCCT_DIST, p), format });
  } catch (err) {
    console.error(`the browser converter failed: ${err?.message ?? err}`);
    return false;
  }
  const { empty, total } = emptyParts(glb);
  if (empty) {
    console.error(`the browser converter left ${empty} of ${total} parts empty (most likely out of memory)`);
    return false;
  }
  writeFileSync(out, glb);
  return true;
}

/** How many of a GLB's meshes have no points in any primitive, read from its JSON chunk. */
export function emptyParts(glb) {
  const bytes = glb instanceof Uint8Array ? glb : new Uint8Array(glb);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const jsonLength = view.getUint32(12, true);
  const doc = JSON.parse(new TextDecoder().decode(bytes.subarray(20, 20 + jsonLength)));
  const accessors = doc.accessors ?? [];
  const meshes = doc.meshes ?? [];
  const points = (p) => accessors[p.attributes?.POSITION]?.count ?? 0;
  const empty = meshes.filter((m) => m.primitives.every((p) => points(p) === 0)).length;
  return { empty, total: meshes.length };
}

async function main([mode, input, out]) {
  if (mode === 'mesh' && input && out) {
    await buildMesh(input, out);
    return 0;
  }
  if (mode === 'wireframe' && input && out) return (await buildWireframe(input, out)) ? 0 : EXIT_EMPTY;
  if (mode === 'browser' && input && out) return (await buildBrowser(input, out)) ? 0 : EXIT_BROWSER_FAILED;
  console.error('usage: build_glb.mjs mesh <prefix> <out.glb> | wireframe <in.step> <out.glb> | browser <input.step|.iges|.brep> <out.glb>');
  return EXIT_USAGE;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).then(
    (code) => {
      process.exitCode = code;
    },
    (err) => {
      console.error(err?.stack ?? err);
      process.exitCode = 1;
    }
  );
}
