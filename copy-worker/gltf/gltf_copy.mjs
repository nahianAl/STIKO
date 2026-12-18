// The GLB and glTF route's copy (build_gltf.mjs runs it): the browser's own tidy-up, lib/model/optimizeGlb.ts,
// made on the server. Spec: docs/superpowers/specs/2026-12-18-large-glb-copies-design.md.
//   1. Read. A .glb as its bytes; a .gltf through glTF Transform's NodeIO (its data: buffers and images) and
//      written out as GLB bytes. An input already using EXT_meshopt_compression is decoded first, one using
//      KHR_mesh_quantization has its attributes made float32 (dequantize: the division three's shader does,
//      so what is drawn is the same to float32 precision), and one with several buffers has them made one:
//      optimizeGlb reads a plain GLB only, and refuses a document that still requires an extension. Refused
//      (Refused): a file that is not glTF 2.0, one that needs a buffer or image outside itself, and one
//      requiring any extension but EXT_meshopt_compression and KHR_mesh_quantization (Draco and KTX2, which
//      the viewer cannot decode either, GPU instancing, and any unknown one), and one using Draco or GPU
//      instancing even where it does not require it (three's loader throws on Draco without a decoder, and it
//      draws the instances, which neither the tidy-up nor the gate's comparison looks at).
//   2. Tidy up. optimizeGlb stamps a part marker on each named part. With more parts than the part line
//      (PARTS_LINE, lib/model/glbCopy.ts) it tidies the file as one without parts, and the scene records
//      stikoParts { dropped: true, count }. Its weld and join drop vertices nothing draws, so the original's
//      centring box, measured before, is put back after (keepCentringBox, as mesh copies do): the viewer
//      centres on the box of every vertex, and pins, measurements and markup are stored around that centre.
//   3. Compress. EXT_meshopt_compression on the original floats, no quantization (lossless), as
//      copy-worker/mesh/scene_to_glb.mjs does.
// The copy carries no stikoCopy extras: to the viewer it is a plain GLB.
import { readFileSync } from 'node:fs';
import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS, EXTMeshoptCompression } from '@gltf-transform/extensions';
import { dequantize, unpartition } from '@gltf-transform/functions';
import { MeshoptDecoder, MeshoptEncoder } from 'meshoptimizer';
import { centringBoxOf, keepCentringBox } from '../mesh/scene_to_glb.mjs';
import { optimizeGlb } from '../../lib/model/optimizeGlb.ts';
import { PARTS_LINE, droppedPartsExtras } from '../../lib/model/glbCopy.ts';

const MESHOPT = 'EXT_meshopt_compression';
const QUANTIZATION = 'KHR_mesh_quantization';
const DRACO = 'KHR_draco_mesh_compression';
const INSTANCING = 'EXT_mesh_gpu_instancing';

/** A file this route does not copy. `reason` is a fixed word, never text from the file. */
export class Refused extends Error {
  constructor(reason) {
    super(reason);
    this.name = 'Refused';
    this.reason = reason;
  }
}

/**
 * The JSON chunk of a GLB, parsed. Refused('not-gltf') for anything that is not a GLB 2.0. Decoded with
 * TextDecoder, as three's GLTFLoader and glTF Transform decode it: a UTF-8 BOM at its start is dropped.
 */
export function glbJson(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.byteLength < 20 || view.getUint32(0, true) !== 0x46546c67 || view.getUint32(4, true) !== 2) throw new Refused('not-gltf');
  const length = view.getUint32(12, true);
  if (view.getUint32(16, true) !== 0x4e4f534a || 20 + length > bytes.byteLength) throw new Refused('not-gltf');
  try {
    return JSON.parse(new TextDecoder().decode(new Uint8Array(bytes.buffer, bytes.byteOffset + 20, length)));
  } catch {
    throw new Refused('not-gltf');
  }
}

