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

function copyIndex(array: unknown, from: number, to: number): IndexArray {
  if (array instanceof Uint32Array || array instanceof Uint16Array || array instanceof Uint8Array) {
    return array.slice(from, to);
  }
  return Uint32Array.from(sub<ArrayLike<number>>(array, from, to));
}

/**
 * What the worker needs for one chunk, as private copies it may take (transferred, never shared):
 * all positions plus the chunk's index entries for indexed geometry; only the chunk's vertices for
 * triangle soup. Triangle numbering matches chunkView's, so the BVH built from this fits the view.
 */
export function chunkSource(geometry: THREE.BufferGeometry, range: TriangleRange): ChunkSource {
  const position = geometry.getAttribute('position') as PositionAttribute;
  const from = range.start * 3;
  const to = (range.start + range.count) * 3;
  if (geometry.index) {
    return { positions: floatPositions(position, 0, position.count), index: copyIndex(geometry.index.array, from, to) };
  }
  return { positions: floatPositions(position, from, to), index: null };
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
