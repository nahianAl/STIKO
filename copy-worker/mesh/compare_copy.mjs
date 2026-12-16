// The fidelity gate's check of one mesh copy against its original (spec "Fidelity gate"; plan Task 10).
//   node --max-old-space-size=12288 copy-worker/mesh/compare_copy.mjs <format> <original> <copy.glb> [--stream]
// The original is read by three's OWN loader, as a browser reads it, with the viewer's own steps (PLY
// normals, 3MF upright; STL and PLY drawn with one shared material). If three's loader cannot read it (an
// OBJ or DAE over V8's string limit, XML too big for linkedom), or --stream is given, the worker's
// streaming reader is used instead, and the line says "reference":"stream". The copy is opened as the
// viewer opens it: GLTFLoader with the meshopt decoder and the copy plugin.
// Checks, all of which must pass:
//   mode    the copy is exact when the original's visible triangles are within EDGE_MAX_TRIANGLES
//   counts  drawn triangles and materials equal; drawable objects too for an exact copy
//   items   every triangle, segment and point: an exact copy in order within 1e-7 × size (a triangle's
//           corners may be rotated); a merged copy one to one within 1e-6 × size; unit normals within
//           NORMAL_TOLERANCE, except STL, whose copies drop normals on purpose (spec, Known differences)
//   lights  lights and cameras: type, props, place and target
//   edges   exact copies: the viewer's crease edges, as segment sets within the same tolerance
//   rays    64 fixed rays at the visible meshes, both sides double-sided as the viewer makes them: both
//           miss, or both hit within the tolerance
// Prints one JSON line of numbers and verdicts, never a name. Exit 0 pass, 1 fail, 2 could not compare.
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { THREE, withLocalNames } from './three_env.mjs';
import { OBJLoader } from 'three/examples/jsm/loaders/OBJLoader.js';
import { STLLoader } from 'three/examples/jsm/loaders/STLLoader.js';
import { PLYLoader } from 'three/examples/jsm/loaders/PLYLoader.js';
import { ColladaLoader } from 'three/examples/jsm/loaders/ColladaLoader.js';
import { ThreeMFLoader } from 'three/examples/jsm/loaders/3MFLoader.js';
import { FBXLoader } from 'three/examples/jsm/loaders/FBXLoader.js';
import { TDSLoader } from 'three/examples/jsm/loaders/TDSLoader.js';
import { readMesh } from './read_mesh.mjs';
import { loadCopy } from './load_copy.mjs';
import { drawableCount, visibleTriangles } from './scene_to_glb.mjs';
import { drawnItems, orderedMismatches, sceneSummary, segmentItems, unmatchedItems } from './describe.mjs';
import { meshCopyGeometry, meshCopyInfo } from '../../lib/model/meshCopy.ts';
import { EDGE_MAX_TRIANGLES, collectEdgeSourcesForObject } from '../../lib/model/buildEdges.ts';
import { CREASE_THRESHOLD_DEG, extractCreaseEdges } from '../../lib/model/creaseEdges.ts';
import { Z_UP_TO_Y_UP_X_ROTATION } from '../../lib/model/upAxis.ts';

export const EXACT_TOLERANCE = 1e-7;
export const MERGED_TOLERANCE = 1e-6;
const RAYS = 64;

// The viewer draws STL and PLY with its own material; both sides get this one.
const SHARED = new THREE.MeshStandardMaterial();

function threeOwn(format, path) {
  const bytes = readFileSync(path);
  const buffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
  switch (format) {
    case 'obj': return new OBJLoader().parse(bytes.toString('utf8'));
    case 'stl': return new THREE.Mesh(new STLLoader().parse(buffer), SHARED);
    case 'ply': {
      const geometry = new PLYLoader().parse(buffer);
      geometry.computeVertexNormals(); // what ModelViewerInner does to a PLY
      return new THREE.Mesh(geometry, SHARED);
    }
    case 'dae': return new ColladaLoader().parse(bytes.toString('utf8'), '').scene;
    // Elements matched by local name, as a browser's DOMParser matches them (three_env.mjs).
    case '3mf': return withLocalNames(() => new ThreeMFLoader().parse(buffer));
    case 'fbx': return new FBXLoader().parse(buffer, '');
    case '3ds': return new TDSLoader().parse(buffer, '');
    default: throw new Error(`no loader for ${format}`);
  }
}

