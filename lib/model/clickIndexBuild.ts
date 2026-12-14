import * as THREE from 'three';
import { MeshBVH, type MeshBVHOptions, type SerializedBVH } from 'three-mesh-bvh';

/**
 * One chunk of a click index (lib/model/clickIndex.ts), built from plain arrays so it can run in a
 * worker (clickIndexWorker.ts) and in tests, and carried back as transferable buffers.
 *
 * `indirect: true` is the point: three-mesh-bvh then keeps its own triangle order in
 * `indirectBuffer` and never rewrites the index (it does by default, which would change draw order
 * and therefore pixels) nor adds one to non-indexed geometry. 0.7.8's typings omit both `indirect`
 * and `indirectBuffer`; they are real (node_modules/three-mesh-bvh/src/core/MeshBVH.js), hence the
 * two casts below.
 */

export type IndexArray = Uint8Array | Uint16Array | Uint32Array;

export interface ChunkIndexData {
  roots: ArrayBuffer[];
  indirectBuffer: Uint16Array | Uint32Array;
}

/** Builds the BVH for one chunk. `positions` is xyz per vertex; `index` is null for triangle soup. */
export function buildChunkIndex(positions: Float32Array, index: IndexArray | null): ChunkIndexData {
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  if (index) geometry.setIndex(new THREE.BufferAttribute(index, 1));
  const options: MeshBVHOptions & { indirect: boolean } = {
    indirect: true,
    verbose: false,
    setBoundingBox: false,
  };
  const bvh = new MeshBVH(geometry, options);
  const data = MeshBVH.serialize(bvh, { cloneBuffers: false }) as unknown as {
    roots: ArrayBuffer[];
    indirectBuffer: Uint16Array | Uint32Array | null;
  };
  if (!data.indirectBuffer) throw new Error('three-mesh-bvh did not build an indirect index');
  return { roots: data.roots, indirectBuffer: data.indirectBuffer };
}

/**
 * Wraps built data around `view`, the page-side geometry with the same triangles in the same order.
 * `setIndex: false` leaves the view's index exactly as it is (or absent).
 */
export function attachChunkIndex(view: THREE.BufferGeometry, data: ChunkIndexData): MeshBVH {
  const serialized = {
    roots: data.roots,
    index: null,
    indirectBuffer: data.indirectBuffer,
  } as unknown as SerializedBVH;
  return MeshBVH.deserialize(serialized, view, { setIndex: false });
}
