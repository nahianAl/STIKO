// The fidelity gate's check of one mesh copy against its original (spec "Fidelity gate"; plan Task 10).
//   node --max-old-space-size=28672 copy-worker/mesh/compare_copy.mjs <format> <original> <copy.glb> [--stream]
//   node --max-old-space-size=28672 copy-worker/mesh/compare_copy.mjs <glb|gltf> <original> <copy.glb> [--parts-line N]
// A GLB or glTF copy (copy-worker/gltf/) is checked by compareGltfCopy, below; everything from here to it is
// about the mesh formats' copies.
// (copy_core.COMPARE_HEAP_MB: the heap the worker gives it)
// The original is read by three's OWN loader, as a browser reads it, with the viewer's own steps (PLY
// normals, 3MF upright; STL and PLY drawn with one shared material). The copy is opened as the viewer
// opens it: GLTFLoader with the meshopt decoder and the copy plugin.
// When three's loader cannot hold the file (V8's string length limit: an OBJ or DAE, or a 3MF's model XML,
// over ~512 MiB; or a 3MF's model XML over MODEL_XML_LIMIT, 160 MiB, or of a size its zip's directory does
// not give), or --stream is given, the worker's own streaming reader stands in for it, and the line says
// "reference":"stream" with the reason in "fallback": "forced", "size limit (<class>)", "size limit (model
// XML over 160 MiB)" or "size limit (model XML size unknown)".
// A stand-in for any other reason (three's loader threw, or built nothing) fails the line: the reader
// would be compared with itself.
// Checks, all of which must pass; the names of those that do not are in "failed":
//   of, mode   the copy is of this format, exact when the original's visible triangles are within
//              EDGE_MAX_TRIANGLES, else merged
//   size       the original's bounding box diagonal, from the vertices it DRAWS, is a number over 0 (every
//              tolerance is a fraction of it; with a NaN or Infinity every comparison would pass). An orphan,
//              a vertex no triangle, segment or point uses (real PLY, 3DS and 3MF files have them), is not
//              drawn, so it is not part of the size
//   copy size  the copy's is a number, from its stored bounds (what the viewer frames and culls with) and
//              from every vertex; its drawn vertices have the original's extent within the tolerance (an
//              exact copy's through its nodes' stored boxes; a merged copy's as a box of vertices: its stored
//              boxes can differ from the original's where a turned curved part is joined into another node's
//              frame, which is why they are not compared with it); the box of EVERY vertex, orphans included,
//              which the viewer's <Center precise> centres the model on (three's Box3#setFromObject(…, true),
//              on what the viewer renders for each side), has the original's centre and size on each axis
//              within the tolerance (allBoxOff, the largest difference, against allBoxLimit): pins,
//              measurements and markup are stored around that centre (a merged copy's weld and join drop
//              orphans, and the writer puts their box back, as float32 at their distance past the drawn part,
//              which a merged copy's limit allows for: centringAllowance, 0 where nothing lies past it); and
//              every stored box is the box of its own vertices (boundsOff counts those that are not), in world
//              space within the same tolerance
//   reference  three's own loader read the original, or the stand-in was forced or a size limit (above)
//   counts     drawn triangles and materials equal; drawable objects too for an exact copy
//   items      every triangle, segment and point: an exact copy in order within 1e-7 × size (a triangle's
//              corners may be rotated); a merged copy one to one within 1e-6 × size; unit normals within
//              NORMAL_TOLERANCE, except STL, whose copies drop normals on purpose (spec, Known differences);
//              every UV and colour component bit for bit
//   normals    STL only: the copy has no normals, so the viewer draws it flat, as it draws the original
//   lights     lights and cameras, in order: type, name, visible and props exactly; the world position and
//              the target's world position within the items' tolerance (a merged copy's flatten rounds
//              them); the world matrix's three unit axes within min(that tolerance, NORMAL_TOLERANCE), and its
//              three axis lengths within a relative min(that tolerance, NORMAL_TOLERANCE): by tol only where
//              tol is smaller, never by the size of a large model
//   edges      exact copies: the viewer's crease edges, as segment sets within the same tolerance
//   rays       64 fixed rays at the visible meshes, both sides double-sided as the viewer makes them: both
//              miss, or both hit within the tolerance. Without three's sphere culling on either side (see
//              withoutSphereCulling); the local box test, which is exact, stays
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
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';
import { readMesh } from './read_mesh.mjs';
import { MODEL_PART } from './threemf_stream.mjs';
import { ZipFormatError, zipEntrySizes } from './zip_directory.mjs';
import { loadCopy } from './load_copy.mjs';
import { drawableCount, visibleTriangles } from './scene_to_glb.mjs';
import { NORMAL_TOLERANCE, drawableType, drawnItems, drawnVertices, near, orderedMismatches, sceneSummary, segmentItems, unmatchedItems } from './describe.mjs';
import { meshCopyGeometry, meshCopyInfo } from '../../lib/model/meshCopy.ts';
import { EDGE_MAX_TRIANGLES, collectEdgeSourcesForObject } from '../../lib/model/buildEdges.ts';
import { CREASE_THRESHOLD_DEG, extractCreaseEdges } from '../../lib/model/creaseEdges.ts';
import { Z_UP_TO_Y_UP_X_ROTATION } from '../../lib/model/upAxis.ts';
import { PARTS_LINE, droppedPartsOf } from '../../lib/model/glbCopy.ts';
import { PART_MARKER } from '../../lib/model/partTree.ts';

