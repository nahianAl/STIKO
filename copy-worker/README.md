# Copy worker

Makes the viewing copy (a GLB) of every STEP, IGES and BREP file, and of OBJ, FBX, 3MF, STL, PLY, DAE,
3DS, GLB and glTF files over 100 MiB, on CPUs, so no browser has to convert or parse those files on every
open. Specs: `docs/superpowers/specs/2026-12-13-step-server-copies-design.md` (CAD),
`docs/superpowers/specs/2026-12-15-large-mesh-copies-design.md` (mesh files) and
`docs/superpowers/specs/2026-12-18-large-glb-copies-design.md` (GLB and glTF files).

The NVIDIA CAD worker (`cad-worker/`, Modal app `stiko-cad-worker`) is a different app. Deploying this
one never touches it.

## How a copy is made

1. Stiko's start route (`app/api/files/[id]/server-copy/route.ts`) claims the file and calls `start` with
   presigned URLs and an HMAC token.
2. `copy_job` downloads the file (at most 520 MiB). A file of at most 100 MiB (`BROWSER_MAX_BYTES`, the
   most a browser is ever given) goes to `build_glb.mjs browser`: the browser's own converter
   (`stepToGlb`, occt-import-js 0.0.23 in Node), with its curve-only fallback. So the copy of any file a
   browser can open is exactly what that browser would have made.
3. A larger file goes straight to `cad_read.py`, and so does a file whose step 2 fails (too big for its
   2 GiB WASM memory, over 3 minutes, any error, or any part left with no points). `cad_read.py` reads
   the file with Python OCP the way occt-import-js does, using the browser's tessellation settings.
   `build_glb.mjs` then builds the GLB with the app's own `buildGlbDocument`; a STEP file with no
   surfaces gets the browser's curve-only fallback instead. OCP is a newer OpenCascade (8.0, the
   browser's is 7.6.1): on rare surfaces it meshes differently. Empty parts are running out of memory
   too: when meshing runs out, occt-import-js still answers success, with parts that have no points,
   which a browser shows as nothing. A 26 MB BREP of 90 parts does it; the OCP reader makes the whole
   model. On Modal on 2026-12-15, with synthetic grids of real parts, the browser's converter spent its
   full 3 minutes on a 281 MB STEP and left every part empty in 286 and 485 MB BREPs and a 284 MB IGES;
   the OCP route read a 465 MB STEP in 170 s and built a 478 MB IGES in about 2 minutes. Hence the
   100 MiB rule.
4. The GLB (at most 400 MiB; the copy of a GLB or glTF file, at most 520 MiB) is PUT to storage, and the
   result is POSTed to `/api/conversions/copy-callback`. That route attaches the GLB as
   `converted_storage_key`.

**Mesh files** (OBJ, FBX, 3MF, STL, PLY, DAE, 3DS; Stiko only sends those over 100 MiB) take one route:
`mesh/build_mesh.mjs` reads the file with three.js 0.169's own loaders in Node (OBJ, PLY and DAE
through streaming versions generated from three's code by `mesh/gen/`, and 3MF, colours, textures and
materials included, through a hand-written streaming reader, `mesh/threemf_stream.mjs` with
`mesh/threemf_build.mjs`, which falls back to three's `ThreeMFLoader` for what it refuses; each builds the same scene), adds only what the viewer adds (STL drops its face normals and is welded; PLY gets
`computeVertexNormals()`; 3MF is stood upright), and writes the copy in layout v1
(`lib/model/meshCopy.ts`): the original materials, textures, groups, hidden flags, lights and cameras
are recorded in extras, and the viewer rebuilds the original's scene from them. Up to 1.5M triangles
the copy keeps the loader's objects as built; above, it is merged (dedup, flatten, weld, join, reorder).
Both are compressed losslessly (meshopt, no quantization). Limits: 12 minutes, 24 GiB of Node heap.
Exit 2 is `unreadable`, exit 3 `no displayable geometry`; anything else (an out-of-memory kill) is
transient. The log line holds counts only (`copy-worker: mesh copy {...}`).

