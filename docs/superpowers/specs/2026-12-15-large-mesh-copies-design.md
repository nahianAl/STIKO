# Server copies of big OBJ, FBX, 3MF, STL, PLY, DAE, 3DS and Rhino files: design

Date: 2026-12-15 · Branch: `feature/large-mesh-copies` · Piece 2b-B of the large-3D-files work (report:
Claude Doc "Large 3D files", GvpairG7AcshgYxMrHiPNZ). Builds on 2a, server copies of STEP / IGES / BREP
(spec `2026-12-13-step-server-copies-design.md`), and 2b-A, the admins' 500 MB limit for those formats
(spec `2026-12-15-large-cad-uploads-for-admins-design.md`, live as edf1c09). 2b-C (big GLB and glTF files,
the Parts-panel decision) comes after this, with its own spec.

## In one paragraph

The four admins can upload OBJ, FBX, 3MF, STL, PLY, DAE, 3DS and Rhino files up to 520 MB (copy says
500 MB), as they already can for STEP, IGES and BREP. A file of these formats over 100 MB is never opened
in the browser: the copy worker reads it with the browser's own three.js loaders (Rhino: the desktop-grade
Rhino reader), writes a GLB viewing copy, and the viewer opens that copy so it looks and measures like the
original. Files under 100 MB open in the browser exactly as today. The click index stops copying a whole
mesh's points for every chunk. Each format has its own switch; with a format switched off, its files open
as today (a big one after one extra request that answers "no copy coming"). As built, this release copies
the seven formats other than Rhino: the Rhino reader was probed and waits for the user's decision (see
Worker, Rhino), so Rhino files keep the 100 MB limit and open in the browser as today.

## Decisions (user, 2026-12-15)

1. 2b-B covers the eight formats that have no Parts panel (OBJ, FBX, 3MF, STL, PLY, DAE, 3DS, Rhino
   `.3dm`) plus the click-index memory fix (T2-x1). GLB and glTF move to 2b-C with the Parts-panel
   decision. Native CAD formats (SolidWorks, Inventor, CATIA, NX, Creo, Parasolid, JT, ACIS) stay at
   100 MB.
2. Rhino is in 2b-B, built as the last task. If matching the browser's look turns out much harder than
   expected, the build stops and asks before going further. It was built as a probe (plan Task 11), which
   stopped and asked: Rhino stays out of this release until the user decides.
3. Approved as presented: copies only for files over 100 MB; an old big file with no copy coming opens
   in the browser as today; one switch per format; a fidelity gate before release. (The 2026-12-16 user
   decision refines this: the "200 MB" rule below caps how big that browser open can be.)
4. Standing decisions carried over: fidelity is a hard requirement (2026-12-13); compression is lossless;
   the bigger limit is for the admins in `LARGE_MODEL_EMAILS` only, until the tiers (piece 4).

## What people see

- **Admins** can upload files of the eight formats up to 520 MiB once that format is switched on. A
  refused admin upload names the formats switched on, in a fixed order (STEP, IGES, BREP, OBJ, FBX, 3MF,
  STL, PLY, DAE, 3DS, Rhino), e.g. "STEP, IGES, BREP, OBJ, FBX, 3MF, STL, PLY, DAE, 3DS and Rhino files
  can be up to 500 MB. Other 3D files can be up to 100 MB."
- **Everyone else:** nothing changes; 3D files stay at 100 MB with today's messages.
- **A file of these formats at or under 100 MiB:** opens in the browser exactly as today. No copy is made.
- **Over 100 MiB, no copy yet:** the viewer never fetches the original. It shows "Preparing model…" /
  "Large files take a few minutes." (the 2b-A lines) and opens the copy when it lands; later opens load
  the stored copy.
- **Over 100 MiB, no copy coming:** the viewer opens the original in the browser, as today, in these cases.
  - The format is switched off (the start route answers `disabled`): it opens at any size. This is what
    happens to files uploaded before the 100 MB limit (2026-12-01), such as a 217 MB Rhino file in
    production, when their format is off.
  - The worker is not configured, or the monthly cap is used up: it opens up to 210 MiB
    (`BROWSER_FALLBACK_MAX_BYTES`, the "200 MB" rule: about 200 MiB opens in a browser, slowly; bigger
    files freeze or crash the tab). Above 210 MiB it shows the failure view below.
