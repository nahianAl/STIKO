import * as THREE from 'three';
import { getClickIndex, type ClickIndex } from './clickIndex.ts';

/**
 * Raycasting through a click index (clickIndex.ts). installClickIndexRaycast() patches
 * THREE.Mesh.prototype.raycast once; a mesh whose geometry has no index, or none of whose chunks is
 * built yet, goes straight to three's own raycast.
 *
 * With built chunks, a chunk's BVH only PROPOSES triangles: every one is then tested by three's own
 * raycast, run on the index's probe mesh, whose geometry shares the model's index, attributes,
 * groups and bounds and whose draw range is narrowed to that triangle. An unbuilt chunk is tested
 * the same way with the draw range over the whole chunk. Hits are therefore three's hits: same
 * points, distances, faces, uvs, normals and barycoords.
 *
 * The BVH is asked without near/far, so it proposes a superset of the range; three applies the
 * raycaster's range. It must also be asked the side question three asks, because the side decides
 * the ARITHMETIC, not only the culling. three tests a back face as intersectTriangle(C, B, A, true)
 * and every other side as (A, B, C, ...); a different base vertex rounds differently, so on a ray
 * that grazes an edge three can accept a triangle that a query in the other vertex order never
 * proposes. So per raycast: the DoubleSide query (A, B, C, no culling: the same arithmetic as
 * FrontSide and DoubleSide, which only differ by culling) when any material is not BackSide, plus
 * the BackSide query (C, B, A) when any material is BackSide. Proposals are the union.
 */

let originalRaycast: THREE.Mesh['raycast'] | null = null;

/** Geometries whose indexed raycast threw once: three's own raycast answers for them from then on. */
const brokenGeometries = new WeakSet<THREE.BufferGeometry>();

/** Triangles handed to three by the indexed path. Read by tests only. */
export const clickIndexCounters = { trianglesTested: 0 };

/** three's own Mesh raycast, whether or not the patch is installed. */
export function threeMeshRaycast(): THREE.Mesh['raycast'] {
  return originalRaycast ?? THREE.Mesh.prototype.raycast;
}

export function installClickIndexRaycast(): void {
  if (originalRaycast) return;
  const original = THREE.Mesh.prototype.raycast;
  originalRaycast = original;
  THREE.Mesh.prototype.raycast = function raycastWithClickIndex(
    this: THREE.Mesh,
    raycaster: THREE.Raycaster,
    intersects: THREE.Intersection[],
  ): void {
    if (brokenGeometries.has(this.geometry)) {
      original.call(this, raycaster, intersects);
      return;
    }
    const entry = getClickIndex(this.geometry);
    if (!entry || !entry.chunks.some((chunk) => chunk.state === 'built')) {
      original.call(this, raycaster, intersects);
      return;
    }
    const before = intersects.length;
    try {
      raycastThroughIndex(this, entry, original, raycaster, intersects);
    } catch (error) {
      // A pick must never throw into the viewer: drop what the failed path pushed, stop using the
      // index for this geometry (so this warns once, not on every pointer move) and answer with
      // three's own raycast.
      intersects.length = before;
      brokenGeometries.add(this.geometry);
      // Nothing will use this index again, so the build queue must not spend worker time on it.
      for (const chunk of entry.chunks) {
        if (chunk.state === 'pending') chunk.state = 'failed';
      }
      console.warn("[click-index] raycast through the index failed; using three's raycast for this model", error);
      original.call(this, raycaster, intersects);
    }
  };
}

const sphere = new THREE.Sphere();
const nearRay = new THREE.Ray();
const sphereHit = new THREE.Vector3();
const inverse = new THREE.Matrix4();
const localRay = new THREE.Ray();

