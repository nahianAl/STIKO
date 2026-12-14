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
});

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

function assertSameAsThree(makeMesh, seed) {
  for (const which of ['all', 'some', 'none']) {
    const mesh = makeMesh();
    mesh.updateWorldMatrix(true, true); // parents too: one case hangs the mesh under a transformed group
    const all = rays(mesh, 300, seed);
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
  const entry = index(mesh, 'all');
  assert.ok(entry.chunks.length > 1 && entry.chunks.every((chunk) => chunk.state === 'built'));
  entry.chunks[0].bvh = { raycast() { throw new Error('boom'); } };
  // Rays that really hit, so an empty answer cannot pass for a correct one.
  const hitting = rays(mesh, 40, 9).filter((raycaster) => expected(mesh, raycaster).length > 0).slice(0, 2);
  assert.equal(hitting.length, 2);
  for (const raycaster of hitting) {
    assert.deepStrictEqual(raycaster.intersectObject(mesh, false).map(describe), expected(mesh, raycaster));
  }
  assert.equal(warn.mock.callCount(), 1);
  assert.ok(String(warn.mock.calls[0].arguments[0]).startsWith('[click-index]'));
});