- **Over 100 MiB, copy failed:** the failure view, as for STEP: "This model is too large to open in the
  browser, and Stiko couldn't prepare a viewing copy." / "Try opening it again later, or download it."
- **On the copy:** the original's materials; 3MF and Rhino stand upright as today; STL and PLY get the same
  grey or vertex-colour look; Rhino objects on hidden layers stay hidden; comment pins, measurements and
  markup land at the same coordinates; no Parts panel (these formats have none today).
- **Downloads** always serve the original file.

## Scope

In:
- The rules: the eight formats become server-copy formats, copied only over 100 MiB.
- The start route accepts them; the upload limits follow automatically through 2b-A's rules.
- The viewer: waiting for, falling back from, and opening copies of these formats.
- The copy worker: a mesh route (seven formats). The Rhino route is designed below but is not in this
  release.
- The click-index memory fix (T2-x1).
- The fidelity gate, local and on Modal.

Out:
- GLB and glTF (2b-C), native CAD formats, the three tiers (piece 4), eight upload parts at once
  (piece 3).
- Copies of files at or under 100 MiB in these formats.
- Texture files that sit beside a model (an OBJ's `.mtl` and images): Stiko uploads one file, so they are
  missing in the browser today and stay missing in the copy. Textures embedded in the file (FBX, 3MF) are
  carried across.
- The model cache counting the original's bytes rather than the copy's (2b-C, ledger minor).

## Architecture

### 1. Rules: `lib/serverCopy.ts`, `lib/modelLimits.ts`

- `ServerCopyFormat` gains `obj`, `fbx`, `3mf`, `stl`, `ply`, `dae`, `3ds`, `3dm`, each named by its own
  extension (STEP / IGES keep their aliases `stp`, `igs`). `SERVER_COPY_FORMATS` accepts the new names with
  the same lenient parsing. The rules know `3dm`, but the worker does not take it in this release, so the
  parsing ignores `3dm` in `SERVER_COPY_FORMATS`: a slip there can neither start Rhino copies nor raise the
  admins' Rhino limit past what the browser's rhino3dm.js opens. The Rhino route, once it passes its own
  gate, lifts that.
- A format belongs to one of two families:
  - `cad` (step, iges, brep): copied at every size, as in 2a;
  - `mesh` (the eight): copied only when the file is over `MAX_MODEL_BYTES` (100 MiB).

  `wantsServerCopy(filename, fileSize)` answers "does this file get a copy?" for both families, and is the
  one question the viewer and the start route ask.
- `skipsBrowser(filename, fileSize, convertedStorageKey)` keeps its meaning (a server-copy format, no copy
  yet, over 100 MiB) and now covers the eight.
- `largeModelFormats` (2b-A) follows `SERVER_COPY_FORMATS`, so switching a format on raises the admins'
  limit for it. Labels for the message: STEP, IGES, BREP, OBJ, FBX, 3MF, STL, PLY, DAE, 3DS, Rhino, in that
  order, joined "A, B and C".

### 2. Server

- The upload and complete routes need no change beyond the rules (they already call
  `isModelTooLargeFor` with the uploader's limits). The plan confirms this with the route harness.
- The start route (`/api/files/[id]/server-copy`) accepts the eight formats. It refuses a mesh-family file
  at or under 100 MiB with 400 (the viewer never asks for one; the refusal protects the monthly cap).
  Claims, attempts, the cap and the answers (`disabled`, `not-configured`, `capped`, `failed`, `retry`)
  are unchanged.
- The callback route is format-agnostic; the plan confirms it with the harness.

### 3. Viewer: `useServerCopy`, `ViewerContainer`, `ModelViewerInner`

- **Which files wait.** `useServerCopy` starts only for files that `wantsServerCopy`. A mesh-family file
  over 100 MiB with no copy is skipped by the browser (the 2b-A path).
- **No copy coming.** For a mesh-family file, `noCopyOutcome(filename, fileSize, ok, body)` decides. A
  `disabled` answer opens the original in the browser at any size, as today. Any other answer that no copy
  is coming (`not-configured`, `capped`, `retry`, or a start request that fails outright) opens it in the
  browser only up to `BROWSER_FALLBACK_MAX_BYTES` (210 MiB) and shows the failure view above that. A
  `failed` copy shows the failure view at any size. STEP / IGES / BREP keep 2b-A's behaviour.
- **Opening a copy.** The copy is a GLB with `EXT_meshopt_compression`; `GLTFLoader` gets three's meshopt
  decoder. The copy describes itself in glTF extras, layout v1, read and written only through
  `lib/model/meshCopy.ts`:
  - on the scene, `stikoCopy` = `{version: 1, of, mode, materials, textures}`: the source format, exact or
    merged (read only by the fidelity gate), and each material record (`{type, props, maps}`, the
    material the original loader built) and texture record, once;
  - on each mesh of an exact copy, `stikoMaterials` (its material records, slot by slot),
    `stikoMaterialArray` and `stikoGroups` (`[start, count, materialIndex]`): one glTF primitive per object
    keeps the loader's groups;
  - on nodes, `stikoHidden` (the original showed it hidden), `stikoProps` (castShadow, renderOrder, … where
    not the default), `stikoObject` (a light or camera) and `stikoId` (what a light points at);
  - on a merged copy's placeholder materials, `stikoMaterial` (+ `stikoHidden`).

  The viewer rebuilds each source material once (the loaders share material instances, and per-mesh
  rebuilding made copies slower in the tests), before its usual material steps (exporter-default repair,
  CAD finish, double-sided, face offset), so those steps see what they see for the original.
- **STL and PLY copies** are drawn through the viewer's STL / PLY path, the same shared default or
  vertex-colour material and the same edge overlay as the original. An STL copy carries no normals (see
  Worker), so it gets the flat-shaded variant of that material.
- **Upright.** The copy holds the -90° turn about X that the viewer gives 3MF and Rhino originals. The
  viewer decides that turn from the loaded file's extension, so it never turns a `.glb` copy a second
  time. The browser checks place a pin on a 3MF original and its copy and expect the same point.
- **No part markers** in copies, so no batching and no Parts panel, as for the originals.

### 4. Click index (T2-x1): `lib/model/clickIndex.ts`

- Today `chunkSource` gives the worker, for each 1M-triangle chunk of an indexed mesh, a copy of the whole
  mesh's positions. Chunks go one after another, so a 10M-triangle mesh copies its full position array ten
  times in a row, each copy the size of the whole mesh, on the main thread and again in the worker.
- After: each chunk sends only the vertices its own triangles use, with its index renumbered to them.
  Triangle order is unchanged, so the BVH's triangle numbers, `chunkView` and the probe re-test are
  unchanged, and clicks hit exactly what three's own raycast hits (the existing same-hits tests, plus a new
  test that compacted and uncompacted builds propose the same triangles).
- Measured. In Node, on a 10M-triangle grid, each chunk's message to the worker went from 68.7 MiB to
  17.2 MiB; the main thread now spends 264 ms on ten chunks instead of 90 ms, renumbering. In the browser,
  on a 500 MB-class STL copy (10.5M triangles), clicks take 0–1 ms once the index is built, within about
  15 s of the copy showing, with the page's heap at about 360 MiB.

### 5. Worker: `copy-worker/`

- `copy_core.py` accepts `.obj .fbx .3mf .stl .ply .dae .3ds` and routes by family. `cad` is unchanged.
  Mesh formats run `node build_mesh.mjs <format> <src> <glb>`. `.3dm` is refused until the Rhino route
  (below) is built; there, Rhino runs a Python reader and then `build_mesh.mjs` on its output.
- **`build_mesh.mjs` (seven formats)** uses three's loaders at the app's version (0.169.0, already in the
  worker image).
  - Where the browser's loader cannot hold a 520 MiB file, a streaming version is used instead:
    - OBJ, DAE and uncoloured 3MF text past V8's ~512 MiB string limit;
    - a PLY scan past the length of a plain JS array.

    The OBJ and DAE streaming loaders and the typed-array PLY loader are derived mechanically from three's
    own loaders by scripts kept with the worker (`mesh/gen/`); the 3MF stream reader is hand-written, and
    declines anything three would colour or texture, which three's own loader then reads. Each must give
    identical results on files both can read. A coloured or textured 3MF whose model XML is past the string
    limit is refused, as the browser refuses it.
  - A 3MF's XML is read with element prefixes stripped, as Chrome matches `<m:colorgroup>` by its local
    name and linkedom does not (`withLocalNames` in `three_env.mjs`), and with each tab and line end in an
    attribute value read as a space, as a browser's parser hands it over and linkedom does not (a transform
    written across lines). The gate's reference reads it the same way. The stream reader does the same, and
    ignores a vertex or triangle outside a mesh (a slice stack's), as ThreeMFLoader does.
  - PLY gets the same `computeVertexNormals()` the viewer runs.
  - STL drops its per-face normals and welds its positions (identical positions; a third of the bytes).
  - A skinned mesh is baked into a plain mesh, in the pose the viewer draws it in.
- **Writing the copy.**
  - Up to 1.5M visible triangles (counted as the edge budget counts them), the loader's structure is kept
    as built. Stiko's crease edges are read from it, and are only drawn up to `EDGE_MAX_TRIANGLES`.
  - Above that, pieces are deduplicated, flattened, welded and joined: the same steps as `optimizeGlb`'s
    unsegmented mode, with the linear `fastDedup` and `unshareAccessors` from the spike in place of the
    quadratic steps. In order: `fastDedup`, `flatten({cleanup: false})`, `fastDedup`, `unshareAccessors`,
    `weld`, `unshareMeshes`, `join({keepNamed: false, cleanup: false})`, `prune` (nodes, meshes, primitives
    and accessors, keeping attributes, indices and extras), `reorder`. `cleanup: false` keeps lights and
    light targets, which are empty nodes with extras. Line strips and loops are written as segments,
    because joined strips need `KHR_mesh_primitive_restart`, which GLTFLoader refuses.
  - After `reorder`, a merged copy gets back the box the viewer centres the model on. `<Center precise>`
    measures EVERY vertex, drawn or not, and pins, measurements and markup are stored around its centre;
    `weld` and `join` drop the vertices nothing draws (orphans, which real PLY, 3MF and 3DS files have, and
    ranges no material draws). Where the copy's box, measured as the viewer will (for STL and PLY its one
    geometry), falls short of the original's, the missing corner is added as a vertex no index names
    (`keepCentringBox` in `scene_to_glb.mjs`). An exact copy keeps every vertex already.
  - `unshareMeshes` gives each node that draws a shared mesh a mesh of its own (its accessors share the
    typed arrays), so `join` stays linear when one part has many copies: it otherwise asks a shared mesh
    for its parents once per copy (10 s at 20k copies, 45 s at 40k). Every draw and the node order stay the
    same; the order of the meshes in the GLB can change.
  - In a merged copy, a part drawn sheared (turned under an unevenly scaled parent), or with a world scale
    of zero on an axis, is written in world orientation and scale on a node of its own: a node's
    translation, rotation and scale cannot hold a shear, and a flattened axis has no rotation (flatten would
    make it NaN). Its geometry is baked without the translation, which the node carries, so a part far from
    the origin keeps its float32 precision.
  - Every node's translation, rotation and scale are written exactly. glTF Transform 4.4.2's writer drops a
    value within 1e-5 of the default (a Blender FBX turns its models by about 3.8e-8 rad), so the worker
    writes the JSON, puts those values back, and assembles the GLB itself. A value with a NaN is left out:
    glTF has no NaN.
  - Compression is lossless: meshopt reorder plus `EXT_meshopt_compression` on the original floats, with
    no quantization.
  - Embedded images are carried as their original bytes, and the same bytes are stored once, however many
    textures use them.