**GLB and glTF files** (Stiko only sends those over 100 MiB) take `gltf/build_gltf.mjs`: the browser's own
tidy-up, `lib/model/optimizeGlb.ts` (the one the uploader runs on every GLB up to 100 MiB), made on the
server, then compressed losslessly (meshopt, no quantization). A `.gltf` must be one file, its buffers and
images `data:` URIs (a UTF-8 byte order mark at its start is dropped, as the browser's loader drops it). A
file already compressed with meshopt is decoded first, and one using `KHR_mesh_quantization` (gltfpack and
many exporters write it, and three's loader reads it with no decoder) is copied, its attributes made
float32 as it is read: the GPU's own decoding of normalized integers, as the glTF spec defines it, so what
is drawn is the same. Refused with exit 2 (`unreadable`): a file that is not glTF 2.0, one that needs a
buffer or image outside itself, one requiring any extension but `EXT_meshopt_compression` and
`KHR_mesh_quantization` (Draco, KTX2, GPU instancing, any unknown one), one that uses Draco or
`EXT_mesh_gpu_instancing` even where it does not require it, and a `.gltf` past V8's string limit (about
512 MiB). Also exit 2: a `.gltf`, or a meshopt-compressed, quantized or several-buffer file, that glTF
Transform cannot read, because those are read first, before the copy step. A plain GLB whose body glTF
Transform cannot read is not: it fails inside the copy step (`optimizeGlb`) with exit 1 (`writer failed:
<class>`), a crash that is retried and given up after 3 attempts, because a failure there cannot be told
apart from running out of memory. A `RangeError` while reading (an allocation that fails, or offsets past
the file's buffer) exits 1 as well: retried, not judged. Some verdicts fall on files browsers open today
(GPU instancing, a required WebP, AVIF or texture transform, a quantized copy over the cap, a timeout), so
a GLB or glTF file whose copy failed for good opens in the browser, as it did before copies, while it is
at most 210 MiB (`BROWSER_FALLBACK_MAX_BYTES`, `noCopyOutcome` in `lib/serverCopy.ts`), and shows "failed"
only above that. A mesh-format file whose copy failed for good shows "failed" at any size.

The copy keeps the file's parts (its named nodes, as the Parts panel lists them) up to `PARTS_LINE` ("The
part line", below); a file with more is joined across parts, as a file without names is, and its scene's
extras say `stikoParts: { dropped: true, count }`, so the Parts panel shows a note instead of a list.
Repeated meshes (every copy of a bolt drawing one shared mesh) each get a mesh of their own before that
join (`unshareMeshes` in `lib/model/fastDedup.ts`, their vertex data shared), because join is quadratic in
them (20,000 copies of one box: 19.7 s, 1.5 s with it, the same bytes); nodes join leaves alone (animated,
skinned, morph targets) keep sharing theirs, and the browser's tidy-up never does this. The copy also
keeps the original's centring box, as mesh copies do (`keepCentringBox` in `mesh/scene_to_glb.mjs`): the
viewer centres a model on the box of every vertex, and pins, measurements and markup are stored around
that centre, but the tidy-up's weld and join drop vertices nothing draws. The worker measures the
original's box first and, where the copy's falls short, appends up to two corner vertices that no triangle
names to one primitive (`centringVertices` in the counts). A copy may be bigger than its original (images
cannot shrink without changing the look, and a quantized file grows when its attributes become floats), so
this route's output cap is 520 MiB (`MAX_INPUT_BYTES`, the largest original the worker takes), not 400
MiB. Limits (12 minutes, 24 GiB of Node heap) and exit codes (2 `unreadable`, 3 `no displayable geometry`,
anything else transient) are the mesh route's: `copy_core.py` handles both Node routes in one helper. The
log line is `copy-worker: gltf copy {...}`: counts only, ten keys (`parts`, `droppedParts`,
`primitivesBefore`, `primitives`, `triangles`, `lineIndices`, `centringVertices`, `glbBytes`, `seconds`,
`peakRssGiB`). The copy is a plain GLB: no layout extras, no copy plugin needed.

Known limits of the GLB and glTF route:
- **A quantized original can outgrow the cap.** A dequantized copy is bigger than its quantized original.
  Measured 2026-12-18 from a 60 MiB `parts.glb` (make_big's terrain), quantized with glTF Transform's
  `quantize()` and compressed with meshopt, `EXTMeshoptCompression`'s `EncoderMethod.QUANTIZE` or
  `EncoderMethod.FILTER` (as `gltf/tests/gate.test.mjs` does): the quantized originals were 8.4 MB
  (QUANTIZE) and 4.4 MB (FILTER), and the copy was 2.5 times the first and 4.6 times the second; from a
  4 MiB `parts.glb` the ratios were lower, 2.2 and 3.7. So a gltfpack-style original over roughly 115 MiB
  (FILTER) to 210 MiB (QUANTIZE) can give a copy over 520 MiB, which is `too_large_output`: no copy, a
  lasting verdict. Up to 210 MiB the viewer then opens the original in the browser, as today; above, it
  shows "failed". Files heavier in textures or indices land lower.
- **The centring box is a walk of POSITION vertices** through the nodes' transforms (default scene), with
  no skin pose and no morph weights. A file whose default morph weights are not zero, or whose skin's rest
  pose differs from its bind pose, and which also has vertices nothing draws, can centre slightly
  differently from its original, so pins made on the original would sit slightly off.
- **The part line was measured once**, on one M1 Pro laptop, with a bench page that mounts no Parts panel.
  Its Click column is the time a click blocked the main thread (`clickBlockMs`: no stall), not the time
  to pick a part. Measure again on a slower machine before relying on 40,000 there.

How failures are handled:
- **Verdicts on the file** (too large, unreadable, no geometry, timeout, output too large, not a valid
  GLB) are reported and final. The viewer shows "failed", except for a GLB or glTF file of 210 MiB or less,
  which it opens in the browser.
- **Crashes and network errors** are not reported. The claim goes stale after 30 minutes, the next open
  retries, and a file is marked failed after 3 attempts. (A re-upload is a new file, with its own copy.)
- **The 25-minute job limit** is shorter than the phase limits added up (browser 3 min, OCP read 12, build
  4, PUT 10), so a file that needs every phase's full limit is killed by Modal at 25 minutes and handled
  like a crash above (nothing reported, the next open retries, given up after 3 attempts). The read and
  build phases end in a final `timeout` verdict, and a browser attempt that runs out hands over to the
  read, so converting takes at most 19 minutes (3 + 12 + 4): only a save still running near the end can
  reach 25. Copies were about 50 MB in the 2026-12-15 tests (the cap is 400 MiB), so that is a network
  fault, rightly retried. A whole-job deadline was considered and dropped (spec
  `docs/superpowers/specs/2026-12-15-large-cad-uploads-for-admins-design.md`).

## Files

| File | What |
|---|---|
| `app.py` | Modal app: `start` (web), `copy_job` (2 CPU, 32 GiB, 25 min, no secrets), `copy_bytes` + `fidelity` (the STEP / IGES / BREP gate), `mesh_gate` + `mesh_fidelity` (the mesh gate, which also takes GLB and glTF files) |
| `copy_core.py` | The job, free of Modal. Download, PUT and callback come from `cad-worker/worker_core.py`; the mesh and GLB / glTF routes share one exit-code helper |
| `cad_read.py` | OCP reader mirroring occt-import-js 0.0.23 |
| `build_glb.mjs` | The browser's converter and the app's GLB builder as a command (Node type stripping imports the app's `.ts`) |
| `fidelity.mjs` | Compares copies with the browser's own conversion |
| `mesh/` | The mesh route: `build_mesh.mjs` (the command), `read_mesh.mjs` (file → three's scene), `scene_to_glb.mjs` (scene → copy), the streaming loaders (3MF: `threemf_stream.mjs` reads, `threemf_build.mjs` builds, `object_keys.mjs` gives the loader's order of groups) and their generators (`gen/`, which also holds the gate's file maker `make_big.mjs` and the 3MF reader's memory check `read_peak.mjs`), and the gate's `compare_copy.mjs` (with `zip_directory.mjs`, which reads a zip's entry sizes from its central directory; it also compares GLB and glTF copies) |
| `gltf/` | The GLB and glTF route: `build_gltf.mjs` (the command) and `gltf_copy.mjs` (read and refuse, tidy up, keep the centring box, compress; the box walk is `mesh/scene_to_glb.mjs`'s) |

The image copies `lib/model/stepToGlb.ts`, `stepWireframe.ts` and `partTree.ts` when the worker is
deployed, and installs `occt-import-js@0.0.23`. **After changing any of them, or upgrading
occt-import-js in package.json (change the pin in `app.py` to match), redeploy the worker**, or the
copies will drift from what browsers make.

The image also copies lib/model/meshCopy.ts, buildEdges.ts and upAxis.ts, and installs three 0.169.0 and
the glTF Transform packages: redeploy after changing any of them, or after upgrading three in package.json
(change the pin in app.py to match), or mesh copies will drift from what browsers load.

It also copies lib/model/optimizeGlb.ts, fastDedup.ts and glbCopy.ts: redeploy after changing any of them,
or GLB and glTF copies will drift from the tidy-up browsers make of every GLB up to 100 MiB.

## Tests (no Modal)

```bash
python3 -m venv /tmp/copyw-venv && /tmp/copyw-venv/bin/pip install -r copy-worker/requirements-dev.txt
/tmp/copyw-venv/bin/python -m pytest -q cad-worker/tests/test_worker_core.py copy-worker/tests
node --test scripts/tests/copyWorker.test.mjs
(cd copy-worker && npm ci)          # linkedom, for the mesh tests
node --test copy-worker/mesh/tests/*.test.mjs
node --test copy-worker/gltf/tests/*.test.mjs   # the GLB and glTF route, and the gate's pieces on small files
```

## Fidelity gate

The gate compares copies made on Modal with what a browser makes of the same files. There are two: one
for STEP, IGES and BREP files (next) and one for mesh, GLB and glTF files ("Mesh files", below). Run each
before its formats are first switched on in `SERVER_COPY_FORMATS`, and again after the changes each one
lists. Also run both after ANY rebuild of the copy image, not only after a pin change: the image's
`npm install` has no lockfile, so a rebuild can pull different versions of the packages under the pinned
ones.

### STEP, IGES and BREP

Run it again after changing the occt-import-js or OCP pin, `cad_read.py` or the app's builder.

1. Put sample STEP, IGES and BREP files flat in one folder. The occt-import-js test files plus the NIST
   reference STEPs were used on 2026-12-13.
   Keep them at most 100 MiB: larger files take the OCP route by design.
2. From the repo root, run the normal route, then the OCP route on its own:

   ```bash
   modal run copy-worker/app.py::fidelity --samples DIR --out OUT
   node copy-worker/fidelity.mjs DIR OUT
   modal run copy-worker/app.py::fidelity --samples DIR --out OUT-OCP --ocp-only
   node copy-worker/fidelity.mjs DIR OUT-OCP
   ```

The normal route must print `"ok":true` for every file, each made by `path: browser`. On the OCP route
a different part tree blocks release. Bounding-box and triangle differences there are OpenCascade
8.0 meshing some surfaces differently from the browser's 7.6.1: on 2026-12-13 only
`conical-surface.step` differed (208 triangles against 286, one face unmeshed).

### Mesh files

Run it before switching any mesh format, `glb` or `gltf` on in `SERVER_COPY_FORMATS`. Also run it again
after changing anything under `copy-worker/mesh/` or `copy-worker/gltf/`, `lib/model/meshCopy.ts`,
`optimizeGlb.ts`, `fastDedup.ts` or `glbCopy.ts`, the three pin, or the glTF Transform pins.
The files are synthetic, written by `copy-worker/mesh/gen/` (`make_big.mjs`; for FBX, Blender's
`blender_fbx.py`: a seed grown by `fbx_tile.py`, and a textured FBX whose images it makes in code). Never
use customer files. Never use the spike's `gen_mesh.mjs` either: it tiles real exports.

```bash
G=<scratch folder>
mkdir -p $G/full
node copy-worker/mesh/gen/make_big.mjs obj-exact $G/full/exact.obj
node copy-worker/mesh/gen/make_big.mjs dae-exact $G/full/exact.dae
node copy-worker/mesh/gen/make_big.mjs 3mf-colour $G/full/colour.3mf
node copy-worker/mesh/gen/make_big.mjs 3mf-colour $G/full/colour-mid.3mf 150
for k in obj stl ply dae; do node copy-worker/mesh/gen/make_big.mjs $k $G/full/big.$k 300; done
node copy-worker/mesh/gen/make_big.mjs 3mf $G/full/big.3mf 150
node copy-worker/mesh/gen/make_big.mjs 3ds $G/full/big.3ds 200
node copy-worker/mesh/gen/make_big.mjs glb-parts $G/full/parts.glb 300
node copy-worker/mesh/gen/make_big.mjs glb-many $G/full/many.glb
node copy-worker/mesh/gen/make_big.mjs glb-textured $G/full/textured.glb 200
node copy-worker/mesh/gen/make_big.mjs gltf-big $G/full/big.gltf 400
node copy-worker/mesh/gen/make_big.mjs obj $G/seed.obj 4
/Applications/Blender.app/Contents/MacOS/Blender -b --factory-startup --python copy-worker/mesh/gen/blender_fbx.py -- $G/seed.obj $G/seed.fbx
cp $G/seed.fbx $G/full/exact.fbx   # the seed itself, 65,536 triangles: an exact FBX copy
/tmp/copyw-venv/bin/python copy-worker/mesh/gen/fbx_tile.py $G/seed.fbx $G/full/big.fbx 300   # numpy: the venv from "Tests"
/Applications/Blender.app/Contents/MacOS/Blender -b --factory-startup --python copy-worker/mesh/gen/blender_fbx.py -- $G/full/exact.obj $G/full/textured.fbx --textured
modal volume create stiko-mesh-gate
for f in $G/full/*; do modal volume put stiko-mesh-gate $f /$(basename $f); done   # rerun one file if a put fails
modal run --detach copy-worker/app.py::mesh_fidelity --samples $G/full --volume stiko-mesh-gate
modal volume delete stiko-mesh-gate
```

The files go on a Volume because a call argument over 2 MiB cannot reach `mesh_gate`: Modal keeps it in
its blob store, and `restrict_modal_access` stops the container asking Modal for it (a 401 on BlobGet).
The Volume is mounted for the gate's run only, so the deployed app never refers to it. `--detach` keeps
the app running if the laptop's connection drops; each `sent` line names its call, so its result can be
read afterwards with `modal.FunctionCall.from_id(id).get()`. Delete the Volume only after every line,
the verdict included, is in: a detached run's calls still read it.

That is 17 files (about 3.6 GB: the first 12 measured 2026-12-16, plus the 67 MiB of `colour-mid.3mf` and
about 1,090 MiB of GLB and glTF), so 17 lines and the verdict. `exact.obj`, `exact.dae`, `exact.fbx` and
`textured.fbx` get exact copies; `colour.3mf` (5.6M triangles), `colour-mid.3mf` (1,966,080 triangles)
and the seven mesh `big.*` files (not `big.gltf`) merged ones. The four GLB and glTF files get the
tidy-up's copies, and their lines say `"parts":{"expected":…,"markers":…,"dropped":…,"line":…}`.
Their sizes are worked out from `make_big.mjs` runs at small sizes, not from the full files: about
926,600 bytes a tile (925,728 of buffers plus about 850 of JSON), about 4,130 a part, and about 45 MiB
for each 4096 × 4096 PNG.
- `parts.glb` (about 300 MiB, 340 named parts in three colours, and one point light on a turned node under
  a turned parent, which the gate's lights check compares) and `big.gltf` (about 400 MiB of text: the same
  model in one base64 buffer) keep their parts: `markers` equals `expected` (340), `dropped` is null.
- `many.glb` (about 162 MiB, `PARTS_LINE` + 1,000 = 41,000 parts of 128 triangles) has more parts than a
  copy keeps: `markers` is 0 and `dropped` equals `expected` (41,000).
- `textured.glb` (about 231 MiB, five 4096 × 4096 PNGs, one per part) is mostly images, so its copy is
  close to its own size, well under this route's 520 MiB cap. Its `build.peakRssGiB` is the route's
  memory on images: glTF Transform's prune decodes every texture to find single-colour ones.
- `exact.fbx` is there for its node transforms, which an OBJ does not have: Blender leaves a turn of
  about 3.8e-8 rad on its models, which glTF Transform's writer once dropped (`exactNodeTransforms` in
  `scene_to_glb.mjs`). It is 1.4 MiB, so Stiko itself would never send it, but the gate runs the worker
  directly.
- `textured.fbx` (130 MiB, 1,474,560 triangles) is `exact.obj` with five materials per tile: three with
  images made in code and embedded (about 100 MB of PNG), a fourth using the first one's image again,
  and a plain colour.
- `exact.dae` (137 MiB, 1,474,560 triangles) has per-input indices, RGB and RGBA vertex colours, two or
  three materials per tile, quads, lines, two lights (one turned under a turned parent), and mirrored and
  turned nodes. Its one node marked hidden is drawn: none of three's seven loaders sets `visible = false`,
  so hidden objects are checked by the unit tests only.
- `colour.3mf` (108 MiB, model XML 442 MiB) is coloured and textured under the `m:` prefix, with a
  component object and mirrored and turned build items. The copy reads it through the streaming reader.
  three's own loader cannot: through linkedom it takes about 40 MB of heap per MiB of XML (measured at
  42, 81 and 162 MiB), and in the 2b-B gate run on Modal its read of this file died at about 8 GB with
  V8's `FATAL ERROR: invalid table size`, which no code can catch. So its comparison reads it with the
  streaming reader too (the reference rule below): its line checks the writer and the copy's restore at
  full size.
- `colour-mid.3mf` (67 MiB, model XML 152 MiB) is the same kind of file, made smaller. Its XML is under
  160 MiB, so three's own loader is its reference: its line compares the streaming reader's colours,
  textures and materials with the browser's own reading of a big file. Its line must say
  `"reference":"three"`: if it ever says `"stream"`, the reader was compared with itself and the line
  proves nothing. Measured on a laptop on 2026-12-17:
  - the reader alone, `node copy-worker/mesh/gen/read_peak.mjs <file.3mf>`, on `colour-mid.3mf` (66.9 MiB,
    model XML 151.7 MiB): 117 meshes, 1,966,080 triangles, 3.6 s, 0.6 GiB peak RSS;
  - the whole route on a generated file with 42.3 MiB of model XML (`make_big.mjs 3mf-colour <out> 40`,
    51.4 MiB): the copy was exact, 589,824 triangles, 33 objects, 19 materials and 1 texture, in 1.7 s at
    0.56 GiB; then the comparison with three's own loader as reference said `"ok":true`, with 17 of the 64
    rays hit and none mismatched, in 13.6 s at 1.58 GiB.

The four GLB and glTF lines are compared by `compareGltfCopy` (`compare_copy.mjs`) against three's own
reading of the original (`"reference":"three"`). The copy welds, joins and flattens by design, so objects
and crease edges are not compared; its checks are the sizes and boxes (including the box of every vertex,
which the viewer centres on), the triangle count, every drawn item, the materials, the parts, the lights
(in any order: a joined copy lists a light that sat under a parent last) and the 64 rays. Its blind spots,
none of which any of the four files has: morph targets (items are the base positions, while the boxes and
the rays see the default weights applied), TANGENT (no item hashes it), and which nodes carry the part
markers or under what names (only how many). GPU instancing is not one: the worker refuses it.

The last line is the verdict, `{'gate': 'PASS' | 'FAIL', 'files', 'passed', 'failed', 'failing': [names]}`
(`copy_core.gate_verdict`); the run exits 0 either way, so no line above it is lost.
Every line's `compare` must end `"ok": true`; a failing one names its failed checks in `"failed"`. A line
with `"error"` fails: a verdict on the file, or `"crashed"` with the error's class (a crash, an
out-of-memory kill or a timeout, in the copy, the comparison or Modal). Each line also records how long
the copy took and how much memory it used (`build.seconds`, `build.peakRssGiB`): a copy near 720 s or
24 GiB is a warning for larger real files. The gate has run on Modal (most recently on 2026-12-17, before
`colour-mid.3mf` and the four GLB and glTF files were added); no cost is recorded here, so read a run's
cost from Modal's usage. `compare_copy.mjs` documents each check.

Only two lines may say `"reference":"stream"`, where the worker's streaming reader stands in for three's
own loader, each with `"fallback":"size limit (model XML over 160 MiB)"`:
- `big.3mf`: its model XML is about 1.2 GB, which is also past V8's ~512 MiB string limit, so three's own
  loader could not hold it anyway (as a browser cannot).
- `colour.3mf`: its model XML is 442 MiB, under V8's string limit, but three's loader through linkedom
  needs about 40 MB of heap per MiB of XML and can die in a way no code can catch.

`compare_copy.mjs` does not try three's loader on a 3MF whose model part inflates to more than 160 MiB
(`MODEL_XML_LIMIT`). It reads that size from the zip's central directory before anything is inflated.
160 MiB is just under the largest size at which three-through-linkedom was measured to work (162 MiB). A
3MF whose zip directory does not give its model XML's size (not a zip, a ZIP64 directory, or a size left
to a ZIP64 field) counts as over it, with `"fallback":"size limit (model XML size unknown)"`; none of the
17 files is one, so no line may say that.

