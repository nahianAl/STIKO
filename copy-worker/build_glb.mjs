/**
 * The copy worker's GLB step (spec: docs/superpowers/specs/2026-12-13-step-server-copies-design.md).
 * Builds the copy with the app's OWN code, never a re-implementation: the same buildGlbDocument the
 * browser's STEPLoader runs, and for a curve-only STEP file the same wireframe fallback.
 *
 *   node build_glb.mjs mesh <prefix> <out.glb>         cad_read.py's <prefix>.json + .bin → GLB
 *   node build_glb.mjs wireframe <in.step> <out.glb>   the file's curves → GLB; exit 3 if it has none
 *
 * Runs under Node's own type stripping (Node 24 in the worker image; the app's Node locally), so it
 * imports the app's .ts files as they are. The worker image puts it and lib/model/ at the same
 * relative paths as here (copy-worker/app.py).
 */
import { closeSync, fstatSync, openSync, readFileSync, readSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { buildGlbDocument, buildWireframeDocument } from '../lib/model/stepToGlb.ts';
import { extractWireframe } from '../lib/model/stepWireframe.ts';

export const EXIT_EMPTY = 3;
const EXIT_USAGE = 64;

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

async function main([mode, input, out]) {
  if (mode === 'mesh' && input && out) {
    await buildMesh(input, out);
    return 0;
  }
  if (mode === 'wireframe' && input && out) return (await buildWireframe(input, out)) ? 0 : EXIT_EMPTY;
  console.error('usage: build_glb.mjs mesh <prefix> <out.glb> | wireframe <in.step> <out.glb>');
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
