# Server copies of big GLB and glTF files: design

Date: 2026-12-18 · Branch: `feature/large-glb-copies` · Piece 2b-C of the large-3D-files work (report:
Claude Doc "Large 3D files", GvpairG7AcshgYxMrHiPNZ). Builds on 2a (STEP / IGES / BREP copies), 2b-A (the
admins' 500 MB limit) and 2b-B (copies of big OBJ, FBX, 3MF, STL, PLY, DAE and 3DS files, live as f2cee5e
and 48cb44d).

## In one paragraph

The four admins can upload GLB and glTF files up to 520 MiB (the app says 500 MB), as they already can for
ten other formats. A GLB or glTF file of 100 MiB or less works exactly as today. A bigger one is never
opened in the browser: the copy worker runs on it the same tidy-up the browser already runs on every GLB
up to 100 MiB (`optimizeGlb`: join the many small pieces exporters write, keep every triangle), compresses
the result losslessly, and the viewer opens that copy. So a 400 MB GLB looks and behaves like a 40 MB one
does today, Parts panel included. Only a file with an enormous number of parts (more than `PARTS_LINE`,
10,000 to start) gets a copy joined across parts, and its Parts panel says the model has too many parts to
list. `glb` and `gltf` each join the `SERVER_COPY_FORMATS` switch.

## Decisions

User:
1. 2026-12-13: the upload limit is the same for every format, GLB and glTF included; big GLB and glTF
   files may lose the Parts panel.
2. 2026-12-18 ("yes, go ahead"), approving this design as presented:
   - the copy is the browser's own `optimizeGlb` tidy-up run on the server, not a three.js read through
     the mesh route's `scene_to_glb.mjs` (that loses glTF material detail), and not a raised limit with no
     copy (a 600 MB GLB opened at 2–7 frames a second in the 2026-12-13 tests, a 1 GB one froze the browser);
   - the Parts panel is dropped only above a part-count line, starting at about 10,000 parts and measured
     while building; below the line the copy keeps its parts;
   - a `.gltf` must be one self-contained file, as today; a `.gltf` between 512 and 520 MiB cannot be read
     (V8's string limit) and is accepted as a known limit, above the advertised 500 MB;
   - the model cache counts the copy's size, not the original's (left over from 2b-B).

Controller (from reading the code, 2026-12-18):
3. A new copy family, `gltf`, beside `cad` and `mesh`. `glb` and `gltf` do not join `MESH_COPY_FORMATS`:
   that list is the vocabulary of the mesh copy layout (`stikoCopy.of`), which a GLB copy does not use.
4. The variant route (`app/api/files/[id]/variant/route.ts`) refuses a browser variant whenever
   `serverCopyEnabled(filename)`. With `glb` switched on that would stop the browser's tidy-up of every
   small GLB. It must refuse only when the file also `wantsServerCopy` (over 100 MiB).
5. `optimizeGlb`'s `dedup()` is quadratic (48 s on 12,000 primitives in the 2026-12-13 tests) and `weld()`
   is quadratic when dedup leaves one index accessor shared. The spike's `fastDedup` and
   `unshareAccessors` give byte-identical output in linear time. They move into `lib/model/` and
   `optimizeGlb` uses them in the browser and on the worker alike, with a test that the output is
   byte-identical to today's on every fixture.
6. A GLB copy may be as big as its original, or a little bigger: textures cannot shrink without changing
   the look. The worker's output cap for this route is 520 MiB (the largest original it accepts), not the
   400 MiB of the other routes. (Amended 2026-12-18 while planning: the original's own size could fail a
   well-packed file by a few bytes.)
7. A big GLB cannot be opened before its copy exists (the viewer waits for it), so no part colours can
   predate the copy; the copy callback's "keep part colours and calibrations" rule holds. GLBs of 100–210 MiB
   uploaded before the 100 MB limit (2026-12-01) may carry pins, measurements and calibrations made on the
   original, so the copy keeps the original's centring box exactly as mesh copies do (`keepCentringBox`):
   weld and join drop orphan vertices, which could otherwise move the centre and the pins with it.
8. `KHR_mesh_quantization` is copied (three reads it with no decoder): the worker dequantizes it while reading,
   because `optimizeGlb` keeps no required extension. Every other required extension but
   `EXT_meshopt_compression` is refused. (Added 2026-12-18 while planning.)

## What users see

- Admins' upload limit for `.glb` and `.gltf` rises to 520 MiB when the format is switched on, as for the
  others. Everyone else keeps 100 MiB.
- Opening a big GLB or glTF: the same waiting and "slow" states as the other copied formats, then the copy.
  Orbit, measure, sections, markup, pins and clicking work as on any GLB.
- Parts panel: as for a small GLB (parts come from named nodes). A copy over `PARTS_LINE` parts shows the
  Parts pill with one line, "This model has too many parts to list them here." and no list.
- Files of 100 MiB or less: no change at all (the browser tidy-up and its variant, as today).

## The copy (worker)

New route beside `cad` and `mesh`: `copy-worker/gltf/build_gltf.mjs <src> <out.glb>`, run like
`build_mesh.mjs` (`node --max-old-space-size=24576`, 720 s timeout, the same exit codes: 0 written, 2
unreadable, 3 nothing to display; any other exit is a crash and is retried as today).

1. **Read.** A `.glb` is read as bytes. A `.gltf` is read with glTF Transform's `NodeIO` (embedded
   `data:` buffers and images) and written out as GLB bytes. A file that needs an external buffer or image,
   or requires any extension but `EXT_meshopt_compression` and `KHR_mesh_quantization` (decision 8; Draco,
   for one, has no decoder in the viewer, so the browser cannot open it either), is refused with exit 2. An input already using `EXT_meshopt_compression` is read with the
   meshopt decoder.