const MIB = 2 ** 20;

/**
 * The most model XML the gate gives three's loader: the largest size at which three through linkedom was
 * measured to work (README). Past it, the loader's DOM and arrays end in a fatal V8 error, which nothing
 * can catch, so the streaming reader stands in, as for a string past V8's limit.
 */
export const MODEL_XML_LIMIT = 160 * MIB;

/**
 * The model XML a 3MF holds once inflated, every model part's, from its zip's central directory; null when
 * the directory does not give it (no zip, a ZIP64 directory, or a model part's size left to a ZIP64 field).
 * Unknown counts as over the limit: three's loader could not hold a model that size anyway. A file that cannot
 * be read at all (no such file, no permission) throws: it is no "unknown size".
 */
export function modelXmlBytes(path) {
  let entries;
  try {
    entries = zipEntrySizes(path).filter((entry) => MODEL_PART.test(entry.name));
  } catch (error) {
    if (error instanceof ZipFormatError) return null; // only a file the directory cannot describe is "size unknown"
    throw error; // a failed read, or a bug, is not: a stand-in for any other reason must fail the line, not pass it
  }
  return entries.some((entry) => entry.size === null) ? null : entries.reduce((sum, entry) => sum + entry.size, 0);
}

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
 * Is this three's loader meeting V8's string limit on a file too big to hold, not a file it cannot read?
 * Node's Buffer#toString and TextDecoder throw ERR_STRING_TOO_LONG past ~512 MiB (an OBJ or DAE, a 3MF's
 * model XML), and V8 throws RangeError "Invalid string length" when a loader builds a string past it. For
 * an input of 520 MiB or less those are the only ones. Nothing else counts, not even running out of
 * memory, and not "Invalid array length" or "Invalid typed array length": those also come from a negative
 * length and from a view past its buffer's end (the classic truncated-file loader bug), and the line would
 * then compare the worker's reader with itself.
 */
export function isSizeLimit(error) {
  if (error?.code === 'ERR_STRING_TOO_LONG') return true;
  return error instanceof RangeError && /^Invalid string length\b/.test(error.message);
}

