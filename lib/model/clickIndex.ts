import * as THREE from 'three';
import type { MeshBVH } from 'three-mesh-bvh';
import type { IndexArray } from './clickIndexBuild.ts';

/**
 * The click index for large models: planning and bookkeeping. Spec:
 * docs/superpowers/specs/2026-12-13-click-index-design.md.
 *
 * Every pick in the 3D viewer is a three.js raycast that tests each triangle under the ray, on
 * pointer moves as well as clicks, which froze large models for seconds. A geometry over
 * MIN_INDEX_TRIANGLES gets an index: its drawn triangles split into chunks of at most
 * CHUNK_TRIANGLES (three-mesh-bvh allocates per-triangle scratch in one array during a build, and
 * Chrome refuses one over ~2 GB: a 22-million-triangle piece took the model down. Build memory also
 * grows with the chunk: a 4-million-triangle build peaked at ~690 MB in the worker against ~205 MB
 * at 1 million, and the worker shares the tab's process), each built in a worker (runClickIndex.ts)
 * and used by clickIndexRaycast.ts. The model on screen is never touched.
 */

export const MIN_INDEX_TRIANGLES = 100_000;
export const CHUNK_TRIANGLES = 1_000_000;

/**
 * Read as the literal process.env.NEXT_PUBLIC_CLICK_INDEX expression so Next inlines it into the
 * browser bundle. Anything but "off" means on.
 */
export function clickIndexEnabled(value: string | undefined = process.env.NEXT_PUBLIC_CLICK_INDEX): boolean {
  return (value ?? '').trim().toLowerCase() !== 'off';
}

/** A run of whole triangles: triangle numbers, not index or vertex positions. */
export interface TriangleRange {
  start: number;
  count: number;
}

export type ChunkState = 'pending' | 'building' | 'built' | 'failed';

export interface ClickIndexChunk extends TriangleRange {
  /** Never rendered. Shares the model's arrays; the BVH reads triangles through it. */
  view: THREE.BufferGeometry;
  bvh: MeshBVH | null;
  state: ChunkState;
}

export interface ClickIndex {
  geometry: THREE.BufferGeometry;
  /** Drawn triangles covered by the chunks. The queue builds bigger pieces first. */
  triangles: number;
  chunks: ClickIndexChunk[];
  /**
   * Never rendered. clickIndexRaycast.ts points its geometry at the model's buffers and runs
   * three's own raycast on it, one triangle (or one unbuilt chunk) at a time.
   */
  probe: THREE.Mesh;
}

export interface ChunkSource {
  positions: Float32Array;
  index: IndexArray | null;
}

const registry = new WeakMap<THREE.BufferGeometry, ClickIndex>();

export function getClickIndex(geometry: THREE.BufferGeometry): ClickIndex | null {
  return registry.get(geometry) ?? null;
}

/**
 * A plain triangle mesh. Instanced, batched and skinned meshes raycast through their own methods,
 * and an index over stored positions would be wrong for morph targets. Lines and points are not
 * meshes. Same instanced/batched/skinned exclusions as isPlainMesh in buildEdges.ts, plus morph targets.
 */
export function isIndexCandidate(object: THREE.Object3D): object is THREE.Mesh {
  const mesh = object as THREE.Mesh & {
    isInstancedMesh?: boolean;
    isBatchedMesh?: boolean;
    isSkinnedMesh?: boolean;
  };
  if (!mesh.isMesh || mesh.isInstancedMesh || mesh.isBatchedMesh || mesh.isSkinnedMesh) return false;
  const geometry = mesh.geometry;
  return !!geometry?.isBufferGeometry && Object.keys(geometry.morphAttributes).length === 0;
}

const wholeTriangles = (n: number) => !Number.isFinite(n) || n % 3 === 0;

/**
 * The chunks for a geometry, or null when it is too small to need an index or cannot be indexed.
 * Covers exactly the triangles three's raycast tests without groups (the draw range). With groups
 * and an array material three tests fewer, which is fine: chunks only propose triangles, and three
 * re-tests each one.
 */