2. **Tidy up.** `optimizeGlb` (the browser's own, `lib/model/optimizeGlb.ts`, with decision 5's linear
   steps) runs on the bytes. It stamps a part marker on each named part, as it does for small GLBs.
3. **The part line.** If the result has more than `PARTS_LINE` parts, the worker throws it away and runs
   `optimizeGlb`'s unsegmented steps on the original instead (dedup, flatten, weld, join, prune: the steps
   a GLB with unnamed objects already gets), so the copy has no part markers, and records
   `stikoParts: { dropped: true, count }` in the scene's extras, `count` being the parts it would have had.
   `PARTS_LINE` starts at 10,000 and is set by the measurement below.
4. **Compress.** `EXT_meshopt_compression` on the original floats, no quantization (lossless), exactly as
   `scene_to_glb.mjs` does.
5. **Keep the centre.** The original's box, measured as the viewer measures it, is kept with
   `keepCentringBox` (decision 7).
6. **Check.** The worker's existing `check_glb` (`bad_glb`), with `too_large_output` above 520 MiB
   (decision 6).

The copy carries no `stikoCopy` extras: to the viewer it is a plain GLB, like a STEP copy or a small GLB's
variant. The extras key `stikoParts` is read and written only through a new `lib/model/glbCopy.ts`.