/**
 * The original as the viewer shows it: { root, by: 'three' | 'stream', fallback }. fallback is null when
 * three's own loader read it; 'forced' for { stream: true }; 'size limit (model XML over 160 MiB)' for a
 * 3MF whose model XML is over modelXmlLimit (MODEL_XML_LIMIT; a test gives a smaller one), and
 * 'size limit (model XML size unknown)' for one whose zip's directory does not give it (modelXmlBytes), which
 * three's loader is then not given; 'size limit (<class>)' when three's loader met V8's limits
 * (isSizeLimit); otherwise the class of what it threw, or 'no scene' when it built nothing.
 */
export async function referenceScene(format, path, { stream = false, modelXmlLimit = MODEL_XML_LIMIT } = {}) {
  let root = null;
  let fallback = stream ? 'forced' : null;
  if (!fallback && format === '3mf') {
    const xml = modelXmlBytes(path);
    if (xml === null) fallback = 'size limit (model XML size unknown)';
    else if (xml > modelXmlLimit) fallback = `size limit (model XML over ${modelXmlLimit / MIB} MiB)`;
  }
  if (!fallback) {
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
 * The same lights and cameras, in order: type, name, own visibility and props exactly; the world position,
 * and the target's world position (a light aims at where its target is), within tol, the items' tolerance;
 * the world matrix's orientation and scale by tol only where tol is small: tol is a fraction of the model's
 * size (0.58 on one of 5.8e5), which has nothing to do with a turn or a scale, so it is capped at
 * NORMAL_TOLERANCE, as normals are. That is, the three unit axes (the columns divided by their lengths)
 * within min(tol, NORMAL_TOLERANCE) on each component, and the three axis lengths within a relative
 * min(tol, NORMAL_TOLERANCE): never looser than tol was, at any size. A RectAreaLight's turn is drawn, and a
 * camera's is what it sees. A merged copy's flatten turns each into world space in float64, which rounds by
 * about 1e-16. Known differences still differ: under a sheared parent flatten drops the shear, under a
 * parent scaled to 0 it leaves the light at the origin, and under a hidden parent the light itself is hidden.
 */
export function sameLights(a, b, tol) {
  if (a.length !== b.length) return false;
  return a.every((x, i) => {
    const y = b[i];
    if (x.type !== y.type || x.name !== y.name || x.visible !== y.visible) return false;
    if (JSON.stringify(x.props) !== JSON.stringify(y.props)) return false;
    if (!sameOrientation(x.matrixWorld, y.matrixWorld, tol)) return false;
    if ((x.target === null) !== (y.target === null)) return false;
    return x.target === null || [12, 13, 14].every((k) => near(x.target[k], y.target[k], tol));
  });
}

/**
 * Two world matrices (column-major, as Matrix4#toArray): the position within tol; the bottom row (0, 0, 0, 1)
 * and, per axis, the length (relative) and the unit direction within min(tol, NORMAL_TOLERANCE): never looser
 * than the model's own tolerance, which for a small model is far below 1e-6. An axis of length 0 has no
 * direction: two such axes agree, and one against a longer one does not (their lengths differ).
 */
function sameOrientation(m, n, tol) {
  if (![12, 13, 14].every((k) => near(m[k], n[k], tol))) return false;
  const fine = Math.min(tol, NORMAL_TOLERANCE);
  if (![3, 7, 11, 15].every((k) => near(m[k], n[k], fine))) return false;
  return [0, 4, 8].every((c) => {
    const p = Math.hypot(m[c], m[c + 1], m[c + 2]);
    const q = Math.hypot(n[c], n[c + 1], n[c + 2]);
    if (!near(p, q, fine * Math.max(p, q))) return false;
    return !(p > 0 && q > 0) || [0, 1, 2].every((k) => near(m[c + k] / p, n[c + k] / q, fine));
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

/**
 * Runs fn with every mesh's bounding sphere replaced by one that holds every ray's origin, then puts the
 * spheres back. three culls a ray against a mesh's sphere (the geometry's, through the node's matrix scaled by
 * the largest column's length) before it looks at the mesh's box, and that is wrong under a sheared matrix
 * (a parent scaled unevenly over a turned child), where the real extent is larger: a sphere built from the
 * original's vertices then culls a true hit that the copy's, built from its stored box, does not. Culling is
 * only a shortcut, and the two sides' spheres are not built alike, so neither side uses one. The exact box
 * test that follows it, in the mesh's own space, stays.
 */
function withoutSphereCulling(meshes, fn) {
  const saved = new Map();
  for (const mesh of meshes) {
    const geometry = mesh.geometry;
    if (saved.has(geometry)) continue;
    saved.set(geometry, geometry.boundingSphere);
    geometry.boundingSphere = EVERYWHERE; // three copies it before it transforms it, so one object is shared
  }
  try {
    return fn();
  } finally {
    for (const [geometry, sphere] of saved) geometry.boundingSphere = sphere;
  }
}
const EVERYWHERE = new THREE.Sphere(new THREE.Vector3(), Number.MAX_VALUE);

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
  const meshes = [...meshesA, ...meshesB];
  withEmptySlotsFilled(meshes, () => withoutSphereCulling(meshes, () => {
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
  }));
  return { hits, mismatches };
}

/**
 * How many of the copy's drawn things store a bounding box that is not the box of their own vertices? The
 * stored box is what GLTFLoader read from the position accessor's min and max, and what the viewer frames
 * and culls with. Both boxes go through the thing's world matrix, and agree within tol on each of the six
 * numbers. Where none is stored, three computes it from the vertices, and there is nothing to disagree.
 */
export function storedBoundsOff(root, tol) {
  const stored = new THREE.Box3();
  const own = new THREE.Box3();
  let off = 0;
  root.traverse((o) => {
    const position = o.geometry?.getAttribute?.('position');
    if (!position || !o.geometry.boundingBox) return;
    stored.copy(o.geometry.boundingBox).applyMatrix4(o.matrixWorld);
    own.setFromBufferAttribute(position).applyMatrix4(o.matrixWorld);
    const same = ['x', 'y', 'z'].every((k) => near(stored.min[k], own.min[k], tol) && near(stored.max[k], own.max[k], tol));
    if (!same) off++;
  });
  return off;
}

/**
 * Two boxes of what `root` holds, in world space: `all`, of every vertex of every geometry (the box three's
 * Box3#setFromObject makes, to the bit: from each geometry's stored box, or, when `precise`, from every vertex,
 * as the viewer's own scene would show it), and `drawn`, of the vertices something draws (describe.mjs
 * drawnVertices) for each kind of drawable. The viewer frames and draws only what is drawn; the stored box of
 * a geometry with orphans still counts them. The two differ only where a geometry has orphans.
 */
export function vertexBoxes(root, precise) {
  root.updateMatrixWorld(true);
  const all = new THREE.Box3();
  const drawn = new THREE.Box3();
  const box = new THREE.Box3();
  const point = new THREE.Vector3();
  root.traverse((o) => {
    const geometry = o.geometry;
    if (geometry === undefined) return;
    const position = geometry.getAttribute('position');
    const mask = position !== undefined && drawableType(o) ? drawnVertices(o) : null;
    if (precise && position !== undefined && o.isInstancedMesh !== true) {
      for (let i = 0; i < position.count; i++) {
        if (o.isMesh === true) o.getVertexPosition(i, point);
        else point.fromBufferAttribute(position, i);
        point.applyMatrix4(o.matrixWorld);
        all.expandByPoint(point);
        if (!mask || mask[i]) drawn.expandByPoint(point);
      }
      return;
    }
    // Conservative, as three does it: an object's own box (an InstancedMesh) or its geometry's, through the node.
    if (o.boundingBox !== undefined) {
      if (o.boundingBox === null) o.computeBoundingBox();
      box.copy(o.boundingBox);
    } else {
      if (geometry.boundingBox === null) geometry.computeBoundingBox();
      box.copy(geometry.boundingBox);
    }
    all.union(box.applyMatrix4(o.matrixWorld));
    if (!mask || o.boundingBox !== undefined) {
      drawn.union(box);
      return;
    }
    // A geometry with orphans: the box of the vertices drawn, through the node.
    box.makeEmpty();
    for (let i = 0; i < position.count; i++) if (mask[i]) box.expandByPoint(point.fromBufferAttribute(position, i));
    drawn.union(box.applyMatrix4(o.matrixWorld));
  });
  return { all, drawn };
}

/**
 * How far apart two boxes are where <Center> reads them: the largest difference, over the three axes, of
 * their centres and of their sizes. NaN when either is empty.
 */
export function boxOff(a, b) {
  return Math.max(...['x', 'y', 'z'].flatMap((k) => [
    Math.abs((a.min[k] + a.max[k]) / 2 - (b.min[k] + b.max[k]) / 2),
    Math.abs((a.max[k] - a.min[k]) - (b.max[k] - b.min[k])),
  ]));
}

/** float32's unit roundoff: a value stored as float32, rounded to nearest, is within 2^-24 of its own size. */
export const FLOAT32_ROUNDOFF = 2 ** -24;

/**
 * What the box the viewer centres on may be off by in a merged copy beyond the mode's tolerance: float32
 * storage of the corners the writer keeps past the drawn part (keepCentringBox), and nothing else.
 *
 *   allowance = 2^-24 × (|reach of the min corner| + |reach of the max corner|)
 *
 * where a corner's reach is the vector, per axis, by which `all` (the original's box of every vertex)
 * passes `drawn` (its box of the drawn vertices) at that corner: drawn.min − all.min, all.max − drawn.max,
 * and |·| is its length. Where the two boxes are one, it is 0: such a copy is checked as strictly as before.
 *
 * Why. The writer stores a corner c as float32 in the frame of a primitive's node, x ↦ T + R S x (a glTF
 * node's translation, rotation and scale; a merged copy's nodes hold no shear), so the stored value is
 * x = S⁻¹ Rᵀ (c − T), each component rounded by at most 2^-24 of its size. Split c − T = v + w, where
 * v = c − d is the reach (d the drawn box's corner next to c) and w = d − T. Through the frame and back,
 * the rounding of x moves world axis j by at most 2^-24 Σᵢ |Rⱼᵢ sᵢ| (|(S⁻¹Rᵀv)ᵢ| + |(S⁻¹Rᵀw)ᵢ|). The scale
 * cancels (|Rⱼᵢ sᵢ| × |(Rᵀv)ᵢ| / |sᵢ|), and each row of R is a unit vector, so by Cauchy–Schwarz the v part is
 * at most 2^-24 |v| on every axis, whatever the frame's turn and scale. The box's min takes the min corner's
 * error, its max the max corner's; its centre moves by at most half their sum and its size by at most their
 * sum, which is the allowance. The w part, at most 2^-24 |w| the same way, is the rounding that frame gives a
 * point of the drawn part itself; it is left to the mode's tolerance, which holds it while the drawn part
 * lies within a few sizes of its frame's origin, as parts do when a node places them (measured: an orphan
 * just past a turned part drawn 100 units, about 40 sizes, from its node's origin passes; at 1000 units it is
 * off by 1.7e-5 against a limit of 2.8e-6). The float64 arithmetic, about 1e-16 of the same sizes, is far
 * under both. An exact copy stores the loader's own floats in the loader's own frames and keeps every
 * vertex, so it gets none.
 *
 * NaN when a box is empty or not finite: never a pass.
 */
export function centringAllowance(all, drawn) {
  const zero = new THREE.Vector3();
  const below = new THREE.Vector3().subVectors(drawn.min, all.min).max(zero);
  const above = new THREE.Vector3().subVectors(all.max, drawn.max).max(zero);
  const allowance = FLOAT32_ROUNDOFF * (below.length() + above.length());
  return Number.isFinite(allowance) ? allowance : NaN;
}

/** A number for the line: JSON has no NaN or Infinity, so those are written as text. */
const shown = (x) => (Number.isFinite(x) ? x : String(x));

export async function compareCopy(format, reference, gltf, { maxExactTriangles = EDGE_MAX_TRIANGLES } = {}) {
  const info = meshCopyInfo(gltf.scene);
  const a = reference.root;
  const b = copyScene(format, gltf);
  a.updateMatrixWorld(true);
  b.updateMatrixWorld(true);
  // The original's box and size are of the vertices it draws (vertexBoxes): an orphan is in no triangle. The
  // tolerances and the rays' aim come from this box.
  const original = vertexBoxes(a, false);
  const box = original.drawn;
  const diagonal = (x) => x.getSize(new THREE.Vector3()).length();
  const size = diagonal(box);
  // The copy's box from the bounds GLTFLoader stored (what the viewer frames and culls with) and from every
  // vertex: a NaN in either makes it NaN.
  const copyBoxes = vertexBoxes(b, true);
  const copyVertices = copyBoxes.all;
  const copySize = diagonal(new THREE.Box3().setFromObject(b).union(copyVertices));
  const visible = visibleTriangles(a);
  const expected = visible <= maxExactTriangles ? 'exact' : 'merged';
  const mode = info?.mode ?? null;
  const tol = (mode === 'merged' ? MERGED_TOLERANCE : EXACT_TOLERANCE) * size;
  // The copy's size against the original's, in two parts. What is drawn: an exact copy keeps the loader's
  // nodes, so its boxes are the original's, each a mesh's box through its node's matrix (larger than the
  // vertices where a turned part is curved): the same size. A merged copy's `join` re-expresses the parts it
  // merges in one node's frame, where a turned curved part's box is another box (measured: 23.6 against
  // 23.2), so what must agree is the box of the drawn vertices. Each stored box being the box of its own
  // vertices is boundsOff, below, so the box the viewer frames is the true box of what is drawn, through the
  // nodes' (checked) matrices.
  const precise = vertexBoxes(a, true);
  const drawnFits = mode === 'merged'
    ? near(diagonal(copyBoxes.drawn), diagonal(precise.drawn), tol)
    : near(diagonal(vertexBoxes(b, false).drawn), size, tol);
  // And what the viewer centres on: <Center precise> (ModelViewerInner) is three's Box3#setFromObject(…, true),
  // the box of EVERY vertex, drawn or not, and pins, measurements and markup are stored around its centre. So
  // that box's centre and size, on what the viewer renders for each side, agree on each axis within tol: a copy
  // that loses an orphan outside what is drawn (a merged copy's weld and join drop them; the writer puts the
  // box back) moves every pin, and one with a stray vertex out there does too. A merged copy's kept corners
  // are float32 at their distance past the drawn part: centringAllowance, 0 where nothing lies past it.
  const allBoxOff = boxOff(precise.all, copyVertices);
  const allBoxLimit = tol + (mode === 'merged' ? centringAllowance(precise.all, precise.drawn) : 0);
  const copySizeFits = drawnFits && near(allBoxOff, 0, allBoxLimit);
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
    allBoxOff: shown(allBoxOff),
    allBoxLimit: shown(allBoxLimit),
    boundsOff: storedBoundsOff(b, tol),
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
    ['copy size', Number.isFinite(copySize) && copySizeFits && result.boundsOff === 0],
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

// ---- GLB and glTF copies (copy-worker/gltf/build_gltf.mjs; spec 2026-12-18-large-glb-copies-design.md) ----

const GLTF_FORMATS = new Set(['glb', 'gltf']);

/**
 * The original as the browser opens it: GLTFLoader with the meshopt decoder, without the copy plugin, given the
 * file's bytes as an ArrayBuffer, as GLTFLoader.load gives them. parse tells a GLB by its magic and decodes a
 * .gltf with TextDecoder, which drops a UTF-8 BOM, so `format` changes nothing here. A .gltf's buffers and
 * images are data: URIs; three_env.mjs reads those. { root, by: 'three' }.
 */
export async function referenceGltf(format, path) {
  const loader = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder);
  const bytes = readFileSync(path);
  const data = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
  const gltf = await new Promise((resolve, reject) => loader.parse(data, '', resolve, reject));
  return { root: gltf.scene, by: 'three', fallback: null };
}

/**
 * The parts optimizeGlb stamps (lib/model/optimizeGlb.ts), counted on three's reading of the original, where
 * GLTFLoader keeps each node's own name in userData.name: every named node that draws something, itself or
 * below it. Same-named siblings that draw are one part (optimizeGlb wraps them in one), and none under a parent
 * of that same name (the parent is the part). It does not see what optimizeGlb also counts (a part marker
 * already on a parent or anywhere in the file, parts in a scene other than the default), and every such
 * difference makes the copy's markers or stikoParts disagree with it, so it can only fail a copy, never pass one:
 * do not "fix" it towards passing.
 */
export function expectedParts(root) {
  const nameOf = (o) => (typeof o.userData?.name === 'string' ? o.userData.name : '');
  const draws = (o) => drawableType(o) !== null || o.children.some(draws);
  let parts = 0;
  const visit = (parent) => {
    const siblings = new Map();
    for (const child of parent.children) {
      const name = nameOf(child);
      if (name && draws(child)) siblings.set(name, (siblings.get(name) ?? 0) + 1);
    }
    siblings.forEach((count, name) => {
      if (count === 1 || nameOf(parent) !== name) parts++;
    });
    parent.children.forEach(visit);
  };
  visit(root);
  return parts;
}

/**
 * sameLights in any order: the same number, and each of a's matched to its own one of b's that sameLights
 * accepts, by the same rules. A joined copy's flatten (glTF Transform) moves a light that sits under a parent to
 * the end of the scene, and the order lights are listed in changes nothing drawn. Matched first come, first
 * served: two lights alike enough to be confused can only fail a copy, never pass one.
 */
function sameLightsAnyOrder(a, b, tol) {
  if (a.length !== b.length) return false;
  const used = new Uint8Array(b.length);
  return a.every((x) => {
    const k = b.findIndex((y, j) => !used[j] && sameLights([x], [y], tol));
    if (k < 0) return false;
    used[k] = 1;
    return true;
  });
}

/** How many objects of the copy carry optimizeGlb's part marker. */
function partMarkers(root) {
  let n = 0;
  root.traverse((o) => { if (o.userData?.[PART_MARKER] === true) n++; });
  return n;
}

/**
 * A GLB or glTF copy against its original. The copy is optimizeGlb's tidy-up, which welds, joins and flattens by
 * design, so objects and crease edges are not compared; what is drawn is:
 *   size       the original's drawn box has a size (every tolerance is a fraction of it)
 *   copy size  the box of the vertices each side draws agrees within the tolerance; the box of every vertex
 *              (what the viewer's <Center precise> centres on) within the tolerance plus centringAllowance
 *              (allBoxOff against allBoxLimit): weld and join drop orphans, and the worker puts their box back
 *              as float32 corners at their distance past the drawn part (keepCentringBox); every stored box is
 *              its vertices' box
 *   triangles  the same count
 *   items      every triangle, segment and point one to one within 1e-6 × size, with its normals, UVs, colours
 *              and material (names aside: dedup merges equal materials and textures whatever their names)
 *   materials  the same distinct materials, names aside
 *   parts      at or under the part line, one part marker per part the original has (2 or more), else none; over
 *              it, no marker and the scene's stikoParts says dropped, with the original's count
 *   lights     lights and cameras as the mesh gate judges them (sameLights), matched in any order: a joined
 *              copy's flatten lists a light that sat under a parent last
 *   rays       the 64 fixed rays hit both alike
 * Known blind spots, none of which any gate file has: morph targets (items are the base positions, while the
 * boxes and the rays see the default weights applied); TANGENT, which no item hashes; and which nodes carry the
 * part markers, or under what names (only how many). GPU instancing is not one: the worker refuses it
 * (copy-worker/gltf/gltf_copy.mjs), and items would see one instance per node.
 */
export async function compareGltfCopy(format, reference, gltf, { partsLine = PARTS_LINE } = {}) {
  const a = reference.root;
  const b = gltf.scene;
  const original = vertexBoxes(a, true);
  const copy = vertexBoxes(b, true);
  const box = original.drawn;
  const size = box.getSize(new THREE.Vector3()).length();
  const tol = MERGED_TOLERANCE * size;
  const ia = await drawnItems(a, { materialNames: false, mappedUvs: true });
  const ib = await drawnItems(b, { materialNames: false, mappedUvs: true });
  const expected = expectedParts(a);
  const markers = partMarkers(b);
  const dropped = droppedPartsOf(b.userData);
  const allBoxOff = boxOff(original.all, copy.all);
  const allBoxLimit = tol + centringAllowance(original.all, original.drawn);
  const result = {
    format,
    reference: reference.by,
    size: shown(size),
    drawnBoxOff: shown(boxOff(original.drawn, copy.drawn)),
    allBoxOff: shown(allBoxOff),
    allBoxLimit: shown(allBoxLimit),
    boundsOff: storedBoundsOff(b, tol),
    triangles: [triangleCount(ia), triangleCount(ib)],
    drawn: [ia.n, ib.n],
    items: unmatchedItems(ia, ib, tol),
    materials: [ia.kinds.length, ib.kinds.length],
    parts: { expected, markers, dropped: dropped?.count ?? null, line: partsLine },
    lights: sameLightsAnyOrder(await lightsAndCameras(a), await lightsAndCameras(b), tol) ? 'same' : 'differ',
  };
  const partsOk = expected > partsLine
    ? markers === 0 && dropped?.count === expected
    : dropped === null && markers === (expected >= 2 ? expected : 0);
  result.rays = rayMismatches(a, b, box, size, tol);
  const checks = [
    ['size', Number.isFinite(size) && size > 0],
    ['copy size', near(boxOff(original.drawn, copy.drawn), 0, tol) && near(allBoxOff, 0, allBoxLimit) && result.boundsOff === 0],
    ['triangles', result.triangles[0] === result.triangles[1]],
    ['items', result.items.original === 0 && result.items.copy === 0],
    ['materials', JSON.stringify(ia.kinds) === JSON.stringify(ib.kinds)],
    ['parts', partsOk],
    ['lights', result.lights === 'same'],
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
  const [format, original, copy, flag, value] = process.argv.slice(2);
  const gltfFormat = GLTF_FORMATS.has(format);
  const flagOk = flag === undefined || (gltfFormat ? flag === '--parts-line' && /^\d+$/.test(value ?? '') : flag === '--stream');
  if (!format || !original || !copy || !flagOk) {
    process.stderr.write('usage: compare_copy.mjs <format> <original> <copy.glb> [--stream]; <glb|gltf> <original> <copy.glb> [--parts-line N]\n');
    process.exit(2);
  }
  try {
    const started = Date.now();
    const reference = gltfFormat ? await referenceGltf(format, original) : await referenceScene(format, original, { stream: flag === '--stream' });
    const bytes = readFileSync(copy);
    const gltf = await loadCopy(new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength));
    const result = gltfFormat
      ? await compareGltfCopy(format, reference, gltf, flag ? { partsLine: Number(value) } : {})
      : await compareCopy(format, reference, gltf);
    result.seconds = (Date.now() - started) / 1000;
    result.peakRssGiB = +(process.resourceUsage().maxRSS / 2 ** 20).toFixed(2);
    process.stdout.write(`${JSON.stringify(result)}\n`);
    process.exit(result.ok ? 0 : 1);
  } catch (error) {
    process.stderr.write(`could not compare: ${errorLabel(error)}\n`);
    process.exit(2);
  }
}
