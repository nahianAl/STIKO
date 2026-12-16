// The fidelity gate's check of one mesh copy against its original (spec "Fidelity gate"; plan Task 10).
//   node --max-old-space-size=12288 copy-worker/mesh/compare_copy.mjs <format> <original> <copy.glb> [--stream]
// The original is read by three's OWN loader, as a browser reads it, with the viewer's own steps (PLY
// normals, 3MF upright; STL and PLY drawn with one shared material). The copy is opened as the viewer
// opens it: GLTFLoader with the meshopt decoder and the copy plugin.
// When three's loader cannot hold the file (V8's string or array length limit: an OBJ or DAE, or a 3MF's
// model XML, over ~512 MiB), or --stream is given, the worker's own streaming reader stands in for it, and
// the line says "reference":"stream" with the reason in "fallback": "forced", or "size limit (<class>)".
// A stand-in for any other reason (three's loader threw, or built nothing) fails the line: the reader
// would be compared with itself.
// Checks, all of which must pass; the names of those that do not are in "failed":
//   of, mode   the copy is of this format, exact when the original's visible triangles are within
//              EDGE_MAX_TRIANGLES, else merged
//   size       the original's bounding box diagonal is a number over 0 (every tolerance is a fraction of
//              it; with a NaN or Infinity every comparison would pass); "copy size": the copy's is a number,
//              from its stored bounds and from every vertex
//   reference  three's own loader read the original, or the stand-in was forced or a size limit (above)
//   counts     drawn triangles and materials equal; drawable objects too for an exact copy
//   items      every triangle, segment and point: an exact copy in order within 1e-7 × size (a triangle's
//              corners may be rotated); a merged copy one to one within 1e-6 × size; unit normals within
//              NORMAL_TOLERANCE, except STL, whose copies drop normals on purpose (spec, Known differences);
//              every UV and colour component bit for bit
//   normals    STL only: the copy has no normals, so the viewer draws it flat, as it draws the original
//   lights     lights and cameras, in order: type, name, visible and props exactly; the world matrix, and
//              the target's world position, within the items' tolerance (a merged copy's flatten rounds them)
//   edges      exact copies: the viewer's crease edges, as segment sets within the same tolerance
//   rays       64 fixed rays at the visible meshes, both sides double-sided as the viewer makes them: both
//              miss, or both hit within the tolerance
// A NaN never passes a tolerance (describe.mjs `near`). Prints one JSON line of numbers and verdicts, never
// a name. Exit 0 pass, 1 fail, 2 could not compare.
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
import { drawnItems, near, orderedMismatches, sceneSummary, segmentItems, unmatchedItems } from './describe.mjs';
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

/** An error's class, and its Node code (ERR_…) if it has one: fixed identifiers, never its message. */
export function errorLabel(error) {
  const name = typeof error?.name === 'string' && /^\w{1,64}$/.test(error.name) ? error.name : 'Error';
  return typeof error?.code === 'string' && /^ERR_[A-Z0-9_]{1,64}$/.test(error.code) ? `${name} ${error.code}` : name;
}

/**
 * Is this three's loader meeting V8's limits on a file too big to hold, not a file it cannot read? Node's
 * Buffer#toString and TextDecoder throw ERR_STRING_TOO_LONG past ~512 MiB (an OBJ or DAE, a 3MF's model
 * XML); V8 throws RangeError "Invalid string length" or "Invalid array length" when a loader builds a
 * string or array past its limit. Nothing else counts, not even running out of memory.
 */
export function isSizeLimit(error) {
  if (error?.code === 'ERR_STRING_TOO_LONG') return true;
  return error instanceof RangeError && /^Invalid (string|array|typed array) length\b/.test(error.message);
}

/**
 * The original as the viewer shows it: { root, by: 'three' | 'stream', fallback }. fallback is null when
 * three's own loader read it; 'forced' for { stream: true }; 'size limit (<class>)' when three's loader
 * met V8's limits (isSizeLimit); otherwise the class of what it threw, or 'no scene' when it built nothing.
 */