**Memory and time** (2026-12-13 tests, the spike's equivalent steps on Modal at 2 CPUs): a 600 MB GLB in
2.0 min, a 1 GB GLB in 4.6 min at 13.9 GB peak. The gate measures the real route.

**The image** gains `lib/model/optimizeGlb.ts`, `lib/model/fastDedup.ts` and `lib/model/glbCopy.ts` as
local files (`add_local_file`, as for `meshCopy.ts`) and the `gltf/` folder; no new packages
(`@gltf-transform/*` 4.4.2 and `meshoptimizer` are already in it).

## The app

- `lib/serverCopy.ts`: `GLTF_COPY_FORMATS = ['glb', 'gltf']`, family `gltf`, in
  `SERVER_COPY_FORMAT_ORDER` after the mesh formats; `wantsServerCopy` over 100 MiB (as mesh);
  `noCopyOutcome` as mesh (the browser opens the original up to 210 MiB when no copy is coming, "failed"
  above it), with one difference: a GLB or glTF whose copy failed for good also opens in the browser up to
  210 MiB, where a mesh file shows "failed" at any size. (Amended 2026-12-18 after the final review: this
  route refuses or caps files the browser opens today, such as GPU instancing, required WebP, AVIF or texture
  transforms, and quantized files whose copy passes 520 MiB, and no file that opens today may stop opening
  when copies are switched on.) Switchable.
- `lib/modelLimits.ts`: display names for `glb` and `gltf`. The limit itself follows from the format list.
- The variant route: decision 4.
- `copy-worker/copy_core.py`: `.glb` and `.gltf` accepted, routed to `build_gltf.mjs`, the output cap per
  decision 6; the gate's file filter takes them too.

## The viewer

- A copy opens through the existing path (`convertedStorageKey`, GLTFLoader with the meshopt decoder).
- The Parts panel: when the loaded scene's extras say `stikoParts.dropped`, the pill shows the one-line note
  instead of hiding.
- The model cache: when the viewer shows a converted copy, it registers the bytes it downloaded (the
  response's length, read from the loader's progress), falling back to the file's size. No schema change.

## Measuring the part line

On this laptop, in Chrome with its GPU (the 2026-12-13 bench method), open copies of one synthetic GLB
made at 5,000, 10,000, 20,000 and 40,000 named parts, and record frames a second while orbiting and the
time a click takes. `PARTS_LINE` is the largest count that keeps 30 frames a second or more and clicks
under 150 ms, rounded down to a round number. The README records the numbers. If the laptop cannot spare
the memory (swap free under 1 GB), the line stays at 10,000 and the measurement waits.

## Tests

- Unit: `fastDedup` and `unshareAccessors` give byte-identical `optimizeGlb` output on every existing
  fixture; `serverCopy` and `modelLimits` lists; the variant route lets a small GLB through with `glb`
  switched on and refuses a big one; `glbCopy` reads and writes `stikoParts`; the Parts panel shows the
  note; the model cache counts the copy's bytes.
- Worker: `build_gltf.mjs` on small fixtures: parts kept under the line, dropped above it (with a small
  test line), `.gltf` with data URIs, refusals (external buffer, Draco), meshopt input, output cap.
- The mesh gate (`compare_copy.mjs`) gains `glb` and `gltf`: the reference is the original as the browser
  loads it (GLTFLoader with the meshopt decoder, no plugin); the copy must have the same triangles,
  segments and points one-to-one within 1e-6 of the model's size with the same materials, the same
  bounding box, and the same 64 ray hits; part markers present under the line and `stikoParts.dropped`
  above it. Object counts and crease edges are not compared (the tidy-up joins objects by design).
- New synthetic gate files (`make_big.mjs`): `parts.glb` (a few hundred named parts, ~300 MiB),
  `many.glb` (more than `PARTS_LINE` named parts), `textured.glb` (images, so its copy is near its size),
  `big.gltf` (~400 MiB, embedded base64). The gate grows from 13 to 17 files.

## Rollout (each step needs the user's go)

1. Review and merge to main.
2. The 17-file Modal gate (Volume route); check by hand that `many.glb` says `stikoParts.dropped` and the
   others keep their parts.
3. `modal deploy`, the STEP gate, the 401 check.
4. `SERVER_COPY_FORMATS` gains `glb,gltf`, then a redeploy.
5. The user uploads a synthetic big GLB as an admin.

Rollback: drop `glb,gltf` from `SERVER_COPY_FORMATS` and redeploy (big GLBs then open as today, up to the
100 MiB limit for new uploads); the worker rolls back with `modal app rollback stiko-copy-worker v5`.

## Out of scope

Rhino `.3dm` (waits for the user's decision), native CAD formats, Draco or KTX2 support in the viewer,
smaller textures, a `.gltf` with separate `.bin` or image files, the three tiers (piece 4), and treating a
crash that repeats as permanent (logged follow-up).