- **Rhino (not in this release).** The probe (plan Task 11) checked the reader below and stopped to ask;
  the worker refuses `.3dm` until the user decides and the route is built. Python `rhino3dm` reads every
  object (three's bundled `rhino3dm.js` silently dropped 86% of the objects of a 300 MB test file). For
  every object type three's `3DMLoader` shows, the worker produces the same scene `3DMLoader` would build,
  reusing `3DMLoader`'s own object-building code where it can.
  - Types: meshes; Brep, Extrusion and SubD render meshes; materials; layer visibility; curves; points and
    point sets; text dots; lights; blocks.
  - A file with no render meshes fails with the same reason the browser gives.
  - The Python `rhino3dm` version is chosen as close as possible to the one three 0.169 bundles; the plan
    records both.
  - Stop-and-ask point: if any object type cannot meet the gate's rules, the build stops and asks.
- **Verdicts, as in 2a.** Final verdicts, never retried:
  - a file the loader rejects, or one with no geometry, gets the existing unreadable and empty verdicts;
  - a copy over the output cap gets `too_large_output`;
  - a bad GLB gets `bad_glb`;
  - a step that runs out of time gets `timeout`.

  A crash (out of memory, a signal) is not a verdict on the file: it is retried, up to 3 attempts.
- **Image.** Adds `meshoptimizer` 1.0.1, `@gltf-transform/core`, `/functions` and `/extensions` 4.4.2,
  `fflate` 0.8.2, `linkedom` 0.18.15 and three 0.169.0, pinned to the app's versions; Python `rhino3dm`
  comes with the Rhino route. A mesh copy runs with 24 GiB of Node heap in the 32 GB container, and has
  12 minutes.
- **Unchanged:**
  - 520 MiB in, 400 MiB out;
  - 25 minutes and 32 GB per job;
  - single-use containers with `restrict_modal_access`;
  - the monthly cap, the secret and the callback.

### 6. What does not change

- Files at or under 100 MiB, everyone but the admins, GLB and glTF, native CAD, STEP / IGES / BREP
  behaviour, downloads, and every format that is switched off.

## Known differences (deliberate)

- **STL copies carry no stored normals.** Shading comes from the triangles themselves. For a normal export
  this is the same look (measured 0.11–0.16% of model pixels in the earlier tests). A file whose stored
  normals disagree with its triangles looked wrong in the browser and looks right in the copy.
- **Above 1.5M triangles, joined pieces change drawing order.** Where two surfaces lie exactly on top of
  each other, the other one can show: scattered single pixels, measured at 0.30–0.98% of model pixels for
  these formats earlier. No geometry changes.
- **Normals** can differ by 32-bit rounding where pieces are flattened.
- **Skinned meshes** are drawn in the same pose, but the copy gets crease edges, which the viewer skips on
  a skinned original, and their triangles count toward the edge budget. Matching that is deferred: it
  needs a marker in the copy layout. None of the gate's files has a skin.
- **Rhino copies (once built) show every object**, where the browser silently dropped objects on big
  files.
- **Vertices outside the drawn part are kept to float32 precision at their distance in merged copies**;
  the gate allows exactly that.
- **Morph targets are counted (`morphed`) but neither baked nor refused**: the copy keeps only the base
  shape, so a mesh with a non-zero influence would lose its pose. Unreachable today: of the seven loaders
  only FBXLoader makes morph targets, and it leaves every influence at 0.

## Fidelity gate

- **Test files:** 12 synthetic files, written by `copy-worker/mesh/gen/` (`make_big.mjs`; FBX through
  Blender's `blender_fbx.py`, grown by `fbx_tile.py`); never customer files. `copy-worker/README.md`
  ("Mesh files") has the commands.
  - Exact copies: `exact.obj`; `exact.fbx`, a Blender export, for its node transforms; `textured.fbx`,
    `exact.obj` exported by Blender with three embedded images, one of them used by two materials;
    `exact.dae`, with lines, two lights, mirrored and turned nodes, groups, and RGB and RGBA vertex colours.
  - Merged copies: `colour.3mf`, coloured and textured under the `m:` prefix, with a component object and
    mirrored and turned build items; and one big file of each of the seven formats (150–300 MB).
  - Rhino's files come with the Rhino route: files that cover each object type above.
- **Each copy is compared with what the browser's own loader builds** (`compare_copy.mjs`, which
  documents each check). A line is `ok` only when three's own loader read the original. The worker's
  streaming reader may stand in only where three's loader hits V8's string-length limit, which a browser
  hits too, or when forced.
  - the model's size, from the vertices it draws (orphan vertices are left out), is a finite number over
    0: every tolerance is a fraction of it;
  - the copy's drawn extent matches the original's within the tolerance, and each box the copy stores is
    the box of its own vertices;
  - the box of every vertex, orphans included, which `<Center precise>` centres the model on, has the
    original's centre and size on each axis within the tolerance (`allBoxOff`, against `allBoxLimit`); a
    merged copy's limit adds 2^-24 of how far that box reaches past the drawn box at its two corners
    (`centringAllowance`), which is 0 where it does not;
  - triangle, material and (exact copies) object counts;
  - triangle by triangle, and every segment and point:
    - world positions: an exact copy within 1e-7 of the model's size, item by item in order; a merged copy
      matched one to one within 1e-6 of the model's size on each axis, with nothing left over on either
      side (a hash grid gave false mismatches where `join` rounds a part into another node's frame);
    - winding;
    - material and texture identity;
    - normals within 32-bit rounding (1e-6 on each axis of the unit normal; not for STL, whose copies
      drop their normals on purpose);
    - every UV set, and vertex colours with their alpha, bit for bit;
    - hidden flags;
  - STL copies have no normals, so the viewer draws them flat, as it draws the original;
  - lights (and cameras), in order: type, props, name and visible exactly; world positions and targets
    within the size tolerance; the unit axes within min(that tolerance, 1e-6);
  - crease-edge segments identical up to 1.5M triangles;
  - 64 fixed rays, both sides without three's sphere culling: both miss, or both hit within the tolerance.
- **The run** prints one line per file, even when one crashes, then an overall PASS or FAIL line.
- **Browser checks** (Testing): exact-view screenshots of copies against their originals, with the pixel
  difference reported, and a pin placed on a 3MF original lands at the same point on its copy.
- **Where it runs:** first locally (`compare_copy.mjs`), then the same gate on Modal
  (`copy-worker/app.py::mesh_fidelity`, test files only, about $1.50–4; asked for first).

## Switch, rollout and rollback

1. Merge and push. Until a format is in `SERVER_COPY_FORMATS`, its files open as today. The one visible
   difference: a file over 100 MiB of that format (only old uploads exist) first shows "Preparing
   model…" while the start route answers `disabled`, then opens in the browser. The browser cannot read
   the switch, so it has to ask. The click-index fix only changes what memory a chunk takes.
2. Deploy the worker on Modal from main; the start endpoint still refuses requests without the secret.
   The deploy rebuilds the image, and STEP copies are live, so the STEP, IGES and BREP gate runs again.
3. Once the gate passes on Modal, add `obj,fbx,3mf,stl,ply,dae,3ds` to `SERVER_COPY_FORMATS`, keeping the
   STEP formats already there, and redeploy. A format whose gate line failed stays off. `3dm` stays out
   (the switch ignores it) until the Rhino route is built and passes its own gate.
4. Production check: an admin uploads a ~300 MB test STL or OBJ, waits for the copy, places a pin, and
   checks the refusal message on a 600 MB test file.

Rollback for one format: remove it from `SERVER_COPY_FORMATS` and redeploy. Its big files then open in the
browser as today, and the admins' limit for it returns to 100 MB. Full rollback: first detach the mesh
copies (the SQL in `copy-worker/README.md`, "Rollback"), because only this viewer can open them; then
revert the merge, push, and redeploy the worker from main.

## Cost

About 1–2 cents per copy, from the earlier Modal runs (FBX 600 MB: 3.3 min, ~$0.015). Copies are only
made for files over 100 MiB, which only the admins can upload, plus old big files on first open. They share
the existing cap (`COPY_MONTHLY_CAP=150`) and Modal's spending limit with STEP copies.

## Security and privacy

- Untrusted files are parsed by three's loaders in Node (and, with the Rhino route, by native
  `rhino3dm`), inside the existing single-use containers with `restrict_modal_access`, as STEP copies are.
- The worker only fetches presigned URLs on the storage host and calls back to the app's host (2a's
  checks).
- Only generated or public test files go to Modal during the build and the gate.

## Testing

- **Unit tests (`node --test`):**
  - the rules: families, `wantsServerCopy`, `skipsBrowser`, parsing, labels and messages;
  - the viewer's choice between waiting, falling back and failing;
  - material rebuilding from the copy's records;
  - click-index compaction (same triangles proposed, smaller messages).
- **Route harness (PGlite):**
  - the start route for each family, and the at-or-under-100 MiB refusal;
  - the upload and complete limits for an admin and for everyone else.
- **Worker tests (pytest):**
  - routing by suffix;
  - verdicts;
  - `build_mesh.mjs` on small files of every format.
- **Worker JS tests** (`node --test copy-worker/mesh/tests/*.test.mjs`): the readers against three's own
  loaders, the writer, the copy's restore, and the gate's checks against tampered copies.
- **Fidelity gate:** above.
- **Browser checks on a local production build, every format:**
  - small files unchanged;
  - big files wait, then open;
  - pins land the same (measurements use the same surface hits as clicks, which the gate's rays compare);
  - the fallback when no copy is coming;
  - no console errors;
  - click times and memory on a 500 MB-class STL copy.
