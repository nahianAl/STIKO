# Click index for large 3D models — design

Date: 2026-12-13 · Branch: `feature/click-index` · Piece 1 of 4 of the large-3D-files work
(report: Claude Doc "Large 3D files", GvpairG7AcshgYxMrHiPNZ; the other pieces are server viewing copies,
faster big uploads, and three tiers).

## In one paragraph

When a model opens, Stiko builds a click index for every large piece of it in a background worker. Until
a piece's index is ready, clicks on it work exactly as today, only slower; the page never freezes while it
builds. With the index, clicks answer in well under a second and turning stays smooth. The model on screen
is not touched: same triangles, same order, same pixels, so comment pins, measurements and part colours are
unaffected.

## Why

Every pick in the 3D viewer is a three.js raycast that tests every triangle under the ray, and Stiko raycasts
on pointer moves as well as clicks. Measured on the spike (`spike/large-3d-files`, 2026-12-13, Apple laptop,
16 GB):

- Without an index, clicks on large models froze the page for 0.4–23 s, and turning ran slow because of the
  same raycasts.
- With a three-mesh-bvh index (`indirect: true`): clicks ≤ 137 ms and 57–60 frames per second on every
  test copy except the many-part GLB/glTF files (piece 2).
- Building the index on the page froze it for 1–7 s at 300 MB and up to 53 s at 1 GB, so it has to move
  off the main thread.
- One index over a piece of more than about 22 million triangles fails outright: three-mesh-bvh allocates
  about 96 bytes per triangle in a single Float32Array during the build and Chrome refuses one over ~2 GB.
  That took 6 of 38 test models down until pieces were split into chunks of at most 4 million triangles.

This ships value on its own, for today's files up to 100 MB, and it is required before the size limit can
rise (pieces 2 and 4).

## Scope

In: every triangle mesh the 3D viewer draws outside the parts batch, all 3D formats, any size.

Out:
- The parts batch (`THREE.BatchedMesh`, models with a Parts panel). Its own raycast already tests per part,
  which is fast enough at ordinary part counts (a 7,561-part copy answered clicks in ~0 ms). Many-part GLBs
  lose the Parts panel in piece 2, so they come here as plain meshes.
- `InstancedMesh`, `SkinnedMesh` and meshes with morph targets: an index over the stored geometry would
  give wrong answers for them. They keep three's own raycast. (Same exclusions as `isEdgeCandidate` in
  `lib/model/buildEdges.ts`.)
- Lines and points (STEP wireframes, measurement layer): not meshes; unchanged.
- Building the index on the server and shipping it inside the copy: possible later, only helps server copies.

## Design

### Units

1. **`lib/model/clickIndex.ts`** — pure, runs under `node --test`.
   - `isIndexCandidate(object)`: a `Mesh` whose geometry has triangles and that is not instanced, batched,
     skinned or morphed.
   - `planChunks(geometry, { minTriangles, chunkTriangles })`: `null` when the geometry is under
     `minTriangles`; otherwise triangle ranges of at most `chunkTriangles` each, covering exactly the
     triangles three's raycast would test (draw range and groups honoured).
   - `chunkView(geometry, range)`: a lightweight `BufferGeometry` for one chunk that SHARES the original
     attribute arrays (an index `subarray`, or for non-indexed geometry a position `subarray`). No model data
     is copied on the main thread.
   - A registry, `WeakMap<BufferGeometry, ClickIndex>`, where a `ClickIndex` is the list of chunks, each with
     its triangle offset, its view and, once built, its BVH.
   - `installClickIndexRaycast()`: idempotent. Patches `THREE.Mesh.prototype.raycast` with a function that
     looks the geometry up in the registry and, with no entry, calls three's original raycast unchanged.
     With an entry, it raycasts each chunk: through its BVH when built, through three's own raycast on the
     chunk view when not. Every hit is rewritten so it is indistinguishable from three's answer for the
     original mesh: `object` is the original mesh, `faceIndex` is absolute (chunk offset added), and `point`,
     `distance`, `face` and `uv` are in the same frames three uses. Bounding-sphere and box early-outs come
     first, as in three. Chunks are visited in triangle order and each chunk's hits are pushed in
     triangle order (a BVH reports them in tree order), so hits at exactly equal distances keep the
     order three's stable sort gives them. All hits are returned; `firstHitOnly` is never set, because the
     cross-section guard in `SceneInteraction` and `ViewerNavigation` skips clipped hits and needs the hits
     behind them.

2. **`lib/model/clickIndexBuild.ts`** — pure. `buildChunkIndex(positions, index | null, range)` builds one
   chunk's BVH with three-mesh-bvh (`indirect: true`, so the index buffer and therefore draw order are never
   rewritten) and returns it serialised. It runs inside the worker and directly in tests.