/** The original as the viewer shows it. */
export async function referenceScene(format, path, { stream = false } = {}) {
  let root = null;
  if (!stream) {
    try {
      root = threeOwn(format, path);
    } catch {
      root = null;
    }
  }
  const by = root ? 'three' : 'stream';
  if (!root) {
    const read = await readMesh(path, format);
    root = read.defaultMaterial ? new THREE.Mesh(read.root.geometry, SHARED) : read.root;
  }
  if (format === '3mf') root.rotation.x = Z_UP_TO_Y_UP_X_ROTATION; // as ModelViewerInner stands a 3MF up
  await new Promise((resolve) => setTimeout(resolve, 0)); // images arrive a task later (three_env)
  return { root, by };
}

/** The copy as the viewer opens it. */
export function copyScene(format, gltf) {
  if (format === 'stl' || format === 'ply') return new THREE.Mesh(meshCopyGeometry(gltf.scene), SHARED);
  return gltf.scene;
}

const triangleCount = (items) => {
  let n = 0;
  for (let i = 0; i < items.n; i++) if (items.corners[i] === 3) n++;
  return n;
};

async function lightsAndCameras(root) {
  return JSON.stringify((await sceneSummary(root)).filter((o) => o.props && !o.attributes));
}

/** The viewer's crease edges, in world space (collectEdgeSourcesForObject + extractCreaseEdges). */
function creaseItems(root) {
  const segments = [];
  const p = new THREE.Vector3();
  for (const source of collectEdgeSourcesForObject(root)) {
    const local = extractCreaseEdges(source.positions, source.index, CREASE_THRESHOLD_DEG, source.sharedIsSmooth);
    for (let k = 0; k < local.length; k += 3) {
      p.set(local[k], local[k + 1], local[k + 2]).applyMatrix4(source.matrix);
      segments.push(p.x, p.y, p.z);
    }
  }
  return segmentItems(Float64Array.from(segments));
}

function visibleMeshes(root) {
  const meshes = [];
  root.traverseVisible((o) => { if (o.isMesh) meshes.push(o); });
  return meshes;
}

/** 64 fixed rays, from directions on a Fibonacci sphere, each aimed at a point of the original's box. */
function rayMismatches(a, b, box, size, tol) {
  // ModelViewerInner makes every material double-sided (makeDoubleSided), so the viewer's clicks are too.
  for (const root of [a, b]) root.traverse((o) => { for (const m of [o.material ?? []].flat()) m.side = THREE.DoubleSide; });
  const meshesA = visibleMeshes(a);
  const meshesB = visibleMeshes(b);
  const raycaster = new THREE.Raycaster();
  const extent = box.getSize(new THREE.Vector3());
  let seed = 12345;
  const next = () => (seed = (Math.imul(seed, 1103515245) + 12345) >>> 0) / 2 ** 32;
  let hits = 0;
  let mismatches = 0;
  for (let i = 0; i < RAYS; i++) {
    const y = 1 - (2 * i + 1) / RAYS;
    const r = Math.sqrt(1 - y * y);
    const phi = i * 2.399963229728653; // the golden angle
    const direction = new THREE.Vector3(Math.cos(phi) * r, y, Math.sin(phi) * r);
    const target = new THREE.Vector3(next(), next(), next()).multiply(extent).add(box.min);
    raycaster.set(target.clone().addScaledVector(direction, -2 * size), direction);
    const hitA = raycaster.intersectObjects(meshesA, false)[0];
    const hitB = raycaster.intersectObjects(meshesB, false)[0];
    if (!hitA && !hitB) continue;
    hits++;
    if (!hitA || !hitB || ['x', 'y', 'z'].some((k) => Math.abs(hitA.point[k] - hitB.point[k]) > tol)) mismatches++;
  }
  return { hits, mismatches };
}