export function planChunks(
  geometry: THREE.BufferGeometry,
  minTriangles = MIN_INDEX_TRIANGLES,
  chunkTriangles = CHUNK_TRIANGLES,
): TriangleRange[] | null {
  const position = geometry.getAttribute('position');
  if (!position || position.itemSize !== 3) return null;
  const { start, count } = geometry.drawRange;
  if (start < 0) return null;
  if (!wholeTriangles(start) || !wholeTriangles(count)) return null;
  if (geometry.groups.some((g) => !wholeTriangles(g.start) || !wholeTriangles(g.count))) return null;
  const vertices = geometry.index ? geometry.index.count : position.count;
  const first = start / 3;
  const end = Math.floor(Math.min(vertices, start + count) / 3);
  const total = end - first;
  if (total < Math.max(1, minTriangles)) return null;
  const pieces = Math.ceil(total / chunkTriangles);
  const size = Math.ceil(total / pieces);
  const ranges: TriangleRange[] = [];
  for (let s = first; s < end; s += size) ranges.push({ start: s, count: Math.min(size, end - s) });
  return ranges;
}

function sub<T>(array: unknown, begin: number, end: number): T {
  return (array as { subarray(b: number, e: number): T }).subarray(begin, end);
}

type PositionAttribute = THREE.BufferAttribute | THREE.InterleavedBufferAttribute;

/** Vertices [from, to) of an attribute, as an attribute that shares its array. */
function sliceVertices(attribute: PositionAttribute, from: number, to: number): PositionAttribute {
  if ((attribute as THREE.InterleavedBufferAttribute).isInterleavedBufferAttribute) {
    const a = attribute as THREE.InterleavedBufferAttribute;
    const stride = a.data.stride;
    const data = new THREE.InterleavedBuffer(sub<THREE.TypedArray>(a.data.array, from * stride, to * stride), stride);
    return new THREE.InterleavedBufferAttribute(data, a.itemSize, a.offset, a.normalized);
  }
  const a = attribute as THREE.BufferAttribute;
  return new THREE.BufferAttribute(sub<THREE.TypedArray>(a.array, from * a.itemSize, to * a.itemSize), a.itemSize, a.normalized);
}

/** The page-side geometry for one chunk: same triangles, same order, no copied data. */
export function chunkView(geometry: THREE.BufferGeometry, range: TriangleRange): THREE.BufferGeometry {
  const view = new THREE.BufferGeometry();
  const position = geometry.getAttribute('position') as PositionAttribute;
  const from = range.start * 3;
  const to = (range.start + range.count) * 3;
  if (geometry.index) {
    view.setIndex(new THREE.BufferAttribute(sub<THREE.TypedArray>(geometry.index.array, from, to), 1));
    view.setAttribute('position', position);
  } else {
    view.setAttribute('position', sliceVertices(position, from, to));
  }
  return view;
}

/** xyz of vertices [from, to) as a fresh Float32Array, read the way three's raycast reads them. */
function floatPositions(attribute: PositionAttribute, from: number, to: number): Float32Array {
  const plain = attribute as THREE.BufferAttribute;
  const array = plain.array;
  if (
    !(attribute as THREE.InterleavedBufferAttribute).isInterleavedBufferAttribute &&
    array instanceof Float32Array &&
    plain.itemSize === 3 &&
    !plain.normalized
  ) {
    return array.slice(from * 3, to * 3);
  }
  const out = new Float32Array((to - from) * 3);
  for (let i = from, o = 0; i < to; i++, o += 3) {
    out[o] = attribute.getX(i);
    out[o + 1] = attribute.getY(i);
    out[o + 2] = attribute.getZ(i);
  }
  return out;
}

