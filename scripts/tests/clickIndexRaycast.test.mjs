import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { planChunks, registerClickIndex, chunkSource, getClickIndex } from '../../lib/model/clickIndex.ts';
import { buildChunkIndex, attachChunkIndex } from '../../lib/model/clickIndexBuild.ts';
import { installClickIndexRaycast, threeMeshRaycast, clickIndexCounters } from '../../lib/model/clickIndexRaycast.ts';

installClickIndexRaycast();

/** Seeded so a failure reproduces. */
function rng(seed) {
  return () => {
    seed |= 0; seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Rays from a sphere around the mesh towards random points inside its box; some with a short far. */
function rays(mesh, n, seed) {
  const random = rng(seed);
  const box = new THREE.Box3().setFromObject(mesh);
  const centre = box.getCenter(new THREE.Vector3());
  const radius = box.getSize(new THREE.Vector3()).length();
  const out = [];
  for (let i = 0; i < n; i++) {
    const origin = new THREE.Vector3(random() - 0.5, random() - 0.5, random() - 0.5).normalize().multiplyScalar(radius).add(centre);
    const target = new THREE.Vector3(
      box.min.x + random() * (box.max.x - box.min.x),
      box.min.y + random() * (box.max.y - box.min.y),
      box.min.z + random() * (box.max.z - box.min.z),
    );
    const raycaster = new THREE.Raycaster(origin, target.sub(origin).normalize());
    if (i % 10 === 0) raycaster.far = radius * 0.9;
    out.push(raycaster);
  }
  return out;
}

const describe = (h) => ({
  distance: h.distance,
  point: h.point.toArray(),
  faceIndex: h.faceIndex,
  face: { a: h.face.a, b: h.face.b, c: h.face.c, normal: h.face.normal.toArray(), materialIndex: h.face.materialIndex },
  uv: h.uv?.toArray(),
  uv1: h.uv1?.toArray(),
  normal: h.normal?.toArray(),
  barycoord: h.barycoord?.toArray(),
  object: h.object.uuid,
  instanceId: h.instanceId,
});

/** Runs `fn` with three's own Mesh raycast in place of the patched one, whether or not a geometry is indexed. */
function threeOwn(fn) {
  const patched = THREE.Mesh.prototype.raycast;
  THREE.Mesh.prototype.raycast = threeMeshRaycast();
  try {
    return fn();
  } finally {
    THREE.Mesh.prototype.raycast = patched;
  }
}

/** three's own answer, sorted the way Raycaster.intersectObject sorts. */
function expected(mesh, raycaster) {
  const out = [];
  threeMeshRaycast().call(mesh, raycaster, out);
  return out.sort((a, b) => a.distance - b.distance).map(describe);
}

/** Registers the mesh's geometry and builds the chunks `which` picks (all, some or none). */
function index(mesh, which) {
  const g = mesh.geometry;
  const entry = registerClickIndex(g, planChunks(g, 1_000, 3_000));
  entry.chunks.forEach((chunk, i) => {
    if (which === 'none' || (which === 'some' && i % 2 === 1)) return;
    const src = chunkSource(g, chunk);
    chunk.bvh = attachChunkIndex(chunk.view, buildChunkIndex(src.positions, src.index));
    chunk.state = 'built';
  });
  return entry;
}

function assertSameAsThree(makeMesh, seed, makeRays = (mesh) => rays(mesh, 300, seed)) {
  for (const which of ['all', 'some', 'none']) {
    const mesh = makeMesh();
    mesh.updateWorldMatrix(true, true); // parents too: one case hangs the mesh under a transformed group
    const all = makeRays(mesh);
    const before = all.map((r) => expected(mesh, r));
    index(mesh, which);
    all.forEach((raycaster, i) => {
      const actual = raycaster.intersectObject(mesh, false).map(describe);
      assert.deepStrictEqual(actual, before[i], `${which}, ray ${i}`);
    });
  }
}

const knot = () => new THREE.TorusKnotGeometry(1, 0.35, 200, 32); // 12,800 triangles
const material = (side = THREE.FrontSide) => new THREE.MeshBasicMaterial({ side });

test('indexed geometry: same hits as three', () => {
  assertSameAsThree(() => new THREE.Mesh(knot(), material()), 1);
});

test('triangle soup: same hits as three', () => {
  assertSameAsThree(() => new THREE.Mesh(knot().toNonIndexed(), material()), 2);
});

test('interleaved triangle soup: same hits as three', () => {
  assertSameAsThree(() => {
    const soup = knot().toNonIndexed();
    const p = soup.attributes.position;
    const n = soup.attributes.normal;
    const packed = new Float32Array(p.count * 6);
    for (let i = 0; i < p.count; i++) packed.set([p.getX(i), p.getY(i), p.getZ(i), n.getX(i), n.getY(i), n.getZ(i)], i * 6);
    const buffer = new THREE.InterleavedBuffer(packed, 6);
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.InterleavedBufferAttribute(buffer, 3, 0));
    g.setAttribute('normal', new THREE.InterleavedBufferAttribute(buffer, 3, 3));
    return new THREE.Mesh(g, material());
  }, 3);
});

test('groups with an array material and a gap: same hits as three', () => {
  assertSameAsThree(() => {
    const g = knot();
    g.clearGroups();
    g.addGroup(0, 3 * 4_000, 0);
    g.addGroup(3 * 5_000, 3 * 4_000, 1); // triangles 4000..4999 and 9000.. are in no group
    return new THREE.Mesh(g, [material(THREE.FrontSide), material(THREE.DoubleSide)]);
  }, 4);
});

test('a draw range: same hits as three', () => {
  assertSameAsThree(() => {
    const g = knot();
    g.setDrawRange(3 * 1_000, 3 * 9_000);
    return new THREE.Mesh(g, material(THREE.DoubleSide));
  }, 5);
});

test('back faces and a transformed parent: same hits as three', () => {
  assertSameAsThree(() => {
    const mesh = new THREE.Mesh(knot(), material(THREE.BackSide));
    const parent = new THREE.Group();
    parent.position.set(0.3, -0.2, 0.5);
    parent.rotation.set(0.4, 1.1, -0.3);
    parent.scale.set(1.7, 0.6, 1.2);
    parent.add(mesh);
    return mesh;
  }, 6);
});

test('a built index tests far fewer triangles than three does', () => {
  const mesh = new THREE.Mesh(knot(), material());
  mesh.updateMatrixWorld(true);
  index(mesh, 'all');
  clickIndexCounters.trianglesTested = 0;
  const all = rays(mesh, 100, 7);
  all.forEach((r) => r.intersectObject(mesh, false));
  assert.ok(clickIndexCounters.trianglesTested < 100 * 12_800 * 0.02, `${clickIndexCounters.trianglesTested}`);
});

test('an unregistered mesh uses three untouched, and installing twice is harmless', () => {
  const patched = THREE.Mesh.prototype.raycast;
  installClickIndexRaycast();
  assert.equal(THREE.Mesh.prototype.raycast, patched);
  const mesh = new THREE.Mesh(knot(), material());
  mesh.updateMatrixWorld(true);
  assert.equal(getClickIndex(mesh.geometry), null);
  for (const raycaster of rays(mesh, 50, 8)) {
    assert.deepStrictEqual(raycaster.intersectObject(mesh, false).map(describe), expected(mesh, raycaster));
  }
});

test('an index that throws falls back to three, warns once, and never throws into the caller', (t) => {
  const warn = t.mock.method(console, 'warn', () => {});
  const mesh = new THREE.Mesh(knot(), material(THREE.DoubleSide));
  mesh.updateMatrixWorld(true);
  const entry = index(mesh, 'some'); // chunks 0, 2, 4 built; 1, 3 still pending
  assert.ok(entry.chunks[0].state === 'built' && entry.chunks.some((chunk) => chunk.state === 'pending'));
  const pendingBefore = entry.chunks.filter((chunk) => chunk.state === 'pending').length;
  entry.chunks[0].bvh = { raycast() { throw new Error('boom'); } };
  // Rays that really hit, so an empty answer cannot pass for a correct one.
  const hitting = rays(mesh, 40, 9).filter((raycaster) => expected(mesh, raycaster).length > 0).slice(0, 2);
  assert.equal(hitting.length, 2);
  for (const raycaster of hitting) {
    assert.deepStrictEqual(raycaster.intersectObject(mesh, false).map(describe), expected(mesh, raycaster));
  }
  assert.equal(warn.mock.callCount(), 1);
  assert.ok(String(warn.mock.calls[0].arguments[0]).startsWith('[click-index]'));
  // The build queue must stop spending worker time on an index that will never be used.
  assert.equal(entry.chunks.filter((chunk) => chunk.state === 'pending').length, 0);
  assert.equal(entry.chunks.filter((chunk) => chunk.state === 'failed').length, pendingBefore);
});

/**
 * Rays aimed at points on triangle edges, from random directions. On an edge, rounding decides
 * whether a triangle is hit, and a different vertex order (back faces are tested as C, B, A) rounds
 * differently: the case a side-blind triangle proposal gets wrong.
 */
function edgeRays(mesh, every, seed) {
  const random = rng(seed);
  const geometry = mesh.geometry;
  const position = geometry.attributes.position;
  const triangles = (geometry.index ? geometry.index.count : position.count) / 3;
  const vertex = (t, k) => new THREE.Vector3().fromBufferAttribute(position, geometry.index ? geometry.index.getX(3 * t + k) : 3 * t + k);
  const out = [];
  for (let t = 0; t < triangles; t += every) {
    const k = Math.floor(random() * 3);
    const target = vertex(t, k).lerp(vertex(t, (k + 1) % 3), random()).applyMatrix4(mesh.matrixWorld);
    const origin = new THREE.Vector3(random() - 0.5, random() - 0.5, random() - 0.5).normalize().multiplyScalar(5);
    out.push(new THREE.Raycaster(origin, target.sub(origin).normalize()));
  }
  return out;
}

function assertEdgeRaysSameAsThree(makeMesh, seed, minHitRatio) {
  const mesh = makeMesh();
  mesh.updateMatrixWorld(true);
  const all = edgeRays(mesh, 40, seed);
  const before = all.map((r) => expected(mesh, r));
  const hit = before.filter((hits) => hits.length > 0).length;
  assert.ok(hit >= all.length * minHitRatio, `only ${hit} of ${all.length} rays hit`);
  index(mesh, 'all');
  all.forEach((raycaster, i) => {
    assert.deepStrictEqual(raycaster.intersectObject(mesh, false).map(describe), before[i], `edge ray ${i}`);
  });
}

test('rays aimed at triangle edges, back faces: same hits as three', () => {
  assertEdgeRaysSameAsThree(() => new THREE.Mesh(knot(), material(THREE.BackSide)), 10, 0.9);
});

test('rays aimed at triangle edges, an array material mixing back and front faces: same hits as three', () => {
  assertEdgeRaysSameAsThree(() => {
    const g = knot();
    g.clearGroups();
    g.addGroup(0, 3 * 6_400, 0);
    g.addGroup(3 * 6_400, 3 * 6_400, 1);
    return new THREE.Mesh(g, [material(THREE.BackSide), material(THREE.FrontSide)]);
  }, 11, 0.5);
});

/**
 * Origins inside the mesh's bounding sphere (the containsPoint branch of three's first test), and
 * origins outside it that only get in after `near` (recast), all with near > 0 or a finite far.
 */
function insideRays(mesh, n, seed) {
  const random = rng(seed);
  if (mesh.geometry.boundingSphere === null) mesh.geometry.computeBoundingSphere();
  const sphere = new THREE.Sphere().copy(mesh.geometry.boundingSphere).applyMatrix4(mesh.matrixWorld);
  const unit = () => new THREE.Vector3(random() - 0.5, random() - 0.5, random() - 0.5).normalize();
  const out = [];
  for (let i = 0; i < n; i++) {
    const r = sphere.radius;
    let origin;
    let direction;
    let near = 0;
    let far = Infinity;
    if (i % 3 === 0) {
      origin = unit().multiplyScalar(random() * 0.8 * r).add(sphere.center);
      direction = unit();
    } else if (i % 3 === 1) {
      origin = unit().multiplyScalar(random() * 0.8 * r).add(sphere.center);
      direction = unit();
      near = random() * 0.2 * r;
      far = near + (0.5 + random()) * r;
    } else {
      origin = unit().multiplyScalar(2 * r).add(sphere.center);
      direction = sphere.center.clone().sub(origin).add(unit().multiplyScalar(0.3 * r)).normalize();
      near = (0.8 + random() * 0.5) * r;
      far = near + (0.5 + random()) * r;
    }
    out.push(new THREE.Raycaster(origin, direction, near, far));
  }
  // Both branches of three's sphere test must really be exercised, and the rays must really hit.
  const startsInside = out.filter((r) => sphere.containsPoint(r.ray.clone().recast(r.near).origin)).length;
  assert.ok(startsInside > n * 0.4 && startsInside < n * 0.9, `${startsInside} of ${n} start inside`);
  return out;
}

test('rays starting inside the bounding sphere, with near and far: same hits as three', () => {
  assertSameAsThree(() => new THREE.Mesh(knot(), material(THREE.DoubleSide)), 12, (mesh) => {
    const all = insideRays(mesh, 200, 12);
    const hit = all.filter((r) => expected(mesh, r).length > 0).length;
    assert.ok(hit > 100, `only ${hit} of 200 rays hit`);
    return all;
  });
});

test('other meshes sharing an indexed geometry get three\'s hits too: another side, another transform, instances', () => {
  for (const which of ['all', 'some']) {
    const g = knot();
    const plain = new THREE.Mesh(g, material(THREE.FrontSide));
    const back = new THREE.Mesh(g, material(THREE.BackSide));
    back.position.set(-0.6, 0.4, 0.2);
    back.rotation.set(0.7, -0.4, 1.2);
    back.scale.set(0.8, 1.4, 1.1);
    const instanced = new THREE.InstancedMesh(g, material(THREE.DoubleSide), 3);
    const place = (id, x, y, z, turn, sx, sy, sz) =>
      instanced.setMatrixAt(id, new THREE.Matrix4().compose(
        new THREE.Vector3(x, y, z),
        new THREE.Quaternion().setFromEuler(new THREE.Euler(turn, turn * 0.5, -turn)),
        new THREE.Vector3(sx, sy, sz),
      ));
    place(0, 1.6, 0, 0, 0.3, 1, 1, 1);
    place(1, 0, -1.8, 0.4, 1.1, 0.7, 1.3, 0.9);
    place(2, -0.5, 0.5, 1.7, -0.8, 1.2, 0.6, 1);
    const scene = new THREE.Group();
    scene.add(plain, back, instanced);
    scene.updateMatrixWorld(true);

    const objects = [plain, back, instanced];
    const all = rays(scene, 400, 13);
    const before = all.map((raycaster) => objects.map((o) => threeOwn(() => raycaster.intersectObject(o, false).map(describe))));
    index(plain, which); // registered once, for the geometry all three share
    objects.forEach((o, k) => {
      const hit = before.filter((perObject) => perObject[k].length > 0).length;
      assert.ok(hit > 40, `object ${k}: only ${hit} of 400 rays hit`);
      const tested = clickIndexCounters.trianglesTested;
      all.forEach((raycaster, i) => {
        assert.deepStrictEqual(raycaster.intersectObject(o, false).map(describe), before[i][k], `${which}, ray ${i}, object ${k}`);
      });
      assert.ok(clickIndexCounters.trianglesTested > tested, `object ${k} never went through the index`);
    });
  }
});

test('raycasting through the index leaves the model geometry as it was', () => {
  const g = knot();
  g.clearGroups();
  g.addGroup(0, 3 * 6_000, 0);
  g.addGroup(3 * 6_000, 3 * 6_000, 1);
  g.setDrawRange(3 * 500, 3 * 11_000);
  g.computeBoundingSphere();
  g.computeBoundingBox();
  const mesh = new THREE.Mesh(g, [material(THREE.FrontSide), material(THREE.DoubleSide)]);
  mesh.updateMatrixWorld(true);

  const before = {
    index: g.index,
    indexArray: g.index.array,
    attributes: g.attributes,
    attributeObjects: Object.assign({}, g.attributes),
    arrays: Object.keys(g.attributes).map((name) => g.attributes[name].array),
    groups: g.groups,
    groupValues: JSON.stringify(g.groups),
    boundingSphere: g.boundingSphere,
    boundingBox: g.boundingBox,
  };
  index(mesh, 'some');
  const all = rays(mesh, 150, 14);
  const hit = all.filter((raycaster) => raycaster.intersectObject(mesh, false).length > 0).length;
  assert.ok(hit > 50, `only ${hit} of 150 rays hit`);

  assert.equal(g.drawRange.start, 3 * 500);
  assert.equal(g.drawRange.count, 3 * 11_000);
  assert.equal(g.index, before.index);
  assert.equal(g.index.array, before.indexArray);
  assert.equal(g.attributes, before.attributes);
  assert.deepStrictEqual(Object.keys(g.attributes), Object.keys(before.attributeObjects));
  Object.keys(g.attributes).forEach((name, i) => {
    assert.equal(g.attributes[name], before.attributeObjects[name], name);
    assert.equal(g.attributes[name].array, before.arrays[i], name);
  });
  assert.equal(g.groups, before.groups);
  assert.equal(JSON.stringify(g.groups), before.groupValues);
  assert.equal(g.boundingSphere, before.boundingSphere);
  assert.equal(g.boundingBox, before.boundingBox);
});