function raycastThroughIndex(
  mesh: THREE.Mesh,
  entry: ClickIndex,
  original: THREE.Mesh['raycast'],
  raycaster: THREE.Raycaster,
  intersects: THREE.Intersection[],
): void {
  const geometry = mesh.geometry;
  if (mesh.material === undefined) return;

  // three's own first test (Mesh.raycast, r169), done once here so a ray that misses the model costs
  // no index work. Every probe call below repeats it, so this changes speed, never answers.
  if (geometry.boundingSphere === null) geometry.computeBoundingSphere();
  sphere.copy(geometry.boundingSphere!).applyMatrix4(mesh.matrixWorld);
  nearRay.copy(raycaster.ray).recast(raycaster.near);
  if (!sphere.containsPoint(nearRay.origin)) {
    if (nearRay.intersectSphere(sphere, sphereHit) === null) return;
    if (nearRay.origin.distanceToSquared(sphereHit) > (raycaster.far - raycaster.near) ** 2) return;
  }
  inverse.copy(mesh.matrixWorld).invert();
  localRay.copy(raycaster.ray).applyMatrix4(inverse);

  const probe = entry.probe;
  const probeGeometry = probe.geometry;
  probeGeometry.index = geometry.index;
  probeGeometry.attributes = geometry.attributes;
  probeGeometry.groups = geometry.groups;
  probeGeometry.boundingSphere = geometry.boundingSphere;
  probeGeometry.boundingBox = geometry.boundingBox;
  probe.material = mesh.material;
  probe.matrixWorld.copy(mesh.matrixWorld);

  const found: THREE.Intersection[] = [];
  const test = (start: number, count: number) => {
    clickIndexCounters.trianglesTested += count;
    probeGeometry.setDrawRange(start * 3, count * 3);
    original.call(probe, raycaster, found);
  };

  // The side question three will ask (see the header): one query per vertex order in play.
  const materials = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
  const askBack = materials.some((m) => m && m.side === THREE.BackSide);
  const askOther = materials.some((m) => m && m.side !== THREE.BackSide);

  // Chunks are in triangle order and each chunk's triangles are tested in ascending order, so
  // without an array material `found` is in the order three's single loop pushes hits.
  for (const chunk of entry.chunks) {
    if (chunk.state !== 'built' || !chunk.bvh) {
      test(chunk.start, chunk.count);
      continue;
    }
    const proposed = (askOther ? chunk.bvh.raycast(localRay, THREE.DoubleSide) : []).concat(
      askBack ? chunk.bvh.raycast(localRay, THREE.BackSide) : [],
    );
    const triangles = proposed.map((hit) => chunk.start + (hit.faceIndex as number)).sort((a, b) => a - b);
    for (let i = 0; i < triangles.length; i++) {
      if (i === 0 || triangles[i] !== triangles[i - 1]) test(triangles[i], 1);
    }
  }

  for (const hit of orderLikeThree(found, geometry, mesh.material)) {
    hit.object = mesh;
    intersects.push(hit);
  }
}

/**
 * With an array material three loops group by group, so hits at exactly equal distances (coplanar
 * faces) reach Raycaster's stable sort in group order. Reorder to match: group, then triangle.
 * With overlapping groups that share a materialIndex, a hit is attributed to the first such group,
 * so exact-distance ties there may order differently from three (contrived; not handled).
 */
function orderLikeThree(
  found: THREE.Intersection[],
  geometry: THREE.BufferGeometry,
  material: THREE.Material | THREE.Material[],
): THREE.Intersection[] {
  if (!Array.isArray(material) || found.length < 2) return found;
  const groups = geometry.groups;
  const groupOf = (hit: THREE.Intersection) => {
    const at = (hit.faceIndex as number) * 3;
    return groups.findIndex(
      (g) => g.materialIndex === hit.face?.materialIndex && at >= g.start && at < g.start + g.count,
    );
  };
  return found
    .map((hit, order) => ({ hit, order, group: groupOf(hit) }))
    .sort((a, b) => a.group - b.group || (a.hit.faceIndex as number) - (b.hit.faceIndex as number) || a.order - b.order)
    .map((x) => x.hit);
}
