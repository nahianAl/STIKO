# Click Index Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Clicks and pointer moves on large 3D models answer quickly, through a click index built in a background worker, without changing a single hit or pixel.

**Architecture:** `THREE.Mesh.prototype.raycast` is patched once with a function that falls straight through to three's own raycast unless the mesh's geometry has a registered click index. An index is a list of triangle-range chunks; each built chunk carries a three-mesh-bvh `MeshBVH` (built in a worker, `indirect: true`) over a lightweight "view" geometry that shares the model's arrays. The BVH only chooses which triangles to test: every hit is then computed by three's own raycast running on a "probe" mesh whose geometry shares the model's buffers and is limited to that triangle, so hits are three's hits by construction.

**Tech Stack:** three 0.169, three-mesh-bvh 0.7.8 (pinned), Next.js 14 webpack workers (`new Worker(new URL('./x.ts', import.meta.url))`), `node --test` with Node's TypeScript stripping.

Spec: `docs/superpowers/specs/2026-12-13-click-index-design.md`.

## Global Constraints

- The drawn model is never modified: no attribute, index, group, draw range or scene-graph change. Chunk views and the probe are never rendered.
- For any ray, the patched raycast returns the same hits as three's own raycast: same objects, points, distances, faces, face indices, uvs, normals and barycoords, in the same order.
- `indirect: true` on every BVH, so three-mesh-bvh never rewrites an index buffer and never adds one.
- Excluded from indexing: `InstancedMesh`, `BatchedMesh`, `SkinnedMesh`, meshes with morph attributes, geometries whose draw range or groups are not whole triangles.
- `MIN_INDEX_TRIANGLES` starts at 100,000; `CHUNK_TRIANGLES` is 1,000,000 (the plan was written with 4,000,000; lowered by the final review, see the spec's Memory section).
- Nothing here may throw into React or disturb a model on screen; failures log `console.warn('[click-index] …')` and leave three's raycast in place.
- Kill switch: `NEXT_PUBLIC_CLICK_INDEX=off`, read as the literal `process.env.NEXT_PUBLIC_CLICK_INDEX` expression so Next inlines it.
- Tested modules use relative imports with the `.ts` extension, never the `@/` alias.
- Never `git add -A` or `git add .` in this repo: three untracked handoff folders get swept in. Add files by name.
- Every commit message ends with the line `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.

## File Structure

| File | Responsibility |
|---|---|
| `lib/model/clickIndexBuild.ts` (new) | Build one chunk's BVH from plain arrays and serialise it; attach serialised data to a view. Runs in the worker and in tests. |
| `lib/model/clickIndex.ts` (new) | Pure planning and bookkeeping: candidates, chunk ranges, chunk views, worker input, the registry, the kill switch. |
| `lib/model/clickIndexRaycast.ts` (new) | The prototype patch and the raycast that goes through the index. |
| `lib/model/clickIndexWorker.ts` (new) | Worker entry: one chunk in, one serialised BVH out. |
| `lib/model/runClickIndex.ts` (new) | The queue: one worker, one chunk at a time, attach as each finishes, cancel, never reject. |
| `components/viewers/ModelViewerInner.tsx` (modify) | One effect beside the edges effect that starts and cancels the queue. |
| `.env.local.example` (modify) | Document the kill switch. |
| `package.json`, `package-lock.json` (modify) | Pin `three-mesh-bvh` 0.7.8 as a direct dependency. |
| `scripts/tests/clickIndexBuild.test.mjs`, `clickIndex.test.mjs`, `clickIndexRaycast.test.mjs`, `runClickIndex.test.mjs` (new) | Unit tests. |

---

### Task 1: Chunk BVH build and attach

**Files:**
- Create: `lib/model/clickIndexBuild.ts`
- Create: `scripts/tests/clickIndexBuild.test.mjs`
- Modify: `package.json`, `package-lock.json` (dependency pin)

**Interfaces:**
- Produces:
  - `type IndexArray = Uint8Array | Uint16Array | Uint32Array`
  - `interface ChunkIndexData { roots: ArrayBuffer[]; indirectBuffer: Uint16Array | Uint32Array }`
  - `buildChunkIndex(positions: Float32Array, index: IndexArray | null): ChunkIndexData`
  - `attachChunkIndex(view: THREE.BufferGeometry, data: ChunkIndexData): MeshBVH`

- [ ] **Step 1: Set up the worktree and pin the dependency**

The worktree has no `node_modules`; link STIKO-main's, as the other worktrees do. `--package-lock-only` updates `package.json` and the lock without touching `node_modules` (0.7.8 is already installed there as a drei dependency).

```bash
cd /Users/user/Desktop/STIKO-click-index
ln -s /Users/user/Desktop/STIKO-main/node_modules node_modules
npm install three-mesh-bvh@0.7.8 --save-exact --package-lock-only
grep -n '"three-mesh-bvh"' package.json
npm ls three-mesh-bvh
```

Expected: `package.json` shows `"three-mesh-bvh": "0.7.8"` under `dependencies`; `npm ls` shows `three-mesh-bvh@0.7.8` at the top level and `deduped` under `@react-three/drei`. `git status --short` shows only `package.json` and `package-lock.json` modified (the `node_modules` link is ignored by `.gitignore`; if it is listed, do not add it).

- [ ] **Step 2: Write the failing test**

Create `scripts/tests/clickIndexBuild.test.mjs`:

```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { buildChunkIndex, attachChunkIndex } from '../../lib/model/clickIndexBuild.ts';

/** Triangle numbers three's own raycast hits on `geometry` with a double-sided material. */
function threeTriangles(geometry, ray) {
  const mesh = new THREE.Mesh(geometry, new THREE.MeshBasicMaterial({ side: THREE.DoubleSide }));
  const raycaster = new THREE.Raycaster(ray.origin, ray.direction);
  return raycaster.intersectObject(mesh).map((h) => h.faceIndex).sort((a, b) => a - b);
}

function bvhTriangles(bvh, ray) {
  return bvh.raycast(ray, THREE.DoubleSide).map((h) => h.faceIndex).sort((a, b) => a - b);
}

const rays = [
  new THREE.Ray(new THREE.Vector3(-3, 0.1, 0.05), new THREE.Vector3(1, 0, 0)),
  new THREE.Ray(new THREE.Vector3(0.2, -3, 0.3), new THREE.Vector3(0, 1, 0)),
  new THREE.Ray(new THREE.Vector3(0.05, 0.4, -3), new THREE.Vector3(0, 0, 1)),
  new THREE.Ray(new THREE.Vector3(2, 2, 2), new THREE.Vector3(-1, -1, -1).normalize()),
];

test('an indexed chunk finds the triangles three finds', () => {
  const knot = new THREE.TorusKnotGeometry(1, 0.35, 120, 24);
  const data = buildChunkIndex(knot.attributes.position.array.slice(), knot.index.array.slice());
  const view = new THREE.BufferGeometry();
  view.setAttribute('position', knot.attributes.position);
  view.setIndex(knot.index);
  const bvh = attachChunkIndex(view, data);
  for (const ray of rays) assert.deepEqual(bvhTriangles(bvh, ray), threeTriangles(knot, ray));
});

test('a non-indexed chunk is built without adding an index', () => {
  const soup = new THREE.TorusKnotGeometry(1, 0.35, 120, 24).toNonIndexed();
  const data = buildChunkIndex(soup.attributes.position.array.slice(), null);
  assert.equal(data.indirectBuffer.length, soup.attributes.position.count / 3);
  const view = new THREE.BufferGeometry();
  view.setAttribute('position', soup.attributes.position);
  const bvh = attachChunkIndex(view, data);
  assert.equal(view.index, null);
  for (const ray of rays) assert.deepEqual(bvhTriangles(bvh, ray), threeTriangles(soup, ray));
});

test('the serialised data survives a transfer, as it does between worker and page', () => {
  const knot = new THREE.TorusKnotGeometry(1, 0.35, 120, 24);
  const data = buildChunkIndex(knot.attributes.position.array.slice(), knot.index.array.slice());
  const moved = structuredClone(data, { transfer: [...data.roots, data.indirectBuffer.buffer] });
  const view = new THREE.BufferGeometry();
  view.setAttribute('position', knot.attributes.position);
  view.setIndex(knot.index);
  const bvh = attachChunkIndex(view, moved);
  for (const ray of rays) assert.deepEqual(bvhTriangles(bvh, ray), threeTriangles(knot, ray));
});

test('attaching never touches the view geometry index', () => {
  const knot = new THREE.TorusKnotGeometry(1, 0.35, 60, 12);
  const before = knot.index.array.slice();
  const data = buildChunkIndex(knot.attributes.position.array.slice(), knot.index.array.slice());
  attachChunkIndex(knot, data);
  assert.deepEqual(knot.index.array, before);
});
```

- [ ] **Step 3: Run the test to verify it fails**

Run: `cd /Users/user/Desktop/STIKO-click-index && node --test scripts/tests/clickIndexBuild.test.mjs`
Expected: FAIL with `ERR_MODULE_NOT_FOUND` for `lib/model/clickIndexBuild.ts`.

- [ ] **Step 4: Write the implementation**

Create `lib/model/clickIndexBuild.ts`:

```ts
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
```

- [ ] **Step 5: Run the test to verify it passes**

Run: `cd /Users/user/Desktop/STIKO-click-index && node --test scripts/tests/clickIndexBuild.test.mjs`
Expected: PASS, 4 tests.

- [ ] **Step 6: Commit**

```bash
cd /Users/user/Desktop/STIKO-click-index
git add package.json package-lock.json lib/model/clickIndexBuild.ts scripts/tests/clickIndexBuild.test.mjs
git commit -m "feat(viewer): build and attach one click-index chunk

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 2: Planning, chunk views and the registry

**Files:**
- Create: `lib/model/clickIndex.ts`
- Create: `scripts/tests/clickIndex.test.mjs`

**Interfaces:**
- Consumes: `IndexArray` from `lib/model/clickIndexBuild.ts` (Task 1).
- Produces:
  - `MIN_INDEX_TRIANGLES = 100_000`, `CHUNK_TRIANGLES = 4_000_000`
  - `clickIndexEnabled(value?: string): boolean`
  - `interface TriangleRange { start: number; count: number }` (triangles, not vertices)
  - `type ChunkState = 'pending' | 'building' | 'built' | 'failed'`
  - `interface ClickIndexChunk extends TriangleRange { view: THREE.BufferGeometry; bvh: MeshBVH | null; state: ChunkState }`
  - `interface ClickIndex { geometry: THREE.BufferGeometry; triangles: number; chunks: ClickIndexChunk[]; probe: THREE.Mesh }`
  - `isIndexCandidate(object: THREE.Object3D): object is THREE.Mesh`
  - `planChunks(geometry, minTriangles?, chunkTriangles?): TriangleRange[] | null`
  - `chunkView(geometry, range): THREE.BufferGeometry`
  - `interface ChunkSource { positions: Float32Array; index: IndexArray | null }`
  - `chunkSource(geometry, range): ChunkSource`
  - `collectIndexGeometries(target: THREE.Object3D | THREE.BufferGeometry): THREE.BufferGeometry[]`
  - `registerClickIndex(geometry, ranges): ClickIndex` (idempotent)
  - `getClickIndex(geometry): ClickIndex | null`

- [ ] **Step 1: Write the failing test**

Create `scripts/tests/clickIndex.test.mjs`:

```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import {
  clickIndexEnabled,
  isIndexCandidate,
  planChunks,
  chunkView,
  chunkSource,
  collectIndexGeometries,
  registerClickIndex,
  getClickIndex,
  MIN_INDEX_TRIANGLES,
  CHUNK_TRIANGLES,
} from '../../lib/model/clickIndex.ts';

const knot = () => new THREE.TorusKnotGeometry(1, 0.35, 200, 32); // 12,800 triangles, indexed

test('the kill switch is on unless set to off', () => {
  assert.equal(clickIndexEnabled(undefined), true);
  assert.equal(clickIndexEnabled(''), true);
  assert.equal(clickIndexEnabled('on'), true);
  assert.equal(clickIndexEnabled('off'), false);
  assert.equal(clickIndexEnabled(' OFF '), false);
});

test('the default thresholds are the spec values', () => {
  assert.equal(MIN_INDEX_TRIANGLES, 100_000);
  assert.equal(CHUNK_TRIANGLES, 4_000_000);
});

test('candidates are plain meshes without morph targets', () => {
  const g = knot();
  assert.equal(isIndexCandidate(new THREE.Mesh(g)), true);
  assert.equal(isIndexCandidate(new THREE.InstancedMesh(g, undefined, 2)), false);
  assert.equal(isIndexCandidate(new THREE.SkinnedMesh(g)), false);
  assert.equal(isIndexCandidate(new THREE.Group()), false);
  assert.equal(isIndexCandidate(new THREE.LineSegments(g)), false);
  const morphed = knot();
  morphed.morphAttributes.position = [morphed.attributes.position.clone()];
  assert.equal(isIndexCandidate(new THREE.Mesh(morphed)), false);
});

test('small geometries get no plan', () => {
  assert.equal(planChunks(knot()), null); // 12,800 < 100,000
  assert.equal(planChunks(knot(), 20_000), null);
});

test('chunks cover every drawn triangle once, in order, none bigger than the chunk size', () => {
  const ranges = planChunks(knot(), 1_000, 3_000);
  assert.equal(ranges.length, 5);
  let next = 0;
  for (const r of ranges) {
    assert.equal(r.start, next);
    assert.ok(r.count > 0 && r.count <= 3_000);
    next = r.start + r.count;
  }
  assert.equal(next, 12_800);
});

test('a draw range limits the plan', () => {
  const g = knot();
  g.setDrawRange(300, 9_000); // triangles 100..3099
  const ranges = planChunks(g, 1_000, 2_000);
  assert.equal(ranges[0].start, 100);
  const last = ranges[ranges.length - 1];
  assert.equal(last.start + last.count, 3_100);
});

test('a draw range or group that is not whole triangles gets no plan', () => {
  const a = knot();
  a.setDrawRange(1, 3_000);
  assert.equal(planChunks(a, 1_000, 2_000), null);
  const b = knot();
  b.addGroup(0, 3_001, 0);
  assert.equal(planChunks(b, 1_000, 2_000), null);
});

test('an indexed chunk view shares the index array and the position attribute', () => {
  const g = knot();
  const view = chunkView(g, { start: 100, count: 50 });
  assert.equal(view.attributes.position, g.attributes.position);
  assert.equal(view.index.count, 150);
  assert.equal(view.index.array.buffer, g.index.array.buffer);
  assert.equal(view.index.getX(0), g.index.getX(300));
});

test('a non-indexed chunk view shares the position array, plain or interleaved', () => {
  const soup = knot().toNonIndexed();
  const view = chunkView(soup, { start: 10, count: 5 });
  assert.equal(view.index, null);
  assert.equal(view.attributes.position.count, 15);
  assert.equal(view.attributes.position.array.buffer, soup.attributes.position.array.buffer);
  assert.equal(view.attributes.position.getX(0), soup.attributes.position.getX(30));

  const p = soup.attributes.position;
  const packed = new Float32Array(p.count * 4);
  for (let i = 0; i < p.count; i++) packed.set([p.getX(i), p.getY(i), p.getZ(i), 7], i * 4);
  const interleaved = new THREE.BufferGeometry();
  interleaved.setAttribute('position', new THREE.InterleavedBufferAttribute(new THREE.InterleavedBuffer(packed, 4), 3, 0));
  const iv = chunkView(interleaved, { start: 10, count: 5 });
  assert.equal(iv.attributes.position.count, 15);
  assert.equal(iv.attributes.position.getZ(4), p.getZ(34));
  assert.equal(iv.attributes.position.data.array.buffer, packed.buffer);
});

test('the worker input is private copies in float32', () => {
  const g = knot();
  const src = chunkSource(g, { start: 100, count: 50 });
  assert.ok(src.positions instanceof Float32Array);
  assert.equal(src.positions.length, g.attributes.position.count * 3);
  assert.notEqual(src.positions.buffer, g.attributes.position.array.buffer);
  assert.equal(src.index.length, 150);
  assert.equal(src.index[0], g.index.getX(300));
  assert.notEqual(src.index.buffer, g.index.array.buffer);

  const soup = knot().toNonIndexed();
  const s2 = chunkSource(soup, { start: 10, count: 5 });
  assert.equal(s2.index, null);
  assert.equal(s2.positions.length, 45);
  assert.equal(s2.positions[0], soup.attributes.position.getX(30));

  const quantized = new THREE.BufferGeometry();
  quantized.setAttribute('position', new THREE.BufferAttribute(new Int16Array([32767, 0, 0, 0, 32767, 0, 0, 0, 32767]), 3, true));
  const s3 = chunkSource(quantized, { start: 0, count: 1 });
  assert.equal(s3.positions[0], 1);
});

test('collecting finds each candidate geometry once and skips the rest', () => {
  const shared = knot();
  const root = new THREE.Group();
  root.add(new THREE.Mesh(shared), new THREE.Mesh(shared), new THREE.InstancedMesh(knot(), undefined, 2));
  const found = collectIndexGeometries(root);
  assert.equal(found.length, 1);
  assert.equal(found[0], shared);
  const lone = knot();
  assert.deepEqual(collectIndexGeometries(lone), [lone]);
});

test('registering is idempotent and starts every chunk pending', () => {
  const g = knot();
  assert.equal(getClickIndex(g), null);
  const entry = registerClickIndex(g, planChunks(g, 1_000, 3_000));
  assert.equal(registerClickIndex(g, [{ start: 0, count: 1 }]), entry);
  assert.equal(getClickIndex(g), entry);
  assert.equal(entry.triangles, 12_800);
  assert.equal(entry.chunks.length, 5);
  assert.ok(entry.chunks.every((c) => c.state === 'pending' && c.bvh === null && c.view.isBufferGeometry));
  assert.ok(entry.probe.isMesh);
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `cd /Users/user/Desktop/STIKO-click-index && node --test scripts/tests/clickIndex.test.mjs`
Expected: FAIL with `ERR_MODULE_NOT_FOUND` for `lib/model/clickIndex.ts`.

- [ ] **Step 3: Write the implementation**

Create `lib/model/clickIndex.ts`:

```ts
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
 * Chrome refuses one over ~2 GB: a 22-million-triangle piece took the model down), each built in a
 * worker (runClickIndex.ts) and used by clickIndexRaycast.ts. The model on screen is never touched.
 */