export async function compareCopy(format, reference, gltf, { maxExactTriangles = EDGE_MAX_TRIANGLES } = {}) {
  const info = meshCopyInfo(gltf.scene);
  const a = reference.root;
  const b = copyScene(format, gltf);
  a.updateMatrixWorld(true);
  b.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(a);
  const size = box.getSize(new THREE.Vector3()).length();
  const visible = visibleTriangles(a);
  const expected = visible <= maxExactTriangles ? 'exact' : 'merged';
  const mode = info?.mode ?? null;
  const tol = (mode === 'merged' ? MERGED_TOLERANCE : EXACT_TOLERANCE) * size;
  const normals = format !== 'stl';
  const ia = await drawnItems(a, { normals });
  const ib = await drawnItems(b, { normals });
  const result = {
    format,
    reference: reference.by,
    of: info?.of ?? null,
    mode,
    expected,
    size,
    triangles: [triangleCount(ia), triangleCount(ib)],
    materials: [ia.materials, ib.materials],
    objects: mode === 'exact' ? [drawableCount(a), drawableCount(b)] : null,
    items: mode === 'exact' ? orderedMismatches(ia, ib, tol) : unmatchedItems(ia, ib, tol),
    lights: (await lightsAndCameras(a)) === (await lightsAndCameras(b)) ? 'same' : 'differ',
  };
  if (mode === 'exact' && visible <= EDGE_MAX_TRIANGLES) {
    const ea = creaseItems(a);
    const eb = creaseItems(b);
    result.edges = { segments: [ea.n, eb.n], ...unmatchedItems(ea, eb, tol) };
  } else {
    result.edges = 'none: over the edge budget';
  }
  result.rays = rayMismatches(a, b, box, size, tol);
  result.ok = result.of === format && mode === expected
    && result.triangles[0] === result.triangles[1]
    && result.materials[0] === result.materials[1]
    && (!result.objects || result.objects[0] === result.objects[1])
    && result.items.original === 0 && result.items.copy === 0
    && result.lights === 'same'
    && (typeof result.edges === 'string' || (result.edges.original === 0 && result.edges.copy === 0))
    && result.rays.mismatches === 0;
  return result;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  for (const key of ['log', 'info', 'warn', 'error', 'debug']) console[key] = () => {};
  // As in build_mesh.mjs: an error nothing here catches would print its message and stack (which can hold
  // a name from the file) and exit 1, which reads as a fail. Only its class goes out, and the exit is 2.
  const errorClass = (error) => (typeof error?.name === 'string' && /^\w{1,64}$/.test(error.name) ? error.name : 'Error');
  for (const event of ['uncaughtException', 'unhandledRejection']) {
    process.on(event, (error) => {
      process.stderr.write(`could not compare: ${errorClass(error)}\n`);
      process.exit(2);
    });
  }
  const [format, original, copy, flag] = process.argv.slice(2);
  if (!format || !original || !copy) {
    process.stderr.write('usage: compare_copy.mjs <format> <original> <copy.glb> [--stream]\n');
    process.exit(2);
  }
  try {
    const started = Date.now();
    const reference = await referenceScene(format, original, { stream: flag === '--stream' });
    const bytes = readFileSync(copy);
    const gltf = await loadCopy(new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength));
    const result = await compareCopy(format, reference, gltf);
    result.seconds = (Date.now() - started) / 1000;
    result.peakRssGiB = +(process.resourceUsage().maxRSS / 2 ** 20).toFixed(2);
    process.stdout.write(`${JSON.stringify(result)}\n`);
    process.exit(result.ok ? 0 : 1);
  } catch (error) {
    process.stderr.write(`could not compare: ${errorClass(error)}\n`);
    process.exit(2);
  }
}