3. **`lib/model/clickIndexWorker.ts`** — thin. It receives one chunk job (the chunk's index range and the
   positions it spans), calls `buildChunkIndex`, and posts the serialised BVH back with its buffers
   transferred.

4. **`lib/model/runClickIndex.ts`** — the queue, following `runEdges.ts`. `buildClickIndex(geometries)`
   returns `{ promise, cancel }` and never rejects.
   - One worker, one chunk at a time, largest pieces first.
   - Each finished chunk is attached to the registry at once (`MeshBVH.deserialize` over the chunk view),
     so clicks speed up piece by piece.
   - A chunk whose build fails stays on three's raycast; a worker that dies (out of memory) ends the queue,
     and every unbuilt chunk stays on three's raycast.
   - Geometries already in the registry are skipped, so a model reopened from `modelCache` in the same tab
     keeps its index.
   - `cancel()` terminates the worker.

5. **`components/viewers/ModelViewerInner.tsx`** — one effect beside the edges effect, keyed the same way
   (`[batches, root, data]`). On the unbatched path it collects the candidate geometries under `root` (or the
   STL/PLY `BufferGeometry` in `data`) and starts `buildClickIndex`; its cleanup cancels the job. The batched
   path collects nothing.

6. **Kill switch:** `NEXT_PUBLIC_CLICK_INDEX=off` disables the effect and the raycast patch. Like every
   `NEXT_PUBLIC_` variable, changing it takes a redeploy but no code change.

### Rules

- **Thresholds:** `minTriangles` starts at 100,000 (the spike's value); `chunkTriangles` is 1,000,000 (4,000,000 in the first draft; lowered after the build measured ~690 MB peak at 4M against ~205 MB at 1M). The
  bench run below checks a model made of many medium pieces and sets the final `minTriangles`.
- **The drawn model is never modified.** No attribute, index, group or draw range changes, no meshes are
  added to or removed from the scene, and the chunk views are never rendered.
- **Same answers as today.** For any ray, the patched raycast returns the same hits as three's own raycast:
  same objects, points, distances, faces and face indices, in the same order.
- **Dependency:** `three-mesh-bvh` becomes a direct, pinned dependency. 0.7.8 is installed today only as a
  drei dependency; the plan picks the version after checking `indirect` builds, non-indexed geometry and
  `deserialize` on a view against three 0.169.

### Memory

- Main thread: the BVH buffers only, roughly a third to half the size of the geometry they index. Chunk views
  share the model's arrays.
- Worker: one chunk at a time, i.e. that chunk's index and the positions it spans plus three-mesh-bvh's build
  scratch (measured: ~205 MB peak at 1 million triangles, ~690 MB at 4 million), all freed once the result is posted.
- The registry is a `WeakMap`, so a model evicted from `modelCache` releases its index with it.

### Failure handling

Nothing here may disturb a model already on screen. No Worker support, a worker that fails to start, a chunk
that fails, or a worker that dies: each leaves the affected chunks on three's raycast, logs one
`console.warn('[click-index] …')`, and never throws into React.

## Testing

`node --test` (no `@/` alias in tested modules, per Stiko's test rules):
- **Equivalence:** for generated geometries (indexed and non-indexed, with groups, with a draw range, under
  a transformed parent) and a chunk size small enough to force several chunks, hundreds of random rays
  through the patched raycast must return exactly what three's own raycast returns, both with every chunk
  built and with only some built.
- **Planning:** chunk ranges cover every raycast triangle once; nothing under `minTriangles`; candidates
  exclude instanced, batched, skinned and morphed meshes.
- **Registry and patch:** with no entry, the original raycast runs untouched; installing twice is harmless.
- **Queue,** with a fake worker: chunks attach one by one; a failed chunk and a dead worker fall back;
  `cancel()` stops it; already-indexed geometries are skipped.

Bench, with the spike's bench page copied in uncommitted, on a few regenerated models up to 100 MB (the
earlier test files were deleted): click time, turning frames per second, longest main-thread freeze during
load, and a screenshot comparison with the index on and off, which must be pixel-identical.

Browser check in the portal (local, stubbed per Stiko's visual-verification notes): pin drop, measurement
snap and its hover preview, a part pick on a model with a Parts panel (that batched path is unchanged; the
check guards the prototype patch), a click through a cross-section, and the orbit
point.

## Rollout

Merging to main deploys it. Rollback: set `NEXT_PUBLIC_CLICK_INDEX=off` and redeploy, or revert the merge.
No database change, no new service, no cost.