/**
 * What the worker needs for one chunk, as private copies it may take (transferred, never shared).
 * Indexed geometry: only the vertices this chunk's triangles use, each once, numbered in order of
 * first use, and the chunk's index renumbered to them. Triangle order is unchanged, so the BVH's
 * chunk-local triangle numbers and bounds are exactly those of a build given every vertex (tested),
 * and chunkView's numbering still fits. Before 2b-B every chunk carried ALL the mesh's positions:
 * ten 1M-triangle chunks of a 10M-triangle scan copied the whole array ten times.
 * An index entry that is not a vertex (past the positions) reads as NaN in three, which then never
 * hits that triangle. Such a triangle keeps its number but is left as one point (all three corners on
 * local vertex 0), so it adds no vertex and no area: the BVH never proposes it either.
 * Triangle soup: only the chunk's own vertices, as before.
 */
export function chunkSource(geometry: THREE.BufferGeometry, range: TriangleRange): ChunkSource {
  const position = geometry.getAttribute('position') as PositionAttribute;
  const from = range.start * 3;
  const to = (range.start + range.count) * 3;
  if (!geometry.index) return { positions: floatPositions(position, from, to), index: null };
  return compactChunk(position, geometry.index.array as ArrayLike<number>, from, to);
}

/** The chunk [from, to) of `source` (index entries) over its own vertices. See chunkSource. */
function compactChunk(position: PositionAttribute, source: ArrayLike<number>, from: number, to: number): ChunkSource {
  // local number + 1 per original vertex; 0 = not used by this chunk. Freed when this returns.
  const local = new Uint32Array(position.count);
  const index = new Uint32Array(to - from); // a skipped triangle stays (0, 0, 0)
  let used = 0;
  let skipped = false;
  for (let i = from; i < to; i += 3) {
    // local[v] is undefined for anything but a vertex number below position.count.
    if (local[source[i]] === undefined || local[source[i + 1]] === undefined || local[source[i + 2]] === undefined) {
      skipped = true;
      continue;
    }
    for (let k = i; k < i + 3; k++) {
      const v = source[k];
      let n = local[v];
      if (n === 0) n = local[v] = ++used;
      index[k - from] = n - 1;
    }
  }
  // A chunk whose every triangle is skipped still needs the vertex 0 its points sit on.
  const positions = new Float32Array((used === 0 && skipped ? 1 : used) * 3);
  const plain = position as THREE.BufferAttribute;
  const direct =
    !(position as THREE.InterleavedBufferAttribute).isInterleavedBufferAttribute &&
    plain.array instanceof Float32Array &&
    plain.itemSize === 3 &&
    !plain.normalized;
  for (let i = from; i < to; i++) {
    const v = source[i];
    const n = local[v];
    if (!n) continue; // a corner only a skipped triangle has
    const o = (n - 1) * 3;
    if (direct) {
      const a = plain.array as Float32Array;
      positions[o] = a[v * 3];
      positions[o + 1] = a[v * 3 + 1];
      positions[o + 2] = a[v * 3 + 2];
    } else {
      positions[o] = position.getX(v);
      positions[o + 1] = position.getY(v);
      positions[o + 2] = position.getZ(v);
    }
  }
  return { positions, index };
}

/** Each candidate geometry under `target` once (a geometry can be shared by many meshes). */
export function collectIndexGeometries(target: THREE.Object3D | THREE.BufferGeometry): THREE.BufferGeometry[] {
  if ((target as THREE.BufferGeometry).isBufferGeometry) return [target as THREE.BufferGeometry];
  const found = new Set<THREE.BufferGeometry>();
  (target as THREE.Object3D).traverse((object) => {
    if (isIndexCandidate(object)) found.add(object.geometry);
  });
  return Array.from(found);
}

/** Registers `geometry` with every chunk pending, or returns its existing entry unchanged. */
export function registerClickIndex(geometry: THREE.BufferGeometry, ranges: TriangleRange[]): ClickIndex {
  const existing = registry.get(geometry);
  if (existing) return existing;
  const entry: ClickIndex = {
    geometry,
    triangles: ranges.reduce((sum, r) => sum + r.count, 0),
    chunks: ranges.map((r) => ({ start: r.start, count: r.count, view: chunkView(geometry, r), bvh: null, state: 'pending' })),
    probe: new THREE.Mesh(new THREE.BufferGeometry()),
  };
  registry.set(geometry, entry);
  return entry;
}