/** Why this route does not copy a file with this glTF JSON, or null when it does. */
export function refusal(json) {
  if (typeof json?.asset?.version !== 'string' || !json.asset.version.startsWith('2.')) return 'not-gltf';
  const outside = (item) => typeof item?.uri === 'string' && !item.uri.startsWith('data:');
  if ((json.buffers ?? []).some(outside) || (json.images ?? []).some(outside)) return 'external';
  if ((json.extensionsRequired ?? []).some((name) => name !== MESHOPT && name !== QUANTIZATION)) return 'extension';
  // Required or not: three's GLTFLoader throws on Draco in extensionsUsed when it has no DRACOLoader, and it
  // draws GPU instances, which optimizeGlb's tidy-up and the gate's comparison do not look at.
  if ((json.extensionsUsed ?? []).some((name) => name === DRACO || name === INSTANCING)) return 'extension';
  return null;
}

const io = () => new NodeIO().registerExtensions(ALL_EXTENSIONS)
  .registerDependencies({ 'meshopt.decoder': MeshoptDecoder, 'meshopt.encoder': MeshoptEncoder });

/** The bytes' own ArrayBuffer when they fill it (readFileSync's, for a big file), else a copy. */
const arrayBufferOf = (bytes) => (bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength
  ? bytes.buffer
  : bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));

/** The file at `path` (.glb or .gltf) as the plain GLB optimizeGlb reads: a .glb as it is when it already is one. */
export async function plainGlb(path) {
  const gltf = /\.gltf$/i.test(path);
  let json;
  let bytes = null;
  if (gltf) {
    let text;
    try {
      text = readFileSync(path, 'utf8');
    } catch (error) {
      if (error?.code === 'ERR_STRING_TOO_LONG') throw new Refused('too-long'); // over V8's ~512 MiB string
      throw error;
    }
    // A UTF-8 BOM, which readFileSync keeps: the browser's GLTFLoader decodes with TextDecoder, which drops it.
    if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
    try {
      json = JSON.parse(text);
    } catch {
      throw new Refused('not-gltf');
    }
  } else {
    bytes = readFileSync(path);
    json = glbJson(bytes);
  }
  const why = refusal(json);
  if (why) throw new Refused(why);
  const quantized = [...(json.extensionsUsed ?? []), ...(json.extensionsRequired ?? [])].includes(QUANTIZATION);
  if (!gltf && !quantized && !(json.extensionsUsed ?? []).includes(MESHOPT) && (json.buffers ?? []).length <= 1) return bytes;
  await MeshoptDecoder.ready;
  const doc = gltf ? await io().readJSON({ json, resources: {} }) : await io().readBinary(bytes);
  for (const extension of doc.getRoot().listExtensionsUsed()) if (extension.extensionName === MESHOPT) extension.dispose();
  if (quantized) await doc.transform(dequantize()); // every attribute but JOINTS_ to float32, the extension removed
  await doc.transform(unpartition());
  return io().writeBinary(doc);
}

/**
 * The copy of `input` (plainGlb's bytes): { glb, counts }, or { glb: null, counts } when it draws nothing.
 * counts are numbers only. partsLine: PARTS_LINE; the tests give a smaller one.
 */
export async function copyOf(input, { partsLine = PARTS_LINE } = {}) {
  // The box the viewer centres the original on, measured before the tidy-up. The document read for it is
  // never held, so it is not in memory alongside optimizeGlb's.
  const centring = centringBoxOf(await io().readBinary(input));
  const { buffer, stats } = await optimizeGlb(arrayBufferOf(input), { partsLine });
  const dropped = stats.before.parts > partsLine;
  const counts = {
    parts: stats.after.parts,
    droppedParts: dropped ? stats.before.parts : 0,
    primitivesBefore: stats.before.primitives,
    primitives: stats.after.primitives,
    triangles: stats.after.triangles,
    lineIndices: stats.after.lineIndices,
    centringVertices: 0,
  };
  if (stats.after.primitives === 0) return { glb: null, counts };
  await MeshoptEncoder.ready;
  const doc = await io().readBinary(new Uint8Array(buffer));
  counts.centringVertices = keepCentringBox(doc, centring, false);
  if (dropped) {
    const scene = doc.getRoot().getDefaultScene() ?? doc.getRoot().listScenes()[0];
    scene.setExtras({ ...scene.getExtras(), ...droppedPartsExtras(stats.before.parts) });
  }
  doc.createExtension(EXTMeshoptCompression).setRequired(true)
    .setEncoderOptions({ method: EXTMeshoptCompression.EncoderMethod.QUANTIZE });
  return { glb: await io().writeBinary(doc), counts };
}