Those lines check the writer and the copy's restore, not the reader against three. Every other line must
say `"reference":"three"`. A stand-in for any other reason fails its line (`"failed":["reference"]`, with
the error's class in `"fallback"`): the reader would only be compared with itself.

## The part line

`PARTS_LINE` in `lib/model/glbCopy.ts` is the most parts a GLB or glTF copy keeps. A file with more gets a
copy joined across parts, as a file without names does, and its Parts panel shows one line, "This model
has too many parts to list them here." The line is the largest part count whose copy the viewer drew at 30
frames a second or more while orbiting and answered a click in under 150 ms. Measured 2026-12-18 on this
laptop (16 GB, Apple GPU), in Chrome on a production build, with the 2026-12-13 bench method
(`~/Desktop/stiko-large-samples/runner/bench.mjs`, which mounts the real viewer on a temporary page), on
copies of `make_big.mjs glb-many <parts>` made with `build_gltf.mjs --parts-line 1000000` (every part kept):

| Parts | Copy (MiB) | Opened in (s) | Orbit (fps) | Click (ms) |
|---|---|---|---|---|
| 5,000 | 9.0 | 0.8 | 59.7 | 0 |
| 10,000 | 18.1 | 1.1 | 59.8 | 0 |
| 20,000 | 36.4 | 1.4 | 59.7 | 0 |
| 40,000 | 72.9 | 2.6 | 58.2 | 0 |

So `PARTS_LINE` is 40,000. Measure again after changing how the viewer draws or picks parts.

## Secret and deploy

- **Modal secret `stiko-copy-worker`.**
  - `COPY_WORKER_SECRET`: the shared secret.
  - `WORKER_STORAGE_HOSTS=.r2.cloudflarestorage.com`
  - `WORKER_CALLBACK_HOSTS=app.stiko.design`
- **Deploy** from the repo root: `modal deploy copy-worker/app.py`. The `start` URL is printed.
  A deploy rebuilds the image, so after every one, rerun the STEP, IGES and BREP gate ("Fidelity gate"
  above) before relying on it: STEP copies are live, and the image's `npm install` has no lockfile.
- **Vercel** (Production, server-only, redeploy after changing):
  - `COPY_WORKER_URL`: the `start` URL.
  - `COPY_WORKER_SECRET`: the same value as in the Modal secret.
  - `SERVER_COPY_FORMATS=step,iges,brep`. The seven mesh formats (`obj`, `fbx`, `3mf`, `stl`, `ply`,
    `dae`, `3ds`) are added together once the mesh gate has run on Modal, keeping the STEP formats; a
    format whose gate line failed stays off. `glb` and `gltf` are added the same way once their four
    gate lines pass. `3dm` (Rhino) is ignored there
    (`parseServerCopyFormats` in `lib/serverCopy.ts`): the worker refuses it until its own build passes
    the gate, and lifting that is part of the Rhino route.
  - optional `COPY_MONTHLY_CAP` (default 1000). Start low, for example 150, for the first days (see Cost).
- Set the Modal workspace spending limit with both apps in mind (see Cost).
- **If the saved `COPY_WORKER_SECRET` value is gone** (the scratchpad file that held it was cleared), make
  a new value (for example `openssl rand -hex 32`) and overwrite the Modal secret with it BEFORE setting
  it on Vercel:

  ```bash
  modal secret create stiko-copy-worker --force COPY_WORKER_SECRET=<new value> WORKER_STORAGE_HOSTS=<storage hosts> WORKER_CALLBACK_HOSTS=<callback hosts>
  ```

  `<storage hosts>` and `<callback hosts>` are the values listed above.

## Rollback

Remove formats from `SERVER_COPY_FORMATS` (or unset it) and redeploy on Vercel. That is enough to stop
new copies: they stop being started, the browser goes back to keeping its own STEP, IGES and BREP
conversions, and a big mesh, GLB or glTF file with no copy opens in the browser. Copies already attached
keep opening in this viewer. STEP, IGES and BREP copies are ordinary GLBs at `converted_storage_key`; mesh
copies are not. GLB and glTF copies are ordinary GLBs too, but meshopt-compressed: a viewer without the
meshopt decoder (any deployment older than the 2b-B merge) cannot open them either, so the SQL below
detaches them with the mesh copies.

A mesh copy opens only in a viewer that has the copy plugin (`meshCopyPlugin` in `lib/model/meshCopy.ts`,
which `configureCopyLoader` registers for `ModelViewerInner`).
So never `git revert` the viewer while mesh copies are attached. A Vercel Instant Rollback, or a Promote
of ANY deployment older than this merge, is the same as reverting the viewer: its GLTFLoader has no
meshopt decoder, so every attached mesh copy fails to open. Before either, detach the mesh copies with
the SQL below. If a full revert is unavoidable, first detach them the same way (through the project's
usual `DATABASE_URL` procedure), so those files open as originals:

```sql
SELECT count(*) FROM files
WHERE converted_storage_key = storage_key || '.glb'
  AND lower(filename) ~ '\.(obj|fbx|3mf|stl|ply|dae|3ds|glb|gltf)$';

UPDATE files SET converted_storage_key = NULL, conversion_status = NULL, conversion_job_id = NULL
WHERE converted_storage_key = storage_key || '.glb'
  AND lower(filename) ~ '\.(obj|fbx|3mf|stl|ply|dae|3ds|glb|gltf)$';
```

Browser-made variants end in `.optimized.glb` and are left alone: that includes a small GLB's own browser
copy, which is never at `storage_key || '.glb'`, so it is never detached.

After a full revert (`git revert` of the merge), also stop the Modal app:
`modal app stop stiko-copy-worker`.

## Reset files a broken worker marked failed

A broken image (for example a converter that crashes on every file) produces transient failures:
nothing is reported, each claim goes stale, and after 3 attempts the start route marks the file
`failed`, which is final. It can also fail files by a verdict (for example `bad_glb`) on any attempt.
After fixing and redeploying the worker, reset the files of that window so the next open retries. This
is a manual step for the owner, run through the project's usual `DATABASE_URL` procedure. Replace
`2026-12-2%` with the UTC days of the incident (the claim's ISO time). `copy:_:` matches every attempt:
attempts are 1 to 3, a single digit, so `_` is safe.

The SQL catches files given up after 3 crashed or timed-out attempts, and files failed by a verdict on
any attempt. It also catches genuinely bad files, so run the SELECT first and judge the rows before the
UPDATE.

```sql
SELECT id, filename, conversion_job_id
FROM files
WHERE conversion_job_id LIKE 'copy:_:2026-12-2%'
  AND conversion_status = 'failed'
  AND converted_storage_key IS NULL;

UPDATE files SET conversion_status = NULL, conversion_job_id = NULL
WHERE conversion_job_id LIKE 'copy:_:2026-12-2%'
  AND conversion_status = 'failed'
  AND converted_storage_key IS NULL;
```

A row with both columns empty counts as never attempted, so the next open of each file starts a
fresh copy.

## Cost

Measured on Modal on 2026-12-13 (2 cores / 16 GiB): about $0.018 for the 600 MB synthetic STEP. At
32 GiB a container costs about $0.35 an hour:
- a typical STEP of a few MB is about $0.003;
- a 100 MB STEP is about $0.01;
- 1,000 copies a month typically cost $5–10. That is the typical cost, not a ceiling.

The ceiling is `COPY_MONTHLY_CAP` × 3 attempts × 25 minutes × about $0.35 an hour: about $440 a month
at the default cap of 1000 (about $66 at 150). It is reached only if every attempt runs to the
25-minute limit, for example a worker that hangs on every file.

The Modal workspace (`hello-63953`) is SHARED with the live CAD worker (`stiko-cad-worker`), and
`cad-worker/README.md` sets a workspace spending limit of about $30 a month. A runaway copy worker would
hit that limit and stop production CAD conversions too. So:
- choose the workspace spending limit with both apps in mind;
- start with a low `COPY_MONTHLY_CAP` (for example 150) for the first days. Even at 150 the ceiling
  (about $66) is above a $30 limit, so the workspace spending limit stays the hard stop.