export async function referenceScene(format, path, { stream = false } = {}) {
  let root = null;
  let fallback = stream ? 'forced' : null;
  if (!stream) {
    try {
      root = threeOwn(format, path) ?? null;
      if (!root) fallback = 'no scene';
    } catch (error) {
      root = null;
      fallback = isSizeLimit(error) ? `size limit (${errorLabel(error)})` : errorLabel(error);
    }
  }
  const by = root ? 'three' : 'stream';
  if (!root) {
    const read = await readMesh(path, format);
    root = read.defaultMaterial ? new THREE.Mesh(read.root.geometry, SHARED) : read.root;
  }
  if (format === '3mf') root.rotation.x = Z_UP_TO_Y_UP_X_ROTATION; // as ModelViewerInner stands a 3MF up
  await new Promise((resolve) => setTimeout(resolve, 0)); // images arrive a task later (three_env)
  return { root, by, fallback };
}

/** Did the comparison get a true reference: three's own reading, or a stand-in forced on purpose or by size? */
function trueReference(reference) {
  if (reference.by === 'three') return true;
  return reference.fallback === 'forced' || /^size limit \(/.test(reference.fallback ?? '');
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
  return (await sceneSummary(root)).filter((o) => o.props && !o.attributes);
}

/**
 * The same lights and cameras, in order: type, name, own visibility and props exactly; every element of the
 * world matrix, and the target's world position (a light aims at where its target is), within tol, the
 * items' tolerance. A merged copy's flatten turns each into world space in float64, which rounds by about
 * 1e-16. Known differences still differ: under a sheared parent flatten drops the shear, under a parent
 * scaled to 0 it leaves the light at the origin, and under a hidden parent the light itself is hidden.
 */
export function sameLights(a, b, tol) {
  if (a.length !== b.length) return false;
  return a.every((x, i) => {
    const y = b[i];
    if (x.type !== y.type || x.name !== y.name || x.visible !== y.visible) return false;
    if (JSON.stringify(x.props) !== JSON.stringify(y.props)) return false;
    if (!x.matrixWorld.every((v, k) => near(v, y.matrixWorld[k], tol))) return false;
    if ((x.target === null) !== (y.target === null)) return false;
    return x.target === null || [12, 13, 14].every((k) => near(x.target[k], y.target[k], tol));
  });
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

// three's Mesh.raycast reads the side of each group's material, so an empty slot (null in the copy layout,
// where three draws nothing) would throw. For the rays such a slot gets this stand-in, and a hit on it does
// not count: nothing is drawn there.
const EMPTY_SLOT = new THREE.MeshBasicMaterial({ side: THREE.DoubleSide });

/** Runs fn with every empty material slot of `meshes` filled by EMPTY_SLOT, then puts the slots back. */
function withEmptySlotsFilled(meshes, fn) {
  const saved = [];
  for (const mesh of meshes) {
    const m = mesh.material;
    if (Array.isArray(m)) {
      const length = Math.max(m.length, ...mesh.geometry.groups.map((g) => (g.materialIndex ?? 0) + 1));
      if (m.length === length && m.every(Boolean)) continue;
      saved.push([mesh, m]);
      mesh.material = Array.from({ length }, (_, k) => m[k] || EMPTY_SLOT);
    } else if (m === null) {
      saved.push([mesh, m]);
      mesh.material = EMPTY_SLOT;
    }
  }
  try {
    return fn();
  } finally {
    for (const [mesh, m] of saved) mesh.material = m;
  }
}

const drawnHit = (hits) => hits.find((h) => (Array.isArray(h.object.material) ? h.object.material[h.face?.materialIndex ?? 0] : h.object.material) !== EMPTY_SLOT);

/** 64 fixed rays, from directions on a Fibonacci sphere, each aimed at a point of the original's box. */
function rayMismatches(a, b, box, size, tol) {
  // ModelViewerInner makes every material double-sided (makeDoubleSided), so the viewer's clicks are too.
  for (const root of [a, b]) root.traverse((o) => { for (const m of [o.material ?? []].flat().filter(Boolean)) m.side = THREE.DoubleSide; });
  const meshesA = visibleMeshes(a);
  const meshesB = visibleMeshes(b);
  const raycaster = new THREE.Raycaster();
  const extent = box.getSize(new THREE.Vector3());
  let seed = 12345;
  const next = () => (seed = (Math.imul(seed, 1103515245) + 12345) >>> 0) / 2 ** 32;
  let hits = 0;
  let mismatches = 0;
  withEmptySlotsFilled([...meshesA, ...meshesB], () => {
    for (let i = 0; i < RAYS; i++) {
      const y = 1 - (2 * i + 1) / RAYS;
      const r = Math.sqrt(1 - y * y);
      const phi = i * 2.399963229728653; // the golden angle
      const direction = new THREE.Vector3(Math.cos(phi) * r, y, Math.sin(phi) * r);
      const target = new THREE.Vector3(next(), next(), next()).multiply(extent).add(box.min);
      raycaster.set(target.clone().addScaledVector(direction, -2 * size), direction);
      const hitA = drawnHit(raycaster.intersectObjects(meshesA, false));
      const hitB = drawnHit(raycaster.intersectObjects(meshesB, false));
      if (!hitA && !hitB) continue;
      hits++;
      if (!hitA || !hitB || ['x', 'y', 'z'].some((k) => !near(hitA.point[k], hitB.point[k], tol))) mismatches++;
    }
  });
  return { hits, mismatches };
}

/** A number for the line: JSON has no NaN or Infinity, so those are written as text. */
const shown = (x) => (Number.isFinite(x) ? x : String(x));

export async function compareCopy(format, reference, gltf, { maxExactTriangles = EDGE_MAX_TRIANGLES } = {}) {
  const info = meshCopyInfo(gltf.scene);
  const a = reference.root;
  const b = copyScene(format, gltf);
  a.updateMatrixWorld(true);
  b.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(a);
  const size = box.getSize(new THREE.Vector3()).length();
  // The copy's box from the bounds GLTFLoader stored (what the viewer frames and culls with) and from every
  // vertex: a NaN in either makes it NaN.
  const copySize = new THREE.Box3().setFromObject(b).union(new THREE.Box3().setFromObject(b, true)).getSize(new THREE.Vector3()).length();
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
    fallback: reference.fallback ?? null,
    of: info?.of ?? null,
    mode,
    expected,
    size: shown(size),
    copySize: shown(copySize),
    triangles: [triangleCount(ia), triangleCount(ib)],
    materials: [ia.materials, ib.materials],
    objects: mode === 'exact' ? [drawableCount(a), drawableCount(b)] : null,
    items: mode === 'exact' ? orderedMismatches(ia, ib, tol) : unmatchedItems(ia, ib, tol),
    lights: sameLights(await lightsAndCameras(a), await lightsAndCameras(b), tol) ? 'same' : 'differ',
  };
  // The viewer draws an STL copy flat exactly when its geometry has no normals (ModelViewerInner).
  if (format === 'stl') result.flat = !!b.geometry && !b.geometry.hasAttribute('normal');
  if (mode === 'exact' && visible <= EDGE_MAX_TRIANGLES) {
    const ea = creaseItems(a);
    const eb = creaseItems(b);
    result.edges = { segments: [ea.n, eb.n], ...unmatchedItems(ea, eb, tol) };
  } else {
    result.edges = 'none: over the edge budget';
  }
  result.rays = rayMismatches(a, b, box, size, tol);
  const checks = [
    ['of', result.of === format],
    ['mode', mode === expected],
    ['size', Number.isFinite(size) && size > 0],
    ['copy size', Number.isFinite(copySize)],
    ['reference', trueReference(reference)],
    ['triangles', result.triangles[0] === result.triangles[1]],
    ['materials', result.materials[0] === result.materials[1]],
    ['objects', !result.objects || result.objects[0] === result.objects[1]],
    ['items', result.items.original === 0 && result.items.copy === 0],
    ['normals', format !== 'stl' || result.flat],
    ['lights', result.lights === 'same'],
    ['edges', typeof result.edges === 'string' || (result.edges.original === 0 && result.edges.copy === 0)],
    ['rays', result.rays.mismatches === 0],
  ];
  result.failed = checks.filter(([, pass]) => !pass).map(([name]) => name);
  result.ok = result.failed.length === 0;
  return result;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  for (const key of ['log', 'info', 'warn', 'error', 'debug']) console[key] = () => {};
  // As in build_mesh.mjs: an error nothing here catches would print its message and stack (which can hold
  // a name from the file) and exit 1, which reads as a fail. Only its class (and Node code) goes out, and
  // the exit is 2.
  for (const event of ['uncaughtException', 'unhandledRejection']) {
    process.on(event, (error) => {
      process.stderr.write(`could not compare: ${errorLabel(error)}\n`);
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
    process.stderr.write(`could not compare: ${errorLabel(error)}\n`);
    process.exit(2);
  }
}