export const MIN_INDEX_TRIANGLES = 100_000;
export const CHUNK_TRIANGLES = 4_000_000;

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
 * meshes. Same exclusions as isEdgeCandidate in buildEdges.ts.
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
  return [...found];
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
```

- [ ] **Step 4: Run the test to verify it passes**

Run: `cd /Users/user/Desktop/STIKO-click-index && node --test scripts/tests/clickIndex.test.mjs`
Expected: PASS, 12 tests.

- [ ] **Step 5: Commit**

```bash
cd /Users/user/Desktop/STIKO-click-index
git add lib/model/clickIndex.ts scripts/tests/clickIndex.test.mjs
git commit -m "feat(viewer): plan click-index chunks over shared views

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 3: The raycast that goes through the index

**Files:**
- Create: `lib/model/clickIndexRaycast.ts`
- Create: `scripts/tests/clickIndexRaycast.test.mjs`

**Interfaces:**
- Consumes: `getClickIndex`, `ClickIndex`, `planChunks`, `registerClickIndex`, `chunkSource` from `lib/model/clickIndex.ts` (Task 2); `buildChunkIndex`, `attachChunkIndex` from `lib/model/clickIndexBuild.ts` (Task 1).
- Produces:
  - `installClickIndexRaycast(): void` (idempotent)
  - `threeMeshRaycast(): THREE.Mesh['raycast']` (three's own raycast, captured before patching)
  - `clickIndexCounters: { trianglesTested: number }` (test aid: triangles handed to three by the indexed path)

- [ ] **Step 1: Write the failing test**

Create `scripts/tests/clickIndexRaycast.test.mjs`:

```js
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
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `cd /Users/user/Desktop/STIKO-click-index && node --test scripts/tests/clickIndexRaycast.test.mjs`
Expected: FAIL with `ERR_MODULE_NOT_FOUND` for `lib/model/clickIndexRaycast.ts`.

- [ ] **Step 3: Write the implementation**

Create `lib/model/clickIndexRaycast.ts`:

```ts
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
 * points, distances, faces, uvs, normals and barycoords. The BVH is asked double-sided and without
 * near/far, so it proposes a superset; three applies the material's side and the raycaster's range.
 */

let originalRaycast: THREE.Mesh['raycast'] | null = null;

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
    const entry = getClickIndex(this.geometry);
    if (!entry || !entry.chunks.some((chunk) => chunk.state === 'built')) {
      original.call(this, raycaster, intersects);
      return;
    }
    raycastThroughIndex(this, entry, original, raycaster, intersects);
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

  // Chunks are in triangle order and each chunk's triangles are tested in ascending order, so
  // without an array material `found` is in the order three's single loop pushes hits.
  for (const chunk of entry.chunks) {
    if (chunk.state !== 'built' || !chunk.bvh) {
      test(chunk.start, chunk.count);
      continue;
    }
    const triangles = chunk.bvh
      .raycast(localRay, THREE.DoubleSide)
      .map((hit) => chunk.start + (hit.faceIndex as number))
      .sort((a, b) => a - b);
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
```

- [ ] **Step 4: Run the test to verify it passes**

Run: `cd /Users/user/Desktop/STIKO-click-index && node --test scripts/tests/clickIndexRaycast.test.mjs`
Expected: PASS, 8 tests. If an equivalence test fails, the message names the state and ray: debug with that ray before changing anything (superpowers:systematic-debugging); do not loosen `deepStrictEqual`.

- [ ] **Step 5: Commit**

```bash
cd /Users/user/Desktop/STIKO-click-index
git add lib/model/clickIndexRaycast.ts scripts/tests/clickIndexRaycast.test.mjs
git commit -m "feat(viewer): raycast through the click index with three's own hits

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 4: The worker and the queue

**Files:**
- Create: `lib/model/clickIndexWorker.ts`
- Create: `lib/model/runClickIndex.ts`
- Create: `scripts/tests/runClickIndex.test.mjs`

**Interfaces:**
- Consumes: `buildChunkIndex`, `attachChunkIndex`, `ChunkIndexData`, `IndexArray` (Task 1); `getClickIndex`, `planChunks`, `registerClickIndex`, `chunkSource`, `ClickIndexChunk`, `MIN_INDEX_TRIANGLES`, `CHUNK_TRIANGLES` (Task 2).
- Produces:
  - `type ChunkReply = ({ ok: true } & ChunkIndexData) | { ok: false; error: string }`
  - `interface ClickIndexWorker { postMessage(message: unknown, transfer: Transferable[]): void; onmessage: ((event: { data: ChunkReply }) => void) | null; onerror: ((event: { message?: string }) => void) | null; onmessageerror: (() => void) | null; terminate(): void }`
  - `buildClickIndex(geometries: THREE.BufferGeometry[], options?: { createWorker?: () => ClickIndexWorker | null; minTriangles?: number; chunkTriangles?: number }): { promise: Promise<void>; cancel(): void }`

- [ ] **Step 1: Write the failing test**

Create `scripts/tests/runClickIndex.test.mjs`:

```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { buildClickIndex } from '../../lib/model/runClickIndex.ts';
import { getClickIndex } from '../../lib/model/clickIndex.ts';
import { buildChunkIndex } from '../../lib/model/clickIndexBuild.ts';

const SMALL = { minTriangles: 1_000, chunkTriangles: 3_000 };

/**
 * A worker that builds inline on a microtask. `failAt` replies ok:false for those message numbers;
 * `crashAt` fires onerror instead. `seen` records, at each post, the index length and the states of
 * `watch`'s chunks.
 */
function fakeWorkers({ failAt = [], crashAt = -1, watch = null } = {}) {
  const made = [];
  const createWorker = () => {
    let n = 0;
    const w = {
      onmessage: null, onerror: null, onmessageerror: null, terminated: false, seen: [],
      postMessage(msg) {
        const at = n++;
        w.seen.push({ indexLength: msg.index?.length ?? msg.positions.length / 3, states: watch ? getClickIndex(watch).chunks.map((c) => c.state) : null });
        queueMicrotask(() => {
          if (w.terminated) return;
          if (at === crashAt) return w.onerror?.({ message: 'boom' });
          if (failAt.includes(at)) return w.onmessage?.({ data: { ok: false, error: 'nope' } });
          w.onmessage?.({ data: { ok: true, ...buildChunkIndex(msg.positions, msg.index) } });
        });
      },
      terminate() { w.terminated = true; },
    };
    made.push(w);
    return w;
  };
  return { createWorker, made };
}

const big = () => new THREE.TorusKnotGeometry(1, 0.35, 200, 32); // 12,800 triangles: 5 chunks
const small = () => new THREE.TorusKnotGeometry(1, 0.35, 100, 16); // 3,200 triangles: 2 chunks

test('builds every chunk, bigger geometries first, then stops the worker', async () => {
  const a = small();
  const b = big();
  const { createWorker, made } = fakeWorkers();
  await buildClickIndex([a, b], { ...SMALL, createWorker }).promise;
  for (const g of [a, b]) assert.ok(getClickIndex(g).chunks.every((c) => c.state === 'built' && c.bvh));
  assert.equal(made.length, 1);
  assert.equal(made[0].terminated, true);
  assert.equal(made[0].seen.length, 7);
  assert.ok(made[0].seen[0].indexLength > made[0].seen[6].indexLength); // big's chunks went first
});

test('chunks attach one at a time', async () => {
  const g = big();
  const { createWorker, made } = fakeWorkers({ watch: g });
  await buildClickIndex([g], { ...SMALL, createWorker }).promise;
  assert.deepEqual(made[0].seen[1].states, ['built', 'building', 'pending', 'pending', 'pending']);
});

test('a failed chunk falls back and the rest still build', async () => {
  const g = big();
  const warn = console.warn;
  console.warn = () => {};
  try {
    const { createWorker } = fakeWorkers({ failAt: [1] });
    await buildClickIndex([g], { ...SMALL, createWorker }).promise;
  } finally {
    console.warn = warn;
  }
  assert.deepEqual(getClickIndex(g).chunks.map((c) => c.state), ['built', 'failed', 'built', 'built', 'built']);
  assert.equal(getClickIndex(g).chunks[1].bvh, null);
});

test('a dead worker ends the queue and leaves unbuilt chunks pending', async () => {
  const g = big();
  const warn = console.warn;
  console.warn = () => {};
  let made;
  try {
    const fake = fakeWorkers({ crashAt: 1 });
    made = fake.made;
    await buildClickIndex([g], { ...SMALL, createWorker: fake.createWorker }).promise;
  } finally {
    console.warn = warn;
  }
  assert.deepEqual(getClickIndex(g).chunks.map((c) => c.state), ['built', 'pending', 'pending', 'pending', 'pending']);
  assert.equal(made[0].terminated, true);
});

test('cancel stops the worker and returns the chunk in flight to pending', async () => {
  const g = big();
  const { createWorker, made } = fakeWorkers();
  const job = buildClickIndex([g], { ...SMALL, createWorker });
  job.cancel();
  await job.promise;
  assert.equal(made[0].terminated, true);
  assert.ok(getClickIndex(g).chunks.every((c) => c.state === 'pending'));
});

test('a later job builds only what is left, and nothing at all when everything is built', async () => {
  const g = big();
  const first = fakeWorkers({ crashAt: 2 });
  const warn = console.warn;
  console.warn = () => {};
  try {
    await buildClickIndex([g], { ...SMALL, createWorker: first.createWorker }).promise;
  } finally {
    console.warn = warn;
  }
  const second = fakeWorkers();
  await buildClickIndex([g], { ...SMALL, createWorker: second.createWorker }).promise;
  assert.equal(second.made[0].seen.length, 3);
  assert.ok(getClickIndex(g).chunks.every((c) => c.state === 'built'));
  const third = fakeWorkers();
  await buildClickIndex([g], { ...SMALL, createWorker: third.createWorker }).promise;
  assert.equal(third.made.length, 0);
});

test('no worker support leaves the geometry registered with nothing built', async () => {
  const g = big();
  const warn = console.warn;
  console.warn = () => {};
  try {
    await buildClickIndex([g], { ...SMALL, createWorker: () => null }).promise;
  } finally {
    console.warn = warn;
  }
  assert.ok(getClickIndex(g).chunks.every((c) => c.state === 'pending'));
});

test('geometries under the threshold are ignored', async () => {
  const g = big();
  const { createWorker, made } = fakeWorkers();
  await buildClickIndex([g], { createWorker }).promise; // default 100,000 threshold
  assert.equal(getClickIndex(g), null);
  assert.equal(made.length, 0);
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `cd /Users/user/Desktop/STIKO-click-index && node --test scripts/tests/runClickIndex.test.mjs`
Expected: FAIL with `ERR_MODULE_NOT_FOUND` for `lib/model/runClickIndex.ts`.

- [ ] **Step 3: Write the worker**

Create `lib/model/clickIndexWorker.ts`:

```ts
/// <reference lib="webworker" />
import { buildChunkIndex, type IndexArray } from './clickIndexBuild.ts';

/**
 * Worker entry for the click index (runClickIndex.ts): one chunk in, its serialised BVH out, with
 * every buffer transferred. Off the main thread because building took 1–7 s at 300 MB and up to
 * 53 s at 1 GB when done on the page.
 */
self.onmessage = (event: MessageEvent<{ positions: Float32Array; index: IndexArray | null }>) => {
  try {
    const { roots, indirectBuffer } = buildChunkIndex(event.data.positions, event.data.index);
    (self as unknown as Worker).postMessage({ ok: true, roots, indirectBuffer }, [...roots, indirectBuffer.buffer]);
  } catch (error) {
    self.postMessage({ ok: false, error: String(error) });
  }
};
```

- [ ] **Step 4: Write the queue**

Create `lib/model/runClickIndex.ts`:

```ts
import type * as THREE from 'three';
import { attachChunkIndex, type ChunkIndexData } from './clickIndexBuild.ts';
import {
  CHUNK_TRIANGLES,
  MIN_INDEX_TRIANGLES,
  chunkSource,
  getClickIndex,
  planChunks,
  registerClickIndex,
  type ClickIndexChunk,
} from './clickIndex.ts';

/**
 * Builds click indexes (clickIndex.ts) in one worker, one chunk at a time, bigger geometries first,
 * attaching each chunk the moment it arrives so clicks speed up piece by piece. Follows runEdges.ts:
 * never rejects, and every failure degrades to three's own raycast for the chunks it touched.
 * Registered geometries keep their entry (a model reopened from modelCache keeps its index); a later
 * job builds only chunks still pending.
 */

export type ChunkReply = ({ ok: true } & ChunkIndexData) | { ok: false; error: string };

export interface ClickIndexWorker {
  postMessage(message: unknown, transfer: Transferable[]): void;
  onmessage: ((event: { data: ChunkReply }) => void) | null;
  onerror: ((event: { message?: string }) => void) | null;
  onmessageerror: (() => void) | null;
  terminate(): void;
}

function createBrowserWorker(): ClickIndexWorker | null {
  if (typeof Worker === 'undefined') return null;
  try {
    return new Worker(new URL('./clickIndexWorker.ts', import.meta.url)) as unknown as ClickIndexWorker;
  } catch {
    return null;
  }
}

interface QueueItem {
  geometry: THREE.BufferGeometry;
  chunk: ClickIndexChunk;
  triangles: number;
}

export function buildClickIndex(
  geometries: THREE.BufferGeometry[],
  options: {
    createWorker?: () => ClickIndexWorker | null;
    minTriangles?: number;
    chunkTriangles?: number;
  } = {},
): { promise: Promise<void>; cancel(): void } {
  const createWorker = options.createWorker ?? createBrowserWorker;
  const queue: QueueItem[] = [];
  for (const geometry of geometries) {
    let entry = getClickIndex(geometry);
    if (!entry) {
      const ranges = planChunks(geometry, options.minTriangles ?? MIN_INDEX_TRIANGLES, options.chunkTriangles ?? CHUNK_TRIANGLES);
      if (!ranges) continue;
      entry = registerClickIndex(geometry, ranges);
    }
    for (const chunk of entry.chunks) {
      if (chunk.state === 'pending') queue.push({ geometry, chunk, triangles: entry.triangles });
    }
  }
  // Stable: chunks of one geometry stay in triangle order.
  queue.sort((a, b) => b.triangles - a.triangles);

  const idle = { promise: Promise.resolve(), cancel() {} };
  if (queue.length === 0) return idle;
  const worker = createWorker();
  if (!worker) {
    console.warn('[click-index] no worker; clicks use the plain raycast');
    return idle;
  }

  let current: ClickIndexChunk | null = null;
  let finished = false;
  let resolveDone: () => void = () => {};
  const promise = new Promise<void>((resolve) => {
    resolveDone = resolve;
  });

  const finish = () => {
    if (finished) return;
    finished = true;
    if (current && current.state === 'building') current.state = 'pending';
    current = null;
    worker.terminate();
    resolveDone();
  };

  const next = (): void => {
    if (finished) return;
    let item = queue.shift();
    while (item && item.chunk.state !== 'pending') item = queue.shift(); // another job took it
    if (!item) {
      finish();
      return;
    }
    const chunk = item.chunk;
    chunk.state = 'building';
    current = chunk;
    try {
      const source = chunkSource(item.geometry, chunk);
      const transfer: Transferable[] = [source.positions.buffer];
      if (source.index) transfer.push(source.index.buffer);
      worker.postMessage(source, transfer);
    } catch (error) {
      console.warn('[click-index] could not send a chunk:', error);
      chunk.state = 'failed';
      current = null;
      next();
    }
  };

  worker.onmessage = (event) => {
    const chunk = current;
    if (finished || !chunk) return;
    current = null;
    const reply = event.data;
    if (reply.ok) {
      try {
        chunk.bvh = attachChunkIndex(chunk.view, reply);
        chunk.state = 'built';
      } catch (error) {
        console.warn('[click-index] could not attach a chunk:', error);
        chunk.state = 'failed';
      }
    } else {
      console.warn('[click-index] a chunk failed:', reply.error);
      chunk.state = 'failed';
    }
    next();
  };
  worker.onerror = (event) => {
    console.warn('[click-index] worker died:', event.message);
    finish();
  };
  worker.onmessageerror = () => {
    console.warn('[click-index] worker message error');
    finish();
  };

  next();
  return { promise, cancel: finish };
}
```

- [ ] **Step 5: Run the test to verify it passes**

Run: `cd /Users/user/Desktop/STIKO-click-index && node --test scripts/tests/runClickIndex.test.mjs`
Expected: PASS, 8 tests.

- [ ] **Step 6: Commit**

```bash
cd /Users/user/Desktop/STIKO-click-index
git add lib/model/clickIndexWorker.ts lib/model/runClickIndex.ts scripts/tests/runClickIndex.test.mjs
git commit -m "feat(viewer): build click indexes chunk by chunk in a worker

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 5: Wire it into the viewer

**Files:**
- Modify: `components/viewers/ModelViewerInner.tsx` (imports near line 34; new effect after the edges disposal effect, `useEffect(() => () => edges?.dispose(), [edges]);`, currently line 539)
- Modify: `.env.local.example`

**Interfaces:**
- Consumes: `clickIndexEnabled`, `collectIndexGeometries` (Task 2); `installClickIndexRaycast` (Task 3); `buildClickIndex` (Task 4). Inside `ModelViewerInner`: `batches` (`PartBatches | null`), `root` (`THREE.Object3D | null`), `data` (the loaded asset; a `THREE.BufferGeometry` for STL/PLY), all already used by the edges effect just above.

- [ ] **Step 1: Add the imports**

In `components/viewers/ModelViewerInner.tsx`, next to `import { isRegisteredModel, registerModel } from '@/lib/model/modelCache';`, add:

```ts
import { clickIndexEnabled, collectIndexGeometries } from '@/lib/model/clickIndex';
import { installClickIndexRaycast } from '@/lib/model/clickIndexRaycast';
import { buildClickIndex } from '@/lib/model/runClickIndex';
```

- [ ] **Step 2: Add the effect**

Directly after `useEffect(() => () => edges?.dispose(), [edges]);`, insert:

```tsx
  // Click index (lib/model/clickIndex.ts). Built in a worker, chunk by chunk, once the model is on
  // screen; until a chunk is ready its picks go through three's own raycast, exactly as before, and
  // after it they return the same hits faster. Keyed like the edges effect. The batched path (parts
  // panel) keeps BatchedMesh's own raycast. The index lives on the geometry, so a model reopened
  // from modelCache keeps it; cancelling only stops the build.
  useEffect(() => {
    if (batches || !clickIndexEnabled()) return;
    const target = root ?? (data instanceof THREE.BufferGeometry ? data : null);
    if (!target) return;
    installClickIndexRaycast();
    const job = buildClickIndex(collectIndexGeometries(target));
    return () => job.cancel();
  }, [batches, root, data]);
```

- [ ] **Step 3: Document the kill switch**

Append to `.env.local.example`:

```bash

# 3D click index (lib/model/clickIndex.ts): fast clicks on large models. On unless set to "off";
# changing it needs a redeploy.
# NEXT_PUBLIC_CLICK_INDEX=off
```

- [ ] **Step 4: Run the whole test suite, the type-check and lint**

```bash
cd /Users/user/Desktop/STIKO-click-index
npm test 2>&1 | tail -6
npx tsc --noEmit 2>&1 | tail -5
npm run lint 2>&1 | tail -5
```

Expected: `npm test` reports `# fail 0` (about 145 test files); `tsc` prints nothing; lint prints `✔ No ESLint warnings or errors`.

- [ ] **Step 5: Production build with the fake environment**

Never point this at the real `.env.local`.

```bash
cd /Users/user/Desktop/STIKO-click-index && DATABASE_URL=postgres://fake:fake@127.0.0.1:5/fake AUTH_SECRET=dev-only-local-harness NEXTAUTH_URL=http://localhost:3300 AUTH_PROVIDER=nextauth AUTH_TRUST_HOST=true R2_ACCESS_KEY_ID=fake R2_SECRET_ACCESS_KEY=fake R2_BUCKET_NAME=fake R2_ENDPOINT_URL=http://127.0.0.1:9 NEXT_TELEMETRY_DISABLED=1 npx next build 2>&1 | tail -15
grep -rl "did not build an indirect index" .next/static | head -3
grep -rl "\[click-index\]" .next/static | head -3
```

Expected: the build succeeds; the first grep finds the worker's chunk (it holds `buildChunkIndex`), the second finds the page chunk that holds the queue's warnings.

- [ ] **Step 6: Commit**

```bash
cd /Users/user/Desktop/STIKO-click-index
git add components/viewers/ModelViewerInner.tsx .env.local.example
git commit -m "feat(viewer): build a click index for large models

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 6: Measure, check in a browser, and set the threshold

Nothing in this task is committed except, possibly, a changed `MIN_INDEX_TRIANGLES` (Step 7). The bench page and test files stay out of git.

**Files:**
- Temporary, never committed: `app/portal/bench-3d/page.tsx` (copied from the spike)
- Possibly modify: `lib/model/clickIndex.ts` (`MIN_INDEX_TRIANGLES`), `scripts/tests/clickIndex.test.mjs` (the threshold test)

- [ ] **Step 1: Bring in the bench page and make the test models**

```bash
mkdir -p /Users/user/Desktop/STIKO-click-index/app/portal/bench-3d
cp /Users/user/Desktop/STIKO-large-files/app/portal/bench-3d/page.tsx /Users/user/Desktop/STIKO-click-index/app/portal/bench-3d/page.tsx
cd /Users/user/Desktop/stiko-large-samples && mkdir -p gen results/click-index
node --max-old-space-size=12288 tools/gen_mesh.mjs glb 90 gen/mesh_90.glb 2>&1 | tail -1
node --max-old-space-size=12288 tools/gen_mesh.mjs obj 90 gen/mesh_90.obj 2>&1 | tail -1
```

Then write `/private/tmp/claude-501/s/420706267724/scratchpad/gen_knot.mjs` and run it with `node --max-old-space-size=8192 /private/tmp/claude-501/s/420706267724/scratchpad/gen_knot.mjs`. It makes one indexed piece over 4 million triangles, so the chunked path runs in the browser:

```js
// One dense torus knot as binary PLY: 3600 x 700 segments = 5,040,000 triangles, indexed.
import fs from 'node:fs';
import { createRequire } from 'node:module';
const require = createRequire('/Users/user/Desktop/STIKO-main/package.json');
const THREE = await import(require.resolve('three'));
const g = new THREE.TorusKnotGeometry(1, 0.3, 3600, 700);
const p = g.attributes.position.array;
const idx = g.index.array;
const vertices = p.length / 3;
const faces = idx.length / 3;
const header = `ply\nformat binary_little_endian 1.0\nelement vertex ${vertices}\nproperty float x\nproperty float y\nproperty float z\nelement face ${faces}\nproperty list uchar uint vertex_indices\nend_header\n`;
const body = Buffer.alloc(vertices * 12 + faces * 13);
let o = 0;
for (let i = 0; i < p.length; i++, o += 4) body.writeFloatLE(p[i], o);
for (let f = 0; f < faces; f++) {
  body.writeUInt8(3, o); o += 1;
  for (let k = 0; k < 3; k++, o += 4) body.writeUInt32LE(idx[f * 3 + k], o);
}
fs.writeFileSync('/Users/user/Desktop/stiko-large-samples/gen/knot_5m.ply', Buffer.concat([Buffer.from(header), body]));
console.log({ vertices, faces, mb: (body.length / 1e6).toFixed(1) });
```

Expected: three files in `gen/` (`mesh_90.glb`, `mesh_90.obj` about 90 MiB each; `knot_5m.ply` about 100 MB, 5,040,000 faces).

- [ ] **Step 2: Bench with the index switched off**

Start the static file server in the background (it serves `gen/` on :3400) and keep its task id. Then build with the switch off and start the app on :3300 in the background:

```bash
node /Users/user/Desktop/stiko-large-samples/runner/static.mjs
```

```bash
cd /Users/user/Desktop/STIKO-click-index && export NEXT_PUBLIC_CLICK_INDEX=off DATABASE_URL=postgres://fake:fake@127.0.0.1:5/fake AUTH_SECRET=dev-only-local-harness NEXTAUTH_URL=http://localhost:3300 AUTH_PROVIDER=nextauth AUTH_TRUST_HOST=true R2_ACCESS_KEY_ID=fake R2_SECRET_ACCESS_KEY=fake R2_BUCKET_NAME=fake R2_ENDPOINT_URL=http://127.0.0.1:9 NEXT_TELEMETRY_DISABLED=1 && npx next build >/dev/null && exec npx next start -p 3300
```

When `curl -s -o /dev/null -w '%{http_code}' http://localhost:3300/portal/bench-3d` prints 200:

```bash
cd /Users/user/Desktop/stiko-large-samples/runner
for f in mesh_90.glb mesh_90.obj knot_5m.ply; do node bench.mjs $f --base=http://localhost:3300 --shots=/Users/user/Desktop/stiko-large-samples/results/click-index/off/$f | tail -1; done
```

Expected: three JSON lines with `outcome: "rendered"` and `clickBlockMs`, `orbitFps`, `loadBlockMs`. Stop the :3300 server by its task id (not the static server).

- [ ] **Step 3: Bench with the index on**

Same as Step 2 with `NEXT_PUBLIC_CLICK_INDEX` unset (start a fresh shell; do not `export` it), shots into `results/click-index/on/$f`. No extra wait is needed: with `--shots`, `bench.mjs` spends about 19 s on screenshots and drags before it measures the orbit and the click, and the spike built 5 million triangles in under 7 s even on the main thread.

Expected: three `rendered` lines.

- [ ] **Step 4: Compare**

```bash
cd /Users/user/Desktop/stiko-large-samples
tail -6 results/bench.jsonl | python3 -c "import sys,json; [print(r['file'], r.get('clickBlockMs'), r.get('orbitFps'), r.get('loadBlockMs')) for r in map(json.loads, sys.stdin)]"
for f in mesh_90.glb mesh_90.obj knot_5m.ply; do ./.venv/bin/python tools/pixdiff.py results/click-index/off/$f results/click-index/on/$f | head -2; done
```

Pass criteria:
- `view0` (the opening frame, the only view not set by mouse drags at differing frame rates) differs in 0.0% of pixels at both thresholds for all three files.
- `knot_5m.ply`: `clickBlockMs` on ≤ 150 and lower than off; `orbitFps` on ≥ off.
- `loadBlockMs` on is within 100 ms of off for every file (the build is off the main thread).

- [ ] **Step 5: Check the many-piece model and set the threshold**

`mesh_90.glb` and `mesh_90.obj` are made of thousands of pieces, most under 100,000 triangles. If either still has `clickBlockMs` over 150 with the index on, lower `MIN_INDEX_TRIANGLES` to 20,000 in `lib/model/clickIndex.ts` and in the threshold test in `scripts/tests/clickIndex.test.mjs`, re-run `node --test scripts/tests/clickIndex.test.mjs`, rebuild with the index on and re-bench that file. Keep the higher value if 20,000 does not help (the cost is then piece count, not triangles, and belongs to piece 2).

- [ ] **Step 6: Browser check in the portal**

Boot the app with stubbed portal data as described in `/Users/user/.claude/projects/-Users-user-Desktop-STIKO-main/memory/stiko-local-visual-verification.md` (fake env, `AUTH_TRUST_HOST=true`, the portal-page stubs), with `knot_5m.ply` as the 3D file. With the index on, check and screenshot:
1. Dropping a comment pin lands where clicked.
2. A measurement snaps to the surface, and its hover preview follows the cursor without lag.
3. With a cross-section on, clicking the cut-away half picks the visible surface behind it, not the hidden half.
4. Orbiting anchors on the point under the cursor.
5. The browser console shows no `[click-index]` warnings.
6. A model with a Parts panel (any stubbed GLB whose copy carries part markers) still selects a part on click. Part picks only exist on that batched path, which this feature leaves alone; the check guards against the prototype patch disturbing it.

Stop every server this task started, by task id.

- [ ] **Step 7: Clean up and commit any threshold change**

```bash
rm -rf /Users/user/Desktop/STIKO-click-index/app/portal/bench-3d
cd /Users/user/Desktop/STIKO-click-index && git status --short
```

Expected: only the two threshold files, if Step 5 changed them. Then:

```bash
git add lib/model/clickIndex.ts scripts/tests/clickIndex.test.mjs
git commit -m "tune(viewer): click-index threshold from the many-piece bench

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

Skip the commit if nothing changed. Record the bench numbers (off vs on per file) and the browser-check outcome for the hand-off message.
