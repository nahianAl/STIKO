# Server copies of big OBJ, FBX, 3MF, STL, PLY, DAE, 3DS and Rhino files Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The four admins can upload OBJ, FBX, 3MF, STL, PLY, DAE and 3DS files up to 520 MiB (Rhino after its own check). Any such file over 100 MiB opens from a server-made GLB copy that looks and measures like the original, and the click index stops copying a whole mesh's points for every chunk.

**Architecture:** The rules (`lib/serverCopy.ts`) gain a second family of formats, `mesh`, copied only over 100 MiB. The copy worker on Modal gets a mesh route (`copy-worker/mesh/`). It reads the file with three.js's own loaders, or mechanically derived streaming versions of them. It then writes a GLB whose extras record the original materials, textures, groups and hidden flags, in a layout defined once in `lib/model/meshCopy.ts`. The viewer reads that layout back into the scene the original loader built. A big mesh file with no copy coming opens in the browser as today.

**Tech Stack:** Next.js 14 / React / three.js 0.169 (react-three-fiber), TypeScript run by Node's type stripping for tests (`node --test`), glTF Transform 4.4.2 + meshoptimizer 1.0.1, Python 3.12 worker on Modal, PGlite route harness.

## Global Constraints

Copied from the spec (`docs/superpowers/specs/2026-12-15-large-mesh-copies-design.md`). Every task's requirements include these.

- The eight mesh formats, by extension: `obj`, `fbx`, `3mf`, `stl`, `ply`, `dae`, `3ds`, `3dm`. Their labels: OBJ, FBX, 3MF, STL, PLY, DAE, 3DS, Rhino.
- Messages name formats in this fixed order: STEP, IGES, BREP, OBJ, FBX, 3MF, STL, PLY, DAE, 3DS, Rhino, joined "A, B and C".
- Families: `cad` (step, iges, brep) is copied at every size. `mesh` (the eight) is copied only when the file is over `MAX_MODEL_BYTES` (100 MiB = 104,857,600 bytes).
- The start route refuses a mesh-family file at or under 100 MiB with 400.
- The admins' limit is `LARGE_MODEL_BYTES` (520 MiB) for the formats switched on in `SERVER_COPY_FORMATS`. Everyone else's messages do not change.
- Admin message example: "STEP, IGES, BREP, OBJ, FBX, 3MF, STL, PLY, DAE, 3DS and Rhino files can be up to 500 MB. Other 3D files can be up to 100 MB."
- Waiting lines (2b-A, unchanged): "Preparing model…" / "Large files take a few minutes.".
- Failure lines (2b-A, unchanged): "This model is too large to open in the browser, and Stiko couldn't prepare a viewing copy." / "Try opening it again later, or download it."
- Mesh-family file over 100 MiB, when no copy is coming, opens the original in the browser as today. That means any of:
  - `disabled`;
  - `not-configured`;
  - `capped`;
  - `retry`;
  - a start request that fails outright.

  A `failed` copy shows the failure view. STEP / IGES / BREP keep 2b-A's behaviour.
- Copy layout v1, read and written only through `lib/model/meshCopy.ts`:
  - scene extras `stikoCopy` = `{version: 1, of, materials, textures}`;
  - mesh extras `stikoMaterials`, `stikoMaterialArray` and `stikoGroups`;
  - node extras `stikoHidden`, `stikoProps`, `stikoObject` (lights and cameras) and `stikoId` (a light's target);
  - material extras `stikoMaterial` (+ `stikoHidden`) for merged copies.

  This refines the spec's wording (`stikoCopyOf` on the scene, `stikoMaterial` on each material): the source format is `stikoCopy.of`, and exact copies name their material records per mesh, because one glTF primitive per object keeps the loader's groups. Task 12 updates the spec to match.
- `EDGE_MAX_TRIANGLES` = 1,500,000 (from `lib/model/buildEdges.ts`):
  - **At or under it ("exact"):** the loader's structure is kept as built, with no reorder.
  - **Over it ("merged"):** the steps are, in order:
    1. `fastDedup`
    2. `flatten({ cleanup: false })`
    3. `fastDedup`
    4. `unshareAccessors`
    5. `weld`
    6. `join({ keepNamed: false, cleanup: false })`
    7. `prune` (nodes, meshes, primitives, accessors only; `keepAttributes`, `keepIndices`, `keepExtras`)
    8. `reorder`

    `cleanup: false` because flatten's and join's own prune drops every empty node, and lights and light targets are empty nodes with extras. Line strips and loops are written as segments, because joined strips need `KHR_mesh_primitive_restart`, which GLTFLoader refuses. This refines the spec, and Task 12 updates the spec to match.
- Compression is lossless: no `quantize()`, and `EXT_meshopt_compression` uses `EncoderMethod.QUANTIZE` (no filters) on the original floats.
- STL copies drop per-face normals and are welded. PLY copies get `computeVertexNormals()`.
- 3MF and Rhino copies carry the viewer's upright turn themselves: the writer sets `root.rotation.x = Z_UP_TO_Y_UP_X_ROTATION` on the loaded root, exactly as `ModelViewerInner` does to a 3MF or Rhino original. The viewer decides its own turn from the URL's extension, so a `.glb` copy is never turned twice.
- Worker limits unchanged:
  - 520 MiB in (`MAX_INPUT_BYTES`);
  - 400 MiB out (`MAX_OUTPUT_BYTES`);
  - 1500 s per job, 32 GB;
  - single-use containers with `restrict_modal_access`.

  New: `MESH_TIMEOUT_S = 720`, and Node heap `--max-old-space-size=24576`.
- Worker verdicts, as in 2a:
  - `unreadable`;
  - `no displayable geometry`;
  - `too_large_output`;
  - `bad_glb`;
  - `timeout`.

  Any other failure (a crash, an out-of-memory kill) is transient: not reported, retried up to 3 attempts.
- The worker logs only the file id, the route and counts: never the filename, URLs, the token, or texture names from the file.
- Versions:
  - three 0.169.0;
  - `@gltf-transform/core`, `/extensions` and `/functions` 4.4.2;
  - meshoptimizer 1.0.1;
  - fflate 0.8.2;
  - linkedom 0.18.15;
  - Rhino probe only (Task 11): three's bundled rhino3dm.js 8.4.0; Python rhino3dm 8.6.1 (the closest with a Python 3.12 Linux wheel) and 9.2.0.
- Rhino (`3dm`) is NOT accepted by the worker in this plan. Task 11 is a probe that ends by stopping and asking the user. `3dm` must not be added to `SERVER_COPY_FORMATS` in production until its own build passes the gate.
- Fidelity gate tolerances:
  - exact copies: world positions within 1e-7 × model size, element by element;
  - merged copies: every drawn triangle, segment and point matched one to one, within 1e-6 × model size on each axis, with the same material, hidden flag, UV and colour bits, and 0 left over on either side. (The spec's two-grid multiset gives false mismatches where `join` rounds a part into another node's frame; Task 12 updates the spec.);
  - both: unit world normals within 1e-6 on each axis (`NORMAL_TOLERANCE`), except STL, whose copies drop normals on purpose;
  - triangle and material counts identical, and object counts for exact copies;
  - crease-edge segments identical up to 1.5M triangles;
  - ray-hit points within 1e-7 × size for exact copies, 1e-6 × size for merged copies (their positions are baked into world space).

  A failure is reported, never loosened by the implementer.
- Repo rules:
  - never `git add -A` or `git add .`: add files by name;
  - every commit ends with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`;
  - never read, copy or source `.env.local`;
  - only generated or public test files go to Modal;
  - nothing is deployed, pushed or run on Modal without the user's go.
- Commands (from the worktree root `/Users/user/Desktop/STIKO-large-mesh-copies`):
  - unit tests: `npm test` (Node 25 prints `ℹ pass N` / `ℹ fail 0`);
  - types: `npx tsc --noEmit -p .`;
  - lint: `npx next lint --file <path>`;
  - worker JS tests: `node --test copy-worker/mesh/tests/`;
  - worker Python tests: `/private/tmp/claude-501/s/420706267724/scratchpad/copyw-venv/bin/python -m pytest -q copy-worker/tests`. The system `python3` has no pytest.

## File structure

| File | Responsibility |
|---|---|
| `lib/serverCopy.ts` (modify) | Families, mesh formats, `wantsServerCopy`, `noCopyOutcome` |
| `lib/modelLimits.ts` (modify) | Message order and labels for the new formats |
| `app/api/files/[id]/server-copy/route.ts` (modify) | Accept mesh formats; refuse them at or under 100 MiB |
| `lib/uploadEngine.ts`, `lib/useUpload.ts` (modify) | Start a copy after upload only when `wantsServerCopy` |
| `lib/model/clickIndex.ts` (modify) | `chunkSource` sends only the chunk's own vertices (T2-x1) |
| `lib/model/meshCopy.ts` (new) | Copy layout v1: records, restore, GLTFLoader texture plugin. Used by worker and viewer |
| `lib/model/meshCopyTextures.ts` (new) | The browser's texture maker for the plugin |
| `lib/model/meshCopyLoader.ts` (new) | The viewer's GLTFLoader setup for copies (meshopt + plugin, once per loader) and `openedModel` |
| `copy-worker/mesh/three_env.mjs` (new) | three's loaders under Node: image stubs, DOMParser on demand |
| `copy-worker/mesh/gen/make_{obj,ply,dae}_stream.py`, `gen/regenerate.sh` (new) | Generators of the streaming loaders from three's own code |
| `copy-worker/mesh/{OBJ,PLY,Collada}LoaderStream.mjs` (generated) | Streaming versions of three's loaders |
| `copy-worker/mesh/{lines,dae_stream,threemf_stream}.mjs` (new) | Streaming readers' helpers |
| `copy-worker/mesh/read_mesh.mjs` (new) | File → the three scene the browser's loader builds |
| `copy-worker/mesh/describe.mjs` (new) | Scene summaries and the gate's item-by-item comparison (`drawnItems`, `unmatchedItems`, `orderedMismatches`) |
| `copy-worker/mesh/weld.mjs` (new) | STL copies: positions welded, normals dropped |
| `copy-worker/mesh/fastDedup.ts` (new) | Linear dedup + `unshareAccessors` for merged copies |
| `copy-worker/mesh/scene_to_glb.mjs` (new) | Scene → GLB copy, layout v1, exact or merged, lossless meshopt |
| `copy-worker/mesh/load_copy.mjs` (new) | Opens a copy in Node as the viewer does (GLTFLoader + meshopt + the copy plugin) |
| `copy-worker/mesh/build_mesh.mjs` (new) | CLI: `<format> <in> <out.glb>` → exit 0/2/3 |
| `copy-worker/mesh/compare_copy.mjs` (new) | Fidelity gate: original vs restored copy |
| `copy-worker/mesh/gen/make_big.mjs`, `gen/blender_fbx.py`, `gen/fbx_tile.py` (new) | Synthetic gate files of every format (Task 10) |
| `copy-worker/mesh/tests/fixtures.mjs`, `tests/scene_fixture.mjs` (new) | Small files of every format; one scene with every feature the writer handles |
| `copy-worker/mesh/tests/*.test.mjs` (new) | Worker JS tests |
| `copy-worker/package.json` (new) | The worker's own Node dependency (linkedom) for local runs |
| `copy-worker/copy_core.py`, `copy-worker/app.py`, `copy-worker/README.md` (modify) | Mesh route, image, docs |
| `components/viewers/ModelViewerInner.tsx` (modify) | Open copies as their original format |
| `components/viewers/useServerCopy.ts`, `ViewerContainer.tsx`, `app/portal/[id]/page.tsx` (modify) | Which files wait; browser fallback |
| `scripts/tests/meshCopyLoader.test.mjs` (new) | The viewer's loader setup and `openedModel` |
| `docs/superpowers/specs/2026-12-15-large-mesh-copies-design.md` (modify, Task 12) | The spec brought up to date with the plan's refinements |
| Outside the repo: `~/Desktop/stiko-large-samples/{mesh-copy-harness,mesh-limits-harness,rhino-probe}/` | Route harnesses (Task 2) and the Rhino probe (Task 11) |

---

### Task 1: Rules: mesh formats, families, wanting a copy, no-copy outcome

**Files:**
- Modify: `lib/serverCopy.ts`
- Modify: `lib/modelLimits.ts`
- Test: `scripts/tests/serverCopy.test.mjs`, `scripts/tests/modelLimits.test.mjs`

**Interfaces:**
- Consumes: `occtFormatOf` and `OcctFormat` from `lib/storageKeys.ts`; `extensionOf` and `MAX_MODEL_BYTES` from `lib/fileFormats.ts`.
- Produces (later tasks rely on these exact names):
  - `MESH_COPY_FORMATS: readonly ['obj','fbx','3mf','stl','ply','dae','3ds','3dm']`
  - `type MeshCopyFormat`, `type ServerCopyFormat = OcctFormat | MeshCopyFormat`, `type CopyFamily = 'cad' | 'mesh'`
  - `SERVER_COPY_FORMAT_ORDER: readonly ServerCopyFormat[]`
  - `serverCopyFormatOf(filename): ServerCopyFormat | null` (now includes the mesh formats)
  - `copyFamilyOf(format: ServerCopyFormat): CopyFamily`
  - `wantsServerCopy(filename: string, fileSize: number): boolean`
  - `noCopyOutcome(filename: string, ok: boolean, body: CopyStatusBody | null): 'failed' | 'browser'`
  - `skipsBrowser` keeps its signature and now covers the mesh formats.

- [ ] **Step 1: Write the failing tests**

In `scripts/tests/serverCopy.test.mjs`, extend the import list with `MESH_COPY_FORMATS, SERVER_COPY_FORMAT_ORDER, copyFamilyOf, noCopyOutcome, wantsServerCopy`. Replace the test `'the formats are STEP, IGES and BREP, by extension'` with:

```js
test('the formats are STEP, IGES, BREP and the eight mesh formats, by extension', () => {
  for (const [name, format] of [
    ['a.STEP', 'step'], ['a.stp', 'step'], ['b.igs', 'iges'], ['b.IGES', 'iges'], ['c.brep', 'brep'],
    ['m.obj', 'obj'], ['m.FBX', 'fbx'], ['m.3mf', '3mf'], ['m.stl', 'stl'], ['m.ply', 'ply'],
    ['m.dae', 'dae'], ['m.3DS', '3ds'], ['m.3dm', '3dm'],
    ['d.glb', null], ['d.gltf', null], ['e.sldprt', null], ['x.constructor', null], ['noext', null], ['.obj', null],
  ]) {
    assert.equal(serverCopyFormatOf(name), format, name);
    assert.equal(isServerCopyFilename(name), format !== null, name);
  }
  assert.deepEqual([...MESH_COPY_FORMATS], ['obj', 'fbx', '3mf', 'stl', 'ply', 'dae', '3ds', '3dm']);
  assert.deepEqual([...SERVER_COPY_FORMAT_ORDER], ['step', 'iges', 'brep', 'obj', 'fbx', '3mf', 'stl', 'ply', 'dae', '3ds', '3dm']);
});

test('families: STEP, IGES and BREP are cad; the eight are mesh', () => {
  for (const f of ['step', 'iges', 'brep']) assert.equal(copyFamilyOf(f), 'cad', f);
  for (const f of MESH_COPY_FORMATS) assert.equal(copyFamilyOf(f), 'mesh', f);
});

test('a cad file wants a copy at every size; a mesh file only over 100 MiB', () => {
  const MIB = 1024 * 1024;
  for (const name of ['a.step', 'b.igs', 'c.brep']) {
    assert.equal(wantsServerCopy(name, 1), true, name);
    assert.equal(wantsServerCopy(name, 300 * MIB), true, name);
  }
  for (const name of ['m.obj', 'm.fbx', 'm.3mf', 'm.stl', 'm.ply', 'm.dae', 'm.3ds', 'm.3dm']) {
    assert.equal(wantsServerCopy(name, 100 * MIB), false, name);
    assert.equal(wantsServerCopy(name, 100 * MIB + 1), true, name);
  }
  for (const name of ['d.glb', 'e.sldprt', 'f.pdf']) assert.equal(wantsServerCopy(name, 300 * MIB), false, name);
});

test('no copy coming: cad files fail; mesh files open in the browser unless their copy failed for good', () => {
  const failed = { conversionStatus: 'failed', convertedStorageKey: null };
  const capped = { conversionStatus: null, convertedStorageKey: null, reason: 'capped' };
  const disabled = { conversionStatus: null, convertedStorageKey: null, reason: 'disabled' };
  assert.equal(noCopyOutcome('a.step', true, failed), 'failed');
  assert.equal(noCopyOutcome('a.step', false, disabled), 'failed');
  assert.equal(noCopyOutcome('a.step', false, null), 'failed');
  assert.equal(noCopyOutcome('m.obj', true, failed), 'failed');
  assert.equal(noCopyOutcome('m.obj', true, capped), 'browser');
  assert.equal(noCopyOutcome('m.obj', false, disabled), 'browser');
  assert.equal(noCopyOutcome('m.obj', false, { conversionStatus: null, convertedStorageKey: null, reason: 'retry' }), 'browser');
  assert.equal(noCopyOutcome('m.obj', false, null), 'browser');
  assert.equal(noCopyOutcome('m.stl', false, failed), 'browser'); // not an answer from the route: no verdict
});
```

In the same file, in the `skipsBrowser` test, change the line `for (const name of ['d.glb', 'e.obj', 'f.pdf', 'g.sldprt']) {` to `for (const name of ['d.glb', 'f.pdf', 'g.sldprt']) {`. Directly after that loop's closing brace, add:

```js
    for (const name of ['e.obj', 'e.stl', 'e.3mf', 'e.3dm']) {
      assert.equal(skipsBrowser(name, 100 * MIB + 1, null), true, name);
      assert.equal(skipsBrowser(name, 100 * MIB, null), false, name);
      assert.equal(skipsBrowser(name, 300 * MIB, 'k.glb'), false, name);
    }
```

Add to the `parseServerCopyFormats` test (after the last `assert.deepEqual` in it):

```js
  assert.deepEqual(parseServerCopyFormats('obj, FBX;3mf|stl ply dae 3ds 3dm'), ['obj', 'fbx', '3mf', 'stl', 'ply', 'dae', '3ds', '3dm']);
  assert.deepEqual(parseServerCopyFormats('glb,gltf,rhino'), []);
```

In `scripts/tests/modelLimits.test.mjs`, add at the end:

```js
test('mesh formats get the large limit only when switched on, and the message names them in order', () => {
  const MESH = 'step,iges,brep,obj,fbx,3mf,stl,ply,dae,3ds,3dm';
  const all = uploadLimitsFor('admin@example.com', LIST, MESH);
  assert.deepEqual(all.largeModelFormats, ['step', 'iges', 'brep', 'obj', 'fbx', '3mf', 'stl', 'ply', 'dae', '3ds', '3dm']);
  for (const name of ['m.obj', 'm.fbx', 'm.3mf', 'm.stl', 'm.ply', 'm.dae', 'm.3ds', 'm.3dm']) {
    assert.equal(modelLimitFor(name, all), LARGE_MODEL_BYTES, name);
  }
  assert.equal(modelLimitFor('d.glb', all), MAX_MODEL_BYTES);
  assert.equal(
    tooLargeMessage(all),
    'STEP, IGES, BREP, OBJ, FBX, 3MF, STL, PLY, DAE, 3DS and Rhino files can be up to 500 MB. Other 3D files can be up to 100 MB.'
  );
  const some = uploadLimitsFor('admin@example.com', LIST, '3dm stl step');
  assert.deepEqual(some.largeModelFormats, ['step', 'stl', '3dm']);
  assert.equal(tooLargeMessage(some), 'STEP, STL and Rhino files can be up to 500 MB. Other 3D files can be up to 100 MB.');
  assert.equal(modelLimitFor('m.obj', some), MAX_MODEL_BYTES);
  assert.deepEqual(parseUploadLimits({ maxModelBytes: MAX_MODEL_BYTES, largeModelBytes: LARGE_MODEL_BYTES, largeModelFormats: ['3dm', 'obj', 'step'] }).largeModelFormats, ['step', 'obj', '3dm']);
  assert.equal(tooLargeMessage(uploadLimitsFor('someone@example.com', LIST, MESH)), '3D files can be up to 100 MB.');
});
```

(`LIST`, `LARGE_MODEL_BYTES`, `MAX_MODEL_BYTES`, `uploadLimitsFor`, `modelLimitFor`, `tooLargeMessage` and `parseUploadLimits` are already imported or defined at the top of that file. If `parseUploadLimits` is not in its import list, add it.)

- [ ] **Step 2: Run the tests to see them fail**

Run: `node --test scripts/tests/serverCopy.test.mjs scripts/tests/modelLimits.test.mjs`
Expected: FAIL. Imports of `MESH_COPY_FORMATS` etc. are undefined (`SyntaxError: The requested module ... does not provide an export named 'MESH_COPY_FORMATS'`).

- [ ] **Step 3: Implement the rules in `lib/serverCopy.ts`**

Replace the top of the file, from `import { occtFormatOf, type OcctFormat } from './storageKeys.ts';` down to the end of `parseServerCopyFormats`, with:

```ts
import { occtFormatOf, type OcctFormat } from './storageKeys.ts';
import {
  capLikePattern,
  claimDecision,
  claimIdFor,
  monthlyCap,
  parseClaim,
  type ClaimDecision,
  type ClaimRules,
  type ConversionStatus,
} from './cadConversion.ts';
import { MAX_MODEL_BYTES, extensionOf } from './fileFormats.ts';

/**
 * Server viewing copies: a file gets a GLB made once by the copy worker (copy-worker/, on Modal),
 * stored as its converted_storage_key, so no browser has to convert or parse it on every open.
 * Two families:
 *   cad   STEP, IGES, BREP: copied at every size (spec 2026-12-13-step-server-copies-design.md)
 *   mesh  OBJ, FBX, 3MF, STL, PLY, DAE, 3DS, Rhino: copied only over MAX_MODEL_BYTES, the files a
 *         browser is never given (spec 2026-12-15-large-mesh-copies-design.md)
 *
 * Every rule lives here, pure, so the start and callback routes, the uploader and the viewer share
 * one definition and `node --test` covers it. Relative imports only (tested by node --test).
 */

/** The formats without a Parts panel, by extension. Rhino's label is "Rhino" (lib/modelLimits.ts). */
export const MESH_COPY_FORMATS = ['obj', 'fbx', '3mf', 'stl', 'ply', 'dae', '3ds', '3dm'] as const;
export type MeshCopyFormat = (typeof MESH_COPY_FORMATS)[number];
export type ServerCopyFormat = OcctFormat | MeshCopyFormat;
export type CopyFamily = 'cad' | 'mesh';

/** Every server-copy format, in the order messages name them. */
export const SERVER_COPY_FORMAT_ORDER: readonly ServerCopyFormat[] = ['step', 'iges', 'brep', ...MESH_COPY_FORMATS];

const MESH_SET: ReadonlySet<string> = new Set(MESH_COPY_FORMATS);

/** 'a.stp' → 'step', 'b.igs' → 'iges', 'c.brep' → 'brep', 'd.OBJ' → 'obj', …; null for anything else. */
export function serverCopyFormatOf(filename: string): ServerCopyFormat | null {
  const occt = occtFormatOf(filename);
  if (occt) return occt;
  const ext = extensionOf(filename);
  return MESH_SET.has(ext) ? (ext as MeshCopyFormat) : null;
}

export function isServerCopyFilename(filename: string): boolean {
  return serverCopyFormatOf(filename) !== null;
}

export function copyFamilyOf(format: ServerCopyFormat): CopyFamily {
  return MESH_SET.has(format) ? 'mesh' : 'cad';
}

/**
 * Whether this file gets a server copy at all: every STEP / IGES / BREP file, and a mesh-format file
 * over MAX_MODEL_BYTES. The one question the viewer, the uploader and the start route ask.
 */
export function wantsServerCopy(filename: string, fileSize: number): boolean {
  const format = serverCopyFormatOf(filename);
  if (!format) return false;
  return copyFamilyOf(format) === 'cad' || fileSize > MAX_MODEL_BYTES;
}

/**
 * SERVER_COPY_FORMATS, e.g. 'step,iges,brep,obj': lenient about separators and case. Only the
 * canonical names count; anything else is dropped. Unset or empty is off.
 */
export function parseServerCopyFormats(value: string | undefined): ServerCopyFormat[] {
  const formats: ServerCopyFormat[] = [];
  for (const part of (value ?? '').toLowerCase().split(/[\s,;|]+/)) {
    const format = SERVER_COPY_FORMAT_ORDER.find((f) => f === part);
    if (format && !formats.includes(format)) formats.push(format);
  }
  return formats;
}
```

Replace the doc comment above `skipsBrowser` with:

```ts
/**
 * A server-copy format over MAX_MODEL_BYTES with no copy yet: the browser never tries it (only the
 * admins can upload one now; older uploads predate the limit), and the viewer waits for the server
 * copy instead. By format alone, whether or not copies are switched on: the browser cannot read
 * SERVER_COPY_FORMATS, and the start route says when no copy is coming (see noCopyOutcome).
 */
```

After `copyExpected`, add:

```ts
/**
 * For a file the browser skips, when the start route says no copy is coming. 'failed' shows the
 * failure view. 'browser' opens the original in the browser, as before copies existed.
 *
 * A STEP / IGES / BREP file always fails: the browser cannot convert it at this size. A mesh-format
 * file fails only when the route answered that its copy failed for good (200, status 'failed', no
 * reason). Switched off, not configured, over the cap, a worker that could not start, or no answer
 * at all opens the original, which is what happened to it before copies existed.
 */
export function noCopyOutcome(filename: string, ok: boolean, body: CopyStatusBody | null): 'failed' | 'browser' {
  const format = serverCopyFormatOf(filename);
  if (!format || copyFamilyOf(format) === 'cad') return 'failed';
  return ok && body?.conversionStatus === 'failed' && !body.reason ? 'failed' : 'browser';
}
```

Delete the now-unused line `const FORMATS: readonly ServerCopyFormat[] = ['step', 'iges', 'brep'];` if it is still there.

- [ ] **Step 4: Update `lib/modelLimits.ts`**

Change the import line to:

```ts
import { SERVER_COPY_FORMAT_ORDER, parseServerCopyFormats, serverCopyFormatOf, type ServerCopyFormat } from './serverCopy.ts';
```

Replace the two lines `const ORDER ...` and `const NAMES ...` with:

```ts
const ORDER = SERVER_COPY_FORMAT_ORDER;
const NAMES: Record<ServerCopyFormat, string> = {
  step: 'STEP', iges: 'IGES', brep: 'BREP',
  obj: 'OBJ', fbx: 'FBX', '3mf': '3MF', stl: 'STL', ply: 'PLY', dae: 'DAE', '3ds': '3DS', '3dm': 'Rhino',
};
```

In the `UploadLimits` interface, change the comment `/** The formats largeModelBytes applies to, in the order STEP, IGES, BREP. */` to `/** The formats largeModelBytes applies to, in SERVER_COPY_FORMAT_ORDER (STEP, IGES, BREP, OBJ, … Rhino). */`. In the file's top comment, change `for the formats the server makes viewing copies of (SERVER_COPY_FORMATS)` to `for the formats the server makes viewing copies of (SERVER_COPY_FORMATS: STEP, IGES, BREP and, from 2b-B, OBJ, FBX, 3MF, STL, PLY, DAE, 3DS, Rhino)`.

- [ ] **Step 5: Run the tests and the whole suite**

Run: `node --test scripts/tests/serverCopy.test.mjs scripts/tests/modelLimits.test.mjs && npm test 2>&1 | grep -E "^ℹ (tests|pass|fail)" && npx tsc --noEmit -p . && echo TSC-CLEAN`
Expected: both files pass. `npm test` shows `ℹ fail 0`, and the output ends with `TSC-CLEAN`.

If tsc reports `useServerCopy.ts`, `useUpload.ts` or the start route, that is expected only if they used the old type narrowly. Fix only type errors (no behaviour change); Tasks 2 and 9 change their behaviour.

- [ ] **Step 6: Commit**

```bash
git add lib/serverCopy.ts lib/modelLimits.ts scripts/tests/serverCopy.test.mjs scripts/tests/modelLimits.test.mjs
git commit -m "feat(copies): mesh formats join the server-copy rules, copied only over 100 MiB

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 2: Server: the start route and the uploader ask `wantsServerCopy`

**Files:**
- Modify: `app/api/files/[id]/server-copy/route.ts`
- Modify: `lib/uploadEngine.ts:55` and `lib/uploadEngine.ts:329`
- Modify: `lib/useUpload.ts:8` and `lib/useUpload.ts:24-41`
- Test: `scripts/tests/uploadEngine.test.mjs`, plus a route harness outside the repo: `/Users/user/Desktop/stiko-large-samples/mesh-copy-harness` and `/Users/user/Desktop/stiko-large-samples/mesh-limits-harness`

**Interfaces:**
- Consumes (Task 1): `isServerCopyFilename`, `wantsServerCopy`, `serverCopyEnabled`.
- Produces: `afterRegistered: (fileId: string, filename: string, bytes: number) => void` in the upload engine's environment.

- [ ] **Step 1: Build the two route harnesses (outside the repo)**

```bash
S=/Users/user/Desktop/stiko-large-samples
mkdir -p $S/mesh-copy-harness $S/mesh-limits-harness
cp $S/copy-harness/{hooks.mjs,register.mjs,setup.mjs,package.json,start.test.mjs,callback.test.mjs} $S/mesh-copy-harness/
cp -R $S/copy-harness/stubs $S/mesh-copy-harness/stubs
cp $S/limits-harness/{hooks.mjs,register.mjs,setup.mjs,package.json,limits.test.mjs} $S/mesh-limits-harness/
cp -R $S/limits-harness/stubs $S/mesh-limits-harness/stubs
sed -i '' "s#/Users/user/Desktop/STIKO-step-copies#/Users/user/Desktop/STIKO-large-mesh-copies#; s#/Users/user/Desktop/STIKO-large-cad-admins#/Users/user/Desktop/STIKO-large-mesh-copies#" \
  $S/mesh-copy-harness/hooks.mjs $S/mesh-copy-harness/setup.mjs $S/mesh-limits-harness/hooks.mjs $S/mesh-limits-harness/setup.mjs
grep -h "const REPO" $S/mesh-copy-harness/*.mjs $S/mesh-limits-harness/*.mjs
(cd $S/mesh-copy-harness && npm install --no-audit --no-fund)
ln -s ../mesh-copy-harness/node_modules $S/mesh-limits-harness/node_modules
```

Expected: every `const REPO` line names `/Users/user/Desktop/STIKO-large-mesh-copies`, and `npm install` adds `@electric-sql/pglite`.

In `$S/mesh-copy-harness/setup.mjs`, make `insertFile` take a size. Replace the `insertFile` function with:

```js
export async function insertFile(id, over = {}) {
  const r = {
    filename: 'part.step', storage_key: `k/${id}/part.step`, conversion_status: null,
    conversion_job_id: null, converted_storage_key: null, uploaded_by: 'u1', file_size: 1000, ...over,
  };
  await globalThis.__pg.query(
    `INSERT INTO files (id, version_id, filename, storage_key, file_size, file_type, conversion_status,
       conversion_job_id, converted_storage_key, uploaded_by)
     VALUES ($1, 'v1', $2, $3, $8, 'model', $4, $5, $6, $7)`,
    [id, r.filename, r.storage_key, r.conversion_status, r.conversion_job_id, r.converted_storage_key, r.uploaded_by, r.file_size]
  );
}
```

Run the copied tests unchanged against the new worktree to prove the harness works:

Run: `cd /Users/user/Desktop/stiko-large-samples/mesh-copy-harness && node --import ./register.mjs --test start.test.mjs callback.test.mjs 2>&1 | grep -E "^ℹ (pass|fail)"`
Expected: `ℹ fail 0`.

Run: `cd /Users/user/Desktop/stiko-large-samples/mesh-limits-harness && node --import ./register.mjs --test limits.test.mjs 2>&1 | grep -E "^ℹ (pass|fail)"`
Expected: `ℹ pass 14`, `ℹ fail 0`.

- [ ] **Step 2: Write the failing harness tests**

Create `/Users/user/Desktop/stiko-large-samples/mesh-copy-harness/mesh.test.mjs`:

```js
import { test, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { REPO, baseEnv, freshDb, insertFile, row, signIn, workerCalls } from './setup.mjs';

const MIB = 1024 * 1024;
let POST;
before(async () => {
  await freshDb();
  baseEnv();
  signIn();
  ({ POST } = await import(`${REPO}/app/api/files/[id]/server-copy/route.ts`));
});
beforeEach(() => {
  process.env.SERVER_COPY_FORMATS = 'step,iges,brep,obj,fbx,3mf,stl,ply,dae,3ds';
});

async function start(id) {
  const res = await POST(new Request(`https://app.stiko.design/api/files/${id}/server-copy`, { method: 'POST' }), { params: { id } });
  return { status: res.status, body: await res.json() };
}
const callsFor = (id) => workerCalls.filter((c) => c.body.fileId === id);

test('a big OBJ is claimed and sent to the worker under its own name', async () => {
  await insertFile('m1', { filename: 'scan.obj', storage_key: 'k/m1/scan.obj', file_size: 200 * MIB });
  const { status, body } = await start('m1');
  assert.equal(status, 200);
  assert.deepEqual(body, { conversionStatus: 'processing', convertedStorageKey: null });
  assert.match((await row('m1')).conversion_job_id, /^copy:1:/);
  const [call] = callsFor('m1');
  assert.equal(call.body.filename, 'scan.obj');
  assert.equal(call.body.targetUrl, 'https://acct.r2.cloudflarestorage.com/k/m1/scan.obj.glb?put');
});

test('every mesh format over 100 MiB is taken', async () => {
  for (const ext of ['fbx', '3mf', 'stl', 'ply', 'dae', '3ds']) {
    const id = `big-${ext}`;
    await insertFile(id, { filename: `m.${ext}`, storage_key: `k/${id}/m.${ext}`, file_size: 100 * MIB + 1 });
    const { status } = await start(id);
    assert.equal(status, 200, ext);
    assert.equal(callsFor(id).length, 1, ext);
  }
});

test('a mesh file at or under 100 MiB: 400, no claim, no job', async () => {
  await insertFile('m2', { filename: 'small.stl', storage_key: 'k/m2/small.stl', file_size: 100 * MIB });
  const { status, body } = await start('m2');
  assert.equal(status, 400);
  assert.match(body.error, /over 100 MB/);
  const r = await row('m2');
  assert.equal(r.conversion_status, null);
  assert.equal(r.conversion_job_id, null);
  assert.equal(callsFor('m2').length, 0);
});

test('a mesh format switched off: 503 disabled, row untouched', async () => {
  process.env.SERVER_COPY_FORMATS = 'step,iges,brep';
  await insertFile('m3', { filename: 'big.fbx', storage_key: 'k/m3/big.fbx', file_size: 300 * MIB });
  const { status, body } = await start('m3');
  assert.equal(status, 503);
  assert.equal(body.reason, 'disabled');
  assert.equal((await row('m3')).conversion_job_id, null);
});

test('a small STEP file is still claimed at any size', async () => {
  await insertFile('s9', { file_size: 1000 });
  assert.equal((await start('s9')).status, 200);
});

test('GLB and glTF are not copied: 400', async () => {
  await insertFile('g1', { filename: 'a.glb', storage_key: 'k/g1/a.glb', file_size: 300 * MIB });
  assert.equal((await start('g1')).status, 400);
});
```

Append to the end of `/Users/user/Desktop/stiko-large-samples/mesh-copy-harness/callback.test.mjs` (it uses that file's own `claimed`, `callback` and `row` helpers; `claimed(id, over)` passes `over` to `insertFile`):

```js
test('a big OBJ copy attaches as the original key plus .glb', async () => {
  const { ok } = await claimed('c-obj', { filename: 'scan.obj', storage_key: 'k/c-obj/scan.obj', file_size: 200 * 1024 * 1024 });
  globalThis.__objects['k/c-obj/scan.obj.glb'] = 1234;
  const { status, body } = await callback(ok());
  assert.equal(status, 200);
  assert.deepEqual(body, { ok: true });
  const r = await row('c-obj');
  assert.equal(r.conversion_status, 'completed');
  assert.equal(r.converted_storage_key, 'k/c-obj/scan.obj.glb');
});
```

Append to the end of `/Users/user/Desktop/stiko-large-samples/mesh-limits-harness/limits.test.mjs` (it uses that file's own `askPresign`, `refused`, `ADMIN_MESSAGE`, `OTHER_MESSAGE` and `NORMAL`, and `setEnv`, `signIn`, `OTHER` and `MIB` from `setup.mjs`, which the file already imports; `beforeEach` resets the settings and signs in the admin):

```js
test('presign: an admin may upload a 300 MiB OBJ only while obj copies are switched on', async () => {
  setEnv({ SERVER_COPY_FORMATS: 'step,iges,brep,obj' });
  assert.equal((await askPresign('scan.obj', 300 * MIB)).status, 200);
  setEnv({ SERVER_COPY_FORMATS: 'step,iges,brep' });
  refused(await askPresign('scan.obj', 300 * MIB), ADMIN_MESSAGE, NORMAL);
});

test('presign: with obj switched on, the admin message names OBJ', async () => {
  setEnv({ SERVER_COPY_FORMATS: 'step,iges,brep,obj' });
  refused(
    await askPresign('huge.obj', 600 * MIB),
    'STEP, IGES, BREP and OBJ files can be up to 500 MB. Other 3D files can be up to 100 MB.',
    545_259_520
  );
});

test('presign: someone off the list is refused a 300 MiB OBJ even with obj switched on', async () => {
  setEnv({ SERVER_COPY_FORMATS: 'step,iges,brep,obj' });
  signIn(OTHER);
  refused(await askPresign('scan.obj', 300 * MIB), OTHER_MESSAGE, NORMAL);
});
```

- [ ] **Step 3: Run the harness tests to see the new ones fail**

Run: `cd /Users/user/Desktop/stiko-large-samples/mesh-copy-harness && node --import ./register.mjs --test mesh.test.mjs 2>&1 | grep -E "^not ok|^ℹ (pass|fail)"`
Expected: `a mesh file at or under 100 MiB: 400, …` fails, because today the route claims it. `a big OBJ …` passes already (Task 1 made OBJ a copy format). If any other test fails, read why before continuing.

Run: `cd /Users/user/Desktop/stiko-large-samples/mesh-copy-harness && node --import ./register.mjs --test callback.test.mjs 2>&1 | grep -E "^not ok|^ℹ (pass|fail)"` and `cd /Users/user/Desktop/stiko-large-samples/mesh-limits-harness && node --import ./register.mjs --test limits.test.mjs 2>&1 | grep -E "^not ok|^ℹ (pass|fail)"`
Expected: both `ℹ fail 0`. Task 1 already made these pass; they pin the behaviour so a later change cannot lose it.

- [ ] **Step 4: Make the start route refuse small mesh files**

In `app/api/files/[id]/server-copy/route.ts`:

1. Add `wantsServerCopy` to the import from `@/lib/serverCopy`.
2. In the `Row` type, add `fileSize: string | number;`.
3. In the SELECT, add `file_size AS "fileSize",` after `filename,`.
4. Replace

```ts
  if (!isServerCopyFilename(file.filename)) {
    return NextResponse.json({ error: 'Not a STEP, IGES or BREP file' }, { status: 400 });
  }
```

with

```ts
  if (!isServerCopyFilename(file.filename)) {
    return NextResponse.json({ error: 'Not a format Stiko makes viewing copies of' }, { status: 400 });
  }
  // OBJ, FBX, 3MF, STL, PLY, DAE, 3DS and Rhino files are copied only over 100 MB: smaller ones open
  // in the browser. The viewer never asks for one; refusing protects the monthly cap.
  if (!wantsServerCopy(file.filename, Number(file.fileSize))) {
    return NextResponse.json({ error: 'Only files over 100 MB of this format get a viewing copy' }, { status: 400 });
  }
```

If the existing harness test `not a STEP, IGES or BREP file: 400` asserts the old error text, change only that assertion's text to `'Not a format Stiko makes viewing copies of'`.

- [ ] **Step 5: The uploader starts a copy only when one is wanted**

In `lib/uploadEngine.ts`, change the environment type line

```ts
  afterRegistered: (fileId: string, filename: string) => void;
```

to

```ts
  afterRegistered: (fileId: string, filename: string, bytes: number) => void;
```

and the call `env.afterRegistered(p.fileId, entry.file.name);` to `env.afterRegistered(p.fileId, entry.file.name, size);`. `size` is already defined in that scope; the next line uses it.

In `lib/useUpload.ts`, change the import `import { isServerCopyFilename } from '@/lib/serverCopy';` to `import { wantsServerCopy } from '@/lib/serverCopy';`. Change `function afterRegistered(fileId: string, filename: string) {` to `function afterRegistered(fileId: string, filename: string, bytes: number) {`. Replace the server-copy block with:

```ts
  // A server viewing copy (lib/serverCopy.ts): every STEP / IGES / BREP file, and an OBJ, FBX, 3MF, STL,
  // PLY, DAE, 3DS or Rhino file over 100 MB. Started now so it is usually ready before anyone opens the
  // file. Nothing waits on it; the viewer asks again if this is lost, and the route answers 503 at once
  // while the format is switched off.
  if (wantsServerCopy(filename, bytes)) {
    fetch(`/api/files/${fileId}/server-copy`, { method: 'POST', keepalive: true }).catch(() => {});
  }
```

In `scripts/tests/uploadEngine.test.mjs`, add this test directly after the test `'a batch lands, every file is registered once, and each file says protocol 2'`. It uses the file's own `harness`, `entry` and `CTX`; `harness({ env })` spreads `env` last, so it replaces the default `afterRegistered: () => {}`:

```js
test('afterRegistered gets the file id, name and size', async () => {
  const calls = [];
  const h = harness({ env: { afterRegistered: (id, name, bytes) => calls.push([id, name, bytes]) } });
  assert.equal(await h.engine.start([entry('scan.obj', 2048)], CTX), true);
  assert.deepEqual(calls, [['f1', 'scan.obj', 2048]]);
});
```

Run it before changing `lib/uploadEngine.ts`: it fails with `[['f1', 'scan.obj']]` (no size). Then make the change above and run it again.

- [ ] **Step 6: Run everything that covers it**

Run, from the worktree:
`node --test scripts/tests/uploadEngine.test.mjs && npm test 2>&1 | grep -E "^ℹ (tests|pass|fail)" && npx tsc --noEmit -p . && echo TSC-CLEAN && npx next lint --file "app/api/files/[id]/server-copy/route.ts" --file lib/uploadEngine.ts --file lib/useUpload.ts`
Expected: pass, `ℹ fail 0`, TSC-CLEAN, and no ESLint warnings.

Run: `cd /Users/user/Desktop/stiko-large-samples/mesh-copy-harness && node --import ./register.mjs --test start.test.mjs callback.test.mjs mesh.test.mjs 2>&1 | grep -E "^not ok|^ℹ (pass|fail)"`
Expected: `ℹ fail 0`.

Run: `cd /Users/user/Desktop/stiko-large-samples/mesh-limits-harness && node --import ./register.mjs --test limits.test.mjs 2>&1 | grep -E "^not ok|^ℹ (pass|fail)"`
Expected: `ℹ fail 0`.

Mutation check: temporarily change `wantsServerCopy(file.filename, Number(file.fileSize))` to `true` in the route. `mesh.test.mjs` must then fail on the 400 test. Revert the change.

- [ ] **Step 7: Commit**

```bash
git add "app/api/files/[id]/server-copy/route.ts" lib/uploadEngine.ts lib/useUpload.ts scripts/tests/uploadEngine.test.mjs
git commit -m "feat(copies): the start route and the uploader ask whether a file wants a copy

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

The harness folders are outside the repo; they are not committed.

---

### Task 3: Click index sends only each chunk's own vertices (T2-x1)

**Files:**
- Modify: `lib/model/clickIndex.ts` (`chunkSource`, and a new helper)
- Test: `scripts/tests/clickIndex.test.mjs`, `scripts/tests/clickIndexBuild.test.mjs`

**Interfaces:**
- Consumes: `buildChunkIndex(positions, index)` from `lib/model/clickIndexBuild.ts` (unchanged).
- Produces: `chunkSource(geometry, range): ChunkSource` with the same type. For indexed geometry, `positions` now holds only the vertices the chunk's triangles use, and `index` is a `Uint32Array` renumbered to them, in the same triangle order.

- [ ] **Step 1: Write the failing tests**

In `scripts/tests/clickIndex.test.mjs`, replace the first block of `'the worker input is private copies in float32'` with:

```js
test('the worker input is private copies in float32', () => {
  const g = knot();
  const src = chunkSource(g, { start: 100, count: 50 });
  assert.ok(src.positions instanceof Float32Array);
  assert.ok(src.index instanceof Uint32Array);
  assert.equal(src.index.length, 150);
  assert.notEqual(src.positions.buffer, g.attributes.position.array.buffer);
  assert.notEqual(src.index.buffer, g.index.array.buffer);
  // Only the vertices these 50 triangles use, each once, numbered in order of first use.
  const used = new Set();
  for (let i = 300; i < 450; i++) used.add(g.index.getX(i));
  assert.equal(src.positions.length, used.size * 3);
  assert.ok(src.positions.length < g.attributes.position.count * 3);
  for (let k = 0; k < 150; k++) {
    const v = g.index.getX(300 + k);
    const local = src.index[k];
    assert.equal(src.positions[local * 3], g.attributes.position.getX(v));
    assert.equal(src.positions[local * 3 + 1], g.attributes.position.getY(v));
    assert.equal(src.positions[local * 3 + 2], g.attributes.position.getZ(v));
  }
  assert.equal(src.index[0], 0);
```

Keep the rest of that test (the `soup` and `quantized` cases) as it is.

In `scripts/tests/clickIndexBuild.test.mjs`, add (it already imports `buildChunkIndex` and three; also import `chunkSource` from `../../lib/model/clickIndex.ts`):

```js
test('a compacted chunk builds the same BVH as one given every vertex', () => {
  const g = new THREE.TorusKnotGeometry(1, 0.3, 200, 32); // indexed, ~12.8k triangles
  const range = { start: 4000, count: 3000 };
  const compact = chunkSource(g, range);
  const full = {
    positions: Float32Array.from(g.attributes.position.array),
    index: Uint32Array.from(g.index.array.subarray(range.start * 3, (range.start + range.count) * 3)),
  };
  const a = buildChunkIndex(compact.positions, compact.index);
  const b = buildChunkIndex(full.positions, full.index);
  assert.equal(a.roots.length, b.roots.length);
  for (let i = 0; i < a.roots.length; i++) {
    assert.deepEqual(new Uint8Array(a.roots[i]), new Uint8Array(b.roots[i]), `root ${i}`);
  }
  assert.deepEqual(Array.from(a.indirectBuffer), Array.from(b.indirectBuffer));
});
```

The BVH stores bounds (from the same float positions) and chunk-local triangle numbers. Renumbering vertices changes neither, so the bytes must match.

- [ ] **Step 2: Run them to see them fail**

Run: `node --test scripts/tests/clickIndex.test.mjs scripts/tests/clickIndexBuild.test.mjs`
Expected: FAIL in `the worker input is private copies in float32` (`src.index instanceof Uint32Array` or the positions length). The BVH test may already pass: it pins behaviour that must not change.

- [ ] **Step 3: Implement the compaction**

In `lib/model/clickIndex.ts`, replace `chunkSource` and its doc comment with:

```ts
/**
 * What the worker needs for one chunk, as private copies it may take (transferred, never shared).
 * Indexed geometry: only the vertices this chunk's triangles use, each once, numbered in order of
 * first use, and the chunk's index renumbered to them. Triangle order is unchanged, so the BVH's
 * chunk-local triangle numbers and bounds are exactly those of a build given every vertex (tested),
 * and chunkView's numbering still fits. Before 2b-B every chunk carried ALL the mesh's positions:
 * ten 1M-triangle chunks of a 10M-triangle scan copied the whole array ten times.
 * Triangle soup: only the chunk's own vertices, as before.
 */
export function chunkSource(geometry: THREE.BufferGeometry, range: TriangleRange): ChunkSource {
  const position = geometry.getAttribute('position') as PositionAttribute;
  const from = range.start * 3;
  const to = (range.start + range.count) * 3;
  if (!geometry.index) return { positions: floatPositions(position, from, to), index: null };
  return compactChunk(position, geometry.index.array as ArrayLike<number>, from, to);
}

/** The chunk [from, to) of `source` (index entries) over its own vertices. See chunkSource. */
function compactChunk(position: PositionAttribute, source: ArrayLike<number>, from: number, to: number): ChunkSource {
  // local number + 1 per original vertex; 0 = not used by this chunk. Freed when this returns.
  const local = new Uint32Array(position.count);
  const index = new Uint32Array(to - from);
  let used = 0;
  for (let i = from; i < to; i++) {
    const v = source[i];
    let n = local[v];
    if (n === 0) n = local[v] = ++used;
    index[i - from] = n - 1;
  }
  const positions = new Float32Array(used * 3);
  const plain = position as THREE.BufferAttribute;
  const direct =
    !(position as THREE.InterleavedBufferAttribute).isInterleavedBufferAttribute &&
    plain.array instanceof Float32Array &&
    plain.itemSize === 3 &&
    !plain.normalized;
  for (let i = from; i < to; i++) {
    const v = source[i];
    const o = (local[v] - 1) * 3;
    if (direct) {
      const a = plain.array as Float32Array;
      positions[o] = a[v * 3];
      positions[o + 1] = a[v * 3 + 1];
      positions[o + 2] = a[v * 3 + 2];
    } else {
      positions[o] = position.getX(v);
      positions[o + 1] = position.getY(v);
      positions[o + 2] = position.getZ(v);
    }
  }
  return { positions, index };
}
```

`copyIndex` is now unused. Delete it, unless another function in the file still calls it (check with `grep -n "copyIndex" lib/model/clickIndex.ts`).

- [ ] **Step 4: Run the tests**

Run: `node --test scripts/tests/clickIndex.test.mjs scripts/tests/clickIndexBuild.test.mjs scripts/tests/clickIndexRaycast.test.mjs scripts/tests/runClickIndex.test.mjs && npm test 2>&1 | grep -E "^ℹ (tests|pass|fail)" && npx tsc --noEmit -p . && echo TSC-CLEAN && npx next lint --file lib/model/clickIndex.ts`
Expected: all pass (the existing same-hits raycast tests included), `ℹ fail 0`, TSC-CLEAN, and lint clean.

- [ ] **Step 5: Measure the memory difference (numbers for the report)**

Create `/private/tmp/claude-501/s/420706267724/scratchpad/plan2bB/measure_chunks.mjs`:

```js
// node --expose-gc measure_chunks.mjs <before|after>
// A welded 10M-triangle grid, like a 500 MB STL copy: the bytes one chunk message carries, before and after.
import * as THREE from 'three';
import { planChunks, chunkSource } from '/Users/user/Desktop/STIKO-large-mesh-copies/lib/model/clickIndex.ts';
const N = 2237; // (N-1)^2 * 2 ≈ 10.0M triangles, N^2 ≈ 5.0M vertices
const pos = new Float32Array(N * N * 3);
for (let y = 0, k = 0; y < N; y++) for (let x = 0; x < N; x++, k += 3) { pos[k] = x; pos[k + 1] = y; pos[k + 2] = Math.sin(x * 0.01) * Math.cos(y * 0.01); }
const idx = new Uint32Array((N - 1) * (N - 1) * 6);
for (let y = 0, k = 0; y < N - 1; y++) for (let x = 0; x < N - 1; x++) {
  const a = y * N + x, b = a + 1, c = a + N, d = c + 1;
  idx[k++] = a; idx[k++] = c; idx[k++] = b; idx[k++] = b; idx[k++] = c; idx[k++] = d;
}
const g = new THREE.BufferGeometry();
g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
g.setIndex(new THREE.BufferAttribute(idx, 1));
const ranges = planChunks(g, 100_000, 1_000_000);
let bytes = 0, t = performance.now();
for (const r of ranges) { const s = chunkSource(g, r); bytes += s.positions.byteLength + s.index.byteLength; }
console.log(JSON.stringify({ chunks: ranges.length, triangles: idx.length / 3, messageMiB: +(bytes / 2 ** 20).toFixed(1), perChunkMiB: +(bytes / ranges.length / 2 ** 20).toFixed(1), ms: Math.round(performance.now() - t) }));
```

Run it on this branch: `node /private/tmp/claude-501/s/420706267724/scratchpad/plan2bB/measure_chunks.mjs`. Then run it on main: `git stash` is NOT allowed here (files are committed), so instead run it against `/Users/user/Desktop/STIKO-main/lib/model/clickIndex.ts` by editing the import path in a copy of the script. Record both JSON lines in the report.
Expected: per-chunk MiB drops from about 69 MiB (all ~5M vertices × 12 bytes + the chunk's 12 MB index) to about 18 MiB.

- [ ] **Step 6: Commit**

```bash
git add lib/model/clickIndex.ts scripts/tests/clickIndex.test.mjs scripts/tests/clickIndexBuild.test.mjs
git commit -m "perf(click-index): each chunk sends only the vertices its triangles use

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 4: The copy layout: records, restore, and the GLTFLoader plugin

**Files:**
- Create: `lib/model/meshCopy.ts`
- Create: `lib/model/meshCopyTextures.ts`
- Test: `scripts/tests/meshCopy.test.mjs`

**Interfaces:**
- Consumes: nothing from earlier tasks (it imports only `three`). A test checks that `MESH_COPY_SOURCES` equals Task 1's `MESH_COPY_FORMATS`.
- Produces (the worker in Tasks 5, 6 and 10 and the viewer in Task 8 use exactly these):
  - `MESH_COPY_VERSION = 1`, `MESH_COPY_SOURCES`, `type MeshCopySource`
  - types `RecordValue`, `RecordProps`, `MaterialRecord`, `TextureRecord`, `ObjectRecord`, `MeshCopyInfo`, `MakeTexture`
  - `MATERIAL_SKIP`, `TEXTURE_SKIP`, `OBJECT_SKIP: ReadonlySet<string>`
  - `recordProps(instance, fresh, skip): RecordProps`, `applyProps(target, props): void`
  - `recordMaterial(material, textureIndex: (t) => number): MaterialRecord`, `buildMaterial(record, textures): THREE.Material`
  - `recordTexture(texture, kind, mime): TextureRecord` (its `image` is `null`; the writer fills it in)
  - `isRecordedObject(object): boolean`, `recordObject(object, targetId: (t) => number | null): ObjectRecord`
  - `encodeGroups(groups): (number | null)[][]`
  - `meshCopyInfo(scene): MeshCopyInfo | null`, `meshCopySource(loaded: unknown): MeshCopySource | null`, `meshCopyGeometry(scene): THREE.BufferGeometry | null`
  - `restoreMeshCopy(scene, textures): boolean` (true when it restored; false when not a copy or already restored)
  - `meshCopyPlugin(makeTexture): (parser) => GLTFLoaderPlugin`, plugin name `'STIKO_mesh_copy'`
  - `browserTexture: MakeTexture` (in `lib/model/meshCopyTextures.ts`)

- [ ] **Step 1: Write the failing tests**

Create `scripts/tests/meshCopy.test.mjs`:

```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import {
  MATERIAL_SKIP, MESH_COPY_SOURCES, MESH_COPY_VERSION, buildMaterial, encodeGroups, meshCopyGeometry, meshCopyInfo,
  meshCopyPlugin, meshCopySource, recordMaterial, recordObject, recordProps, recordTexture, restoreMeshCopy,
} from '../../lib/model/meshCopy.ts';
import { browserTexture } from '../../lib/model/meshCopyTextures.ts';
import { MESH_COPY_FORMATS } from '../../lib/serverCopy.ts';

test('the copy sources are the server-copy mesh formats', () => {
  assert.deepEqual([...MESH_COPY_SOURCES], [...MESH_COPY_FORMATS]);
});

test('recordProps keeps only what differs from a fresh instance, under the public name', () => {
  const m = new THREE.MeshPhongMaterial({ color: 0x336699, shininess: 12, side: THREE.DoubleSide, flatShading: true, name: 'steel' });
  m.alphaTest = 0.5; // stored as _alphaTest behind an accessor
  m.opacity = NaN; // not finite: never recorded
  m.normalScale.set(2, -1);
  const props = recordProps(m, new THREE.MeshPhongMaterial(), MATERIAL_SKIP);
  assert.deepEqual(Object.keys(props).sort(), ['alphaTest', 'color', 'flatShading', 'name', 'normalScale', 'shininess', 'side']);
  assert.equal(props.alphaTest, 0.5);
  assert.deepEqual(props.color, { color: [m.color.r, m.color.g, m.color.b] });
  assert.deepEqual(props.normalScale, { vector: [2, -1] });
});

test('a material record rebuilds the same material, its textures by index', () => {
  const map = new THREE.Texture();
  const bump = new THREE.Texture();
  const m = new THREE.MeshPhongMaterial({ color: 0xff8800, specular: 0x222222, shininess: 80, map, bumpMap: bump, bumpScale: 3, transparent: true, opacity: 0.4 });
  const seen = [];
  const record = recordMaterial(m, (t) => { if (!seen.includes(t)) seen.push(t); return seen.indexOf(t); });
  assert.equal(record.type, 'MeshPhongMaterial');
  assert.deepEqual(record.maps, { map: 0, bumpMap: 1 });
  const textures = [new THREE.Texture(), new THREE.Texture()];
  const back = buildMaterial(JSON.parse(JSON.stringify(record)), textures);
  assert.ok(back instanceof THREE.MeshPhongMaterial);
  assert.equal(back.map, textures[0]);
  assert.equal(back.bumpMap, textures[1]);
  for (const key of ['shininess', 'bumpScale', 'transparent', 'opacity']) assert.equal(back[key], m[key], key);
  assert.deepEqual(back.color.toArray(), m.color.toArray());
  assert.deepEqual(back.specular.toArray(), m.specular.toArray());
});

test('line and point materials round-trip; an unknown type becomes MeshStandardMaterial', () => {
  for (const m of [new THREE.LineBasicMaterial({ color: 0x00ff00, linewidth: 2 }), new THREE.PointsMaterial({ size: 4, sizeAttenuation: false, vertexColors: true })]) {
    const back = buildMaterial(recordMaterial(m, () => 0), []);
    assert.equal(back.type, m.type);
    assert.deepEqual(recordMaterial(back, () => 0), recordMaterial(m, () => 0));
  }
  assert.equal(buildMaterial({ type: 'ShaderMaterial', props: { opacity: 0.5 }, maps: {} }, []).type, 'MeshStandardMaterial');
});

test('texture records keep wrap, flip, repeat and colour space; a data texture keeps its size', () => {
  const t = new THREE.Texture();
  Object.assign(t, { flipY: false, wrapS: THREE.RepeatWrapping, colorSpace: THREE.SRGBColorSpace, name: 'wood' });
  t.repeat.set(4, 2);
  assert.deepEqual(recordTexture(t, 'image', 'image/png'), {
    type: 'Texture', kind: 'image', image: null, mime: 'image/png',
    props: { name: 'wood', wrapS: THREE.RepeatWrapping, repeat: { vector: [4, 2] }, colorSpace: THREE.SRGBColorSpace, flipY: false },
  });
  const d = new THREE.DataTexture(new Uint8Array(16), 2, 2);
  d.flipY = true;
  const r = recordTexture(d, 'data', 'application/octet-stream');
  assert.equal(r.type, 'DataTexture');
  assert.equal(r.width, 2);
  assert.equal(r.height, 2);
  assert.equal(r.props.flipY, true);
});

test('groups encode with null for an endless count', () => {
  assert.deepEqual(encodeGroups([{ start: 0, count: 3, materialIndex: 1 }, { start: 3, count: Infinity, materialIndex: 0 }]), [[0, 3, 1], [3, null, 0]]);
});

test('a light records its props and where it points', () => {
  const light = new THREE.SpotLight(0xffffff, 7, 0, 0.3);
  const aim = new THREE.Object3D();
  light.target = aim;
  assert.deepEqual(recordObject(light, (t) => (t === aim ? 4 : null)), { type: 'SpotLight', props: { intensity: 7, angle: 0.3 }, target: { node: 4 } });
  const sun = new THREE.DirectionalLight();
  sun.target.position.set(1, 2, 3);
  sun.target.updateMatrixWorld();
  assert.deepEqual(recordObject(sun, () => null).target, { matrixWorld: sun.target.matrixWorld.toArray() });
});

/** A scene as GLTFLoader hands one over, before restoring. */
function loadedCopy() {
  const scene = new THREE.Group();
  scene.userData.stikoCopy = {
    version: MESH_COPY_VERSION, of: 'fbx',
    textures: [{ type: 'Texture', kind: 'image', image: 0, mime: 'image/png', props: { flipY: false } }],
    materials: [
      { type: 'MeshPhongMaterial', props: { shininess: 5 }, maps: { map: 0 } },
      { type: 'MeshLambertMaterial', props: { color: { color: [1, 0, 0] } }, maps: {} },
      { type: 'LineBasicMaterial', props: {}, maps: {} },
    ],
  };
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(new Array(18).fill(0), 3));
  const body = new THREE.Mesh(geometry, new THREE.MeshStandardMaterial());
  body.name = 'body_1'; // GLTFLoader's unique name
  Object.assign(body.userData, { name: 'body', stikoMaterials: [0, 1], stikoMaterialArray: true, stikoGroups: [[0, 3, 0], [3, null, 1]], stikoProps: { castShadow: true } });
  const twin = new THREE.Mesh(geometry, new THREE.MeshStandardMaterial());
  twin.name = 'mesh_1';
  twin.userData.stikoMaterials = [1];
  const hidden = new THREE.Group();
  hidden.userData.stikoHidden = true;
  const placeholder = new THREE.MeshStandardMaterial();
  placeholder.userData = { stikoMaterial: 1, stikoHidden: true };
  const merged = new THREE.Mesh(new THREE.BufferGeometry(), placeholder);
  const line = new THREE.LineSegments(new THREE.BufferGeometry(), new THREE.LineBasicMaterial());
  line.userData.stikoMaterials = [2];
  const lamp = new THREE.Object3D();
  lamp.position.set(1, 2, 3);
  lamp.userData.stikoObject = { type: 'SpotLight', props: { intensity: 7, angle: 0.3 }, target: { node: 4 } };
  lamp.add(new THREE.Object3D());
  const aim = new THREE.Object3D();
  aim.userData.stikoId = 4;
  scene.add(body, twin, hidden, merged, line, lamp, aim);
  return { scene, body, twin, hidden, merged, line, aim, geometry };
}

test('restoreMeshCopy rebuilds materials, groups, names, hidden flags and lights, once', () => {
  const { scene, body, twin, hidden, merged, line, aim, geometry } = loadedCopy();
  const texture = new THREE.Texture();
  assert.equal(restoreMeshCopy(scene, [texture]), true);
  assert.equal(restoreMeshCopy(scene, [texture]), false);
  assert.ok(Array.isArray(body.material));
  assert.deepEqual(body.material.map((m) => m.type), ['MeshPhongMaterial', 'MeshLambertMaterial']);
  assert.equal(body.material[0].map, texture);
  assert.equal(body.material[0].shininess, 5);
  assert.equal(body.name, 'body');
  assert.equal(body.castShadow, true);
  assert.deepEqual(geometry.groups, [{ start: 0, count: 3, materialIndex: 0 }, { start: 3, count: Infinity, materialIndex: 1 }]);
  assert.equal(twin.material, body.material[1], 'one material per record');
  assert.equal(twin.name, '');
  assert.equal(hidden.visible, false);
  assert.equal(merged.material, body.material[1]);
  assert.equal(merged.visible, false);
  assert.equal(line.material.type, 'LineBasicMaterial');
  const spot = scene.children.find((o) => o.type === 'SpotLight');
  assert.ok(spot, 'the light took its node’s place');
  assert.equal(scene.children.indexOf(spot), 5);
  assert.deepEqual(spot.position.toArray(), [1, 2, 3]);
  assert.equal(spot.intensity, 7);
  assert.equal(spot.target, aim);
  assert.equal(spot.children.length, 1);
});

test('only a version-1 copy of a known format counts', () => {
  const s = new THREE.Group();
  assert.equal(meshCopyInfo(s), null);
  s.userData.stikoCopy = { version: 2, of: 'obj', materials: [], textures: [] };
  assert.equal(meshCopyInfo(s), null);
  s.userData.stikoCopy = { version: 1, of: 'glb', materials: [], textures: [] };
  assert.equal(meshCopyInfo(s), null);
  s.userData.stikoCopy = { version: 1, of: 'stl', materials: [], textures: [] };
  assert.equal(meshCopySource({ scene: s }), 'stl');
  assert.equal(meshCopySource(new THREE.BufferGeometry()), null);
  assert.equal(meshCopySource(null), null);
  const g = new THREE.BufferGeometry();
  s.add(new THREE.Group().add(new THREE.Mesh(g)));
  assert.equal(meshCopyGeometry(s), g);
});

test('the GLTFLoader plugin hands each texture its image bytes, then restores the scene', async () => {
  const scene = new THREE.Group();
  scene.userData.stikoCopy = {
    version: 1, of: 'obj',
    materials: [{ type: 'MeshPhongMaterial', props: {}, maps: { map: 0, emissiveMap: 1 } }],
    textures: [
      { type: 'Texture', kind: 'image', image: 1, mime: 'image/jpeg', props: { flipY: false, wrapT: THREE.MirroredRepeatWrapping } },
      { type: 'Texture', kind: 'none', image: null, mime: '', props: {} },
    ],
  };
  const mesh = new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshStandardMaterial());
  mesh.userData.stikoMaterials = [0];
  scene.add(mesh);
  const asked = [];
  const parser = {
    json: { images: [{ bufferView: 0 }, { bufferView: 3 }] },
    getDependency: async (type, index) => { asked.push([type, index]); return new Uint8Array([9, 8, 7]).buffer; },
  };
  const made = [];
  const plugin = meshCopyPlugin((record, bytes) => { made.push([record.kind, bytes && [...bytes]]); return new THREE.Texture(); })(parser);
  assert.equal(plugin.name, 'STIKO_mesh_copy');
  await plugin.afterRoot({ scene });
  assert.deepEqual(asked, [['bufferView', 3]]);
  assert.deepEqual(made, [['image', [9, 8, 7]], ['none', null]]);
  assert.equal(mesh.material.type, 'MeshPhongMaterial');
  assert.equal(mesh.material.map.flipY, false);
  assert.equal(mesh.material.map.wrapT, THREE.MirroredRepeatWrapping);
  const plain = new THREE.Group();
  await plugin.afterRoot({ scene: plain }); // not a copy: untouched
  assert.equal(plain.userData.stikoRestored, undefined);
});

test('browserTexture: raw pixels become a DataTexture of the recorded type; no pixels, an empty texture of the same class', async () => {
  const floats = new Float32Array([0.5, 1, 0, 1]);
  const t = await browserTexture(
    { type: 'DataTexture', kind: 'data', image: 0, mime: 'application/octet-stream', props: { type: THREE.FloatType }, width: 1, height: 1 },
    new Uint8Array(floats.buffer)
  );
  assert.ok(t.isDataTexture);
  assert.ok(t.image.data instanceof Float32Array);
  assert.deepEqual([...t.image.data], [0.5, 1, 0, 1]);
  assert.equal(t.image.width, 1);
  assert.ok((await browserTexture({ type: 'DataTexture', kind: 'none', image: null, mime: '', props: {} }, null)).isDataTexture);
  const plain = await browserTexture({ type: 'Texture', kind: 'none', image: null, mime: '', props: {} }, null);
  assert.ok(plain.isTexture && !plain.isDataTexture);
});
```

- [ ] **Step 2: Run the tests to see them fail**

Run: `node --test scripts/tests/meshCopy.test.mjs`
Expected: FAIL with `Cannot find module '.../lib/model/meshCopy.ts'`.

- [ ] **Step 3: Write `lib/model/meshCopy.ts`**

```ts
import * as THREE from 'three';
import type { GLTF, GLTFLoaderPlugin, GLTFParser } from 'three/examples/jsm/loaders/GLTFLoader.js';

/**
 * Server viewing copies of big OBJ, FBX, 3MF, STL, PLY, DAE, 3DS and Rhino files: copy layout v1
 * (spec docs/superpowers/specs/2026-12-15-large-mesh-copies-design.md).
 *
 * The copy worker (copy-worker/mesh/scene_to_glb.mjs) writes the scene three's own loader built into a
 * GLB. glTF cannot hold a Phong material, a texture's wrap and flip, a hidden object or a spot light's
 * aim, so the GLB's extras record them, and the viewer's GLTFLoader rebuilds the loader's scene from
 * them (meshCopyPlugin). Both sides read and write the layout only through this file.
 *
 *   scene extras     stikoCopy          { version, of, materials: MaterialRecord[], textures: TextureRecord[] }
 *   mesh extras      stikoMaterials     material record per slot (null: an empty slot)
 *                    stikoMaterialArray the object had an array of materials
 *                    stikoGroups        the geometry's groups, [start, count | null, materialIndex]
 *   node extras      stikoHidden        the object was not visible
 *                    stikoProps         castShadow, renderOrder, … where not the default
 *                    stikoObject        a light or camera (ObjectRecord); the node is replaced by it
 *                    stikoId            a node a light points at
 *   material extras  stikoMaterial      merged copies: the record for every primitive with this material
 *                    stikoHidden        merged copies: those primitives were hidden
 *
 * Images are the original bytes, stored in the GLB but used by no glTF material; a texture record names
 * its image by index in the GLB's images. Relative imports only: the worker runs this file under Node.
 */

export const MESH_COPY_VERSION = 1;
/** The formats a copy can be of: MESH_COPY_FORMATS in lib/serverCopy.ts (a test keeps them equal). */
export const MESH_COPY_SOURCES = ['obj', 'fbx', '3mf', 'stl', 'ply', 'dae', '3ds', '3dm'] as const;
export type MeshCopySource = (typeof MESH_COPY_SOURCES)[number];

/** A plain value, a Color's r, g, b, or a Vector's components. */
export type RecordValue = number | boolean | string | { color: number[] } | { vector: number[] };
export type RecordProps = Record<string, RecordValue>;

export interface MaterialRecord {
  /** The three.js class, e.g. 'MeshPhongMaterial'. */
  type: string;
  props: RecordProps;
  /** Texture-valued properties ('map', 'normalMap', …) → index into MeshCopyInfo.textures. */
  maps: Record<string, number>;
}

export interface TextureRecord {
  type: 'Texture' | 'DataTexture';
  /** 'image': encoded bytes (PNG, JPEG, …); 'data': a DataTexture's raw pixels; 'none': the loader got no pixels. */
  kind: 'image' | 'data' | 'none';
  /** Index into the GLB's images; null for 'none'. */
  image: number | null;
  mime: string;
  props: RecordProps;
  width?: number;
  height?: number;
}

export interface ObjectRecord {
  /** A key of OBJECT_TYPES: a light or a camera. */
  type: string;
  props: RecordProps;
  /** Where a directional or spot light points: a node of the copy (its stikoId), or, for a target outside the scene, its own world matrix. */
  target?: { node: number } | { matrixWorld: number[] };
}

export interface MeshCopyInfo {
  version: number;
  of: MeshCopySource;
  /** How the writer laid the copy out (copy-worker/mesh/scene_to_glb.mjs). Read only by the fidelity gate. */
  mode?: 'exact' | 'merged';
  materials: MaterialRecord[];
  textures: TextureRecord[];
}

/** Makes the texture for one record from its image bytes (null when it has none). */
export type MakeTexture = (record: TextureRecord, bytes: Uint8Array | null) => THREE.Texture | Promise<THREE.Texture>;

export const MATERIAL_SKIP: ReadonlySet<string> = new Set(['uuid', 'id', 'type', 'version', 'userData']);
// Not 'type': on a texture it is the pixel data type, which a DataTexture needs back.
export const TEXTURE_SKIP: ReadonlySet<string> = new Set(['uuid', 'id', 'version', 'pmremVersion', 'userData', 'image', 'source', 'mipmaps', 'matrix']);
// The transform travels as the glTF node's own, so it is never a prop.
export const OBJECT_SKIP: ReadonlySet<string> = new Set([
  'uuid', 'id', 'type', 'name', 'userData', 'visible', 'position', 'scale', 'up',
  'matrixAutoUpdate', 'matrixWorldAutoUpdate', 'matrixWorldNeedsUpdate',
]);

type Ctor<T> = new () => T;
const MATERIAL_TYPES: Record<string, Ctor<THREE.Material>> = {
  LineBasicMaterial: THREE.LineBasicMaterial,
  LineDashedMaterial: THREE.LineDashedMaterial,
  MeshBasicMaterial: THREE.MeshBasicMaterial,
  MeshDepthMaterial: THREE.MeshDepthMaterial,
  MeshDistanceMaterial: THREE.MeshDistanceMaterial,
  MeshLambertMaterial: THREE.MeshLambertMaterial,
  MeshMatcapMaterial: THREE.MeshMatcapMaterial,
  MeshNormalMaterial: THREE.MeshNormalMaterial,
  MeshPhongMaterial: THREE.MeshPhongMaterial,
  MeshPhysicalMaterial: THREE.MeshPhysicalMaterial,
  MeshStandardMaterial: THREE.MeshStandardMaterial,
  MeshToonMaterial: THREE.MeshToonMaterial,
  PointsMaterial: THREE.PointsMaterial,
  ShadowMaterial: THREE.ShadowMaterial,
  SpriteMaterial: THREE.SpriteMaterial,
};
const OBJECT_TYPES: Record<string, Ctor<THREE.Object3D>> = {
  AmbientLight: THREE.AmbientLight,
  DirectionalLight: THREE.DirectionalLight,
  HemisphereLight: THREE.HemisphereLight,
  PointLight: THREE.PointLight,
  RectAreaLight: THREE.RectAreaLight,
  SpotLight: THREE.SpotLight,
  PerspectiveCamera: THREE.PerspectiveCamera,
  OrthographicCamera: THREE.OrthographicCamera,
};

function recordValue(value: unknown): RecordValue | undefined {
  if (typeof value === 'number') return Number.isFinite(value) ? value : undefined;
  if (typeof value === 'boolean' || typeof value === 'string') return value;
  const v = value as { isColor?: boolean; isVector2?: boolean; isVector3?: boolean; isVector4?: boolean } | null;
  if (v?.isColor) {
    const c = value as THREE.Color;
    return { color: [c.r, c.g, c.b] };
  }
  if (v?.isVector2 || v?.isVector3 || v?.isVector4) return { vector: (value as THREE.Vector3).toArray() };
  return undefined;
}

/**
 * Every own plain, Color or Vector property of `instance` that differs from `fresh` (a new instance of
 * the same class). A private field counts only behind its public accessor (Material's _alphaTest is
 * alphaTest), so restoring goes through the setter. Type flags (isMesh, …) and non-finite numbers never.
 */
export function recordProps(instance: object, fresh: object, skip: ReadonlySet<string>): RecordProps {
  const own = instance as Record<string, unknown>;
  const base = fresh as Record<string, unknown>;
  const props: RecordProps = {};
  for (const key of Object.keys(own)) {
    const name = key.startsWith('_') ? key.slice(1) : key;
    if (skip.has(name) || /^is[A-Z]/.test(name) || (name !== key && !(name in own))) continue;
    const value = recordValue(own[key]);
    if (value === undefined || JSON.stringify(value) === JSON.stringify(recordValue(base[key]))) continue;
    props[name] = value;
  }
  return props;
}

function vectorOf(a: number[]): THREE.Vector2 | THREE.Vector3 | THREE.Vector4 {
  if (a.length === 2) return new THREE.Vector2().fromArray(a);
  return a.length === 3 ? new THREE.Vector3().fromArray(a) : new THREE.Vector4().fromArray(a);
}

/** Sets recorded props back. Colours and vectors are written into the target's own instances. */
export function applyProps(target: object, props: RecordProps): void {
  const t = target as Record<string, unknown>;
  for (const [key, value] of Object.entries(props)) {
    if (typeof value !== 'object') {
      t[key] = value;
      continue;
    }
    const array = 'color' in value ? value.color : value.vector;
    const current = t[key] as { fromArray?: (a: number[]) => unknown } | null | undefined;
    if (current && typeof current.fromArray === 'function') current.fromArray(array);
    else t[key] = 'color' in value ? new THREE.Color().fromArray(array) : vectorOf(array);
  }
}

export function recordMaterial(material: THREE.Material, textureIndex: (texture: THREE.Texture) => number): MaterialRecord {
  const Known = MATERIAL_TYPES[material.type];
  const fresh = Known ? new Known() : new (material.constructor as Ctor<THREE.Material>)();
  const maps: Record<string, number> = {};
  for (const [key, value] of Object.entries(material)) {
    if ((value as THREE.Texture | null)?.isTexture) maps[key.startsWith('_') ? key.slice(1) : key] = textureIndex(value as THREE.Texture);
  }
  return { type: material.type, props: recordProps(material, fresh, MATERIAL_SKIP), maps };
}

export function buildMaterial(record: MaterialRecord, textures: readonly THREE.Texture[]): THREE.Material {
  const Known = MATERIAL_TYPES[record.type] ?? THREE.MeshStandardMaterial;
  const material = new Known();
  applyProps(material, record.props);
  for (const [key, index] of Object.entries(record.maps)) {
    (material as unknown as Record<string, unknown>)[key] = textures[index] ?? null;
  }
  return material;
}

export function recordTexture(texture: THREE.Texture, kind: TextureRecord['kind'], mime: string): TextureRecord {
  const data = !!(texture as THREE.DataTexture).isDataTexture;
  const image = texture.image as { width?: number; height?: number } | null | undefined;
  const record: TextureRecord = {
    type: data ? 'DataTexture' : 'Texture',
    kind,
    image: null,
    mime,
    props: recordProps(texture, data ? new THREE.DataTexture() : new THREE.Texture(), TEXTURE_SKIP),
  };
  if (kind === 'data' && image) {
    record.width = image.width;
    record.height = image.height;
  }
  return record;
}

export function isRecordedObject(object: THREE.Object3D): boolean {
  return Object.prototype.hasOwnProperty.call(OBJECT_TYPES, object.type);
}

export function recordObject(object: THREE.Object3D, targetId: (target: THREE.Object3D) => number | null): ObjectRecord {
  const record: ObjectRecord = { type: object.type, props: recordProps(object, new OBJECT_TYPES[object.type](), OBJECT_SKIP) };
  const target = (object as THREE.DirectionalLight).target as THREE.Object3D | undefined;
  if (target?.isObject3D) {
    const id = targetId(target);
    record.target = id === null ? { matrixWorld: target.matrixWorld.toArray() } : { node: id };
  }
  return record;
}

/** A geometry's groups for the extras; JSON has no Infinity, so an endless count is null. */
export function encodeGroups(groups: readonly { start: number; count: number; materialIndex?: number }[]): (number | null)[][] {
  return groups.map((g) => [g.start, Number.isFinite(g.count) ? g.count : null, g.materialIndex ?? 0]);
}

export function meshCopyInfo(scene: THREE.Object3D | null | undefined): MeshCopyInfo | null {
  const info = scene?.userData?.stikoCopy as MeshCopyInfo | undefined;
  if (!info || info.version !== MESH_COPY_VERSION) return null;
  return (MESH_COPY_SOURCES as readonly string[]).includes(info.of) ? info : null;
}

/** What a loaded model is a copy of, or null. `loaded` is whatever useLoader returned. */
export function meshCopySource(loaded: unknown): MeshCopySource | null {
  return meshCopyInfo((loaded as { scene?: THREE.Object3D } | null)?.scene)?.of ?? null;
}

/** The one geometry of an STL or PLY copy: the viewer draws it the way it draws those originals. */
export function meshCopyGeometry(scene: THREE.Object3D): THREE.BufferGeometry | null {
  const mesh = scene.getObjectByProperty('isMesh', true) as THREE.Mesh | undefined;
  return mesh?.geometry ?? null;
}

function setGroups(drawable: THREE.Mesh, groups: (number | null)[][]): void {
  const wanted = groups.map(([start, count, materialIndex]) => ({ start: start ?? 0, count: count ?? Infinity, materialIndex: materialIndex ?? 0 }));
  let geometry = drawable.geometry;
  const same = geometry.groups.length === wanted.length
    && geometry.groups.every((g, i) => g.start === wanted[i].start && g.count === wanted[i].count && g.materialIndex === wanted[i].materialIndex);
  if (same) return;
  if (geometry.groups.length) {
    // GLTFLoader shares one geometry between primitives with the same accessors; give this object its own,
    // sharing the attributes, so the other keeps its groups.
    const own = new THREE.BufferGeometry();
    own.setIndex(geometry.index);
    for (const [name, attribute] of Object.entries(geometry.attributes)) own.setAttribute(name, attribute);
    own.boundingBox = geometry.boundingBox;
    own.boundingSphere = geometry.boundingSphere;
    own.userData = geometry.userData;
    geometry = drawable.geometry = own;
  }
  for (const g of wanted) geometry.addGroup(g.start, g.count, g.materialIndex);
}

function buildObject(record: ObjectRecord, byId: ReadonlyMap<number, THREE.Object3D>): THREE.Object3D {
  const object = new (OBJECT_TYPES[record.type] ?? THREE.Object3D)();
  applyProps(object, record.props);
  const light = object as THREE.DirectionalLight;
  if (record.target && light.target) {
    if ('node' in record.target) {
      const target = byId.get(record.target.node);
      if (target) light.target = target;
    } else {
      const t = light.target;
      t.matrixWorld.fromArray(record.target.matrixWorld);
      t.matrixWorld.decompose(t.position, t.quaternion, t.scale);
      t.matrix.copy(t.matrixWorld);
    }
  }
  (object as THREE.PerspectiveCamera).updateProjectionMatrix?.();
  return object;
}

/** `object` takes `node`'s place: same parent slot, transform, visibility, userData and children. */
function swapIn(node: THREE.Object3D, object: THREE.Object3D): void {
  object.name = node.name;
  object.position.copy(node.position);
  object.quaternion.copy(node.quaternion);
  object.scale.copy(node.scale);
  object.visible = node.visible;
  object.userData = node.userData;
  const parent = node.parent;
  if (parent) {
    parent.children[parent.children.indexOf(node)] = object;
    object.parent = parent;
    node.parent = null;
  }
  for (const child of [...node.children]) object.add(child);
}

/**
 * Turns the scene GLTFLoader built from a copy back into the scene the original loader built. Each
 * material record is built once and shared, as the loaders share their materials. Idempotent: a model
 * reopened from modelCache is not restored twice. False when `scene` is not a copy.
 */
export function restoreMeshCopy(scene: THREE.Object3D, textures: readonly THREE.Texture[]): boolean {
  const info = meshCopyInfo(scene);
  if (!info || scene.userData.stikoRestored) return false;
  scene.userData.stikoRestored = true;
  const built = new Map<number, THREE.Material>();
  const material = (index: number | null): THREE.Material | undefined => {
    if (index === null || !info.materials[index]) return undefined;
    let m = built.get(index);
    if (!m) built.set(index, (m = buildMaterial(info.materials[index], textures)));
    return m;
  };
  const byId = new Map<number, THREE.Object3D>();
  const swaps: [THREE.Object3D, ObjectRecord][] = [];
  scene.traverse((object) => {
    const data = object.userData;
    if (typeof data.stikoId === 'number') byId.set(data.stikoId, object);
    if (object !== scene) {
      // GLTFLoader keeps a node's own name in userData.name and makes object names unique.
      object.name = typeof data.name === 'string' ? data.name : '';
      delete data.name;
    }
    if (data.stikoProps) applyProps(object, data.stikoProps as RecordProps);
    if (data.stikoHidden) object.visible = false;
    if (data.stikoObject) swaps.push([object, data.stikoObject as ObjectRecord]);
    const drawable = object as THREE.Mesh;
    if (!drawable.isMesh && !(object as THREE.Line).isLine && !(object as THREE.Points).isPoints) return;
    if (Array.isArray(data.stikoMaterials)) {
      const slots = (data.stikoMaterials as (number | null)[]).map(material);
      drawable.material = (data.stikoMaterialArray ? slots : slots[0]) as THREE.Material | THREE.Material[];
      if (Array.isArray(data.stikoGroups)) setGroups(drawable, data.stikoGroups as (number | null)[][]);
      return;
    }
    const placeholder = drawable.material as THREE.Material;
    const index = placeholder?.userData?.stikoMaterial;
    if (typeof index === 'number') {
      drawable.material = material(index) as THREE.Material;
      if (placeholder.userData.stikoHidden) drawable.visible = false;
    }
  });
  for (const [node, record] of swaps) swapIn(node, buildObject(record, byId));
  return true;
}

/**
 * GLTFLoader plugin: for a copy, makes its textures from the image bytes in the GLB, then restores the
 * scene (restoreMeshCopy) before onLoad, so the viewer only ever sees the original's scene. Anything
 * that is not a copy passes untouched.
 */
export function meshCopyPlugin(makeTexture: MakeTexture): (parser: GLTFParser) => GLTFLoaderPlugin {
  return (parser) => ({
    name: 'STIKO_mesh_copy',
    async afterRoot(result: GLTF) {
      const info = meshCopyInfo(result.scene);
      if (!info) return;
      const images = (parser.json.images ?? []) as { bufferView?: number }[];
      const textures = await Promise.all(
        info.textures.map(async (record) => {
          const view = record.image === null ? undefined : images[record.image]?.bufferView;
          const bytes = view === undefined ? null : new Uint8Array((await parser.getDependency('bufferView', view)) as ArrayBuffer);
          const texture = await makeTexture(record, bytes);
          applyProps(texture, record.props);
          return texture;
        })
      );
      restoreMeshCopy(result.scene, textures);
    },
  });
}
```

If `tsc` (Step 5) reports that `GLTFLoaderPlugin`'s `afterRoot` must return `Promise<void> | null`, the signature above already matches; if it reports `parser.json` as unknown, cast with `(parser.json as { images?: { bufferView?: number }[] })`. Change nothing else.

- [ ] **Step 4: Write `lib/model/meshCopyTextures.ts`**

```ts
import * as THREE from 'three';
import type { MakeTexture } from './meshCopy.ts';

/** The typed array a DataTexture of each pixel type holds. */
const ARRAYS: Record<number, { new (buffer: ArrayBuffer): ArrayBufferView; BYTES_PER_ELEMENT: number }> = {
  [THREE.UnsignedByteType]: Uint8Array,
  [THREE.ByteType]: Int8Array,
  [THREE.UnsignedShortType]: Uint16Array,
  [THREE.ShortType]: Int16Array,
  [THREE.UnsignedIntType]: Uint32Array,
  [THREE.IntType]: Int32Array,
  [THREE.FloatType]: Float32Array,
  [THREE.HalfFloatType]: Uint16Array,
};

/**
 * The browser's textures for a mesh copy (lib/model/meshCopy.ts). An image goes through TextureLoader,
 * as the original loaders' images did, so it decodes the same way; raw pixels become a DataTexture; a
 * texture whose pixels the original loader never got is an empty texture of the same class, which draws
 * the same as the original's.
 */
export const browserTexture: MakeTexture = async (record, bytes) => {
  if (record.kind === 'data' && bytes) {
    const Pixels = ARRAYS[(record.props.type as number | undefined) ?? THREE.UnsignedByteType] ?? Uint8Array;
    const own = bytes.slice(); // aligned, and not a view into the GLB
    const texture = new THREE.DataTexture(new Pixels(own.buffer) as THREE.TypedArray, record.width, record.height);
    texture.needsUpdate = true;
    return texture;
  }
  if (record.kind === 'image' && bytes) {
    const url = URL.createObjectURL(new Blob([bytes], { type: record.mime }));
    try {
      return await new THREE.TextureLoader().loadAsync(url);
    } catch {
      return new THREE.Texture();
    } finally {
      URL.revokeObjectURL(url);
    }
  }
  return record.type === 'DataTexture' ? new THREE.DataTexture() : new THREE.Texture();
};
```

If `THREE.TypedArray` is not exported by the installed `@types/three`, replace `as THREE.TypedArray` with `as unknown as Uint8Array`. Change nothing else.

- [ ] **Step 5: Run the tests, the suite, types and lint**

Run: `node --test scripts/tests/meshCopy.test.mjs && npm test 2>&1 | grep -E "^ℹ (tests|pass|fail)" && npx tsc --noEmit -p . && echo TSC-CLEAN && npx next lint --file lib/model/meshCopy.ts --file lib/model/meshCopyTextures.ts`
Expected: every meshCopy test passes, `ℹ fail 0`, `TSC-CLEAN`, no ESLint warnings.

A failing `recordProps` key list means three 0.169 has an own property the test did not expect. Read which key it is. If it differs between two fresh instances by nature (an id, a counter), add it to that skip set with a comment saying why. Never delete a test expectation to pass.

- [ ] **Step 6: Commit**

```bash
git add lib/model/meshCopy.ts lib/model/meshCopyTextures.ts scripts/tests/meshCopy.test.mjs
git commit -m "feat(copies): copy layout v1, shared by the copy worker and the viewer

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 5: Worker reading: each format into the scene the browser's loader builds

**Files:**
- Create: `copy-worker/package.json`, `copy-worker/package-lock.json` (written by npm)
- Modify: `.gitignore` (one line)
- Create: `copy-worker/mesh/three_env.mjs`
- Create: `copy-worker/mesh/gen/make_obj_stream.py`, `make_ply_stream.py`, `make_dae_stream.py` (from the spike), `copy-worker/mesh/gen/regenerate.sh`
- Create (generated, committed): `copy-worker/mesh/OBJLoaderStream.mjs`, `PLYLoaderStream.mjs`, `ColladaLoaderStream.mjs`
- Create (from the spike, unchanged): `copy-worker/mesh/lines.mjs`, `dae_stream.mjs`, `threemf_stream.mjs`
- Create: `copy-worker/mesh/weld.mjs`, `copy-worker/mesh/read_mesh.mjs`, `copy-worker/mesh/describe.mjs`
- Test: `copy-worker/mesh/tests/fixtures.mjs`, `copy-worker/mesh/tests/read_mesh.test.mjs`, `copy-worker/mesh/tests/weld.test.mjs`

**Interfaces:**
- Consumes (Task 4): `recordMaterial`, `recordTexture`, `recordObject` from `lib/model/meshCopy.ts`.
- Produces:
  - `readMesh(path: string, format: 'obj'|'fbx'|'3mf'|'stl'|'ply'|'dae'|'3ds'): Promise<{ root: THREE.Object3D, zUp: boolean, defaultMaterial: boolean }>`; throws when the loader rejects the file.
  - `weldExact(geometry): THREE.BufferGeometry` (indexed; same triangles in the same order).
  - `THREE` and `imageBytes(image): Promise<{ bytes: Uint8Array, mime: string } | null>` from `three_env.mjs`.
  - From `describe.mjs`: `components(attribute): number[]`, `expandedPositions(geometry): number[]`, `textureBytes(texture): Promise<Uint8Array | null>`, `materialSummary(material)`, `sceneSummary(root): Promise<object[]>`.
  - From `tests/fixtures.mjs`: `ring()`, `objText()`, `stlBinary()`, `stlAscii()`, `plyAscii()`, `plyBinary()`, `plyPoints()`, `daeText()`, `threeMf(colored?)`, `tds()`, `fbxAscii()`, `pngBytes()`.

- [ ] **Step 1: The worker's own Node dependency**

Create `copy-worker/package.json`:

```json
{
  "name": "stiko-copy-worker",
  "private": true,
  "description": "Local runs of copy-worker/mesh only. three, glTF Transform, meshoptimizer and fflate come from the app's node_modules; the Modal image pins its own copies (copy-worker/app.py).",
  "dependencies": {
    "linkedom": "0.18.15"
  }
}
```

Append this line to `.gitignore`:

```
/copy-worker/node_modules/
```

Run: `cd /Users/user/Desktop/STIKO-large-mesh-copies/copy-worker && npm install --no-audit --no-fund && cd .. && node -e "import('fflate').then(() => import('meshoptimizer')).then(() => import('@gltf-transform/functions')).then(() => console.log('deps ok'))" && git status --short copy-worker .gitignore`
Expected: `deps ok`; git lists `.gitignore`, `copy-worker/package.json` and `copy-worker/package-lock.json`, and not `copy-worker/node_modules`.

- [ ] **Step 2: Bring over the spike's streaming readers and the loader generators**

```bash
W=/Users/user/Desktop/STIKO-large-mesh-copies/copy-worker/mesh
T=/Users/user/Desktop/stiko-large-samples/tools
mkdir -p $W/gen $W/tests
cp $T/lines.mjs $T/dae_stream.mjs $T/threemf_stream.mjs $W/
cp $T/make_obj_stream.py $T/make_ply_stream.py $T/make_dae_stream.py $W/gen/
cd $W/gen
sed -i '' -E "s#open\('/Users/user/Desktop/STIKO-main/node_modules/three/examples/jsm/loaders/[A-Za-z]+\.js'\)#open(sys.argv[1])#; s#open\('/Users/user/Desktop/stiko-large-samples/tools/[A-Za-z]+\.mjs', 'w'\)#open(sys.argv[2], 'w')#" make_obj_stream.py make_ply_stream.py make_dae_stream.py
grep -n "open(" make_obj_stream.py make_ply_stream.py make_dae_stream.py
grep -n "^import" make_obj_stream.py make_ply_stream.py make_dae_stream.py
```

Expected: each file has exactly `open(sys.argv[1])` and `open(sys.argv[2], 'w')`, and no `/Users/` path. `make_obj_stream.py` already has `import re, sys`. In `make_ply_stream.py` and `make_dae_stream.py`, add the line `import sys` directly after the closing `"""` of the module docstring (keep any existing imports below it). In each of the three docstrings, change `tools/` to `copy-worker/mesh/`.

Create `copy-worker/mesh/gen/regenerate.sh`:

```sh
#!/bin/sh
# Rebuilds the streaming loaders from the installed three.js. Run it after any three upgrade, then run
# the worker's tests: each generator asserts every edit it makes, and read_mesh.test.mjs checks that the
# streaming loaders still build what three's own loaders build.
set -e
HERE=$(cd "$(dirname "$0")" && pwd)
LOADERS=$(cd "$HERE/../../.." && pwd)/node_modules/three/examples/jsm/loaders
python3 "$HERE/make_obj_stream.py" "$LOADERS/OBJLoader.js" "$HERE/../OBJLoaderStream.mjs"
python3 "$HERE/make_ply_stream.py" "$LOADERS/PLYLoader.js" "$HERE/../PLYLoaderStream.mjs"
python3 "$HERE/make_dae_stream.py" "$LOADERS/ColladaLoader.js" "$HERE/../ColladaLoaderStream.mjs"
```

Run: `chmod +x $W/gen/regenerate.sh && $W/gen/regenerate.sh && for f in OBJLoaderStream PLYLoaderStream ColladaLoaderStream; do cmp $W/$f.mjs $T/$f.mjs && echo "$f identical"; done`
Expected: three `identical` lines (the same three.js produced the spike's copies). If one differs, stop and report the `diff`: the app's three.js is not the one the spike verified.

- [ ] **Step 3: three.js under Node: `copy-worker/mesh/three_env.mjs`**

```js
// Lets three.js's own loaders run under Node, so a server viewing copy is built from exactly the scene
// the browser's loader builds. Only what the loaders touch is stubbed:
//  - images are never decoded: ImageLoader hands back a record of the URL, and the copy writer stores
//    the ORIGINAL image bytes (blob:, data:) untouched;
//  - DOMParser (3MF and COLLADA parse XML with it) comes from linkedom, loaded the first time a loader
//    asks, so the other formats never need it.
import { resolveObjectURL } from 'node:buffer';
import { createRequire } from 'node:module';
import * as THREE from 'three';

const require = createRequire(import.meta.url);

globalThis.self ??= globalThis;
globalThis.window ??= globalThis;
if (!('DOMParser' in globalThis)) {
  let DOMParser;
  // linkedom, not xmldom: 3MFLoader needs querySelectorAll, which xmldom lacks.
  Object.defineProperty(globalThis, 'DOMParser', {
    configurable: true,
    get: () => (DOMParser ??= require('linkedom').DOMParser),
  });
}

THREE.ImageLoader.prototype.load = function (url, onLoad) {
  const image = { __src: this.path && !/^(blob:|data:)/.test(url) ? this.path + url : url, width: 1, height: 1 };
  if (onLoad) queueMicrotask(() => onLoad(image));
  return image;
};
// FBX may also go through ImageBitmapLoader when createImageBitmap exists; it does not under Node.

/** The original bytes of an image a loader referenced, or null when it pointed outside the file. */
export async function imageBytes(image) {
  const src = image?.__src;
  if (!src) return null;
  if (src.startsWith('blob:')) {
    const blob = resolveObjectURL(src);
    if (!blob) return null;
    const bytes = new Uint8Array(await blob.arrayBuffer());
    return { bytes, mime: blob.type || sniff(bytes) };
  }
  if (src.startsWith('data:')) {
    const comma = src.indexOf(',');
    const head = src.slice(0, comma);
    const data = src.slice(comma + 1);
    const bytes = new Uint8Array(head.endsWith(';base64') ? Buffer.from(data, 'base64') : Buffer.from(decodeURIComponent(data)));
    return { bytes, mime: head.slice(5).split(';')[0] || sniff(bytes) };
  }
  return null; // a file next to the original: a single-file upload never has it, in the browser or here
}

function sniff(bytes) {
  if (bytes[0] === 0x89 && bytes[1] === 0x50) return 'image/png';
  if (bytes[0] === 0xff && bytes[1] === 0xd8) return 'image/jpeg';
  return 'application/octet-stream';
}

export { THREE };
```

- [ ] **Step 4: Write the synthetic fixtures**

Create `copy-worker/mesh/tests/fixtures.mjs`:

```js
// Small synthetic files of every mesh format, written from code: nothing here comes from a customer or
// from a real model. The names include 'secret-part-name' so tests can check no name reaches a log.
import { strToU8, zipSync } from 'fflate';

const PNG_1X1 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
export const pngBytes = () => Buffer.from(PNG_1X1, 'base64');
export const pngDataUrl = () => `data:image/png;base64,${PNG_1X1}`;

/** A twisted ring: 36 points, 72 triangles, every coordinate exact in float32. */
export function ring(n = 12) {
  const v = [];
  const f = [];
  for (let i = 0; i < n; i++) {
    const a = (i / n) * 2 * Math.PI;
    for (const [r, z] of [[4, 0], [5, 0.5], [4, 1]]) {
      v.push([Math.fround(r * Math.cos(a)), Math.fround(r * Math.sin(a)), Math.fround(z + (i % 3) / 8)]);
    }
  }
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    for (let k = 0; k < 2; k++) {
      const a = i * 3 + k, b = i * 3 + k + 1, c = j * 3 + k, d = j * 3 + k + 1;
      f.push([a, c, b], [b, c, d]);
    }
  }
  return { v, f };
}

export function objText() {
  const { v, f } = ring();
  const face = ([a, b, c]) => `f ${a + 1}/${a + 1} ${b + 1}/${b + 1} ${c + 1}/${c + 1}`;
  return [
    '# synthetic', 'o secret-part-name', 's 1',
    ...v.map(([x, y, z], i) => `v ${x} ${y} ${z} ${(i % 3) / 2} 0.5 1`),
    ...v.map((_, i) => `vt ${(i % 7) / 7} ${(i % 5) / 5}`),
    'usemtl red', ...f.slice(0, 12).map(face),
    'usemtl blue', ...f.slice(12).map(face),
    'o wire', 'l 1 2 3 4',
    'o dots', 'p 5 6 7',
  ].join('\n') + '\n';
}

export function stlBinary() {
  const { v, f } = ring();
  const b = Buffer.alloc(84 + f.length * 50);
  b.write('synthetic', 0, 'latin1');
  b.writeUInt32LE(f.length, 80);
  f.forEach((tri, i) => {
    const o = 84 + i * 50; // the facet normal stays 0, 0, 0: the copy drops it anyway
    tri.forEach((k, j) => v[k].forEach((c, axis) => b.writeFloatLE(c, o + 12 + j * 12 + axis * 4)));
  });
  return b;
}

export function stlAscii() {
  const { v, f } = ring();
  const out = ['solid synthetic'];
  for (const tri of f) {
    out.push(' facet normal 0 0 1', '  outer loop', ...tri.map((k) => `   vertex ${v[k].join(' ')}`), '  endloop', ' endfacet');
  }
  out.push('endsolid synthetic');
  return out.join('\n') + '\n';
}

export function plyAscii() {
  const { v, f } = ring();
  return [
    'ply', 'format ascii 1.0', `element vertex ${v.length}`, 'property float x', 'property float y', 'property float z',
    'property uchar red', 'property uchar green', 'property uchar blue',
    `element face ${f.length}`, 'property list uchar int vertex_indices', 'end_header',
    ...v.map((p, i) => `${p.join(' ')} ${(i * 40) % 256} 128 255`),
    ...f.map((t) => `3 ${t.join(' ')}`),
  ].join('\n') + '\n';
}

export function plyBinary() {
  const { v, f } = ring();
  const header = Buffer.from([
    'ply', 'format binary_little_endian 1.0', `element vertex ${v.length}`, 'property float x', 'property float y', 'property float z',
    `element face ${f.length}`, 'property list uchar uint vertex_indices', 'end_header', '',
  ].join('\n'), 'latin1');
  const body = Buffer.alloc(v.length * 12 + f.length * 13);
  let o = 0;
  for (const p of v) for (const c of p) { body.writeFloatLE(c, o); o += 4; }
  for (const t of f) {
    body.writeUInt8(3, o++);
    for (const k of t) { body.writeUInt32LE(k, o); o += 4; }
  }
  return Buffer.concat([header, body]);
}

/** A scan with no faces: points only. */
export function plyPoints() {
  const { v } = ring();
  return ['ply', 'format ascii 1.0', `element vertex ${v.length}`, 'property float x', 'property float y', 'property float z', 'end_header',
    ...v.map((p) => p.join(' '))].join('\n') + '\n';
}

export function daeText() {
  const { v, f } = ring();
  const list = (tris) => tris.flat().join(' ');
  return `<?xml version="1.0" encoding="utf-8"?>
<COLLADA xmlns="http://www.collada.org/2005/11/COLLADASchema" version="1.4.1">
  <asset><unit name="centimeter" meter="0.01"/><up_axis>Z_UP</up_axis></asset>
  <library_effects>
    <effect id="red-fx"><profile_COMMON><technique sid="common"><phong><diffuse><color>1 0 0 1</color></diffuse><shininess><float>20</float></shininess></phong></technique></profile_COMMON></effect>
    <effect id="blue-fx"><profile_COMMON><technique sid="common"><lambert><diffuse><color>0 0 1 1</color></diffuse></lambert></technique></profile_COMMON></effect>
  </library_effects>
  <library_materials>
    <material id="red" name="red"><instance_effect url="#red-fx"/></material>
    <material id="blue" name="blue"><instance_effect url="#blue-fx"/></material>
  </library_materials>
  <library_geometries>
    <geometry id="ring" name="ring"><mesh>
      <source id="ring-pos"><float_array id="ring-pos-a" count="${v.length * 3}">${v.flat().join(' ')}</float_array>
        <technique_common><accessor source="#ring-pos-a" count="${v.length}" stride="3"><param name="X" type="float"/><param name="Y" type="float"/><param name="Z" type="float"/></accessor></technique_common></source>
      <vertices id="ring-v"><input semantic="POSITION" source="#ring-pos"/></vertices>
      <triangles material="m0" count="12"><input semantic="VERTEX" source="#ring-v" offset="0"/><p>${list(f.slice(0, 12))}</p></triangles>
      <polylist material="m1" count="${f.length - 12}"><input semantic="VERTEX" source="#ring-v" offset="0"/><vcount>${f.slice(12).map(() => 3).join(' ')}</vcount><p>${list(f.slice(12))}</p></polylist>
      <lines count="2"><input semantic="VERTEX" source="#ring-v" offset="0"/><p>0 1 1 2</p></lines>
    </mesh></geometry>
  </library_geometries>
  <library_lights><light id="sun" name="sun"><technique_common><directional><color>1 0.9 0.8</color></directional></technique_common></light></library_lights>
  <library_visual_scenes><visual_scene id="scene">
    <node id="outer" name="outer"><translate>1 2 3</translate><rotate>0 0 1 30</rotate>
      <node id="part" name="secret-part-name"><scale>1 1 2</scale>
        <instance_geometry url="#ring"><bind_material><technique_common>
          <instance_material symbol="m0" target="#red"/><instance_material symbol="m1" target="#blue"/>
        </technique_common></bind_material></instance_geometry>
      </node>
    </node>
    <node id="light" name="sun"><rotate>1 0 0 -45</rotate><instance_light url="#sun"/></node>
  </visual_scene></library_visual_scenes>
  <scene><instance_visual_scene url="#scene"/></scene>
</COLLADA>
`;
}

function model3mf(colored) {
  const { v, f } = ring();
  const vertices = v.map(([x, y, z]) => `<vertex x="${x}" y="${y}" z="${z}"/>`).join('');
  const triangles = f.map(([a, b, c]) => `<triangle v1="${a}" v2="${b}" v3="${c}"${colored ? ' pid="9" p1="0"' : ''}/>`).join('');
  return `<?xml version="1.0" encoding="UTF-8"?>
<model unit="millimeter" xml:lang="en-US" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02">
  <resources>
    ${colored ? '<basematerials id="9"><base name="red" displaycolor="#FF0000"/></basematerials>' : ''}
    <object id="1" type="model" name="secret-part-name"><mesh><vertices>${vertices}</vertices><triangles>${triangles}</triangles></mesh></object>
    <object id="2" type="model" name="pair"><components><component objectid="1"/><component objectid="1" transform="1 0 0 0 1 0 0 0 1 12 0 0"/></components></object>
  </resources>
  <build><item objectid="2" transform="0 1 0 -1 0 0 0 0 1 0 0 3"/><item objectid="1"/></build>
</model>`;
}

/** colored: triangles take a base material, which the streaming reader declines (three's loader reads it). */
export function threeMf(colored = false) {
  return Buffer.from(zipSync({
    '[Content_Types].xml': strToU8('<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/></Types>'),
    '_rels/.rels': strToU8('<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Target="/3D/3dmodel.model" Id="rel0" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/></Relationships>'),
    '3D/3dmodel.model': strToU8(model3mf(colored)),
  }));
}

/** A binary 3DS: one object with two material groups. */
export function tds() {
  const { v, f } = ring();
  const chunk = (id, ...parts) => {
    const body = Buffer.concat(parts);
    const head = Buffer.alloc(6);
    head.writeUInt16LE(id, 0);
    head.writeUInt32LE(6 + body.length, 2);
    return Buffer.concat([head, body]);
  };
  const cstr = (s) => Buffer.from(`${s}\0`, 'latin1');
  const u16 = (...n) => { const b = Buffer.alloc(2 * n.length); n.forEach((x, i) => b.writeUInt16LE(x, 2 * i)); return b; };
  const u32 = (n) => { const b = Buffer.alloc(4); b.writeUInt32LE(n); return b; };
  const f32 = (list) => { const b = Buffer.alloc(4 * list.length); list.forEach((x, i) => b.writeFloatLE(x, 4 * i)); return b; };
  const material = (name, [r, g, b]) => chunk(0xafff, chunk(0xa000, cstr(name)), chunk(0xa020, chunk(0x0011, Buffer.from([r, g, b]))));
  const group = (name, faces) => chunk(0x4130, cstr(name), u16(faces.length), u16(...faces));
  const all = f.map((_, i) => i);
  const mesh = chunk(0x4100,
    chunk(0x4110, u16(v.length), f32(v.flat())),
    chunk(0x4120, u16(f.length), ...f.map(([a, b, c]) => u16(a, b, c, 0)), group('red', all.slice(0, 12)), group('blue', all.slice(12))));
  return chunk(0x4d4d, chunk(0x0002, u32(3)),
    chunk(0x3d3d, chunk(0x3d3e, u32(3)), material('red', [255, 0, 0]), material('blue', [0, 0, 255]), chunk(0x4000, cstr('secret-part-name'), mesh)));
}

/** An ASCII FBX 7.4: one model, two materials by polygon. FBXLoader is the judge of this text. */
export function fbxAscii() {
  const { v, f } = ring();
  const pvi = f.flatMap(([a, b, c]) => [a, b, -c - 1]);
  return `; FBX 7.4.0 project file
FBXHeaderExtension:  {
	FBXHeaderVersion: 1003
	FBXVersion: 7400
}
Objects:  {
	Geometry: 1000, "Geometry::ring", "Mesh" {
		Vertices: *${v.length * 3} {
			a: ${v.flat().join(',')}
		}
		PolygonVertexIndex: *${pvi.length} {
			a: ${pvi.join(',')}
		}
		GeometryVersion: 124
		LayerElementMaterial: 0 {
			Version: 101
			Name: ""
			MappingInformationType: "ByPolygon"
			ReferenceInformationType: "IndexToDirect"
			Materials: *${f.length} {
				a: ${f.map((_, i) => (i < 12 ? 0 : 1)).join(',')}
			}
		}
		Layer: 0 {
			Version: 100
			LayerElement:  {
				Type: "LayerElementMaterial"
				TypedIndex: 0
			}
		}
	}
	Model: 2000, "Model::secret-part-name", "Mesh" {
		Version: 232
		Properties70:  {
			P: "Lcl Translation", "Lcl Translation", "", "A",1,2,3
			P: "Lcl Rotation", "Lcl Rotation", "", "A",0,0,30
		}
	}
	Material: 3000, "Material::red", "" {
		Version: 102
		ShadingModel: "phong"
		Properties70:  {
			P: "DiffuseColor", "Color", "", "A",1,0,0
			P: "Shininess", "double", "Number", "",20
		}
	}
	Material: 3001, "Material::blue", "" {
		Version: 102
		ShadingModel: "lambert"
		Properties70:  {
			P: "DiffuseColor", "Color", "", "A",0,0,1
		}
	}
}
Connections:  {
	C: "OO",1000,2000
	C: "OO",3000,2000
	C: "OO",3001,2000
	C: "OO",2000,0
}
`;
}
```

- [ ] **Step 5: Write the failing tests**

Create `copy-worker/mesh/tests/weld.test.mjs`:

```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { THREE } from '../three_env.mjs';
import { weldExact } from '../weld.mjs';
import { expandedPositions } from '../describe.mjs';

test('weldExact joins only identical corners, keeps triangle order and groups, and keeps -0 apart from 0', () => {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute([0, 0, 0, 1, 0, 0, 0, 1, 0, 1, 0, 0, 0, 1, 0, 1, 1, 0, 0, 0, 0, -0, 0, 0, 1, 1, 0], 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute([1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 0, 0, 0, 1, 1, 1, 1, 1, 1], 3));
  g.addGroup(0, 6, 0);
  g.addGroup(6, 3, 1);
  const w = weldExact(g);
  // corners: (0,0,0 white) (1,0,0 white) (0,1,0 white) (1,1,0 white) (0,0,0 black) (-0,0,0 white)
  assert.equal(w.attributes.position.count, 6);
  assert.deepEqual(Array.from(w.index.array), [0, 1, 2, 1, 2, 3, 4, 5, 3]);
  assert.deepEqual(expandedPositions(w), Array.from(g.attributes.position.array));
  assert.deepEqual(w.groups, g.groups);
});
```

Create `copy-worker/mesh/tests/read_mesh.test.mjs`:

```js
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { THREE } from '../three_env.mjs';
import { OBJLoader } from 'three/examples/jsm/loaders/OBJLoader.js';
import { STLLoader } from 'three/examples/jsm/loaders/STLLoader.js';
import { PLYLoader } from 'three/examples/jsm/loaders/PLYLoader.js';
import { ColladaLoader } from 'three/examples/jsm/loaders/ColladaLoader.js';
import { ThreeMFLoader } from 'three/examples/jsm/loaders/3MFLoader.js';
import { FBXLoader } from 'three/examples/jsm/loaders/FBXLoader.js';
import { TDSLoader } from 'three/examples/jsm/loaders/TDSLoader.js';
import { readMesh } from '../read_mesh.mjs';
import { expandedPositions, sceneSummary } from '../describe.mjs';
import * as fixtures from './fixtures.mjs';

console.warn = console.info = () => {}; // the loaders' own chatter
const files = {};
let dir;
before(() => {
  dir = mkdtempSync(join(tmpdir(), 'mesh-read-'));
  const put = (name, data) => writeFileSync((files[name] = join(dir, name)), data);
  put('a.obj', fixtures.objText());
  put('b.stl', fixtures.stlBinary());
  put('c.stl', fixtures.stlAscii());
  put('d.ply', fixtures.plyAscii());
  put('e.ply', fixtures.plyBinary());
  put('f.ply', fixtures.plyPoints());
  put('g.dae', fixtures.daeText());
  put('h.3mf', fixtures.threeMf());
  put('i.3mf', fixtures.threeMf(true));
  put('j.3ds', fixtures.tds());
  put('k.fbx', fixtures.fbxAscii());
});
const bytes = (name) => { const b = readFileSync(files[name]); return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength); };
const text = (name) => readFileSync(files[name], 'utf8');
const drawn = (summary) => summary.filter((o) => o.attributes).length;
async function same(ours, three) {
  const a = await sceneSummary(ours);
  assert.ok(drawn(a) > 0, 'the fixture has something to draw');
  assert.deepEqual(a, await sceneSummary(three));
}

test('OBJ: the streaming reader builds what OBJLoader builds', async () => {
  const r = await readMesh(files['a.obj'], 'obj');
  assert.deepEqual([r.zUp, r.defaultMaterial], [false, false]);
  await same(r.root, new OBJLoader().parse(text('a.obj')));
});

test('DAE: the streaming reader builds what ColladaLoader builds', async () => {
  await same((await readMesh(files['g.dae'], 'dae')).root, new ColladaLoader().parse(text('g.dae'), '').scene);
});

test('3MF: the streaming reader builds what ThreeMFLoader builds; a coloured file falls back to it', async () => {
  for (const name of ['h.3mf', 'i.3mf']) {
    const r = await readMesh(files[name], '3mf');
    assert.equal(r.zUp, true, name);
    await same(r.root, new ThreeMFLoader().parse(bytes(name)));
  }
});

test('PLY: the streaming reader builds what PLYLoader builds, plus the viewer’s normals', async () => {
  for (const name of ['d.ply', 'e.ply', 'f.ply']) {
    const r = await readMesh(files[name], 'ply');
    assert.equal(r.defaultMaterial, true, name);
    const g = new PLYLoader().parse(bytes(name));
    g.computeVertexNormals();
    await same(new THREE.Mesh(r.root.geometry), new THREE.Mesh(g));
  }
});

test('STL: welded, without normals, the same triangles in the same order', async () => {
  for (const name of ['b.stl', 'c.stl']) {
    const r = await readMesh(files[name], 'stl');
    const g = r.root.geometry;
    assert.equal(r.defaultMaterial, true, name);
    assert.equal(g.getAttribute('normal'), undefined, name);
    assert.ok(g.index && g.attributes.position.count < g.index.count, `${name}: corners are shared`);
    assert.deepEqual(expandedPositions(g), Array.from(new STLLoader().parse(bytes(name)).attributes.position.array), name);
  }
});

test('FBX and 3DS: three’s own loaders', async () => {
  await same((await readMesh(files['k.fbx'], 'fbx')).root, new FBXLoader().parse(bytes('k.fbx'), ''));
  await same((await readMesh(files['j.3ds'], '3ds')).root, new TDSLoader().parse(bytes('j.3ds'), ''));
});

test('a file its loader rejects throws', async () => {
  writeFileSync(join(dir, 'bad.fbx'), 'not an fbx');
  await assert.rejects(readMesh(join(dir, 'bad.fbx'), 'fbx'));
});
```

- [ ] **Step 6: Run them to see them fail**

Run: `cd /Users/user/Desktop/STIKO-large-mesh-copies && node --test copy-worker/mesh/tests/`
Expected: FAIL with `Cannot find module '.../copy-worker/mesh/weld.mjs'` (and `read_mesh.mjs`, `describe.mjs`).

- [ ] **Step 7: Write `copy-worker/mesh/weld.mjs`**

```js
// Exact weld: corners whose every attribute component has the same bits become one vertex. For STL,
// whose triangles each carry their own three corners: welded, the copy holds each point once (about a
// third of the bytes) and the triangles, in their order, are unchanged. Linear: an open-addressing table
// on the bits. -0 and 0 have different bits and stay apart, so no coordinate changes.
import { THREE } from './three_env.mjs';

export function weldExact(geometry) {
  const names = Object.keys(geometry.attributes);
  const attributes = names.map((name) => geometry.attributes[name]);
  const count = attributes[0].count;
  const width = attributes.reduce((sum, a) => sum + a.itemSize, 0);
  const floats = new Float32Array(count * width);
  for (let i = 0, k = 0; i < count; i++) {
    for (const a of attributes) for (let c = 0; c < a.itemSize; c++) floats[k++] = a.getComponent(i, c);
  }
  const bits = new Uint32Array(floats.buffer);
  let capacity = 1;
  while (capacity < count * 2) capacity *= 2;
  const mask = capacity - 1;
  const table = new Int32Array(capacity).fill(-1);
  const remap = new Uint32Array(count);
  const firsts = new Uint32Array(count);
  let unique = 0;
  for (let i = 0; i < count; i++) {
    let h = 0x811c9dc5;
    for (let w = i * width, end = w + width; w < end; w++) h = Math.imul(h ^ bits[w], 0x01000193);
    for (let slot = h & mask; ; slot = (slot + 1) & mask) {
      const j = table[slot];
      if (j < 0) {
        table[slot] = i;
        remap[i] = unique;
        firsts[unique++] = i;
        break;
      }
      if (sameRow(bits, i, j, width)) {
        remap[i] = remap[j];
        break;
      }
    }
  }
  const welded = new THREE.BufferGeometry();
  let offset = 0;
  attributes.forEach((a, n) => {
    const size = a.itemSize;
    const out = new Float32Array(unique * size);
    for (let u = 0; u < unique; u++) for (let c = 0; c < size; c++) out[u * size + c] = floats[firsts[u] * width + offset + c];
    welded.setAttribute(names[n], new THREE.BufferAttribute(out, size));
    offset += size;
  });
  const index = geometry.index ? Uint32Array.from(geometry.index.array, (i) => remap[i]) : remap;
  welded.setIndex(new THREE.BufferAttribute(index, 1));
  for (const g of geometry.groups) welded.addGroup(g.start, g.count, g.materialIndex);
  return welded;
}

function sameRow(bits, i, j, width) {
  for (let a = i * width, b = j * width, end = a + width; a < end; a++, b++) if (bits[a] !== bits[b]) return false;
  return true;
}
```

- [ ] **Step 8: Write `copy-worker/mesh/describe.mjs`**

```js
// A scene as plain data: for checking the worker's readers against three's own loaders, and a copy
// against its original (tests and the fidelity gate). Async: a texture's bytes come from three_env's
// image records, or from a loaded copy's userData (load_copy.mjs).
import { createHash } from 'node:crypto';
import { imageBytes } from './three_env.mjs';
import { recordMaterial, recordObject, recordTexture } from '../../lib/model/meshCopy.ts';

/** Every component of an attribute, in order, as plain numbers. */
export function components(attribute) {
  const out = new Array(attribute.count * attribute.itemSize);
  for (let i = 0, k = 0; i < attribute.count; i++) for (let c = 0; c < attribute.itemSize; c++) out[k++] = attribute.getComponent(i, c);
  return out;
}

/** Positions corner by corner, in drawing order: what an indexed and an unindexed geometry share. */
export function expandedPositions(geometry) {
  const p = geometry.attributes.position;
  const order = geometry.index ? Array.from(geometry.index.array) : Array.from({ length: p.count }, (_, i) => i);
  return order.flatMap((i) => [p.getX(i), p.getY(i), p.getZ(i)]);
}

export async function textureBytes(texture) {
  if (texture.userData?.stikoBytes !== undefined) return texture.userData.stikoBytes;
  if (texture.isDataTexture) {
    const d = texture.image?.data;
    return d ? new Uint8Array(d.buffer, d.byteOffset, d.byteLength) : null;
  }
  return (await imageBytes(texture.image))?.bytes ?? null;
}

const sha1 = (bytes) => (bytes ? createHash('sha1').update(bytes).digest('hex') : null);

/** A material as data: its record, each texture replaced by its class, its props and its pixels' hash. */
export async function materialSummary(material) {
  const textures = [];
  const record = recordMaterial(material, (t) => textures.push(t) - 1);
  const maps = {};
  for (const [key, i] of Object.entries(record.maps)) {
    const t = textures[i];
    maps[key] = { type: t.isDataTexture ? 'DataTexture' : 'Texture', props: recordTexture(t, 'none', '').props, pixels: sha1(await textureBytes(t)) };
  }
  return { type: record.type, props: record.props, maps };
}

export function drawableType(o) {
  if (o.isLineSegments) return 'LineSegments';
  if (o.isLineLoop) return 'LineLoop';
  if (o.isLine) return 'Line';
  if (o.isPoints) return 'Points';
  return o.isMesh ? 'Mesh' : null;
}

/** Each triangle's corners rotated to start at its smallest index: meshopt's codec may rotate them; winding stays. */
function canonicalTriangles(index) {
  const out = [];
  for (let i = 0; i + 2 < index.length; i += 3) {
    const t = [index[i], index[i + 1], index[i + 2]];
    const r = t.indexOf(Math.min(...t));
    out.push(t[r], t[(r + 1) % 3], t[(r + 2) % 3]);
  }
  return out;
}

/**
 * Every object, in traversal order. Groups, bones and other empties are 'Object3D': a copy rebuilds them
 * as plain nodes, which draw and measure the same.
 */
export async function sceneSummary(root) {
  root.updateMatrixWorld(true);
  const objects = [];
  root.traverse((o) => objects.push(o));
  const out = [];
  for (const o of objects) {
    const kind = drawableType(o);
    const entry = { type: kind ?? (o.isLight || o.isCamera ? o.type : 'Object3D'), name: o.name, visible: o.visible, matrixWorld: o.matrixWorld.toArray() };
    if (kind && o.geometry?.attributes?.position) {
      const g = o.geometry;
      entry.attributes = Object.fromEntries(Object.keys(g.attributes).sort().map((k) => [k, components(g.attributes[k])]));
      entry.index = g.index ? (kind === 'Mesh' ? canonicalTriangles(Array.from(g.index.array)) : Array.from(g.index.array)) : null;
      entry.groups = g.groups.map(({ start, count, materialIndex }) => ({ start, count, materialIndex }));
      entry.materialArray = Array.isArray(o.material);
      entry.materials = await Promise.all([o.material].flat().map((m) => (m ? materialSummary(m) : null)));
      entry.props = { castShadow: o.castShadow, receiveShadow: o.receiveShadow, frustumCulled: o.frustumCulled, renderOrder: o.renderOrder };
    }
    if (o.isLight || o.isCamera) {
      entry.props = recordObject(o, () => null).props;
      entry.target = o.target?.isObject3D ? o.target.matrixWorld.toArray() : null;
    }
    out.push(entry);
  }
  return out;
}
```

- [ ] **Step 9: Write `copy-worker/mesh/read_mesh.mjs`**

```js
// File → the scene the browser's own loader builds from it (three 0.169.0), for the copy writer.
// OBJ, DAE and 3MF text and big PLY scans go through streaming versions of three's loaders, derived
// mechanically from three's own code by gen/ (read_mesh.test.mjs checks they build the same scene); STL,
// FBX and 3DS go through three's loaders unchanged. Only what the viewer itself adds is added: PLY gets
// computeVertexNormals(); STL drops its per-face normals and is welded (weld.mjs). Limits: an ASCII STL,
// an ASCII FBX, or a coloured or textured 3MF whose text passes V8's ~512 MiB string limit is rejected,
// as the browser would reject it.
import { readFileSync } from 'node:fs';
import { THREE } from './three_env.mjs';
import { STLLoader } from 'three/examples/jsm/loaders/STLLoader.js';
import { TDSLoader } from 'three/examples/jsm/loaders/TDSLoader.js';
import { FBXLoader } from 'three/examples/jsm/loaders/FBXLoader.js';
import { ThreeMFLoader } from 'three/examples/jsm/loaders/3MFLoader.js';
import { OBJLoaderStream } from './OBJLoaderStream.mjs';
import { PLYLoaderStream } from './PLYLoaderStream.mjs';
import { ColladaLoaderStream } from './ColladaLoaderStream.mjs';
import { fileLines } from './lines.mjs';
import { streamDae } from './dae_stream.mjs';
import { read3mf } from './threemf_stream.mjs';
import { weldExact } from './weld.mjs';

/** The whole file as an ArrayBuffer, without a second copy when Node already gave it its own. */
function fileBuffer(path) {
  const b = readFileSync(path);
  return b.byteOffset === 0 && b.byteLength === b.buffer.byteLength ? b.buffer : b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength);
}

/**
 * zUp: the viewer stands this format upright (3MF; Rhino later). defaultMaterial: the viewer draws it with
 * its own material (STL, PLY), so the copy records none. Throws when the loader rejects the file.
 */
export async function readMesh(path, format) {
  let root;
  let zUp = false;
  let defaultMaterial = false;
  switch (format) {
    case 'stl': {
      const geometry = new STLLoader().parse(fileBuffer(path));
      geometry.deleteAttribute('normal');
      root = new THREE.Mesh(weldExact(geometry), new THREE.MeshStandardMaterial());
      defaultMaterial = true;
      break;
    }
    case 'ply': {
      const geometry = new PLYLoaderStream().parse(fileBuffer(path));
      geometry.computeVertexNormals(); // what ModelViewerInner does to a PLY on load
      root = new THREE.Mesh(geometry, new THREE.MeshStandardMaterial());
      defaultMaterial = true;
      break;
    }
    case 'obj':
      root = new OBJLoaderStream().parseLines(fileLines(path));
      break;
    case '3ds':
      root = new TDSLoader().parse(fileBuffer(path), '');
      break;
    case 'fbx':
      root = new FBXLoader().parse(fileBuffer(path), '');
      break;
    case 'dae': {
      const { skeleton, arrays } = streamDae(path);
      globalThis.__stikoArrays = arrays;
      try {
        root = new ColladaLoaderStream().parse(skeleton, '').scene;
      } finally {
        globalThis.__stikoArrays = undefined;
      }
      break;
    }
    case '3mf': {
      // The streaming reader declines what it does not cover (colours, textures); three's own loader
      // then reads the file, as long as its XML fits in one string.
      const streamed = read3mf(path);
      root = streamed.root ?? new ThreeMFLoader().parse(fileBuffer(path));
      zUp = true;
      break;
    }
    default:
      throw new Error(`no reader for ${format}`);
  }
  // Images arrive a task later: three_env's ImageLoader answers in a microtask.
  await new Promise((resolve) => setTimeout(resolve, 0));
  return { root, zUp, defaultMaterial };
}
```

- [ ] **Step 10: Run the worker tests**

Run: `cd /Users/user/Desktop/STIKO-large-mesh-copies && node --test copy-worker/mesh/tests/ 2>&1 | grep -E "^not ok|^ℹ (tests|pass|fail)"`
Expected: `ℹ fail 0`.

If `FBX and 3DS` fails because FBXLoader rejects `fbxAscii()`, the fixture text is wrong, not the reader: read FBXLoader's error, fix the template in `fixtures.mjs` until `new FBXLoader().parse(...)` builds one mesh with two materials, and keep the test as written. The same rule applies to the 3DS writer and `TDSLoader`. If a streaming reader disagrees with three's loader on a fixture, stop and report the first differing entry of the two summaries: that is a fidelity bug, and the plan's premise.

- [ ] **Step 11: Commit**

```bash
cd /Users/user/Desktop/STIKO-large-mesh-copies
git add .gitignore copy-worker/package.json copy-worker/package-lock.json \
  copy-worker/mesh/three_env.mjs copy-worker/mesh/lines.mjs copy-worker/mesh/dae_stream.mjs copy-worker/mesh/threemf_stream.mjs \
  copy-worker/mesh/OBJLoaderStream.mjs copy-worker/mesh/PLYLoaderStream.mjs copy-worker/mesh/ColladaLoaderStream.mjs \
  copy-worker/mesh/gen/make_obj_stream.py copy-worker/mesh/gen/make_ply_stream.py copy-worker/mesh/gen/make_dae_stream.py copy-worker/mesh/gen/regenerate.sh \
  copy-worker/mesh/weld.mjs copy-worker/mesh/describe.mjs copy-worker/mesh/read_mesh.mjs \
  copy-worker/mesh/tests/fixtures.mjs copy-worker/mesh/tests/weld.test.mjs copy-worker/mesh/tests/read_mesh.test.mjs
git commit -m "feat(copy-worker): read OBJ, FBX, 3MF, STL, PLY, DAE and 3DS into the browser loader's scene

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 6: Worker writing: the scene into a copy GLB, and the command the worker runs

**Files:**
- Create: `copy-worker/mesh/fastDedup.ts` (from the spike, one change)
- Create: `copy-worker/mesh/scene_to_glb.mjs`
- Create: `copy-worker/mesh/load_copy.mjs`
- Create: `copy-worker/mesh/build_mesh.mjs`
- Modify: `copy-worker/mesh/describe.mjs` (add `worldSize`, `drawnItems`, `unmatchedItems`, `primitiveMismatches`)
- Test: `copy-worker/mesh/tests/scene_fixture.mjs`, `copy-worker/mesh/tests/scene_to_glb.test.mjs`, `copy-worker/mesh/tests/build_mesh.test.mjs`

**Interfaces:**
- Consumes: Task 4's `MESH_COPY_VERSION`, `OBJECT_SKIP`, `encodeGroups`, `isRecordedObject`, `meshCopyPlugin`, `recordMaterial`, `recordObject`, `recordProps`, `recordTexture`, `meshCopyInfo`, `meshCopyGeometry`; Task 5's `THREE`, `imageBytes`, `readMesh`, `sceneSummary`, `materialSummary`, `drawableType`, fixtures; `EDGE_MAX_TRIANGLES` (`lib/model/buildEdges.ts`), `Z_UP_TO_Y_UP_X_ROTATION` (`lib/model/upAxis.ts`).
- Produces:
  - `sceneToCopy(root, { of, zUp?, defaultMaterial?, maxExactTriangles? }): Promise<{ glb: Uint8Array, mode: 'exact'|'merged', triangles, objects, materials, textures, missingImages, droppedAttributes, morphed }>`. It changes `root` the way the viewer would before drawing: turns a Z-up root upright and bakes skinned meshes into their drawn pose. Compare a copy with `root` afterwards.
  - `drawableKind(object)`, `drawableCount(root)`, `visibleTriangles(root)` from `scene_to_glb.mjs`. The copy's `stikoCopy.mode` is `'exact'` when `visibleTriangles(root) <= maxExactTriangles`.
  - `loadCopy(glb: Uint8Array): Promise<GLTF>` and `nodeTexture: MakeTexture` from `load_copy.mjs` (Node only: textures keep their bytes in `userData.stikoBytes`).
  - From `describe.mjs`: `worldSize(root): number`; `drawnItems(root, options?: { normals?: boolean }): Promise<DrawnItems>` where `DrawnItems = { n, corners: Uint8Array, first: Uint32Array, key: Uint32Array, pos: Float64Array, attr: Uint32Array, nrm: Float32Array | null, materials: number }`; `NORMAL_TOLERANCE = 1e-6`; `sameItem(a, i, b, j, tol): boolean`; `unmatchedItems(a: DrawnItems, b: DrawnItems, tol): { original: number, copy: number }`; `primitiveMismatches(original, copy, tol, options?: { normals?: boolean }): Promise<{ original: number, copy: number }>` (the two together).
  - CLI: `node --max-old-space-size=24576 copy-worker/mesh/build_mesh.mjs <obj|fbx|3mf|stl|ply|dae|3ds> <in> <out.glb>`. Exit 0 = copy written, with one JSON line of counts on stdout; 2 = unreadable; 3 = no displayable geometry; 64 = usage; anything else = a crash (transient). It never prints names, paths or file content.

- [ ] **Step 1: Bring over the linear dedup**

```bash
cp /Users/user/Desktop/STIKO-large-files/lib/model/fastDedup.ts /Users/user/Desktop/STIKO-large-mesh-copies/copy-worker/mesh/fastDedup.ts
```

In `copy-worker/mesh/fastDedup.ts`:
1. Replace `dedup({ propertyTypes: [PropertyType.MESH, PropertyType.TEXTURE, PropertyType.MATERIAL, PropertyType.SKIN] })` with `dedup({ propertyTypes: [PropertyType.MESH, PropertyType.SKIN] })`.
2. Replace the doc comment's first line `SPIKE (large files): dedup() with a LINEAR accessor pass.` with `The copy worker's dedup(): a LINEAR accessor pass, then glTF Transform's own dedup for meshes and skins.`, and add this paragraph at the end of that comment: `Textures and materials are never merged: a mesh copy keeps one glTF material per source material record and per hidden flag, and its images are referenced from extras (lib/model/meshCopy.ts), which dedup cannot see.`
3. Replace the second doc comment's `SPIKE (large files): run right before weld().` with `Run right before weld().`

- [ ] **Step 2: The rich test scene**

Create `copy-worker/mesh/tests/scene_fixture.mjs`:

```js
// A scene with everything a loader can hand the copy writer, built from code: shared geometry and
// materials, groups and an array of materials, an image texture, a clone sharing its image, a data
// texture, vertex colours, lines, a strip, points, a hidden group, a spot light aimed at a node, a sun
// aimed outside the scene, a camera, and a skinned mesh posed after binding.
import { THREE } from '../three_env.mjs';
import { pngDataUrl } from './fixtures.mjs';

function skinned() {
  const geometry = new THREE.BoxGeometry(0.5, 2, 0.5, 1, 2, 1);
  const position = geometry.attributes.position;
  const skinIndex = [];
  const skinWeight = [];
  for (let i = 0; i < position.count; i++) {
    skinIndex.push(position.getY(i) > 0 ? 1 : 0, 0, 0, 0);
    skinWeight.push(1, 0, 0, 0);
  }
  geometry.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(skinIndex, 4));
  geometry.setAttribute('skinWeight', new THREE.Float32BufferAttribute(skinWeight, 4));
  const base = new THREE.Bone();
  const tip = new THREE.Bone();
  tip.position.y = 1;
  base.add(tip);
  const mesh = new THREE.SkinnedMesh(geometry, new THREE.MeshStandardMaterial({ color: 0x888888 }));
  mesh.name = 'skinned';
  mesh.add(base);
  mesh.bind(new THREE.Skeleton([base, tip]));
  tip.rotation.z = 0.5; // posed after binding: the copy must show this pose
  mesh.position.set(6, 0, 0);
  return mesh;
}

export function richScene() {
  const root = new THREE.Group();
  root.name = 'root';
  const texture = new THREE.TextureLoader().load(pngDataUrl());
  texture.wrapS = THREE.RepeatWrapping;
  texture.name = 'secret-texture-name';
  const again = texture.clone(); // shares texture.source: one image in the copy
  again.flipY = false;
  const pixels = new THREE.DataTexture(new Uint8Array([255, 0, 0, 255, 0, 255, 0, 255]), 2, 1);
  pixels.needsUpdate = true;
  const phong = new THREE.MeshPhongMaterial({ color: 0xcc3333, shininess: 12, map: texture, name: 'secret-material-name' });
  const lambert = new THREE.MeshLambertMaterial({ color: 0x3333cc, side: THREE.DoubleSide, map: again, emissiveMap: pixels });
  const box = new THREE.BoxGeometry(2, 1, 0.5);
  const a = new THREE.Mesh(box, [phong, lambert, phong, lambert, phong, lambert]);
  a.name = 'secret-part-name';
  a.position.set(1, 2, 3);
  a.castShadow = true;
  const b = new THREE.Mesh(box, phong);
  b.position.set(-4, 0, 0);
  b.rotation.set(0, Math.PI / 2, 0);
  b.scale.set(-1, 1, 1); // mirrored: three flips its front faces, and a merged copy must keep the same facing
  const hidden = new THREE.Group();
  hidden.visible = false;
  const torus = new THREE.TorusGeometry(1, 0.25, 6, 12).toNonIndexed();
  const colors = new Float32Array(torus.attributes.position.count * 3).map((_, i) => (i % 7) / 8);
  torus.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  hidden.add(new THREE.Mesh(torus, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.25 })));
  const path = new THREE.BufferGeometry().setFromPoints([
    new THREE.Vector3(0, 0, 0), new THREE.Vector3(1, 0, 0), new THREE.Vector3(1, 1, 0), new THREE.Vector3(0, 1, 0),
  ]);
  const lines = new THREE.LineSegments(path, new THREE.LineBasicMaterial({ color: 0x00ff00 }));
  const strip = new THREE.Line(path, new THREE.LineBasicMaterial({ color: 0x0000ff }));
  const points = new THREE.Points(path, new THREE.PointsMaterial({ size: 3, sizeAttenuation: false }));
  points.position.set(0, 0, 2);
  const aim = new THREE.Object3D();
  aim.position.set(0, -1, 0);
  const spot = new THREE.SpotLight(0xffeedd, 5, 0, 0.5);
  spot.position.set(0, 5, 0);
  spot.target = aim;
  const sun = new THREE.DirectionalLight(0xffffff, 2);
  sun.target.position.set(1, 0, 1);
  sun.target.updateMatrixWorld();
  const camera = new THREE.PerspectiveCamera(40, 1.5, 0.5, 900);
  root.add(a, b, hidden, lines, strip, points, aim, spot, sun, camera, skinned());
  return root;
}
```

- [ ] **Step 3: Write the failing tests**

Create `copy-worker/mesh/tests/scene_to_glb.test.mjs`:

```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { THREE } from '../three_env.mjs';
import { ThreeMFLoader } from 'three/examples/jsm/loaders/3MFLoader.js';
import { sceneToCopy } from '../scene_to_glb.mjs';
import { loadCopy } from '../load_copy.mjs';
import { readMesh } from '../read_mesh.mjs';
import { primitiveMismatches, sceneSummary, worldSize } from '../describe.mjs';
import { meshCopyGeometry, meshCopyInfo } from '../../../lib/model/meshCopy.ts';
import { Z_UP_TO_Y_UP_X_ROTATION } from '../../../lib/model/upAxis.ts';
import { richScene } from './scene_fixture.mjs';
import * as fixtures from './fixtures.mjs';

console.warn = console.info = () => {};
const dir = mkdtempSync(join(tmpdir(), 'mesh-write-'));
const lightsAndCameras = (summary) => summary.filter((o) => o.props && !o.attributes);
const glbJson = (glb) => {
  const b = Buffer.from(glb.buffer, glb.byteOffset, glb.byteLength);
  return JSON.parse(b.subarray(20, 20 + b.readUInt32LE(12)).toString('utf8'));
};

test('exact: the copy restores to the scene the loader built', async () => {
  const root = richScene();
  const copy = await sceneToCopy(root, { of: 'fbx' });
  assert.equal(copy.mode, 'exact');
  assert.equal(copy.missingImages, 0);
  const loaded = await loadCopy(copy.glb);
  assert.equal(meshCopyInfo(loaded.scene).of, 'fbx');
  assert.deepEqual(await sceneSummary(loaded.scene.children[0]), await sceneSummary(root));
});

// A merged copy writes line strips and loops as plain segments (joining strips would need
// KHR_mesh_primitive_restart, which GLTFLoader refuses); they draw the same, so the hashes treat them alike.
test('merged: the same triangles, segments and points, materials and hidden flags; lights stay', async () => {
  const root = richScene();
  const copy = await sceneToCopy(root, { of: 'fbx', maxExactTriangles: 0 });
  assert.equal(copy.mode, 'merged');
  const loaded = await loadCopy(copy.glb);
  const tol = 1e-6 * worldSize(root);
  assert.deepEqual(await primitiveMismatches(root, loaded.scene, tol), { original: 0, copy: 0 });
  assert.deepEqual(lightsAndCameras(await sceneSummary(loaded.scene)), lightsAndCameras(await sceneSummary(root)));
});

test('the comparison sees a moved triangle and a missing one, and allows rounding', async () => {
  const make = (shift, drop = false, flip = false) => {
    const positions = [0, 0, 0, 1, 0, 0, 0, 1, 0, 2, 0, 0, 3, 0, 0, 2, 1, 0];
    positions[3] += shift;
    const kept = drop ? positions.slice(0, 9) : positions;
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(kept, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(kept.map((_, k) => (k % 3 === 2 ? (flip ? -1 : 1) : 0)), 3));
    return new THREE.Mesh(g, new THREE.MeshBasicMaterial());
  };
  const tol = 1e-5;
  assert.deepEqual(await primitiveMismatches(make(0), make(tol / 2), tol), { original: 0, copy: 0 });
  assert.deepEqual(await primitiveMismatches(make(0), make(tol * 4), tol), { original: 1, copy: 1 });
  assert.deepEqual(await primitiveMismatches(make(0), make(0, true), tol), { original: 1, copy: 0 });
  // Normals: compared unless switched off (STL copies drop theirs on purpose).
  assert.deepEqual(await primitiveMismatches(make(0), make(0, false, true), tol), { original: 2, copy: 2 });
  assert.deepEqual(await primitiveMismatches(make(0), make(0, false, true), tol, { normals: false }), { original: 0, copy: 0 });
});

test('a skinned mesh is copied in the pose it is drawn in', async () => {
  const root = richScene();
  root.updateMatrixWorld(true);
  const skin = root.getObjectByName('skinned');
  const v = new THREE.Vector3();
  const expected = [];
  for (let i = 0; i < skin.geometry.attributes.position.count; i++) {
    expected.push(...skin.applyBoneTransform(i, v.fromBufferAttribute(skin.geometry.attributes.position, i)).toArray().map(Math.fround));
  }
  const loaded = await loadCopy((await sceneToCopy(root, { of: 'fbx' })).glb);
  const baked = loaded.scene.getObjectByName('skinned');
  assert.equal(baked.isSkinnedMesh, undefined);
  assert.equal(baked.geometry.getAttribute('skinIndex'), undefined);
  assert.deepEqual(Array.from(baked.geometry.attributes.position.array), expected);
});

test('3MF: the copy carries the viewer’s upright turn', async () => {
  const src = join(dir, 'a.3mf');
  writeFileSync(src, fixtures.threeMf());
  const read = await readMesh(src, '3mf');
  const loaded = await loadCopy((await sceneToCopy(read.root, { of: '3mf', zUp: read.zUp })).glb);
  const reference = new ThreeMFLoader().parse(new Uint8Array(fixtures.threeMf()).buffer);
  reference.rotation.x = Z_UP_TO_Y_UP_X_ROTATION; // what ModelViewerInner does to a 3MF original
  // GLTFLoader rebuilds the angle from the stored quaternion, so it is equal only to rounding; the
  // matrices compared below come from the same quaternion and are exact.
  assert.ok(Math.abs(loaded.scene.children[0].rotation.x - Z_UP_TO_Y_UP_X_ROTATION) < 1e-12);
  assert.deepEqual(await sceneSummary(loaded.scene.children[0]), await sceneSummary(reference));
});

test('STL and PLY copies hold one mesh and no material records', async () => {
  for (const [format, data] of [['stl', fixtures.stlBinary()], ['ply', fixtures.plyBinary()]]) {
    const src = join(dir, `a.${format}`);
    writeFileSync(src, data);
    const read = await readMesh(src, format);
    const copy = await sceneToCopy(read.root, { of: format, defaultMaterial: read.defaultMaterial });
    const loaded = await loadCopy(copy.glb);
    const info = meshCopyInfo(loaded.scene);
    assert.deepEqual([info.of, info.materials.length, info.textures.length], [format, 0, 0], format);
    const geometry = meshCopyGeometry(loaded.scene);
    assert.equal(geometry.hasAttribute('normal'), format === 'ply', format);
    assert.deepEqual(Array.from(geometry.attributes.position.array), Array.from(read.root.geometry.attributes.position.array), format);
  }
});

test('an image that never reached the loader is recorded as none, and counted', async () => {
  const lost = new THREE.TextureLoader().load('next-to-the-file.png');
  const root = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshPhongMaterial({ map: lost }));
  const copy = await sceneToCopy(root, { of: 'obj' });
  assert.equal(copy.missingImages, 1);
  const info = meshCopyInfo((await loadCopy(copy.glb)).scene);
  assert.deepEqual([info.textures[0].kind, info.textures[0].image], ['none', null]);
});

test('lossless meshopt compression, no quantization, one image per source', async () => {
  const json = glbJson((await sceneToCopy(richScene(), { of: 'fbx' })).glb);
  assert.ok(json.extensionsRequired.includes('EXT_meshopt_compression'));
  assert.ok(!(json.extensionsUsed ?? []).includes('KHR_mesh_quantization'));
  assert.equal(json.images.length, 2);
  assert.equal(json.scenes[0].extras.stikoCopy.textures.length, 3);
  assert.ok(!JSON.stringify(json.materials ?? []).includes('baseColorTexture'), 'no glTF material uses an image');
});
```

Create `copy-worker/mesh/tests/build_mesh.test.mjs`:

```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as fixtures from './fixtures.mjs';

const CLI = fileURLToPath(new URL('../build_mesh.mjs', import.meta.url));
const dir = mkdtempSync(join(tmpdir(), 'mesh-cli-'));
const run = (...args) => spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8' });

test('a readable file: exit 0, a GLB, and one JSON line of counts with no names', () => {
  const src = join(dir, 'a.obj');
  const out = join(dir, 'a.glb');
  writeFileSync(src, fixtures.objText());
  const r = run('obj', src, out);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(readFileSync(out).subarray(0, 4).toString('latin1'), 'glTF');
  const line = JSON.parse(r.stdout.trim());
  assert.equal(line.mode, 'exact');
  assert.equal(line.triangles, 72);
  assert.ok(!`${r.stdout}${r.stderr}`.includes('secret'), 'no names in the output');
  assert.ok(!`${r.stdout}${r.stderr}`.includes(dir), 'no paths in the output');
});

test('every format the worker takes makes a copy', () => {
  for (const [format, data] of [
    ['stl', fixtures.stlBinary()], ['ply', fixtures.plyBinary()], ['dae', fixtures.daeText()],
    ['3mf', fixtures.threeMf()], ['3ds', fixtures.tds()], ['fbx', fixtures.fbxAscii()],
  ]) {
    const src = join(dir, `x.${format}`);
    writeFileSync(src, data);
    const r = run(format, src, join(dir, `x.${format}.glb`));
    assert.equal(r.status, 0, `${format}: ${r.stderr}`);
  }
});

test('a file its loader rejects: exit 2, and only a fixed line on stderr', () => {
  const src = join(dir, 'bad.fbx');
  writeFileSync(src, 'secret garbage');
  const r = run('fbx', src, join(dir, 'bad.glb'));
  assert.equal(r.status, 2);
  assert.match(r.stderr, /^unreadable: \w+\n$/);
});

test('a file with nothing to draw: exit 3', () => {
  const src = join(dir, 'empty.obj');
  writeFileSync(src, '# nothing\n');
  assert.equal(run('obj', src, join(dir, 'empty.glb')).status, 3);
});

test('a format it does not take, or missing arguments: exit 64', () => {
  assert.equal(run('glb', 'a', 'b').status, 64);
  assert.equal(run('obj').status, 64);
});
```

- [ ] **Step 4: Run them to see them fail**

Run: `cd /Users/user/Desktop/STIKO-large-mesh-copies && node --test copy-worker/mesh/tests/scene_to_glb.test.mjs copy-worker/mesh/tests/build_mesh.test.mjs`
Expected: FAIL with `Cannot find module '.../copy-worker/mesh/scene_to_glb.mjs'` (and `load_copy.mjs`); the CLI tests fail with exit code 1 (`build_mesh.mjs` does not exist).

- [ ] **Step 5: Write `copy-worker/mesh/scene_to_glb.mjs`**

```js
// The copy writer: the scene three's loader built → a GLB in copy layout v1 (lib/model/meshCopy.ts).
//   exact  (up to EDGE_MAX_TRIANGLES): one glTF node per object and one primitive per drawable, with all
//          its attributes, its index and its groups, in the loader's own order. Nothing is merged or
//          reordered, so Stiko's crease edges and clicks see exactly what they see on the original.
//   merged (above): one primitive per drawn group, then dedup, flatten, weld and join (the steps of
//          optimizeGlb's unsegmented mode, with the linear fastDedup / unshareAccessors), then reorder.
//          Line strips and loops are written as segments: joined strips would need primitive restart,
//          which GLTFLoader refuses. Hidden flags travel on placeholder materials, as join merges nodes.
// Both are compressed losslessly: EXT_meshopt_compression on the original floats, no quantization.
// Images are the original bytes. Names stay in the copy (it is the customer's own file); none are logged.
import { Document, NodeIO, PropertyType } from '@gltf-transform/core';
import { EXTMeshoptCompression } from '@gltf-transform/extensions';
import { flatten, join, prune, reorder, weld } from '@gltf-transform/functions';
import { MeshoptEncoder } from 'meshoptimizer';
import { THREE, imageBytes } from './three_env.mjs';
import { fastDedup, unshareAccessors } from './fastDedup.ts';
import { EDGE_MAX_TRIANGLES } from '../../lib/model/buildEdges.ts';
import { Z_UP_TO_Y_UP_X_ROTATION } from '../../lib/model/upAxis.ts';
import {
  MESH_COPY_VERSION, OBJECT_SKIP, encodeGroups, isRecordedObject, recordMaterial, recordObject, recordProps, recordTexture,
} from '../../lib/model/meshCopy.ts';

const SEMANTICS = {
  position: 'POSITION', normal: 'NORMAL', tangent: 'TANGENT', color: 'COLOR_0',
  uv: 'TEXCOORD_0', uv1: 'TEXCOORD_1', uv2: 'TEXCOORD_2', uv3: 'TEXCOORD_3',
};
const TYPES = { 1: 'SCALAR', 2: 'VEC2', 3: 'VEC3', 4: 'VEC4' };
// [flag, glTF mode, the class GLTFLoader builds for it]. Order matters: a LineSegments is also a Line.
const KINDS = [
  ['isLineSegments', 1, THREE.LineSegments],
  ['isLineLoop', 2, THREE.LineLoop],
  ['isLine', 3, THREE.Line],
  ['isPoints', 0, THREE.Points],
  ['isMesh', 4, THREE.Mesh],
];

/** [flag, mode, class] for an object that draws something, else null. */
export function drawableKind(object) {
  if (!object.geometry?.attributes?.position?.count) return null;
  return KINDS.find(([flag]) => object[flag]) ?? null;
}

export function drawableCount(root) {
  let n = 0;
  root.traverse((o) => { if (drawableKind(o)) n++; });
  return n;
}

const trianglesOf = (o) => (o.geometry.index ? o.geometry.index.count : o.geometry.attributes.position.count) / 3;

/**
 * The triangles the viewer would draw edges for: meshes whose object and parents are all visible, as
 * collectEdgeSourcesForObject (lib/model/buildEdges.ts) counts them against EDGE_MAX_TRIANGLES. A copy
 * is exact up to that budget, so a copy whose original gets crease edges keeps the loader's structure.
 */
export function visibleTriangles(root) {
  let n = 0;
  root.traverseVisible((o) => {
    const kind = drawableKind(o);
    if (kind && kind[1] === 4) n += trianglesOf(o);
  });
  return n;
}

/**
 * A skinned mesh becomes a plain mesh in the pose it is drawn in: positions through three's own
 * applyBoneTransform, normals through the same skin matrix's linear part (as the shader's skinnormal
 * does; normalized, which the shader does after). Bones stay as plain nodes.
 */
function bakeSkinnedMeshes(root) {
  const skinned = [];
  root.traverse((o) => { if (o.isSkinnedMesh) skinned.push(o); });
  const v = new THREE.Vector3();
  const n = new THREE.Vector3();
  const sum = new THREE.Vector3();
  const m = new THREE.Matrix4();
  const skinIndex = new THREE.Vector4();
  const skinWeight = new THREE.Vector4();
  for (const s of skinned) {
    const src = s.geometry;
    const g = src.clone();
    g.deleteAttribute('skinIndex');
    g.deleteAttribute('skinWeight');
    g.morphAttributes = {};
    const position = g.attributes.position;
    for (let i = 0; i < position.count; i++) {
      s.applyBoneTransform(i, v.fromBufferAttribute(src.attributes.position, i));
      position.setXYZ(i, v.x, v.y, v.z);
    }
    const normal = g.attributes.normal;
    if (normal) {
      const bind = new THREE.Matrix3().setFromMatrix4(s.bindMatrix);
      const unbind = new THREE.Matrix3().setFromMatrix4(s.bindMatrixInverse);
      const bones = s.skeleton.bones.map((bone, k) => new THREE.Matrix3().setFromMatrix4(m.multiplyMatrices(bone.matrixWorld, s.skeleton.boneInverses[k])));
      for (let i = 0; i < normal.count; i++) {
        skinIndex.fromBufferAttribute(src.attributes.skinIndex, i);
        skinWeight.fromBufferAttribute(src.attributes.skinWeight, i);
        const base = v.fromBufferAttribute(src.attributes.normal, i).applyMatrix3(bind);
        sum.set(0, 0, 0);
        for (let k = 0; k < 4; k++) {
          const w = skinWeight.getComponent(k);
          if (w !== 0) sum.addScaledVector(n.copy(base).applyMatrix3(bones[skinIndex.getComponent(k)]), w);
        }
        sum.applyMatrix3(unbind).normalize();
        normal.setXYZ(i, sum.x, sum.y, sum.z);
      }
    }
    const mesh = new THREE.Mesh(g, s.material);
    for (const key of ['name', 'visible', 'castShadow', 'receiveShadow', 'frustumCulled', 'renderOrder', 'matrixAutoUpdate']) mesh[key] = s[key];
    mesh.position.copy(s.position);
    mesh.quaternion.copy(s.quaternion);
    mesh.scale.copy(s.scale);
    mesh.matrix.copy(s.matrix);
    mesh.userData = s.userData;
    const parent = s.parent;
    if (parent) {
      parent.children[parent.children.indexOf(s)] = mesh;
      mesh.parent = parent;
      s.parent = null;
    }
    for (const child of [...s.children]) mesh.add(child);
  }
}

/** Is `object` inside the tree under `root`? */
function inTree(object, root) {
  for (let p = object; p; p = p.parent) if (p === root) return true;
  return false;
}

export async function sceneToCopy(root, { of, zUp = false, defaultMaterial = false, maxExactTriangles = EDGE_MAX_TRIANGLES } = {}) {
  await MeshoptEncoder.ready;
  // What the viewer does before drawing, in its order: stand a Z-up original upright, then draw skins posed.
  if (zUp) root.rotation.x = Z_UP_TO_Y_UP_X_ROTATION;
  root.updateMatrixWorld(true);
  bakeSkinnedMeshes(root);
  root.updateMatrixWorld(true);

  let triangles = 0;
  let objects = 0;
  let morphed = 0;
  root.traverse((o) => {
    const kind = drawableKind(o);
    if (!kind) return;
    objects++;
    if (kind[1] === 4) triangles += trianglesOf(o);
    if (o.morphTargetInfluences?.some((x) => x !== 0)) morphed++;
  });
  const mode = visibleTriangles(root) <= maxExactTriangles ? 'exact' : 'merged';

  const doc = new Document();
  const buffer = doc.createBuffer();
  const stats = { missingImages: 0, droppedAttributes: 0 };

  // ---- Records: every material once, in traversal order, then its textures. ----
  const materials = [];
  const materialIndex = new Map();
  const textureObjects = [];
  const textureIndex = new Map();
  const indexOfTexture = (t) => {
    if (!textureIndex.has(t)) {
      textureIndex.set(t, textureObjects.length);
      textureObjects.push(t);
    }
    return textureIndex.get(t);
  };
  const indexOfMaterial = (m) => {
    if (!m) return null;
    if (!materialIndex.has(m)) {
      materialIndex.set(m, materials.length);
      materials.push(recordMaterial(m, indexOfTexture));
    }
    return materialIndex.get(m);
  };
  if (!defaultMaterial) root.traverse((o) => { if (drawableKind(o)) for (const m of [o.material].flat()) indexOfMaterial(m); });

  // One glTF image per pixel source: textures that share an image (clones) store it once.
  const textures = [];
  const imageOfRecord = [];
  const images = new Map();
  for (const t of textureObjects) {
    const source = t.source ?? t;
    if (!images.has(source)) {
      let entry = { kind: 'none', mime: '', image: null };
      if (t.isDataTexture) {
        const data = t.image?.data;
        if (data) {
          const bytes = new Uint8Array(data.buffer, data.byteOffset, data.byteLength).slice();
          entry = { kind: 'data', mime: 'application/octet-stream', image: doc.createTexture('').setImage(bytes).setMimeType('application/octet-stream') };
        }
      } else {
        const found = await imageBytes(t.image);
        if (found) entry = { kind: 'image', mime: found.mime, image: doc.createTexture('').setImage(found.bytes).setMimeType(found.mime) };
      }
      if (entry.kind === 'none') stats.missingImages++;
      images.set(source, entry);
    }
    const { kind, mime, image } = images.get(source);
    textures.push(recordTexture(t, kind, mime));
    imageOfRecord.push(image);
  }

  // ---- Geometry ----
  const accessors = new Map(); // a BufferAttribute or index → its accessor: shared data is stored once
  function attributeAccessor(attribute, start = 0, count = attribute.count) {
    const whole = start === 0 && count === attribute.count;
    if (whole && accessors.has(attribute)) return accessors.get(attribute);
    const size = attribute.itemSize;
    let array = attribute.array;
    if (!whole || attribute.isInterleavedBufferAttribute || !(array instanceof Float32Array) || attribute.normalized || array.length !== count * size) {
      array = new Float32Array(count * size);
      for (let i = 0; i < count; i++) for (let c = 0; c < size; c++) array[i * size + c] = attribute.getComponent(start + i, c);
    }
    const accessor = doc.createAccessor('').setType(TYPES[size]).setArray(array).setBuffer(buffer);
    if (whole) accessors.set(attribute, accessor);
    return accessor;
  }
  function indexAccessor(index, start = 0, count = index.count) {
    const whole = start === 0 && count === index.count;
    if (whole && accessors.has(index)) return accessors.get(index);
    const src = index.array;
    const typed = src instanceof Uint32Array || src instanceof Uint16Array;
    const array = whole && typed && src.length === count ? src : typed ? src.slice(start, start + count) : Uint32Array.from(src.subarray(start, start + count));
    const accessor = doc.createAccessor('').setType('SCALAR').setArray(array).setBuffer(buffer);
    if (whole) accessors.set(index, accessor);
    return accessor;
  }
  function setAttributes(primitive, geometry, start, count) {
    for (const [name, attribute] of Object.entries(geometry.attributes)) {
      const semantic = SEMANTICS[name];
      if (!semantic) {
        stats.droppedAttributes++;
        continue;
      }
      primitive.setAttribute(semantic, attributeAccessor(attribute, start, count));
    }
  }

  function exactMesh(object, kind) {
    const g = object.geometry;
    const primitive = doc.createPrimitive().setMode(kind[1]);
    setAttributes(primitive, g);
    if (g.index) primitive.setIndices(indexAccessor(g.index));
    const mesh = doc.createMesh('').addPrimitive(primitive);
    if (!defaultMaterial) {
      const extras = { stikoMaterials: [object.material].flat().map(indexOfMaterial) };
      if (Array.isArray(object.material)) extras.stikoMaterialArray = true;
      if (g.groups.length) extras.stikoGroups = encodeGroups(g.groups);
      mesh.setExtras(extras);
    }
    return mesh;
  }

  const placeholders = new Map(); // `${record}:${hidden}` → its glTF material (merged copies)
  function placeholder(record, hidden) {
    const key = `${record}:${hidden}`;
    if (!placeholders.has(key)) {
      placeholders.set(key, doc.createMaterial('').setExtras(hidden ? { stikoMaterial: record, stikoHidden: true } : { stikoMaterial: record }));
    }
    return placeholders.get(key);
  }
  /** A strip's or loop's range as LINES pairs: what three draws, without primitive restart. */
  function segmentPairs(g, start, end, loop) {
    const at = (k) => (g.index ? g.index.getX(k) : k);
    const pairs = [];
    const last = loop ? end : end - 1;
    for (let k = start; k < last; k++) pairs.push(at(k), at(k + 1 < end ? k + 1 : start));
    return Uint32Array.from(pairs);
  }
  /** One primitive per drawn range: three draws each group with its own material only when the material is an array. */
  function mergedMesh(object, kind, hidden) {
    const g = object.geometry;
    const total = g.index ? g.index.count : g.attributes.position.count;
    const array = Array.isArray(object.material);
    const ranges = array ? g.groups : [{ start: 0, count: total, materialIndex: 0 }];
    const strip = kind[1] === 2 || kind[1] === 3; // LINE_LOOP or LINE_STRIP
    const mesh = doc.createMesh('');
    for (const range of ranges) {
      const start = Math.max(range.start, 0);
      const end = Math.min(range.start + range.count, total);
      const material = array ? object.material[range.materialIndex ?? 0] : object.material;
      if (end <= start || (array && !material)) continue;
      const primitive = doc.createPrimitive().setMode(strip ? 1 : kind[1]);
      if (strip) {
        setAttributes(primitive, g);
        primitive.setIndices(doc.createAccessor('').setType('SCALAR').setArray(segmentPairs(g, start, end, kind[1] === 2)).setBuffer(buffer));
      } else if (g.index) {
        setAttributes(primitive, g);
        primitive.setIndices(indexAccessor(g.index, start, end - start));
      } else {
        setAttributes(primitive, g, start, end - start);
      }
      if (!defaultMaterial) primitive.setMaterial(placeholder(indexOfMaterial(material), hidden));
      mesh.addPrimitive(primitive);
    }
    return mesh.listPrimitives().length ? mesh : null;
  }

  // ---- Nodes ----
  const targetIds = new Map(); // a light's target inside the scene → its stikoId
  root.traverse((o) => {
    if (isRecordedObject(o) && o.target?.isObject3D && inTree(o.target, root) && !targetIds.has(o.target)) targetIds.set(o.target, targetIds.size);
  });
  const fresh = new Map(); // class → a new instance, for recordProps
  const freshOf = (Class) => fresh.get(Class) ?? fresh.set(Class, new Class()).get(Class);

  function node(object, hiddenAbove) {
    const hidden = hiddenAbove || !object.visible;
    const kind = drawableKind(object);
    const n = doc.createNode(object.name || '');
    if (object.matrixAutoUpdate) {
      n.setTranslation(object.position.toArray()).setRotation(object.quaternion.toArray()).setScale(object.scale.toArray());
    } else {
      n.setMatrix(object.matrix.toArray());
    }
    const extras = {};
    if (mode === 'exact') {
      if (!object.visible) extras.stikoHidden = true;
      if (isRecordedObject(object)) extras.stikoObject = recordObject(object, (t) => targetIds.get(t) ?? null);
      else {
        const props = recordProps(object, freshOf(kind ? kind[2] : THREE.Object3D), OBJECT_SKIP);
        if (Object.keys(props).length) extras.stikoProps = props;
      }
    } else if (isRecordedObject(object)) {
      // A merged copy flattens the tree, so a parent's hidden flag must be on the light itself. Drawables
      // carry theirs on the material (placeholder); groups and their props go, as nothing is under them.
      extras.stikoObject = recordObject(object, (t) => targetIds.get(t) ?? null);
      if (hidden) extras.stikoHidden = true;
    }
    if (targetIds.has(object)) extras.stikoId = targetIds.get(object);
    if (kind) {
      const mesh = mode === 'exact' ? exactMesh(object, kind) : mergedMesh(object, kind, hidden);
      if (mesh) n.setMesh(mesh);
    }
    if (Object.keys(extras).length) n.setExtras(extras);
    for (const child of object.children) n.addChild(node(child, hidden));
    return n;
  }

  const scene = doc.createScene('');
  scene.addChild(node(root, false));
  doc.getRoot().setDefaultScene(scene);

  if (mode === 'merged') {
    await doc.transform(
      fastDedup(),
      // cleanup: false on flatten and join: their own prune drops every empty node, extras or not, and
      // lights and light targets are empty nodes with extras. The prune below keeps them.
      flatten({ cleanup: false }),
      fastDedup(),
      unshareAccessors(),
      weld(),
      join({ keepNamed: false, cleanup: false }),
      // Only geometry is pruned: the images are used by no glTF material. keepIndices: an index is never
      // dropped, so what is drawn is never re-derived.
      prune({
        propertyTypes: [PropertyType.NODE, PropertyType.MESH, PropertyType.PRIMITIVE, PropertyType.ACCESSOR],
        keepAttributes: true, keepIndices: true, keepExtras: true,
      }),
      reorder({ encoder: MeshoptEncoder, target: 'size' }),
    );
  }

  // Image indexes are only final now.
  const list = doc.getRoot().listTextures();
  textures.forEach((record, i) => {
    record.image = imageOfRecord[i] ? list.indexOf(imageOfRecord[i]) : null;
    if (record.image === -1) throw new Error('a copy image was dropped');
  });
  scene.setExtras({ stikoCopy: { version: MESH_COPY_VERSION, of, mode, materials, textures } });

  doc.createExtension(EXTMeshoptCompression).setRequired(true).setEncoderOptions({ method: EXTMeshoptCompression.EncoderMethod.QUANTIZE });
  const io = new NodeIO().registerExtensions([EXTMeshoptCompression]).registerDependencies({ 'meshopt.encoder': MeshoptEncoder });
  const glb = await io.writeBinary(doc);
  return { glb, mode, triangles, objects, materials: materials.length, textures: textures.length, morphed, ...stats };
}
```

- [ ] **Step 6: Write `copy-worker/mesh/load_copy.mjs`**

```js
// Opens a copy GLB in Node the way the viewer opens it (GLTFLoader + meshopt decoder + the copy plugin),
// for tests and the fidelity gate. No pixels are decoded: each texture keeps its image bytes in
// userData.stikoBytes, so a copy's textures can be compared with the original's.
import { THREE } from './three_env.mjs';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';
import { meshCopyPlugin } from '../../lib/model/meshCopy.ts';

export const nodeTexture = (record, bytes) => {
  const texture = record.type === 'DataTexture' ? new THREE.DataTexture() : new THREE.Texture();
  texture.userData.stikoBytes = bytes;
  return texture;
};

export function loadCopy(glb) {
  const loader = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder).register(meshCopyPlugin(nodeTexture));
  const data = glb.buffer.slice(glb.byteOffset, glb.byteOffset + glb.byteLength);
  return new Promise((resolve, reject) => loader.parse(data, '', resolve, reject));
}
```

- [ ] **Step 7: Add the drawn-item comparison to `copy-worker/mesh/describe.mjs`**

A merged copy is the same set of drawn triangles, segments and points, but not in the same objects or order, and a part that `join` moved into another node's frame is rounded to float32 there. So the comparison matches items one to one within a tolerance, not by exact hashes.

Change its three_env import to `import { THREE, imageBytes } from './three_env.mjs';`. Append:

```js
/** The diagonal of the scene's bounding box: tolerances are fractions of it. */
export function worldSize(root) {
  root.updateMatrixWorld(true);
  return new THREE.Box3().setFromObject(root).getSize(new THREE.Vector3()).length();
}

const FNV = 0x811c9dc5;
const mix = (h, x) => Math.imul(h ^ x, 0x01000193) >>> 0;
const f32 = new Float32Array(1);
const u32 = new Uint32Array(f32.buffer);
const bitsOf = (x) => { f32[0] = x; return u32[0]; };
const hashString = (s) => { let h = FNV; for (let i = 0; i < s.length; i++) h = mix(h, s.charCodeAt(i)); return h; };

/** [start, end, material] for each range three draws with a material. */
function drawnRanges(o) {
  const g = o.geometry;
  const total = g.index ? g.index.count : g.attributes.position.count;
  return Array.isArray(o.material)
    ? g.groups.map((r) => [Math.max(r.start, 0), Math.min(r.start + r.count, total), o.material[r.materialIndex]])
    : [[0, total, o.material]];
}

/** [items, corners] a range draws; must agree with cornerLists. */
function itemCount(kind, start, end) {
  const n = Math.max(end - start, 0);
  if (kind === 'Mesh') return [Math.floor(n / 3), 3 * Math.floor(n / 3)];
  if (kind === 'Points') return [n, n];
  if (kind === 'LineSegments') return [Math.floor(n / 2), 2 * Math.floor(n / 2)];
  if (kind === 'Line') return [Math.max(n - 1, 0), 2 * Math.max(n - 1, 0)];
  return [n, 2 * n]; // LineLoop
}

/**
 * The vertex indices of each item a range draws. A mirrored object's triangles are read in reverse: three
 * flips its front face, and baking the mirror into the vertices (join) reverses the winding instead.
 */
function* cornerLists(kind, start, end, at, mirrored) {
  if (kind === 'Mesh') for (let k = start; k + 2 < end; k += 3) yield mirrored ? [at(k), at(k + 2), at(k + 1)] : [at(k), at(k + 1), at(k + 2)];
  else if (kind === 'Points') for (let k = start; k < end; k++) yield [at(k)];
  else if (kind === 'LineSegments') for (let k = start; k + 1 < end; k += 2) yield [at(k), at(k + 1)];
  else if (kind === 'Line') for (let k = start; k + 1 < end; k++) yield [at(k), at(k + 1)];
  else for (let k = start; k < end; k++) yield [at(k), at(k + 1 < end ? k + 1 : start)];
}

/**
 * Everything the scene draws, one item per triangle, segment and point, in flat typed arrays: each item's
 * corner count and first corner; each corner's world position (a skinned mesh's in its drawn pose), its
 * world normal, unit length (NaN where the geometry has none; Infinity, "not compared", for a skinned
 * mesh, whose normals the GPU skins: no gate file has skins), and one hash of its UV and colour bits; and each item's key, what
 * must match exactly: its material (materialSummary), whether it is hidden (the object or a parent),
 * triangle/segment/point (strips, loops and segment lists all draw segments), and its corners' attribute
 * hashes as a set. `materials` is how many material objects are drawn with. `{ normals: false }` leaves
 * normals out (`nrm` is null).
 */
export async function drawnItems(root, { normals = true } = {}) {
  root.updateMatrixWorld(true);
  const drawables = [];
  root.traverse((o) => { if (drawableType(o) && o.geometry?.attributes?.position?.count) drawables.push(o); });
  let n = 0;
  let cornersTotal = 0;
  for (const o of drawables) {
    for (const [start, end, material] of drawnRanges(o)) {
      if (!material) continue;
      const [items, corners] = itemCount(drawableType(o), start, end);
      n += items;
      cornersTotal += corners;
    }
  }
  const out = {
    n,
    corners: new Uint8Array(n),
    first: new Uint32Array(n),
    key: new Uint32Array(n),
    pos: new Float64Array(cornersTotal * 3),
    attr: new Uint32Array(cornersTotal),
    nrm: normals ? new Float32Array(cornersTotal * 3) : null,
  };
  const materialHashes = new Map();
  const v = new THREE.Vector3();
  const nv = new THREE.Vector3();
  const normalMatrix = new THREE.Matrix3();
  let i = 0;
  let c = 0;
  for (const o of drawables) {
    let hidden = 0;
    for (let p = o; p; p = p.parent) if (!p.visible) hidden = 1;
    const kind = drawableType(o);
    const code = kind === 'Mesh' ? 1 : kind === 'Points' ? 2 : 3;
    const mirrored = o.matrixWorld.determinant() < 0;
    const g = o.geometry;
    const { position, uv, color, normal } = g.attributes;
    normalMatrix.getNormalMatrix(o.matrixWorld);
    const at = (k) => (g.index ? g.index.getX(k) : k);
    const attrOf = (vi) => {
      let h = FNV;
      if (uv) h = mix(mix(h, bitsOf(uv.getX(vi))), bitsOf(uv.getY(vi)));
      if (color) h = mix(mix(mix(h, bitsOf(color.getX(vi))), bitsOf(color.getY(vi))), bitsOf(color.getZ(vi)));
      return h;
    };
    for (const [start, end, material] of drawnRanges(o)) {
      if (!material) continue;
      if (!materialHashes.has(material)) materialHashes.set(material, hashString(JSON.stringify(await materialSummary(material))));
      const base = mix(mix(materialHashes.get(material), hidden), code);
      for (const list of cornerLists(kind, start, end, at, mirrored)) {
        out.corners[i] = list.length;
        out.first[i] = c;
        const hashes = [];
        for (const vi of list) {
          v.fromBufferAttribute(position, vi);
          if (o.isSkinnedMesh) o.applyBoneTransform(vi, v); // drawn posed, as the GPU skins it
          v.applyMatrix4(o.matrixWorld);
          out.pos[c * 3] = v.x;
          out.pos[c * 3 + 1] = v.y;
          out.pos[c * 3 + 2] = v.z;
          if (out.nrm && normal && !o.isSkinnedMesh) {
            nv.fromBufferAttribute(normal, vi).applyMatrix3(normalMatrix).normalize();
            out.nrm.set([nv.x, nv.y, nv.z], c * 3);
          } else if (out.nrm) {
            out.nrm.fill(normal && o.isSkinnedMesh ? Infinity : NaN, c * 3, c * 3 + 3);
          }
          out.attr[c] = attrOf(vi);
          hashes.push(out.attr[c]);
          c++;
        }
        out.key[i] = hashes.sort((x, y) => x - y).reduce(mix, base);
        i++;
      }
    }
  }
  if (i !== n || c !== cornersTotal) throw new Error('drawnItems: count mismatch');
  out.materials = materialHashes.size;
  return out;
}

/** Unit normals agree to 32-bit rounding after a transform: about 8 float32 steps at 1.0. */
export const NORMAL_TOLERANCE = 1e-6;

/**
 * Corner `ci` of item `i` in `a` and corner `cj` of item `j` in `b`: same attribute hash, within `tol` on
 * each axis, and, when both sides record normals, both without one or both within NORMAL_TOLERANCE.
 * A skinned corner's normal (Infinity) is not compared.
 */
function closeCorner(a, i, ci, b, j, cj, tol) {
  const p = a.first[i] + ci;
  const q = b.first[j] + cj;
  if (a.attr[p] !== b.attr[q]) return false;
  for (let axis = 0; axis < 3; axis++) if (Math.abs(a.pos[p * 3 + axis] - b.pos[q * 3 + axis]) > tol) return false;
  if (a.nrm && b.nrm && a.nrm[p * 3] !== Infinity && b.nrm[q * 3] !== Infinity) {
    const none = Number.isNaN(a.nrm[p * 3]);
    if (none !== Number.isNaN(b.nrm[q * 3])) return false;
    if (!none) for (let axis = 0; axis < 3; axis++) if (Math.abs(a.nrm[p * 3 + axis] - b.nrm[q * 3 + axis]) > NORMAL_TOLERANCE) return false;
  }
  return true;
}

/**
 * Item `i` of `a` and item `j` of `b` draw the same thing: same key and corner count, and some rotation
 * of the corners (winding kept; a segment either way round) puts every corner within `tol`.
 */
export function sameItem(a, i, b, j, tol) {
  if (a.key[i] !== b.key[j] || a.corners[i] !== b.corners[j]) return false;
  const close = (ci, cj) => closeCorner(a, i, ci, b, j, cj, tol);
  const n = a.corners[i];
  if (n === 1) return close(0, 0);
  if (n === 2) return (close(0, 0) && close(1, 1)) || (close(0, 1) && close(1, 0));
  for (let r = 0; r < 3; r++) if (close(0, r) && close(1, (r + 1) % 3) && close(2, (r + 2) % 3)) return true;
  return false;
}

const NEAR = [[0, 0, 0]];
for (const dx of [-1, 0, 1]) for (const dy of [-1, 0, 1]) for (const dz of [-1, 0, 1]) if (dx || dy || dz) NEAR.push([dx, dy, dz]);

/**
 * How many items of `a` have no partner in `b`, and of `b` none in `a`. Partners are sameItem; each item
 * is used once. Candidates come
 * from a hash table of centroid cells 16·tol wide: a partner's centroid is within tol, so it is in the
 * item's own cell or, rarely, a neighbouring one, which is searched only then.
 */
export function unmatchedItems(a, b, tol) {
  const cell = 16 * tol;
  const size = 2 ** Math.max(1, Math.ceil(Math.log2(2 * b.n + 1)));
  const mask = size - 1;
  const heads = new Int32Array(size).fill(-1);
  const next = new Int32Array(b.n);
  const used = new Uint8Array(b.n);
  const centroidCell = (items, i, axis) => {
    let s = 0;
    for (let k = 0; k < items.corners[i]; k++) s += items.pos[(items.first[i] + k) * 3 + axis];
    return Math.floor(s / items.corners[i] / cell);
  };
  const bucket = (key, x, y, z) => mix(mix(mix(key, x), y), z) & mask;
  for (let j = 0; j < b.n; j++) {
    const h = bucket(b.key[j], centroidCell(b, j, 0), centroidCell(b, j, 1), centroidCell(b, j, 2));
    next[j] = heads[h];
    heads[h] = j;
  }
  let original = 0;
  for (let i = 0; i < a.n; i++) {
    const x = centroidCell(a, i, 0);
    const y = centroidCell(a, i, 1);
    const z = centroidCell(a, i, 2);
    let found = false;
    for (const [dx, dy, dz] of NEAR) {
      for (let j = heads[bucket(a.key[i], x + dx, y + dy, z + dz)]; j !== -1 && !found; j = next[j]) {
        if (!used[j] && sameItem(a, i, b, j, tol)) {
          used[j] = 1;
          found = true;
        }
      }
      if (found) break;
    }
    if (!found) original++;
  }
  let copy = 0;
  for (let j = 0; j < b.n; j++) if (!used[j]) copy++;
  return { original, copy };
}

/** { original: 0, copy: 0 } when the copy draws exactly the original's items, within `tol`. */
export async function primitiveMismatches(original, copy, tol, options = {}) {
  return unmatchedItems(await drawnItems(original, options), await drawnItems(copy, options), tol);
}
```

Memory, for the gate: about 140 bytes per triangle per side (positions as float64, normals as float32), so a 10-million-triangle file needs about 2 GB on top of the two scenes.

- [ ] **Step 8: Write `copy-worker/mesh/build_mesh.mjs`**

```js
// The copy worker's mesh route (copy_core.py runs it):
//   node --max-old-space-size=24576 build_mesh.mjs <obj|fbx|3mf|stl|ply|dae|3ds> <in> <out.glb>
// exit 0: copy written, one JSON line of counts on stdout; 2: the loader rejected the file; 3: nothing to
// draw; 64: usage. Any other exit (a crash, out of memory) is transient for the worker.
// The output never holds a name, a path or file content: the loaders' own console output is silenced,
// and errors are reported by class only.
import { writeFileSync } from 'node:fs';

for (const key of ['log', 'info', 'warn', 'error', 'debug']) console[key] = () => {};
const FORMATS = new Set(['obj', 'fbx', '3mf', 'stl', 'ply', 'dae', '3ds']);
const [format, src, dst] = process.argv.slice(2);
if (!FORMATS.has(format) || !src || !dst) {
  process.stderr.write('usage: build_mesh.mjs <obj|fbx|3mf|stl|ply|dae|3ds> <in> <out.glb>\n');
  process.exit(64);
}

const { readMesh } = await import('./read_mesh.mjs');
const { drawableCount, sceneToCopy } = await import('./scene_to_glb.mjs');
const started = Date.now();
let read;
try {
  read = await readMesh(src, format);
} catch (error) {
  process.stderr.write(`unreadable: ${error?.name ?? 'Error'}\n`);
  process.exit(2);
}
if (!drawableCount(read.root)) {
  process.stderr.write('no displayable geometry\n');
  process.exit(3);
}
try {
  const copy = await sceneToCopy(read.root, { of: format, zUp: read.zUp, defaultMaterial: read.defaultMaterial });
  writeFileSync(dst, copy.glb);
  const { glb, ...counts } = copy;
  process.stdout.write(`${JSON.stringify({
    ...counts,
    glbBytes: glb.byteLength,
    seconds: (Date.now() - started) / 1000,
    peakRssGiB: +(process.resourceUsage().maxRSS / 2 ** 20).toFixed(2),
  })}\n`);
} catch (error) {
  process.stderr.write(`writer failed: ${error?.name ?? 'Error'}\n`);
  process.exit(1);
}
```

- [ ] **Step 9: Run the worker tests**

Run: `cd /Users/user/Desktop/STIKO-large-mesh-copies && node --test copy-worker/mesh/tests/ 2>&1 | grep -E "^not ok|^ℹ (tests|pass|fail)"`
Expected: `ℹ fail 0`.

How to read a failure:
- `exact: …` failing on one entry means the copy lost something the viewer would show. Print both summaries' first differing entry (`JSON.stringify` of `a[i]` and `b[i]`) and fix the writer or `lib/model/meshCopy.ts`, never the summary.
- `merged: …` reporting mismatches: check `prune` kept the images (the `list.indexOf` guard throws if not) and that `join` did not merge two placeholder materials.
- A `GLTFLoader` error about `EXT_meshopt_compression` means `setMeshoptDecoder` is missing in `load_copy.mjs`.

Then: `npx tsc --noEmit -p . && echo TSC-CLEAN` (it checks `copy-worker/mesh/fastDedup.ts`).
Expected: `TSC-CLEAN`.

- [ ] **Step 10: Commit**

```bash
cd /Users/user/Desktop/STIKO-large-mesh-copies
git add copy-worker/mesh/fastDedup.ts copy-worker/mesh/scene_to_glb.mjs copy-worker/mesh/load_copy.mjs copy-worker/mesh/build_mesh.mjs \
  copy-worker/mesh/describe.mjs copy-worker/mesh/tests/scene_fixture.mjs copy-worker/mesh/tests/scene_to_glb.test.mjs copy-worker/mesh/tests/build_mesh.test.mjs
git commit -m "feat(copy-worker): write mesh copies in layout v1, exact or merged, losslessly compressed

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 7: Worker routing: mesh files go to `build_mesh.mjs`; the image and the README

**Files:**
- Modify: `copy-worker/copy_core.py`
- Modify: `copy-worker/app.py`
- Modify: `copy-worker/README.md`
- Test: `copy-worker/tests/test_copy_core.py`

**Interfaces:**
- Consumes: Task 6's CLI `node --max-old-space-size=24576 copy-worker/mesh/build_mesh.mjs <format> <in> <out.glb>` with exits 0 / 2 (unreadable) / 3 (no displayable geometry) / 64 (usage) / other (crash), and its one JSON line of counts on stdout.
- Produces:
  - `copy_core.input_suffix(name)` also answers `.obj`, `.fbx`, `.3mf`, `.stl`, `.ply`, `.dae`, `.3ds` (never `.3dm` in this plan).
  - `copy_core.MESH_SUFFIXES`, `MESH_SCRIPT`, `MESH_TIMEOUT_S = 720`, `MESH_HEAP_MB = 24576`, `MESH_COUNT_KEYS`.
  - `copy_core.run_mesh(src, glb, run=subprocess.run, node=NODE) -> dict` (the counts it logged).
  - `copy_core.mesh_counts(stdout) -> dict`.
  - `copy_core.convert(...)` returns `'mesh'` for a mesh file. The refusal text becomes `'not a 3D file this worker copies'`.

- [ ] **Step 1: Write the failing tests**

In `copy-worker/tests/test_copy_core.py`:

1. Replace the `test_input_suffix` parametrize list with:

```python
@pytest.mark.parametrize('name,suffix', [
    ('Part.STEP', '.step'), ('a.stp', '.step'), ('b.IGS', '.iges'), ('c.iges', '.iges'), ('d.brep', '.brep'),
    ('dir/x.stp', '.step'), ('e.sldprt', None), ('f.glb', None), ('.step', None), ('noext', None), ('', None),
    ('Scan.OBJ', '.obj'), ('g.fbx', '.fbx'), ('h.3mf', '.3mf'), ('i.stl', '.stl'), ('j.ply', '.ply'),
    ('k.dae', '.dae'), ('l.3ds', '.3ds'), ('m.3dm', None), ('n.gltf', None),
])
```

2. In `test_validate_job_takes_step_and_refuses_the_rest`, change the last line to:

```python
    assert e.value.status == 422 and e.value.reason == 'not a 3D file this worker copies'
    assert copy_core.validate_job({**body, 'filename': 'scan.obj'}, storage, callback)['filename'] == 'scan.obj'
```

3. In `test_the_caps_are_the_specs`, add:

```python
    assert copy_core.MESH_TIMEOUT_S == 720
    assert copy_core.MESH_HEAP_MB == 24576
```

4. Append:

```python
# --- the mesh route ---------------------------------------------------------------------------

MESH = ('.obj', '.fbx', '.3mf', '.stl', '.ply', '.dae', '.3ds')
COUNTS = '{"mode":"exact","triangles":72,"objects":1,"materials":1,"textures":0,"morphed":0,"missingImages":0,"droppedAttributes":0,"glbBytes":4000,"seconds":0.5,"peakRssGiB":0.2}\n'


def mesh_runner(rc=0, write_glb=GLB, calls=None, stdout=COUNTS):
    """A fake subprocess.run for build_mesh.mjs: rc 0 writes the GLB and prints the counts line;
    'timeout' raises."""
    def run(cmd, **kw):
        if calls is not None:
            calls.append((cmd, kw))
        if rc == 'timeout':
            raise subprocess.TimeoutExpired(cmd=cmd, timeout=kw.get('timeout'))
        r = R(rc)
        if rc == 0:
            if write_glb is not None:
                Path(cmd[-1]).write_bytes(write_glb)
            r.stdout = stdout
        return r
    return run


@pytest.mark.parametrize('suffix', MESH)
def test_a_mesh_file_goes_to_build_mesh_and_nothing_else(tmp_path, suffix):
    calls = []
    src, glb = tmp_path / ('input' + suffix), tmp_path / 'copy.glb'
    assert copy_core.convert(src, tmp_path, glb, run=mesh_runner(calls=calls)) == 'mesh'
    assert len(calls) == 1
    cmd, kw = calls[0]
    assert cmd == ['node', '--max-old-space-size=24576', str(copy_core.MESH_SCRIPT), suffix[1:], str(src), str(glb)]
    assert kw['timeout'] == 720


def test_a_big_mesh_file_is_never_given_to_the_browser_converter(tmp_path):
    src = sized(tmp_path / 'input.obj', 300 * 1024 * 1024)
    calls = []
    copy_core.convert(src, tmp_path, tmp_path / 'copy.glb', run=mesh_runner(calls=calls))
    assert [c[0][2] for c in calls] == [str(copy_core.MESH_SCRIPT)]


@pytest.mark.parametrize('rc,reason', [(2, 'unreadable'), (3, 'no displayable geometry'), ('timeout', 'timeout')])
def test_mesh_verdicts(tmp_path, rc, reason):
    with pytest.raises(JobFailed, match=reason):
        copy_core.convert(tmp_path / 'input.fbx', tmp_path, tmp_path / 'copy.glb', run=mesh_runner(rc=rc))


@pytest.mark.parametrize('rc', [1, -9, 64, 137])
def test_a_mesh_build_that_crashes_is_transient(tmp_path, rc):
    with pytest.raises(RuntimeError) as e:
        copy_core.convert(tmp_path / 'input.stl', tmp_path, tmp_path / 'copy.glb', run=mesh_runner(rc=rc))
    assert not isinstance(e.value, JobFailed)


def test_a_mesh_copy_that_is_not_a_glb_is_a_verdict(tmp_path):
    with pytest.raises(JobFailed, match='bad_glb'):
        copy_core.convert(tmp_path / 'input.ply', tmp_path, tmp_path / 'copy.glb', run=mesh_runner(write_glb=b'nope'))


def test_mesh_counts_keep_numbers_and_the_mode_only():
    line = '{"mode":"merged","triangles":5,"name":"secret-part-name","seconds":1.5,"flag":true}\n'
    assert copy_core.mesh_counts(line) == {'mode': 'merged', 'triangles': 5, 'seconds': 1.5}
    assert copy_core.mesh_counts('noise\n' + line) == {'mode': 'merged', 'triangles': 5, 'seconds': 1.5}
    assert copy_core.mesh_counts('{"mode":"secret"}') == {}
    assert copy_core.mesh_counts('not json') == {}
    assert copy_core.mesh_counts('') == {}


def test_the_mesh_route_logs_counts_and_no_names(tmp_path, capsys):
    secret = '{"mode":"exact","triangles":72,"name":"secret-part-name"}\n'
    counts = copy_core.run_mesh(tmp_path / 'input.obj', tmp_path / 'copy.glb', run=mesh_runner(stdout=secret))
    out = capsys.readouterr().out
    assert counts == {'mode': 'exact', 'triangles': 72}
    assert out == 'copy-worker: mesh copy {"mode": "exact", "triangles": 72}\n'


def test_a_mesh_job_is_saved_under_its_suffix(server, tmp_path):
    seen = []

    def convert(src, workdir, glb):
        seen.append(src.name)
        glb.write_bytes(GLB)
        return 'mesh'

    payload = copy_core.process_job(job(server, filename='Scan.OBJ'), tmp_path, convert=convert, sleep=lambda s: None)
    assert seen == ['input.obj'] and payload['ok'] is True
```

- [ ] **Step 2: Run them to see them fail**

Run: `cd /Users/user/Desktop/STIKO-large-mesh-copies && /private/tmp/claude-501/s/420706267724/scratchpad/copyw-venv/bin/python -m pytest -q copy-worker/tests/test_copy_core.py`
Expected: FAIL. The new `input_suffix` cases return `None`, `MESH_TIMEOUT_S` and `mesh_runner`'s targets do not exist (`AttributeError: module 'copy_core' has no attribute 'MESH_SCRIPT'`), and the refusal text differs.

If the venv is missing (the scratchpad was cleared), make it first:
`python3 -m venv /private/tmp/claude-501/s/420706267724/scratchpad/copyw-venv && /private/tmp/claude-501/s/420706267724/scratchpad/copyw-venv/bin/pip install -r copy-worker/requirements-dev.txt`

- [ ] **Step 3: Change `copy-worker/copy_core.py`**

1. Replace the module docstring's first paragraph (up to `(/api/conversions/copy-callback). Spec: ...design.md.`) with:

```python
"""Job logic for the Stiko copy worker, kept free of Modal so it can be tested on a laptop.

A job: download a file from a presigned GET URL, make its viewing copy (a GLB), PUT it to a presigned
URL and POST the result to Stiko's callback (/api/conversions/copy-callback).
- STEP / IGES / BREP: the browser's own converter (build_glb.mjs browser: occt-import-js in Node), or,
  when that cannot, Python OCP read the way occt-import-js does (cad_read.py) and the app's own GLB
  builder (build_glb.mjs). Spec: docs/superpowers/specs/2026-12-13-step-server-copies-design.md.
- OBJ / FBX / 3MF / STL / PLY / DAE / 3DS (only files over 100 MiB are ever sent): three.js's own
  loaders in Node (mesh/build_mesh.mjs), the copy written in layout v1 (lib/model/meshCopy.ts). Spec:
  docs/superpowers/specs/2026-12-15-large-mesh-copies-design.md.
```

(Keep the rest of the docstring as it is.)

2. Add `import json` above `import subprocess`.

3. After `BUILD_SCRIPT = HERE / 'build_glb.mjs'`, add:

```python
MESH_SCRIPT = HERE / 'mesh' / 'build_mesh.mjs'
# three's loaders read the whole file into one process. 24 GiB of heap in the 32 GiB container leaves
# room for the typed arrays, which live outside the heap.
MESH_HEAP_MB = 24576
MESH_TIMEOUT_S = 720
# build_mesh.mjs exit codes
MESH_UNREADABLE, MESH_EMPTY = 2, 3
# What a mesh copy's log line may hold: counts and the mode, never text from the file.
MESH_COUNT_KEYS = ('triangles', 'objects', 'materials', 'textures', 'morphed', 'missingImages',
                   'droppedAttributes', 'glbBytes', 'seconds', 'peakRssGiB')
MESH_SUFFIXES = {'.obj', '.fbx', '.3mf', '.stl', '.ply', '.dae', '.3ds'}
```

4. Replace the `SUFFIX_BY_EXTENSION` block (its comment and the dict) with:

```python
# Which reader a file goes to. Keep in step with occtFormatOf in lib/storageKeys.ts and MESH_COPY_FORMATS
# in lib/serverCopy.ts, which SERVER_COPY_FORMATS draws from. Rhino (3dm) is not taken until its own
# check passes (plan Task 11): the start route must never send one.
SUFFIX_BY_EXTENSION = {
    'step': '.step', 'stp': '.step', 'iges': '.iges', 'igs': '.iges', 'brep': '.brep',
    **{s[1:]: s for s in MESH_SUFFIXES},
}
```

5. Change the `input_suffix` docstring to `"""The suffix the downloaded file is saved with ('.step', '.obj', ...), or None if this worker does not take it."""` and, in `validate_job`, the refusal to `refusal='not a 3D file this worker copies',`.

6. After `check_glb`, add:

```python
def mesh_counts(stdout):
    """build_mesh.mjs's JSON line (its last line), keeping only the known numeric keys and the mode, so a
    log line can never carry text from the file, whatever the script printed."""
    lines = (stdout or '').strip().splitlines()
    try:
        data = json.loads(lines[-1]) if lines else None
    except ValueError:
        return {}
    if not isinstance(data, dict):
        return {}
    out = {}
    if data.get('mode') in ('exact', 'merged'):
        out['mode'] = data['mode']
    for key in MESH_COUNT_KEYS:
        value = data.get(key)
        if isinstance(value, (int, float)) and not isinstance(value, bool):
            out[key] = value
    return out


def run_mesh(src, glb, run=subprocess.run, node=NODE):
    """mesh/build_mesh.mjs: the copy of an OBJ, FBX, 3MF, STL, PLY, DAE or 3DS file, read by three's own
    loaders as a browser reads it. Unreadable, nothing to draw and a timeout are verdicts; anything else
    (a crash, an out-of-memory kill) is transient. Logs and returns the counts."""
    cmd = [node, f'--max-old-space-size={MESH_HEAP_MB}', str(MESH_SCRIPT), Path(src).suffix[1:], str(src), str(glb)]
    try:
        p = run(cmd, capture_output=True, text=True, timeout=MESH_TIMEOUT_S)
    except subprocess.TimeoutExpired:
        raise JobFailed('timeout') from None
    if p.returncode == MESH_UNREADABLE:
        raise JobFailed('unreadable')
    if p.returncode == MESH_EMPTY:
        raise JobFailed('no displayable geometry')
    if p.returncode != 0:
        raise RuntimeError(f'build_mesh.mjs exited {p.returncode}: ' + (p.stderr or '').strip()[-300:])
    counts = mesh_counts(p.stdout)
    print(f'copy-worker: mesh copy {json.dumps(counts)}')
    return counts
```

7. In `convert`, change the docstring's last sentence to `Returns which route made the copy: 'browser', 'ocp' or 'mesh'. use_browser=False forces the OCP route for a CAD file, for the fidelity gate only; a mesh file always takes the mesh route.` and make the first lines of its body:

```python
    if Path(src).suffix in MESH_SUFFIXES:
        run_mesh(src, glb, run=run)
        check_glb(glb)
        return 'mesh'
```

`process_job` needs no change: it saves the input under `input_suffix`, and logs only the file id and the route.

- [ ] **Step 4: Run the Python tests**

Run: `cd /Users/user/Desktop/STIKO-large-mesh-copies && /private/tmp/claude-501/s/420706267724/scratchpad/copyw-venv/bin/python -m pytest -q cad-worker/tests/test_worker_core.py copy-worker/tests`
Expected: all pass (65 before this task, plus the new ones), `0 failed`.

- [ ] **Step 5: Run the real script through `run_mesh` once**

This checks the command line `copy_core` builds against the real `build_mesh.mjs`, which the fakes cannot:

```bash
cd /Users/user/Desktop/STIKO-large-mesh-copies
D=$(mktemp -d /private/tmp/claude-501/s/420706267724/scratchpad/meshroute.XXXX)
node -e "import('./copy-worker/mesh/tests/fixtures.mjs').then(f => require('fs').writeFileSync('$D/input.obj', f.objText()))"
/private/tmp/claude-501/s/420706267724/scratchpad/copyw-venv/bin/python -c "
import sys; sys.path[:0] = ['copy-worker', 'cad-worker']
from pathlib import Path; import copy_core
print(copy_core.convert(Path('$D/input.obj'), Path('$D'), Path('$D/copy.glb')))"
```

Expected: a line `copy-worker: mesh copy {"mode": "exact", "triangles": 72, ...}` and then `mesh`.

- [ ] **Step 6: Change `copy-worker/app.py`**

1. Docstring first line: `"""Stiko copy worker on Modal: 3D files -> their viewing copy (GLB), on CPUs.`; after the spec line add `Mesh files (OBJ, FBX, 3MF, STL, PLY, DAE, 3DS): docs/superpowers/specs/2026-12-15-large-mesh-copies-design.md.`

2. Replace the `npm install` command in `copy_image` with:

```python
        f'cd {APP_DIR} && {NODE_DIR}/bin/npm install --no-audit --no-fund @gltf-transform/core@4.4.2 '
        '@gltf-transform/extensions@4.4.2 @gltf-transform/functions@4.4.2 meshoptimizer@1.0.1 fflate@0.8.2 '
        'linkedom@0.18.15 three@0.169.0 occt-import-js@0.0.23',
```

3. After the `partTree.ts` line, add:

```python
    .add_local_file(REPO / 'lib' / 'model' / 'meshCopy.ts', f'{APP_DIR}/lib/model/meshCopy.ts')
    .add_local_file(REPO / 'lib' / 'model' / 'buildEdges.ts', f'{APP_DIR}/lib/model/buildEdges.ts')
    .add_local_file(REPO / 'lib' / 'model' / 'upAxis.ts', f'{APP_DIR}/lib/model/upAxis.ts')
    # The mesh route, without its tests, generators or local node_modules (the image installs its own).
    .add_local_dir(HERE / 'mesh', f'{WORK}/mesh',
                   ignore=lambda p: bool(p.parts) and p.parts[0] in ('tests', 'gen', 'node_modules'))
```

4. Extend the comment above `copy_job` (after the line ending `A whole-job deadline is planned for 2b.`):

```python
# The mesh route has two phases: build_mesh.mjs (720 s) and the PUT (600 s), 1320 s plus the download.
```

5. In `copy_bytes`: change its docstring's first sentence to `The fidelity gate only: the same conversion as copy_job, on bytes, with no storage or callback.` (unchanged) and add `A mesh file always takes the mesh route.`; change the refusal to `return {'name': name, 'error': 'not a 3D file this worker copies'}`.

6. In `fidelity`, change the docstring's first line to `"""Copies every file the worker takes directly in `samples` to out/<name>.glb (STEP / IGES / BREP for copy-worker/fidelity.mjs, mesh files for copy-worker/mesh/compare_copy.mjs).`

Then check that the file still parses: `python3 -c "import ast,sys; ast.parse(open('copy-worker/app.py').read())" && echo PARSES`
Expected: `PARSES`. (Modal itself is not installed locally; the image is only built at deploy, with the user's go.)

- [ ] **Step 7: Update `copy-worker/README.md`**

1. Replace the first paragraph (`Makes the viewing copy ... design.md`.) with:

```markdown
Makes the viewing copy (a GLB) of every STEP, IGES and BREP file, and of OBJ, FBX, 3MF, STL, PLY, DAE
and 3DS files over 100 MiB, on CPUs, so no browser has to convert or parse those files on every open.
Specs: `docs/superpowers/specs/2026-12-13-step-server-copies-design.md` (CAD) and
`docs/superpowers/specs/2026-12-15-large-mesh-copies-design.md` (mesh files).
```

2. At the end of "How a copy is made", before "How failures are handled:", add:

```markdown
**Mesh files** (OBJ, FBX, 3MF, STL, PLY, DAE, 3DS; Stiko only sends those over 100 MiB) take one route:
`mesh/build_mesh.mjs` reads the file with three.js 0.169's own loaders in Node (OBJ, PLY, DAE and
uncoloured 3MF through streaming versions generated from three's code by `mesh/gen/`, which build the
same scene), adds only what the viewer adds (STL drops its face normals and is welded; PLY gets
`computeVertexNormals()`; 3MF is stood upright), and writes the copy in layout v1
(`lib/model/meshCopy.ts`): the original materials, textures, groups, hidden flags, lights and cameras
are recorded in extras, and the viewer rebuilds the original's scene from them. Up to 1.5M triangles
the copy keeps the loader's objects as built; above, it is merged (dedup, flatten, weld, join, reorder).
Both are compressed losslessly (meshopt, no quantization). Limits: 12 minutes, 24 GiB of Node heap.
Exit 2 is `unreadable`, exit 3 `no displayable geometry`; anything else (an out-of-memory kill) is
transient. The log line holds counts only (`copy-worker: mesh copy {...}`).
```

3. In the Files table, add:

```markdown
| `mesh/` | The mesh route: `build_mesh.mjs` (the command), `read_mesh.mjs` (file → three's scene), `scene_to_glb.mjs` (scene → copy), the streaming loaders and their generators (`gen/`), and the gate's `compare_copy.mjs` |
```

and below the table's paragraph about redeploying, add: `The image also copies lib/model/meshCopy.ts, buildEdges.ts and upAxis.ts, and installs three 0.169.0 and the glTF Transform packages: redeploy after changing any of them, or after upgrading three in package.json (change the pin in app.py to match), or mesh copies will drift from what browsers load.`

4. In "Tests (no Modal)", add to the code block:

```bash
(cd copy-worker && npm ci)          # linkedom, for the mesh tests
node --test copy-worker/mesh/tests/
```

5. In "Secret and deploy", replace the line `- `SERVER_COPY_FORMATS=step,iges,brep`` with:

```markdown
  - `SERVER_COPY_FORMATS=step,iges,brep`. Mesh formats (`obj`, `fbx`, `3mf`, `stl`, `ply`, `dae`, `3ds`)
    are added one at a time, each only after it passes the fidelity gate. Never add `3dm` (Rhino): the
    worker refuses it until its own build passes the gate.
```

6. In "Rollback", after the first paragraph, add:

~~~markdown
A mesh copy opens only in a viewer that has the copy plugin (`meshCopyPlugin` in `ModelViewerInner`).
So never `git revert` the viewer while mesh copies are attached. If a full revert is unavoidable, first
detach them (through the project's usual `DATABASE_URL` procedure), so those files open as originals:

```sql
SELECT count(*) FROM files
WHERE converted_storage_key = storage_key || '.glb'
  AND lower(filename) ~ '\.(obj|fbx|3mf|stl|ply|dae|3ds)$';

UPDATE files SET converted_storage_key = NULL, conversion_status = NULL, conversion_job_id = NULL
WHERE converted_storage_key = storage_key || '.glb'
  AND lower(filename) ~ '\.(obj|fbx|3mf|stl|ply|dae|3ds)$';
```

Browser-made variants end in `.optimized.glb` and are left alone.
~~~

- [ ] **Step 8: Commit**

```bash
cd /Users/user/Desktop/STIKO-large-mesh-copies
git add copy-worker/copy_core.py copy-worker/app.py copy-worker/README.md copy-worker/tests/test_copy_core.py
git commit -m "feat(copy-worker): send OBJ, FBX, 3MF, STL, PLY, DAE and 3DS files to the mesh route

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 8: Viewer: open a copy as its original

**Files:**
- Create: `lib/model/meshCopyLoader.ts`
- Modify: `components/viewers/ModelViewerInner.tsx` (imports; `DEFAULT_MATERIAL` block ~line 219; `configureLoader` ~294; `Model` ~337–394; STL/PLY branch ~672)
- Test: `scripts/tests/meshCopyLoader.test.mjs`

**Interfaces:**
- Consumes: Task 4's `meshCopyPlugin`, `meshCopySource`, `meshCopyGeometry`, `MeshCopySource` (`lib/model/meshCopy.ts`) and `browserTexture` (`lib/model/meshCopyTextures.ts`).
- Produces:
  - `configureCopyLoader(loader: GLTFLoader): void`. Once per loader instance, it sets the meshopt decoder and registers the copy plugin.
  - `openedModel(loaded: unknown): { copyOf: MeshCopySource | null; data: unknown }`.
- Not done here: the viewer's skip and fallback rules, which are Task 9.

- [ ] **Step 1: Write the failing test**

Create `scripts/tests/meshCopyLoader.test.mjs`:

```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { configureCopyLoader, openedModel } from '../../lib/model/meshCopyLoader.ts';

const copyScene = (of, child) => {
  const scene = new THREE.Group();
  scene.userData.stikoCopy = { version: 1, of, materials: [], textures: [] };
  scene.add(child);
  return scene;
};

test('a GLTFLoader is set up for copies once, however often useLoader hands it over', () => {
  // react-three-fiber 8 keeps one loader per class and calls the extensions callback on every load.
  const loader = new GLTFLoader();
  const before = loader.pluginCallbacks.length;
  configureCopyLoader(loader);
  configureCopyLoader(loader);
  assert.equal(loader.pluginCallbacks.length, before + 1);
  assert.ok(loader.meshoptDecoder, 'meshopt decoder set');
});

test('an STL or PLY copy is drawn from its one geometry', () => {
  for (const of of ['stl', 'ply']) {
    const geometry = new THREE.BufferGeometry();
    const opened = openedModel({ scene: copyScene(of, new THREE.Mesh(geometry)) });
    assert.equal(opened.copyOf, of);
    assert.equal(opened.data, geometry);
  }
});

test('other copies, ordinary GLBs and other loaders’ results pass through as loaded', () => {
  const obj = { scene: copyScene('obj', new THREE.Group()) };
  assert.deepEqual([openedModel(obj).copyOf, openedModel(obj).data === obj], ['obj', true]);
  const plain = { scene: new THREE.Group() };
  assert.deepEqual([openedModel(plain).copyOf, openedModel(plain).data === plain], [null, true]);
  const stlOriginal = new THREE.BufferGeometry(); // STLLoader resolves a geometry, not a GLTF
  assert.deepEqual([openedModel(stlOriginal).copyOf, openedModel(stlOriginal).data === stlOriginal], [null, true]);
  const stale = { scene: copyScene('stl', new THREE.Mesh()) };
  stale.scene.userData.stikoCopy.version = 2; // a layout this viewer does not know: shown as plain GLB
  assert.equal(openedModel(stale).copyOf, null);
});
```

- [ ] **Step 2: Run it to see it fail**

Run: `cd /Users/user/Desktop/STIKO-large-mesh-copies && node --test scripts/tests/meshCopyLoader.test.mjs`
Expected: FAIL with `Cannot find module '.../lib/model/meshCopyLoader.ts'`.

- [ ] **Step 3: Write `lib/model/meshCopyLoader.ts`**

```ts
import type * as THREE from 'three';
import type { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';
import { meshCopyGeometry, meshCopyPlugin, meshCopySource, type MeshCopySource } from './meshCopy.ts';
import { browserTexture } from './meshCopyTextures.ts';

const configured = new WeakSet<GLTFLoader>();

/**
 * Lets a GLTFLoader open the server copies of big mesh files (lib/model/meshCopy.ts). Their geometry is
 * meshopt-compressed, and the copy plugin rebuilds the original's scene before onLoad. An ordinary GLB
 * passes through untouched, and one that is meshopt-compressed now opens too. Once per loader:
 * react-three-fiber's useLoader keeps one loader per class and calls its extensions callback on every
 * load, and a second register() would run the plugin twice.
 */
export function configureCopyLoader(loader: GLTFLoader): void {
  if (configured.has(loader)) return;
  configured.add(loader);
  loader.setMeshoptDecoder(MeshoptDecoder);
  loader.register(meshCopyPlugin(browserTexture));
}

/**
 * What the viewer draws from a load. For an STL or PLY copy, that is its one geometry, drawn the way
 * those originals are. Anything else is the load itself (a copy of another format arrives already
 * restored).
 */
export function openedModel(loaded: unknown): { copyOf: MeshCopySource | null; data: unknown } {
  const copyOf = meshCopySource(loaded);
  if (copyOf === 'stl' || copyOf === 'ply') {
    const geometry = meshCopyGeometry((loaded as { scene: THREE.Object3D }).scene);
    if (geometry) return { copyOf, data: geometry };
  }
  return { copyOf, data: loaded };
}
```

- [ ] **Step 4: Run the test**

Run: `cd /Users/user/Desktop/STIKO-large-mesh-copies && node --test scripts/tests/meshCopyLoader.test.mjs`
Expected: `ℹ fail 0`.

- [ ] **Step 5: Use it in `components/viewers/ModelViewerInner.tsx`**

1. Imports: after the `import { buildClickIndex } from '@/lib/model/runClickIndex';` line, add `import { configureCopyLoader, openedModel } from '@/lib/model/meshCopyLoader';`.

2. Directly after the `VERTEX_COLOR_MATERIAL` declaration, add:

```ts
// An STL copy has no normals: lib/model/meshCopy.ts drops STL's per-face normals and welds the
// corners. Flat shading gives each triangle its own face normal, as the original's per-face normals did.
const FLAT_DEFAULT_MATERIAL = Object.assign(DEFAULT_MATERIAL.clone(), { flatShading: true });
const FLAT_VERTEX_COLOR_MATERIAL = Object.assign(VERTEX_COLOR_MATERIAL.clone(), { flatShading: true });
```

3. Replace `configureLoader` (its doc comment and body) with:

```ts
/**
 * rhino3dm is fetched at runtime, not bundled. 3DMLoader's default library path is empty,
 * so it must be pointed at the copy the postinstall script places in public/rhino3dm/
 * (exempted from auth in middleware.ts). GLTFLoader learns to open the server copies of big mesh
 * files (lib/model/meshCopyLoader.ts). No other loader needs configuration.
 */
function configureLoader(loader: THREE.Loader) {
  if (loader instanceof Rhino3dmLoader) loader.setLibraryPath('/rhino3dm/');
  if (loader instanceof GLTFLoader) configureCopyLoader(loader);
}
```

4. In `Model`, replace from `const data = useLoader(LoaderClass as any, url, configureLoader as any);` through the end of the `registerModel` effect (`}, [url, LoaderClass, data, bytes]);`) with:

```tsx
  const loaded = useLoader(LoaderClass as any, url, configureLoader as any);
  // A server copy of a big mesh file (lib/model/meshCopy.ts) arrives already restored to its original's
  // scene. An STL or PLY copy is drawn from its one geometry, as those originals are. The URL's
  // extension still decides the loader and the upright turn: a copy is a .glb that is already turned.
  // shownExt is the format on screen, for the STL/PLY branch and the empty-model message.
  const { copyOf, data } = useMemo(() => openedModel(loaded), [loaded]);
  const shownExt = copyOf ? `.${copyOf}` : ext;

  // Register with the bounded cache the moment the parse resolves. useLoader keeps
  // this tree alive forever on its own — no lifespan, and nothing in this repo used
  // to clear it — so without this every model opened stays resident for the life of
  // the tab. Re-running on the same url merely refreshes recency.
  useEffect(() => {
    registerModel({
      url,
      loader: LoaderClass,
      root: loaded,
      bytes,
      clearLoaderCache: (loader, cachedUrl) =>
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        useLoader.clear(loader as any, cachedUrl),
    });
  }, [url, LoaderClass, loaded, bytes]);
```

Keep the `// eslint-disable-next-line @typescript-eslint/no-explicit-any` line that sits above the `useLoader` call. The PLY-normals memo stays keyed on `ext`: a PLY copy already has its normals.

5. Change `const emptyMessage = root ? emptyModelMessage(ext, root) : null;` to `const emptyMessage = root ? emptyModelMessage(shownExt, root) : null;`.

6. Replace the STL/PLY branch with:

```tsx
  if (shownExt === '.stl' || shownExt === '.ply') {
    const geometry = data as THREE.BufferGeometry;
    const flat = !geometry.hasAttribute('normal');
    const material = geometry.hasAttribute('color')
      ? flat ? FLAT_VERTEX_COLOR_MATERIAL : VERTEX_COLOR_MATERIAL
      : flat ? FLAT_DEFAULT_MATERIAL : DEFAULT_MATERIAL;
    return (
      <>
        <mesh geometry={geometry} material={material} />
        {edgeLines}
      </>
    );
  }
```

Nothing else in `Model` changes: `data` keeps its meaning (a geometry for STL and PLY, otherwise the loader's result), so the root memo, the edge and click-index effects and the legacy `<primitive object={root ?? data} />` path work as before.

- [ ] **Step 6: Check types, lint and the whole suite**

Run:

```bash
cd /Users/user/Desktop/STIKO-large-mesh-copies
npx tsc --noEmit -p . && echo TSC-CLEAN
npx next lint --file components/viewers/ModelViewerInner.tsx --file lib/model/meshCopyLoader.ts
npm test 2>&1 | grep -E "^ℹ (pass|fail)"
```

Expected: `TSC-CLEAN`, `✔ No ESLint warnings or errors`, and `ℹ fail 0`.

- [ ] **Step 7: Commit**

```bash
cd /Users/user/Desktop/STIKO-large-mesh-copies
git add lib/model/meshCopyLoader.ts components/viewers/ModelViewerInner.tsx scripts/tests/meshCopyLoader.test.mjs
git commit -m "feat(viewer): open a big mesh file's server copy as its original

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 9: Viewer: which big files wait for a copy, and the fallback to the browser

**Files:**
- Modify: `components/viewers/useServerCopy.ts`
- Modify: `components/viewers/ViewerContainer.tsx` (props ~line 131; `skipBrowser` ~185; `useServerCopy` call ~233)
- Modify: `app/portal/[id]/page.tsx` (~line 757; after `handleDrawingConverted` ~1052; the `<ViewerContainer` props ~2549)

**Interfaces:**
- Consumes from Task 1 (`lib/serverCopy.ts`):
  - `wantsServerCopy(filename, fileSize)`;
  - `noCopyOutcome(filename, ok, body)`, which returns `'failed' | 'browser'`;
  - `skipsBrowser(filename, fileSize, convertedStorageKey)`, now true for a mesh-family file over 100 MiB with no copy.
- Produces:
  - `useServerCopy` takes the new options `fileSize: number` and `onNoCopy?: () => void`.
  - `ViewerContainer` takes the new optional props `browserFallback?: boolean` and `onBrowserFallback?: (fileId: string) => void`.
- What happens:
  - A big mesh file that has no copy coming calls `onNoCopy`.
  - The page then records the file id and passes `browserFallback`.
  - With `browserFallback`, `skipBrowser` turns false, and the original loads in the browser, as it does today.

The decisions themselves are `noCopyOutcome` and `skipsBrowser`, which Task 1 tests. This task is wiring only. It is checked by tsc and lint, and by Task 12's browser pass, which covers the fallback with a stubbed start route.

- [ ] **Step 1: `components/viewers/useServerCopy.ts`**

1. Replace the import block from `@/lib/serverCopy` with:

```ts
import {
  COPY_POLL_INTERVAL_MS,
  COPY_WAIT_LIMIT_MS,
  LARGE_COPY_WAIT_LIMIT_MS,
  copyExpected,
  copyPollStep,
  noCopyOutcome,
  wantsServerCopy,
  type CopyStatusBody,
} from '@/lib/serverCopy';
```

2. In `Options`, after `filename: string;` add:

```ts
  /** Bytes: a mesh-family file wants a copy only over MAX_MODEL_BYTES (wantsServerCopy). */
  fileSize: number;
```

and after the `skipBrowser?: boolean;` member add:

```ts
  /**
   * No copy is coming for a file the browser skips, and its original may open in the browser after all
   * (noCopyOutcome: a mesh-family file). The parent stops skipping the browser for it. Without this, such
   * a file shows the failure view.
   */
  onNoCopy?: () => void;
```

3. Change the doc comment's second sentence to: `For a file that wants a copy (wantsServerCopy: a STEP / IGES / BREP file, or a mesh-family file over 100 MiB) with no copy: start one, then watch it while the browser converts, or, for a file the browser skips, instead of it.`

4. Add `fileSize,` after `filename,` and `onNoCopy,` after `skipBrowser = false,` in the destructured parameters.

5. Add `const noCopy = useRef(onNoCopy);` after `const copied = useRef(onCopy);`, and `noCopy.current = onNoCopy;` after `copied.current = onCopy;` in the effect below it.

6. Replace `const candidate = isServerCopyFilename(filename) && !convertedStorageKey;` with `const candidate = wantsServerCopy(filename, fileSize) && !convertedStorageKey;`.

7. In `start`, replace from `let expected = skip.current ? undefined : expectedByFile.get(fileId);` through `if (!expected) { … return; }` with:

```ts
      let expected = skip.current ? undefined : expectedByFile.get(fileId);
      let first: CopyStatusBody | null = null;
      let ok = false;
      if (expected === undefined) {
        try {
          const res = await fetch(`/api/files/${fileId}/server-copy`, { method: 'POST' });
          ok = res.ok;
          first = (await res.json().catch(() => null)) as CopyStatusBody | null;
          expected = copyExpected(res.ok, first);
          if (res.ok) expectedByFile.set(fileId, expected);
        } catch {
          expected = false;
        }
      }
      if (cancelled) return;
      if (!expected) {
        // No copy is coming. The browser may still be trying. For a file it skips, a mesh-family file
        // opens in the browser after all (noCopyOutcome); anything else shows the failure.
        if (skip.current) {
          if (noCopyOutcome(filename, ok, first) === 'browser' && noCopy.current) noCopy.current();
          else show('failed');
        }
        return;
      }
```

8. Change the effect's dependency list from `[fileId, candidate]` to `[fileId, filename, candidate]`.

- [ ] **Step 2: `components/viewers/ViewerContainer.tsx`**

1. After the `onDrawingConverted` prop in `ViewerContainerProps`, add:

```ts
  /**
   * A big mesh-family file (OBJ, FBX, … over 100 MB) whose copy is not coming opens in the browser
   * after all (noCopyOutcome in lib/serverCopy.ts). The page keeps the answer per file for this visit
   * and passes it back here, so the original loads.
   */
  browserFallback?: boolean;
  onBrowserFallback?: (fileId: string) => void;
```

2. Add `browserFallback = false, onBrowserFallback,` to the destructured props, next to `onDrawingConverted`.

3. Replace the `skipBrowser` comment and line with:

```ts
  // A file over 100 MB with no copy yet that this tab never fetches or converts: STEP / IGES / BREP, or
  // a mesh-family file (lib/serverCopy.ts, skipsBrowser). The viewer waits for the server copy
  // instead. A mesh-family file with no copy coming opens in the browser after all (browserFallback).
  const skipBrowser = skipsBrowser(file.filename, file.fileSize, file.convertedStorageKey) && !browserFallback;
```

4. In the `useServerCopy({...})` call, add `fileSize: file.fileSize,` after `filename: file.filename,`, and `onNoCopy: onBrowserFallback ? () => onBrowserFallback(file.id) : undefined,` after `skipBrowser,`.

5. Change the comment above `if (skipBrowser) {` to: `// Too large for the browser to try: wait for the server's copy. When it lands, onCopy records it on the file, skipBrowser turns false, and the model opens from the copy like any other. A mesh-family file with no copy coming turns skipBrowser false through browserFallback instead, and its original loads.`

- [ ] **Step 3: `app/portal/[id]/page.tsx`**

1. Replace the `selectedSkipsBrowser` comment and declaration with:

```tsx
  // Big mesh-family files (OBJ, FBX, … over 100 MB) whose copy is not coming: they open in the browser
  // after all (lib/serverCopy.ts, noCopyOutcome). Kept for this visit only.
  const [browserFallbackIds, setBrowserFallbackIds] = useState<ReadonlySet<string>>(() => new Set());

  // A file over 100 MB with no copy yet (STEP / IGES / BREP, or a mesh-family file not falling back to
  // the browser): the viewer waits for the server's copy and shows a message, not a model, so there is
  // nothing to mark up until the copy opens.
  const selectedSkipsBrowser =
    !!selectedFile &&
    !browserFallbackIds.has(selectedFile.id) &&
    skipsBrowser(selectedFile.filename, selectedFile.fileSize, selectedFile.convertedStorageKey);
```

2. Directly after `handleDrawingConverted`'s `useCallback(...)` closes, add:

```tsx
  // A big mesh-family file's copy is not coming: its original opens in the browser instead. The
  // waiting view already released the page indicator; the original still has to load, so it returns,
  // only for the file on screen (as in handleDrawingConverted).
  const handleBrowserFallback = useCallback((fileId: string) => {
    setBrowserFallbackIds((prev) => (prev.has(fileId) ? prev : new Set(prev).add(fileId)));
    if (fileId === currentFileIdRef.current) setViewerReady(false);
  }, []);
```

3. In the `<ViewerContainer` element, after `onDrawingConverted={handleDrawingConverted}`, add:

```tsx
            browserFallback={browserFallbackIds.has(selectedFile.id)}
            onBrowserFallback={handleBrowserFallback}
```

- [ ] **Step 4: Check types, lint and the whole suite**

Run:

```bash
cd /Users/user/Desktop/STIKO-large-mesh-copies
npx tsc --noEmit -p . && echo TSC-CLEAN
npx next lint --file components/viewers/useServerCopy.ts --file components/viewers/ViewerContainer.tsx --file 'app/portal/[id]/page.tsx'
npm test 2>&1 | grep -E "^ℹ (pass|fail)"
```

Expected: `TSC-CLEAN`, `✔ No ESLint warnings or errors`, and `ℹ fail 0`. If `isServerCopyFilename` is now unused in `useServerCopy.ts`, lint reports it. The import list above already leaves it out.

- [ ] **Step 5: Commit**

```bash
cd /Users/user/Desktop/STIKO-large-mesh-copies
git add components/viewers/useServerCopy.ts components/viewers/ViewerContainer.tsx 'app/portal/[id]/page.tsx'
git commit -m "feat(viewer): big mesh files wait for their copy, or open in the browser when none is coming

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 10: The fidelity gate: compare every copy with three's own loading of the original

**Files:**
- Modify: `copy-worker/mesh/describe.mjs` (add `orderedMismatches`, `segmentItems`)
- Create: `copy-worker/mesh/compare_copy.mjs`
- Create: `copy-worker/mesh/gen/make_big.mjs`, `copy-worker/mesh/gen/blender_fbx.py`, `copy-worker/mesh/gen/fbx_tile.py`
- Modify: `copy-worker/app.py` (image: `creaseEdges.ts`; new `mesh_gate` and `mesh_fidelity`)
- Modify: `copy-worker/README.md` ("Fidelity gate")
- Test: `copy-worker/mesh/tests/compare_copy.test.mjs`

**Interfaces:**
- Consumes:
  - Task 5: `readMesh`, `sceneSummary`, fixtures.
  - Task 6: `sceneToCopy`, `drawableCount`, `visibleTriangles`, `loadCopy`, `drawnItems`, `sameItem`, `unmatchedItems`.
  - Task 4: `meshCopyInfo` (including `mode`), `meshCopyGeometry`.
  - `collectEdgeSourcesForObject` and `EDGE_MAX_TRIANGLES` (`lib/model/buildEdges.ts`), `extractCreaseEdges` and `CREASE_THRESHOLD_DEG` (`lib/model/creaseEdges.ts`), `Z_UP_TO_Y_UP_X_ROTATION`.
  - Task 7: `copy_core.run_mesh`, `check_glb`, `MESH_SUFFIXES`.
- Produces:
  - `referenceScene(format, path, { stream? }): Promise<{ root, by: 'three' | 'stream' }>`.
  - `copyScene(format, gltf): THREE.Object3D`.
  - `compareCopy(format, reference, gltf, { maxExactTriangles? }): Promise<GateResult>`.
  - The CLI `node compare_copy.mjs <format> <original> <copy.glb> [--stream]`. It prints one JSON line and exits 0 for a pass, 1 for a fail, 2 when it could not compare.
  - `GateResult` = `{ format, reference, of, mode, expected, size, triangles: [a, b], materials: [a, b], objects: [a, b] | null, items: { original, copy }, lights: 'same' | 'differ', edges: { segments: [a, b], original, copy } | string, rays: { hits, mismatches }, ok }`.
  - The Modal function `mesh_gate(name, data)` and the entrypoint `mesh_fidelity --samples DIR`.

The gate's rules are the Global Constraints' "Fidelity gate tolerances". A failure is reported with its line, never loosened. The gate files are synthetic and are made by `gen/`. Nothing from a customer, and nothing made by `gen_mesh.mjs` from the spike (it tiles real exports), is used.

- [ ] **Step 1: Write the failing tests**

Create `copy-worker/mesh/tests/compare_copy.test.mjs`:

```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { THREE } from '../three_env.mjs';
import { readMesh } from '../read_mesh.mjs';
import { sceneToCopy } from '../scene_to_glb.mjs';
import { loadCopy } from '../load_copy.mjs';
import { drawnItems, orderedMismatches, unmatchedItems } from '../describe.mjs';
import { compareCopy, referenceScene } from '../compare_copy.mjs';
import * as fixtures from './fixtures.mjs';

console.warn = console.info = () => {};
const dir = mkdtempSync(join(tmpdir(), 'mesh-gate-'));
const FIXTURES = [
  ['obj', fixtures.objText()], ['stl', fixtures.stlBinary()], ['ply', fixtures.plyBinary()],
  ['dae', fixtures.daeText()], ['3mf', fixtures.threeMf()], ['3mf', fixtures.threeMf(true)],
  ['3ds', fixtures.tds()], ['fbx', fixtures.fbxAscii()],
];

async function gate(format, path, maxExactTriangles) {
  const read = await readMesh(path, format);
  const copy = await sceneToCopy(read.root, { of: format, zUp: read.zUp, defaultMaterial: read.defaultMaterial, maxExactTriangles });
  return compareCopy(format, await referenceScene(format, path), await loadCopy(copy.glb), { maxExactTriangles });
}

test('in order, every item out of place counts; in any order, none does', async () => {
  const mesh = (order) => {
    const tris = [[0, 0, 0, 1, 0, 0, 0, 1, 0], [2, 0, 0, 3, 0, 0, 2, 1, 0]];
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(order.flatMap((k) => tris[k]), 3));
    return new THREE.Mesh(g, new THREE.MeshBasicMaterial());
  };
  const a = await drawnItems(mesh([0, 1]));
  const b = await drawnItems(mesh([1, 0]));
  assert.deepEqual(orderedMismatches(a, b, 1e-6), { original: 2, copy: 2 });
  assert.deepEqual(unmatchedItems(a, b, 1e-6), { original: 0, copy: 0 });
  assert.deepEqual(orderedMismatches(a, await drawnItems(mesh([0])), 1e-6), { original: 1, copy: 0 });
});

test('every fixture’s copy passes the gate, exact and merged', async () => {
  for (const [k, [format, data]] of FIXTURES.entries()) {
    const path = join(dir, `f${k}.${format}`);
    writeFileSync(path, data);
    for (const max of [undefined, 0]) {
      const result = await gate(format, path, max);
      assert.equal(result.ok, true, `${format} (${max === 0 ? 'merged' : 'exact'}): ${JSON.stringify(result)}`);
      assert.equal(result.reference, 'three', format);
    }
  }
});

test('a copy that differs fails, and so does a copy of another format', async () => {
  const a = join(dir, 'a.obj');
  const b = join(dir, 'b.obj');
  writeFileSync(a, fixtures.objText());
  writeFileSync(b, fixtures.objText().replace(/^v (\S+)/m, (_, x) => `v ${Number(x) + 0.25}`));
  const read = await readMesh(b, 'obj');
  const copy = await sceneToCopy(read.root, { of: 'obj' });
  const result = await compareCopy('obj', await referenceScene('obj', a), await loadCopy(copy.glb));
  assert.equal(result.ok, false);
  assert.ok(result.items.original > 0 && result.items.copy > 0, JSON.stringify(result.items));
  const other = await compareCopy('stl', await referenceScene('obj', a), await loadCopy(copy.glb));
  assert.equal(other.ok, false);
});

test('the command prints one JSON line with no names or paths, and exits 0 on a pass', () => {
  const src = join(dir, 'cli.obj');
  const glb = join(dir, 'cli.glb');
  writeFileSync(src, fixtures.objText());
  const node = (script, ...args) => spawnSync(process.execPath, [fileURLToPath(new URL(script, import.meta.url)), ...args], { encoding: 'utf8' });
  const build = node('../build_mesh.mjs', 'obj', src, glb);
  assert.equal(build.status, 0, build.stderr);
  const r = node('../compare_copy.mjs', 'obj', src, glb);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(r.stdout.trim().split('\n').length, 1);
  assert.equal(JSON.parse(r.stdout).ok, true);
  assert.ok(!(r.stdout + r.stderr).includes('secret') && !(r.stdout + r.stderr).includes(dir));
});
```

- [ ] **Step 2: Run them to see them fail**

Run: `cd /Users/user/Desktop/STIKO-large-mesh-copies && node --test copy-worker/mesh/tests/compare_copy.test.mjs`
Expected: FAIL, because `orderedMismatches` is not exported and `compare_copy.mjs` does not exist.

- [ ] **Step 3: Add to `copy-worker/mesh/describe.mjs`**

Append:

```js
/** Items that differ place by place: an exact copy keeps the original's order (corners may be rotated). */
export function orderedMismatches(a, b, tol) {
  const n = Math.min(a.n, b.n);
  let differ = 0;
  for (let i = 0; i < n; i++) if (!sameItem(a, i, b, i, tol)) differ++;
  return { original: differ + (a.n - n), copy: differ + (b.n - n) };
}

/** Segments, six numbers each, as items with no material or attributes: for comparing crease edges. */
export function segmentItems(pos) {
  const n = pos.length / 6;
  return {
    n,
    corners: new Uint8Array(n).fill(2),
    first: Uint32Array.from({ length: n }, (_, i) => 2 * i),
    key: new Uint32Array(n),
    pos,
    attr: new Uint32Array(2 * n),
    nrm: null,
    materials: 0,
  };
}
```

- [ ] **Step 4: Write `copy-worker/mesh/compare_copy.mjs`**

```js
// The fidelity gate's check of one mesh copy against its original (spec "Fidelity gate"; plan Task 10).
//   node --max-old-space-size=12288 copy-worker/mesh/compare_copy.mjs <format> <original> <copy.glb> [--stream]
// The original is read by three's OWN loader, as a browser reads it, with the viewer's own steps (PLY
// normals, 3MF upright; STL and PLY drawn with one shared material). If three's loader cannot read it (an
// OBJ or DAE over V8's string limit, XML too big for linkedom), or --stream is given, the worker's
// streaming reader is used instead, and the line says "reference":"stream". The copy is opened as the
// viewer opens it: GLTFLoader with the meshopt decoder and the copy plugin.
// Checks, all of which must pass:
//   mode    the copy is exact when the original's visible triangles are within EDGE_MAX_TRIANGLES
//   counts  drawn triangles and materials equal; drawable objects too for an exact copy
//   items   every triangle, segment and point: an exact copy in order within 1e-7 × size (a triangle's
//           corners may be rotated); a merged copy one to one within 1e-6 × size; unit normals within
//           NORMAL_TOLERANCE, except STL, whose copies drop normals on purpose (spec, Known differences)
//   lights  lights and cameras: type, props, place and target
//   edges   exact copies: the viewer's crease edges, as segment sets within the same tolerance
//   rays    64 fixed rays at the visible meshes, both sides double-sided as the viewer makes them: both
//           miss, or both hit within the tolerance
// Prints one JSON line of numbers and verdicts, never a name. Exit 0 pass, 1 fail, 2 could not compare.
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { THREE } from './three_env.mjs';
import { OBJLoader } from 'three/examples/jsm/loaders/OBJLoader.js';
import { STLLoader } from 'three/examples/jsm/loaders/STLLoader.js';
import { PLYLoader } from 'three/examples/jsm/loaders/PLYLoader.js';
import { ColladaLoader } from 'three/examples/jsm/loaders/ColladaLoader.js';
import { ThreeMFLoader } from 'three/examples/jsm/loaders/3MFLoader.js';
import { FBXLoader } from 'three/examples/jsm/loaders/FBXLoader.js';
import { TDSLoader } from 'three/examples/jsm/loaders/TDSLoader.js';
import { readMesh } from './read_mesh.mjs';
import { loadCopy } from './load_copy.mjs';
import { drawableCount, visibleTriangles } from './scene_to_glb.mjs';
import { drawnItems, orderedMismatches, sceneSummary, segmentItems, unmatchedItems } from './describe.mjs';
import { meshCopyGeometry, meshCopyInfo } from '../../lib/model/meshCopy.ts';
import { EDGE_MAX_TRIANGLES, collectEdgeSourcesForObject } from '../../lib/model/buildEdges.ts';
import { CREASE_THRESHOLD_DEG, extractCreaseEdges } from '../../lib/model/creaseEdges.ts';
import { Z_UP_TO_Y_UP_X_ROTATION } from '../../lib/model/upAxis.ts';

export const EXACT_TOLERANCE = 1e-7;
export const MERGED_TOLERANCE = 1e-6;
const RAYS = 64;

// The viewer draws STL and PLY with its own material; both sides get this one.
const SHARED = new THREE.MeshStandardMaterial();

function threeOwn(format, path) {
  const bytes = readFileSync(path);
  const buffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
  switch (format) {
    case 'obj': return new OBJLoader().parse(bytes.toString('utf8'));
    case 'stl': return new THREE.Mesh(new STLLoader().parse(buffer), SHARED);
    case 'ply': {
      const geometry = new PLYLoader().parse(buffer);
      geometry.computeVertexNormals(); // what ModelViewerInner does to a PLY
      return new THREE.Mesh(geometry, SHARED);
    }
    case 'dae': return new ColladaLoader().parse(bytes.toString('utf8'), '').scene;
    case '3mf': return new ThreeMFLoader().parse(buffer);
    case 'fbx': return new FBXLoader().parse(buffer, '');
    case '3ds': return new TDSLoader().parse(buffer, '');
    default: throw new Error(`no loader for ${format}`);
  }
}

/** The original as the viewer shows it. */
export async function referenceScene(format, path, { stream = false } = {}) {
  let root = null;
  if (!stream) {
    try {
      root = threeOwn(format, path);
    } catch {
      root = null;
    }
  }
  const by = root ? 'three' : 'stream';
  if (!root) {
    const read = await readMesh(path, format);
    root = read.defaultMaterial ? new THREE.Mesh(read.root.geometry, SHARED) : read.root;
  }
  if (format === '3mf') root.rotation.x = Z_UP_TO_Y_UP_X_ROTATION; // as ModelViewerInner stands a 3MF up
  await new Promise((resolve) => setTimeout(resolve, 0)); // images arrive a task later (three_env)
  return { root, by };
}

/** The copy as the viewer opens it. */
export function copyScene(format, gltf) {
  if (format === 'stl' || format === 'ply') return new THREE.Mesh(meshCopyGeometry(gltf.scene), SHARED);
  return gltf.scene;
}

const triangleCount = (items) => {
  let n = 0;
  for (let i = 0; i < items.n; i++) if (items.corners[i] === 3) n++;
  return n;
};

async function lightsAndCameras(root) {
  return JSON.stringify((await sceneSummary(root)).filter((o) => o.props && !o.attributes));
}

/** The viewer's crease edges, in world space (collectEdgeSourcesForObject + extractCreaseEdges). */
function creaseItems(root) {
  const segments = [];
  const p = new THREE.Vector3();
  for (const source of collectEdgeSourcesForObject(root)) {
    const local = extractCreaseEdges(source.positions, source.index, CREASE_THRESHOLD_DEG, source.sharedIsSmooth);
    for (let k = 0; k < local.length; k += 3) {
      p.set(local[k], local[k + 1], local[k + 2]).applyMatrix4(source.matrix);
      segments.push(p.x, p.y, p.z);
    }
  }
  return segmentItems(Float64Array.from(segments));
}

function visibleMeshes(root) {
  const meshes = [];
  root.traverseVisible((o) => { if (o.isMesh) meshes.push(o); });
  return meshes;
}

/** 64 fixed rays, from directions on a Fibonacci sphere, each aimed at a point of the original's box. */
function rayMismatches(a, b, box, size, tol) {
  // ModelViewerInner makes every material double-sided (makeDoubleSided), so the viewer's clicks are too.
  for (const root of [a, b]) root.traverse((o) => { for (const m of [o.material ?? []].flat()) m.side = THREE.DoubleSide; });
  const meshesA = visibleMeshes(a);
  const meshesB = visibleMeshes(b);
  const raycaster = new THREE.Raycaster();
  const extent = box.getSize(new THREE.Vector3());
  let seed = 12345;
  const next = () => (seed = (Math.imul(seed, 1103515245) + 12345) >>> 0) / 2 ** 32;
  let hits = 0;
  let mismatches = 0;
  for (let i = 0; i < RAYS; i++) {
    const y = 1 - (2 * i + 1) / RAYS;
    const r = Math.sqrt(1 - y * y);
    const phi = i * 2.399963229728653; // the golden angle
    const direction = new THREE.Vector3(Math.cos(phi) * r, y, Math.sin(phi) * r);
    const target = new THREE.Vector3(next(), next(), next()).multiply(extent).add(box.min);
    raycaster.set(target.clone().addScaledVector(direction, -2 * size), direction);
    const hitA = raycaster.intersectObjects(meshesA, false)[0];
    const hitB = raycaster.intersectObjects(meshesB, false)[0];
    if (!hitA && !hitB) continue;
    hits++;
    if (!hitA || !hitB || ['x', 'y', 'z'].some((k) => Math.abs(hitA.point[k] - hitB.point[k]) > tol)) mismatches++;
  }
  return { hits, mismatches };
}

export async function compareCopy(format, reference, gltf, { maxExactTriangles = EDGE_MAX_TRIANGLES } = {}) {
  const info = meshCopyInfo(gltf.scene);
  const a = reference.root;
  const b = copyScene(format, gltf);
  a.updateMatrixWorld(true);
  b.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(a);
  const size = box.getSize(new THREE.Vector3()).length();
  const visible = visibleTriangles(a);
  const expected = visible <= maxExactTriangles ? 'exact' : 'merged';
  const mode = info?.mode ?? null;
  const tol = (mode === 'merged' ? MERGED_TOLERANCE : EXACT_TOLERANCE) * size;
  const normals = format !== 'stl';
  const ia = await drawnItems(a, { normals });
  const ib = await drawnItems(b, { normals });
  const result = {
    format,
    reference: reference.by,
    of: info?.of ?? null,
    mode,
    expected,
    size,
    triangles: [triangleCount(ia), triangleCount(ib)],
    materials: [ia.materials, ib.materials],
    objects: mode === 'exact' ? [drawableCount(a), drawableCount(b)] : null,
    items: mode === 'exact' ? orderedMismatches(ia, ib, tol) : unmatchedItems(ia, ib, tol),
    lights: (await lightsAndCameras(a)) === (await lightsAndCameras(b)) ? 'same' : 'differ',
  };
  if (mode === 'exact' && visible <= EDGE_MAX_TRIANGLES) {
    const ea = creaseItems(a);
    const eb = creaseItems(b);
    result.edges = { segments: [ea.n, eb.n], ...unmatchedItems(ea, eb, tol) };
  } else {
    result.edges = 'none: over the edge budget';
  }
  result.rays = rayMismatches(a, b, box, size, tol);
  result.ok = result.of === format && mode === expected
    && result.triangles[0] === result.triangles[1]
    && result.materials[0] === result.materials[1]
    && (!result.objects || result.objects[0] === result.objects[1])
    && result.items.original === 0 && result.items.copy === 0
    && result.lights === 'same'
    && (typeof result.edges === 'string' || (result.edges.original === 0 && result.edges.copy === 0))
    && result.rays.mismatches === 0;
  return result;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  for (const key of ['log', 'info', 'warn', 'error', 'debug']) console[key] = () => {};
  const [format, original, copy, flag] = process.argv.slice(2);
  if (!format || !original || !copy) {
    process.stderr.write('usage: compare_copy.mjs <format> <original> <copy.glb> [--stream]\n');
    process.exit(2);
  }
  try {
    const started = Date.now();
    const reference = await referenceScene(format, original, { stream: flag === '--stream' });
    const bytes = readFileSync(copy);
    const gltf = await loadCopy(new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength));
    const result = await compareCopy(format, reference, gltf);
    result.seconds = (Date.now() - started) / 1000;
    result.peakRssGiB = +(process.resourceUsage().maxRSS / 2 ** 20).toFixed(2);
    process.stdout.write(`${JSON.stringify(result)}\n`);
    process.exit(result.ok ? 0 : 1);
  } catch (error) {
    process.stderr.write(`could not compare: ${error?.name ?? 'Error'}\n`);
    process.exit(2);
  }
}
```

- [ ] **Step 5: Run the gate tests and the whole worker suite**

Run: `cd /Users/user/Desktop/STIKO-large-mesh-copies && node --test copy-worker/mesh/tests/ 2>&1 | grep -E "^not ok|^ℹ (tests|pass|fail)"`
Expected: `ℹ fail 0`.

If a fixture fails, the line names it and carries the whole result. Read which check failed. A failing check is a fidelity bug in the reader, writer or restore: fix that, and never the check. There are two exceptions, and both are fixed in `compare_copy.mjs`:
- A test-harness fault, such as the reference loader needing `setTimeout` for images.
- A `lights: 'differ'` caused by a light target that three never updates (an unparented target), when the copy carries it correctly. Print both summaries' light entries to tell which.

- [ ] **Step 6: Write the generators**

Copy the spike's FBX tiler unchanged except its docstring's first line:

```bash
cp ~/Desktop/stiko-large-samples/tools/fbx_tile.py /Users/user/Desktop/STIKO-large-mesh-copies/copy-worker/mesh/gen/fbx_tile.py
```

In it, change the first docstring line to `"""Make a bigger binary FBX from a valid one by tiling its meshes (the fidelity gate's FBX; the seed comes from blender_fbx.py).`

Create `copy-worker/mesh/gen/blender_fbx.py`:

```python
"""Blender: import a synthetic OBJ (make_big.mjs obj) and export it as a binary FBX, the seed fbx_tile.py grows.

usage: Blender -b --factory-startup --python blender_fbx.py -- <in.obj> <out.fbx>
"""
import sys

import bpy

src, out = sys.argv[sys.argv.index('--') + 1:][:2]
bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.wm.obj_import(filepath=src)
bpy.ops.export_scene.fbx(filepath=out, use_selection=False, axis_forward='-Z', axis_up='Y', mesh_smooth_type='OFF')
```

Create `copy-worker/mesh/gen/make_big.mjs`:

> **The committed generator differs from this listing.** Its terrace steps are 0.5 high (`/ 2` in
> `height`), not 0.25 (`/ 4` below), so `exact.obj` has crease edges inside its tiles as well as their
> outlines (af567af). It also gained the `dae-exact` and `3mf-colour` kinds (8a8b989). The listing is
> kept as first planned; `copy-worker/mesh/gen/make_big.mjs` is the one to use.

```js
// Big synthetic files for the fidelity gate, written straight to disk tile by tile: nothing is held whole
// in memory, and nothing comes from a customer or a real model. The content is a landscape of grid
// tiles: terraces (sharp creases) under a fine ripple (smooth shading), three materials, UVs, normals.
//   node copy-worker/mesh/gen/make_big.mjs <obj|obj-exact|stl|ply|dae|3mf|3ds> <out> [MiB, default 300]
// obj-exact is 45 tiles (1,474,560 triangles, about 140 MB): over 100 MiB, so it gets a copy, and within
// EDGE_MAX_TRIANGLES, so the copy is exact. Every other kind is written until it reaches [MiB].
import { closeSync, openSync, statSync, writeSync } from 'node:fs';
import { Zip, ZipDeflate, strToU8 } from 'fflate';

const Q = 128; // quads per tile side
const V = (Q + 1) * (Q + 1); // 16,641 vertices: under 3DS's 65,535 per object
const T = Q * Q * 2; // 32,768 triangles per tile
const MIB = 1024 * 1024;
const COLORS = [[204, 77, 51], [51, 128, 204], [102, 179, 77]];

const height = (x, y) => Math.round((Math.sin(x * 0.05) + Math.cos(y * 0.07)) * 4) / 4 + 0.05 * Math.sin(x * 0.9 + y * 1.3);
const num = (x) => String(Math.round(x * 1e4) / 1e4);

/** Tile t: positions, normals, UVs and the triangle index, on its square of a 64-tile-wide grid. */
function tile(t) {
  const ox = (t % 64) * Q;
  const oy = Math.floor(t / 64) * Q;
  const positions = new Float32Array(V * 3);
  const normals = new Float32Array(V * 3);
  const uvs = new Float32Array(V * 2);
  for (let j = 0, v = 0; j <= Q; j++) {
    for (let i = 0; i <= Q; i++, v++) {
      const x = ox + i;
      const y = oy + j;
      positions.set([x, y, height(x, y)], v * 3);
      const dx = height(x + 0.5, y) - height(x - 0.5, y);
      const dy = height(x, y + 0.5) - height(x, y - 0.5);
      const l = Math.hypot(dx, dy, 1);
      normals.set([-dx / l, -dy / l, 1 / l], v * 3);
      uvs.set([i / Q, j / Q], v * 2);
    }
  }
  const index = new Uint32Array(T * 3);
  for (let j = 0, k = 0; j < Q; j++) {
    for (let i = 0; i < Q; i++, k += 6) {
      const a = j * (Q + 1) + i;
      index.set([a, a + 1, a + Q + 2, a, a + Q + 2, a + Q + 1], k);
    }
  }
  return { positions, normals, uvs, index, material: t % 3 };
}

function sink(path) {
  const fd = openSync(path, 'w');
  return {
    bytes: 0,
    write(data) {
      const b = typeof data === 'string' ? Buffer.from(data, 'utf8') : data;
      writeSync(fd, b);
      this.bytes += b.length;
    },
    close() { closeSync(fd); },
  };
}

function obj(w, target, tiles) {
  w.write('# Stiko fidelity gate: synthetic landscape\n');
  let base = 1;
  for (let t = 0; tiles ? t < tiles : w.bytes < target; t++) {
    const { positions, normals, uvs, index, material } = tile(t);
    const lines = [`o tile_${t}`, `usemtl material_${material}`];
    for (let v = 0; v < V; v++) lines.push(`v ${num(positions[v * 3])} ${num(positions[v * 3 + 1])} ${num(positions[v * 3 + 2])}`);
    for (let v = 0; v < V; v++) lines.push(`vt ${num(uvs[v * 2])} ${num(uvs[v * 2 + 1])}`);
    for (let v = 0; v < V; v++) lines.push(`vn ${num(normals[v * 3])} ${num(normals[v * 3 + 1])} ${num(normals[v * 3 + 2])}`);
    for (let k = 0; k < index.length; k += 3) {
      const [a, b, c] = [index[k] + base, index[k + 1] + base, index[k + 2] + base];
      lines.push(`f ${a}/${a}/${a} ${b}/${b}/${b} ${c}/${c}/${c}`);
    }
    w.write(`${lines.join('\n')}\n`);
    base += V;
  }
}

function stl(w, target) {
  const tiles = Math.ceil((target - 84) / (T * 50));
  const head = Buffer.alloc(84); // not "solid…": that would read as ASCII
  head.write('Stiko fidelity gate: synthetic landscape', 0, 'latin1');
  head.writeUInt32LE(tiles * T, 80);
  w.write(head);
  const p = [0, 1, 2].map(() => new Float32Array(3));
  for (let t = 0; t < tiles; t++) {
    const { positions, index } = tile(t);
    const b = Buffer.alloc(T * 50);
    for (let f = 0; f < T; f++) {
      for (let c = 0; c < 3; c++) p[c].set(positions.subarray(index[f * 3 + c] * 3, index[f * 3 + c] * 3 + 3));
      const u = [p[1][0] - p[0][0], p[1][1] - p[0][1], p[1][2] - p[0][2]];
      const v = [p[2][0] - p[0][0], p[2][1] - p[0][1], p[2][2] - p[0][2]];
      const n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
      const l = Math.hypot(...n) || 1;
      const o = f * 50;
      n.forEach((x, axis) => b.writeFloatLE(x / l, o + axis * 4));
      for (let c = 0; c < 3; c++) for (let axis = 0; axis < 3; axis++) b.writeFloatLE(p[c][axis], o + 12 + c * 12 + axis * 4);
    }
    w.write(b);
  }
}

function ply(w, target) {
  const tiles = Math.ceil(target / (V * 15 + T * 13));
  w.write(['ply', 'format binary_little_endian 1.0', 'comment Stiko fidelity gate: synthetic landscape',
    `element vertex ${tiles * V}`, 'property float x', 'property float y', 'property float z',
    'property uchar red', 'property uchar green', 'property uchar blue',
    `element face ${tiles * T}`, 'property list uchar int vertex_indices', 'end_header', ''].join('\n'));
  for (let t = 0; t < tiles; t++) {
    const { positions, material } = tile(t);
    const b = Buffer.alloc(V * 15);
    for (let v = 0; v < V; v++) {
      for (let axis = 0; axis < 3; axis++) b.writeFloatLE(positions[v * 3 + axis], v * 15 + axis * 4);
      COLORS[material].forEach((c, k) => b.writeUInt8(c, v * 15 + 12 + k));
    }
    w.write(b);
  }
  for (let t = 0; t < tiles; t++) {
    const { index } = tile(t);
    const b = Buffer.alloc(T * 13);
    for (let f = 0; f < T; f++) {
      b.writeUInt8(3, f * 13);
      for (let c = 0; c < 3; c++) b.writeInt32LE(t * V + index[f * 3 + c], f * 13 + 1 + c * 4);
    }
    w.write(b);
  }
}

function dae(w, target) {
  const color = (m) => COLORS[m].map((c) => num(c / 255)).join(' ');
  w.write('<?xml version="1.0" encoding="utf-8"?>\n<COLLADA xmlns="http://www.collada.org/2005/11/COLLADASchema" version="1.4.1">'
    + '<asset><unit name="centimeter" meter="0.01"/><up_axis>Z_UP</up_axis></asset><library_effects>'
    + [0, 1, 2].map((m) => `<effect id="e${m}"><profile_COMMON><technique sid="common"><phong><diffuse><color>${color(m)} 1</color></diffuse></phong></technique></profile_COMMON></effect>`).join('')
    + '</library_effects><library_materials>'
    + [0, 1, 2].map((m) => `<material id="m${m}" name="material_${m}"><instance_effect url="#e${m}"/></material>`).join('')
    + '</library_materials><library_geometries>\n');
  const source = (id, data, stride, names) => `<source id="${id}"><float_array id="${id}-a" count="${data.length}">${Array.from(data, num).join(' ')}</float_array>`
    + `<technique_common><accessor source="#${id}-a" count="${data.length / stride}" stride="${stride}">${names.map((n) => `<param name="${n}" type="float"/>`).join('')}</accessor></technique_common></source>`;
  let t = 0;
  for (; w.bytes < target; t++) {
    const { positions, normals, uvs, index } = tile(t);
    w.write(`<geometry id="g${t}" name="tile_${t}"><mesh>`
      + source(`g${t}-p`, positions, 3, ['X', 'Y', 'Z']) + source(`g${t}-n`, normals, 3, ['X', 'Y', 'Z']) + source(`g${t}-t`, uvs, 2, ['S', 'T'])
      + `<vertices id="g${t}-v"><input semantic="POSITION" source="#g${t}-p"/></vertices>`
      + `<triangles material="m" count="${T}"><input semantic="VERTEX" source="#g${t}-v" offset="0"/><input semantic="NORMAL" source="#g${t}-n" offset="0"/>`
      + `<input semantic="TEXCOORD" source="#g${t}-t" offset="0" set="0"/><p>${index.join(' ')}</p></triangles></mesh></geometry>\n`);
  }
  w.write('</library_geometries><library_visual_scenes><visual_scene id="s">');
  for (let k = 0; k < t; k++) {
    w.write(`<node id="n${k}" name="tile_${k}"><instance_geometry url="#g${k}"><bind_material><technique_common>`
      + `<instance_material symbol="m" target="#m${k % 3}"/></technique_common></bind_material></instance_geometry></node>`);
  }
  w.write('</visual_scene></library_visual_scenes><scene><instance_visual_scene url="#s"/></scene></COLLADA>\n');
}

function threeMf(w, target) {
  const zip = new Zip((error, chunk) => {
    if (error) throw error;
    w.write(Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength));
  });
  const add = (name, text) => {
    const file = new ZipDeflate(name, { level: 6 });
    zip.add(file);
    file.push(strToU8(text), true);
  };
  add('[Content_Types].xml', '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
    + '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
    + '<Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/></Types>');
  add('_rels/.rels', '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
    + '<Relationship Target="/3D/3dmodel.model" Id="rel0" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/></Relationships>');
  const model = new ZipDeflate('3D/3dmodel.model', { level: 6 });
  zip.add(model);
  model.push(strToU8('<?xml version="1.0" encoding="UTF-8"?><model unit="millimeter" xml:lang="en-US" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02"><resources>'));
  let t = 0;
  for (; w.bytes < target; t++) {
    const { positions, index } = tile(t);
    const parts = [`<object id="${t + 1}" type="model"><mesh><vertices>`];
    for (let v = 0; v < V; v++) parts.push(`<vertex x="${num(positions[v * 3])}" y="${num(positions[v * 3 + 1])}" z="${num(positions[v * 3 + 2])}"/>`);
    parts.push('</vertices><triangles>');
    for (let k = 0; k < index.length; k += 3) parts.push(`<triangle v1="${index[k]}" v2="${index[k + 1]}" v3="${index[k + 2]}"/>`);
    parts.push('</triangles></mesh></object>');
    model.push(strToU8(parts.join('')));
  }
  const items = Array.from({ length: t }, (_, k) => `<item objectid="${k + 1}"/>`).join('');
  model.push(strToU8(`</resources><build>${items}</build></model>`), true);
  zip.end();
}

function tds(w, target) {
  const head = (id, length) => { const b = Buffer.alloc(6); b.writeUInt16LE(id, 0); b.writeUInt32LE(length, 2); return b; };
  const cstr = (s) => Buffer.from(`${s}\0`, 'latin1');
  const chunk = (id, ...parts) => { const body = Buffer.concat(parts); return Buffer.concat([head(id, 6 + body.length), body]); };
  const u16 = (n) => { const b = Buffer.alloc(2); b.writeUInt16LE(n); return b; };
  const u32 = (n) => { const b = Buffer.alloc(4); b.writeUInt32LE(n); return b; };
  const objectChunk = (t) => {
    const { positions, uvs, index, material } = tile(t);
    const points = Buffer.alloc(V * 12);
    positions.forEach((x, k) => points.writeFloatLE(x, k * 4));
    const tex = Buffer.alloc(V * 8);
    uvs.forEach((x, k) => tex.writeFloatLE(x, k * 4));
    const faces = Buffer.alloc(T * 8);
    for (let f = 0; f < T; f++) for (let c = 0; c < 3; c++) faces.writeUInt16LE(index[f * 3 + c], f * 8 + c * 2);
    const members = Buffer.alloc(T * 2);
    for (let f = 0; f < T; f++) members.writeUInt16LE(f, f * 2);
    return chunk(0x4000, cstr(`tile_${t}`), chunk(0x4100,
      chunk(0x4110, u16(V), points),
      chunk(0x4140, u16(V), tex),
      chunk(0x4120, u16(T), faces, chunk(0x4130, cstr(`material_${material}`), u16(T), members))));
  };
  // Every object's size is known without building it: the chunk lengths ahead of them need the total.
  const objectSize = (t) => 6 + `tile_${t}`.length + 1 + 6 + (8 + V * 12) + (8 + V * 8) + (8 + T * 8 + 6 + 11 + 2 + T * 2);
  const materials = Buffer.concat([0, 1, 2].map((m) => chunk(0xafff, chunk(0xa000, cstr(`material_${m}`)), chunk(0xa020, chunk(0x0011, Buffer.from(COLORS[m]))))));
  const tiles = Math.ceil(target / objectSize(0));
  let objects = 0;
  for (let t = 0; t < tiles; t++) objects += objectSize(t);
  const meshVersion = chunk(0x3d3e, u32(3));
  const edit = 6 + meshVersion.length + materials.length + objects;
  const version = chunk(0x0002, u32(3));
  w.write(head(0x4d4d, 6 + version.length + edit));
  w.write(version);
  w.write(head(0x3d3d, edit));
  w.write(meshVersion);
  w.write(materials);
  for (let t = 0; t < tiles; t++) {
    const object = objectChunk(t);
    if (object.length !== objectSize(t)) throw new Error('3DS object size');
    w.write(object);
  }
}

const [kind, out, mib] = process.argv.slice(2);
const target = Number(mib ?? 300) * MIB;
const KINDS = { obj, stl, ply, dae, '3mf': threeMf, '3ds': tds };
if (!(kind in KINDS) && kind !== 'obj-exact') {
  process.stderr.write('usage: make_big.mjs <obj|obj-exact|stl|ply|dae|3mf|3ds> <out> [MiB]\n');
  process.exit(64);
}
const w = sink(out);
if (kind === 'obj-exact') obj(w, 0, 45);
else KINDS[kind](w, target);
w.close();
const size = statSync(out).size;
if (kind === 'obj-exact' && size <= 100 * MIB) throw new Error(`obj-exact is ${size} bytes: not over 100 MiB`);
process.stdout.write(`${kind}: ${(size / MIB).toFixed(1)} MiB\n`);
```

- [ ] **Step 7: Check that each generator's output opens in three's own loader**

```bash
cd /Users/user/Desktop/STIKO-large-mesh-copies
G=/private/tmp/claude-501/s/420706267724/scratchpad/mesh-gate
mkdir -p $G/small
for k in obj stl ply dae 3mf 3ds; do node copy-worker/mesh/gen/make_big.mjs $k $G/small/s.$k 2; done
for k in obj stl ply dae 3mf 3ds; do node copy-worker/mesh/build_mesh.mjs $k $G/small/s.$k $G/small/s.$k.glb && node copy-worker/mesh/compare_copy.mjs $k $G/small/s.$k $G/small/s.$k.glb; done
```

Expected: each `make_big` prints a size of about 2 MiB, and each compare line ends `"ok":true` with `"reference":"three"` and `"mode":"exact"`. If a loader rejects a generated file, the generator is wrong. Fix the generator against the loader's source in `node_modules/three/examples/jsm/loaders/`.

- [ ] **Step 8: Commit**

```bash
cd /Users/user/Desktop/STIKO-large-mesh-copies
git add copy-worker/mesh/describe.mjs copy-worker/mesh/compare_copy.mjs copy-worker/mesh/tests/compare_copy.test.mjs \
  copy-worker/mesh/gen/make_big.mjs copy-worker/mesh/gen/blender_fbx.py copy-worker/mesh/gen/fbx_tile.py
git commit -m "feat(copy-worker): the mesh copies' fidelity gate and its synthetic big files

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

- [ ] **Step 9: Run the gate locally, on files this laptop can hold (16 GiB)**

The sizes below give 2–5 million triangles each, so every copy is merged except `exact.obj`, `exact.dae`, `exact.fbx` (the Blender seed itself, 65,536 triangles: an exact FBX, for its node transforms), `textured.fbx` and `colour.3mf`. `exact.dae` and `textured.fbx` are at their full size. `colour.3mf` is at 80 MiB of model XML (1,081,344 triangles, so exact here): at its full size (442 MiB of XML, merged) three's loader needs about 17 GiB of heap to read it, more than this laptop has. The full sizes run on Modal (Step 12).

```bash
cd /Users/user/Desktop/STIKO-large-mesh-copies
G=/private/tmp/claude-501/s/420706267724/scratchpad/mesh-gate
PY=/private/tmp/claude-501/s/420706267724/scratchpad/copyw-venv/bin/python
mkdir -p $G/local $G/local-copies
node copy-worker/mesh/gen/make_big.mjs obj-exact $G/local/exact.obj
node copy-worker/mesh/gen/make_big.mjs dae-exact $G/local/exact.dae
node copy-worker/mesh/gen/make_big.mjs 3mf-colour $G/local/colour.3mf 80
node copy-worker/mesh/gen/make_big.mjs obj $G/local/big.obj 200
node copy-worker/mesh/gen/make_big.mjs stl $G/local/big.stl 110
node copy-worker/mesh/gen/make_big.mjs ply $G/local/big.ply 60
node copy-worker/mesh/gen/make_big.mjs dae $G/local/big.dae 110
node copy-worker/mesh/gen/make_big.mjs 3mf $G/local/big.3mf 20
node copy-worker/mesh/gen/make_big.mjs 3ds $G/local/big.3ds 60
node copy-worker/mesh/gen/make_big.mjs obj $G/seed.obj 4
/Applications/Blender.app/Contents/MacOS/Blender -b --factory-startup --python copy-worker/mesh/gen/blender_fbx.py -- $G/seed.obj $G/seed.fbx
cp $G/seed.fbx $G/local/exact.fbx
$PY copy-worker/mesh/gen/fbx_tile.py $G/seed.fbx $G/local/big.fbx 60
/Applications/Blender.app/Contents/MacOS/Blender -b --factory-startup --python copy-worker/mesh/gen/blender_fbx.py -- $G/local/exact.obj $G/local/textured.fbx --textured
for f in $G/local/*; do
  ext=${f##*.}; base=$(basename $f)
  echo "== $base"
  node --max-old-space-size=12288 copy-worker/mesh/build_mesh.mjs $ext $f $G/local-copies/$base.glb
  node --max-old-space-size=12288 copy-worker/mesh/compare_copy.mjs $ext $f $G/local-copies/$base.glb
done 2>&1 | tee $G/local-results.txt
```

Expected, for every file:
- a `build_mesh` line with `"mode":"merged"` (`"exact"` for `exact.obj`, `exact.dae`, `exact.fbx`, `textured.fbx` and `colour.3mf`);
- a compare line ending `"ok":true`.

`"reference":"stream"` is expected where three's own loader cannot hold the file. Say which files those were.

Record each file's size, triangles, build seconds and peak memory, and compare seconds and peak memory, in the task report. If a run fails:
- Out of memory here is not a verdict. Note it, and leave that file for Modal.
- `"ok":false` is a finding. Report the line. Do not loosen the tolerance or change the check.

- [ ] **Step 10: Add the Modal gate to `copy-worker/app.py` and the README**

1. In `copy_image`, after the `upAxis.ts` line, add:

```python
    .add_local_file(REPO / 'lib' / 'model' / 'creaseEdges.ts', f'{APP_DIR}/lib/model/creaseEdges.ts')  # the gate's edges
```

2. After `fidelity`, add:

```python
# The mesh fidelity gate: a 300 MB original and its copy do not fit a laptop, so the copy and the
# comparison both run here. Untrusted parsing, as in copy_job. Synthetic files only (copy-worker/mesh/gen/).
@app.function(image=copy_image, cpu=2.0, memory=32768, timeout=2400,
              restrict_modal_access=True, single_use_containers=True)
def mesh_gate(name: str, data: bytes) -> dict:
    """The worker's copy of one mesh file, then compare_copy.mjs against three's own loading of the
    original. Returns the copy's counts and the comparison line; no file content comes back."""
    import json
    import subprocess

    copy_core = _core()
    suffix = copy_core.input_suffix(name)
    if suffix not in copy_core.MESH_SUFFIXES:
        return {'name': name, 'error': 'not a mesh file this worker copies'}
    with tempfile.TemporaryDirectory() as d:
        src, glb = Path(d) / ('input' + suffix), Path(d) / 'copy.glb'
        src.write_bytes(data)
        t = time.time()
        try:
            counts = copy_core.run_mesh(src, glb)
            copy_core.check_glb(glb)
        except copy_core.JobFailed as e:
            return {'name': name, 'error': str(e)}
        seconds = round(time.time() - t, 1)
        p = subprocess.run(['node', '--max-old-space-size=28672', f'{WORK}/mesh/compare_copy.mjs', suffix[1:], str(src), str(glb)],
                           capture_output=True, text=True, timeout=1500)
        lines = (p.stdout or '').strip().splitlines()
        try:
            compare = json.loads(lines[-1])
        except (ValueError, IndexError):
            compare = {'error': f'compare_copy.mjs exited {p.returncode}'}
        return {'name': name, 'seconds': seconds, 'glbBytes': glb.stat().st_size, 'build': counts, 'compare': compare}


@app.local_entrypoint()
def mesh_fidelity(samples: str):
    """The mesh fidelity gate: every OBJ / FBX / 3MF / STL / PLY / DAE / 3DS file directly in `samples` is
    copied and compared on Modal (mesh_gate). It passes when every line's compare has "ok": true."""
    sys.path[:0] = [str(HERE), str(REPO / 'cad-worker')]
    import copy_core

    files = sorted(p for p in Path(samples).iterdir() if p.is_file() and p.suffix.lower() in copy_core.MESH_SUFFIXES)
    for r in mesh_gate.starmap((p.name, p.read_bytes()) for p in files):
        print(r)
```

Check it parses: `python3 -c "import ast; ast.parse(open('copy-worker/app.py').read())" && echo PARSES`. Expected: `PARSES`.

3. In `copy-worker/README.md`, at the end of "Fidelity gate", add:

~~~markdown
### Mesh files

Run it before switching any mesh format on in `SERVER_COPY_FORMATS`. Also run it again after changing
anything under `copy-worker/mesh/`, `lib/model/meshCopy.ts`, the three pin, or the glTF Transform pins.
The files are synthetic, written by `copy-worker/mesh/gen/` (`make_big.mjs`, and for FBX a Blender seed
grown by `fbx_tile.py`). Never use customer files. Never use the spike's `gen_mesh.mjs` either: it tiles
real exports.

```bash
G=<scratch folder>
node copy-worker/mesh/gen/make_big.mjs obj-exact $G/full/exact.obj
for k in obj stl ply dae; do node copy-worker/mesh/gen/make_big.mjs $k $G/full/big.$k 300; done
node copy-worker/mesh/gen/make_big.mjs 3mf $G/full/big.3mf 150
node copy-worker/mesh/gen/make_big.mjs 3ds $G/full/big.3ds 200
node copy-worker/mesh/gen/make_big.mjs obj $G/seed.obj 4
/Applications/Blender.app/Contents/MacOS/Blender -b --factory-startup --python copy-worker/mesh/gen/blender_fbx.py -- $G/seed.obj $G/seed.fbx
python copy-worker/mesh/gen/fbx_tile.py $G/seed.fbx $G/full/big.fbx 300
modal run copy-worker/app.py::mesh_fidelity --samples $G/full
```

Every line's `compare` must end `"ok": true`. Each line also records how long the copy took and how much
memory it used (`build.seconds`, `build.peakRssGiB`): a copy near 720 s or 24 GiB is a warning for
larger real files. One run costs about $1–3. `compare_copy.mjs` documents each check.
~~~

- [ ] **Step 11: Commit, and STOP**

```bash
cd /Users/user/Desktop/STIKO-large-mesh-copies
git add copy-worker/app.py copy-worker/README.md
git commit -m "feat(copy-worker): run the mesh fidelity gate on Modal

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

Then stop and report the local results (Step 9) to the controller. **The implementer does not run Modal.** The controller asks the user for the Modal run. The run uses an ephemeral app on the shared Modal workspace, 12 synthetic files of about 2.5 GB in all, and costs about $1.50–4 (an estimate).

- [ ] **Step 12 (after the user's go, controller only): the full-size gate on Modal**

```bash
cd /Users/user/Desktop/STIKO-large-mesh-copies
G=/private/tmp/claude-501/s/420706267724/scratchpad/mesh-gate
# make $G/full exactly as in the README's "Mesh files" block, then:
modal run copy-worker/app.py::mesh_fidelity --samples $G/full 2>&1 | tee $G/modal-results.txt
```

Expected: 12 lines (`exact.obj`, `exact.dae`, `exact.fbx`, `textured.fbx`, `colour.3mf` and the seven `big.*` files), each with `"ok": True` in its `compare`, and each build within 720 s, then the verdict line `{'gate': 'PASS', 'files': 12, 'passed': 12, 'failed': 0, 'failing': []}`. Only `big.3mf` may say `"reference": "stream"`. A line with `'error'` fails, including `'error': 'crashed'` with its error's `'class'`. Record every line in the ledger. A failing line blocks switching that format on. It is reported to the user with the line, and then fixed or the format is left off. The tolerances are not loosened.

---

### Task 11: Rhino probe: can Python `rhino3dm` give the browser's Rhino scene? (ends by stopping to ask)

The user's decision (2026-12-15): Rhino is built last. If matching the browser's look turns out much harder than expected, stop and ask. This task finds out. It builds nothing in the repo and ends with a report and a question. The Rhino route's own build tasks are written after the user answers, as an addendum to this plan, because their shape depends on what this probe finds.

Facts found while writing this plan (2026-12-15). Step 1 re-checks the first two:

- three 0.169 bundles rhino3dm.js **8.4.0**: its `rhino3dm.wasm` has the same sha256 (`6b2db3e30f39828d…`) as the one in npm `rhino3dm@8.4.0`.
- Python `rhino3dm` 8.4.0 has Linux wheels only for Python 3.10 and 3.11. The worker image is Python 3.12 (`copy-worker/app.py`). The closest version with a Python 3.12 Linux wheel is **8.6.1**. Locally, 8.6.1 installs on the system Python 3.9 (`/usr/bin/python3`, macOS wheel `cp39`). 9.2.0 is already in `~/Desktop/stiko-large-samples/.venv` (Python 3.14).
- rhino3dm.js 8.4.0 `Mesh.toThreejsJSON()`:
  - splits a quad (a,b,c,d) into (a,b,c),(c,d,a), which is exactly what Python's `Faces.ToIntArray(True)` returns;
  - computes normals when the mesh has none;
  - writes colours as r/255, g/255, b/255 (alpha dropped);
  - indexes a small mesh with `Uint16Array` and a 70,000-vertex mesh with `Uint32Array`.

  `PointCloud.toThreejsJSON()` writes `position`, and `color` when the cloud has colours, with no index. Python `rhino3dm` has no `toThreejsJSON`, so the probe rebuilds it.
- 3DMLoader's `curveToPoints` angle test reads `tan.x` on an array. The test is therefore NaN and never skips a point: every sampled parameter is kept. A port must keep that behaviour.
- three's public sample `Rhino_Logo.3dm` (three.js r169, `examples/models/3dm/`, 5,617,729 bytes) holds 237 objects: 218 curves, 6 Breps, 6 SubDs, 4 text dots, 2 lights, 1 point set. It has 6 layers and 230 materials.

**Files** (none in the repo):
- Create, kept: `/Users/user/Desktop/stiko-large-samples/rhino-probe/`:
  - `probe_js.cjs`, `probe_py.py`, `compare_probe.mjs`;
  - `make_probe_3dm.py`, `make_many_3dm.py`;
  - `report.md`.
- Data: `/Users/user/Desktop/stiko-large-samples/rhino-probe/files/`. Downloaded and generated files go here. Scripts never run from inside it. Python reads them with `-I`.

**Interfaces:**
- Consumes:
  - `scripts/fixtures/make-3dm-fixtures.mjs`;
  - `node_modules/three/examples/jsm/loaders/3DMLoader.js` (read only: `curveToPoints` is taken from it at run time);
  - `node_modules/three/examples/jsm/libs/rhino3dm/rhino3dm.wasm`.
- Produces: `report.md`, and the controller's question to the user. Nothing later in this plan depends on it.

- [ ] **Step 1: The three readers**

```bash
R=/Users/user/Desktop/stiko-large-samples/rhino-probe
W=/Users/user/Desktop/STIKO-large-mesh-copies
mkdir -p $R/files $R/js
(cd $R/js && npm init -y >/dev/null && npm i --no-audit --no-fund rhino3dm@8.4.0 >/dev/null)
shasum -a 256 $R/js/node_modules/rhino3dm/rhino3dm.wasm $W/node_modules/three/examples/jsm/libs/rhino3dm/rhino3dm.wasm
/usr/bin/python3 -m venv $R/py861 && $R/py861/bin/pip install -q rhino3dm==8.6.1
$R/py861/bin/python -I -c "import rhino3dm, sys; print(rhino3dm.__version__, sys.version.split()[0])"
~/Desktop/stiko-large-samples/.venv/bin/python -I -c "import rhino3dm, sys; print(rhino3dm.__version__, sys.version.split()[0])"
```

Expected:
- the two sha256 lines are equal (`6b2db3e30f39828d…`);
- `8.6.1 3.9.6`;
- `9.2.0 3.14.7`.

If the hashes differ, stop and report: the bundled version is not 8.4.0.

- [ ] **Step 2: Test files**

```bash
R=/Users/user/Desktop/stiko-large-samples/rhino-probe
W=/Users/user/Desktop/STIKO-large-mesh-copies
curl -s -o $R/files/Rhino_Logo.3dm https://raw.githubusercontent.com/mrdoob/three.js/r169/examples/models/3dm/Rhino_Logo.3dm
ls -l $R/files/Rhino_Logo.3dm
(cd $W && node scripts/fixtures/make-3dm-fixtures.mjs $R/js $R/files)
```

Expected: `Rhino_Logo.3dm` is 5617729 bytes, and `box-mesh.3dm` and `sphere-no-render-mesh.3dm` exist in `$R/files`.

Create `$R/make_probe_3dm.py`. It covers the object types the public sample does not have, and the edge cases. Brep, Extrusion and SubD render meshes need Rhino itself; the public sample covers Brep and SubD.

```python
"""Synthetic Rhino file for the probe: the object types and cases three's 3DMLoader handles that rhino3dm
can create without Rhino. Each addition is tried on its own; one that this rhino3dm cannot make is
reported, not fatal. usage: python -I make_probe_3dm.py <out.3dm>"""
import json
import sys

import rhino3dm as r


def grid_mesh(nx, ny, x0=0.0, quads=True, colours=False, uvs=False, normals=False):
    m = r.Mesh()
    for j in range(ny + 1):
        for i in range(nx + 1):
            m.Vertices.Add(x0 + i, j, 0.1 * ((i * 7 + j * 3) % 5))
    for j in range(ny):
        for i in range(nx):
            a = j * (nx + 1) + i
            b, c, d = a + 1, a + nx + 2, a + nx + 1
            if quads:
                m.Faces.AddFace(a, b, c, d)
            else:
                m.Faces.AddFace(a, b, c)
                m.Faces.AddFace(a, c, d)
    if colours:
        for k in range(m.Vertices.Count):
            m.VertexColors.Add((k * 37) % 256, (k * 91) % 256, (k * 13) % 256)
    if uvs:
        for j in range(ny + 1):
            for i in range(nx + 1):
                m.TextureCoordinates.Add(i / nx, j / ny)
    if normals:
        m.Normals.ComputeNormals()
    return m


def attrs(**values):
    a = r.ObjectAttributes()
    for key, value in values.items():
        setattr(a, key, value)
    return a


model = r.File3dm()
model.Settings.ModelUnitSystem = r.UnitSystem.Millimeters
red = r.Material()
red.Name = 'probe red'
red.DiffuseColor = (200, 30, 30, 255)
red_index = model.Materials.Add(red)
hidden_layer = r.Layer()
hidden_layer.Name = 'hidden layer'
hidden_layer.Visible = False
hidden_index = model.Layers.Add(hidden_layer)
lit_layer = r.Layer()
lit_layer.Name = 'material layer'
lit_layer.RenderMaterialIndex = red_index
lit_index = model.Layers.Add(lit_layer)

P = r.Point3d
ADDITIONS = [
    ('mesh: quads, no normals', lambda: model.Objects.AddMesh(grid_mesh(4, 3), attrs(Name='quads'))),
    ('mesh: triangles, colours, uvs, normals',
     lambda: model.Objects.AddMesh(grid_mesh(4, 3, 6, quads=False, colours=True, uvs=True, normals=True), attrs(Name='rich'))),
    ('mesh: 90,601 vertices', lambda: model.Objects.AddMesh(grid_mesh(300, 300, 12), attrs(Name='big'))),
    ('mesh on a hidden layer', lambda: model.Objects.AddMesh(grid_mesh(2, 2, -6), attrs(LayerIndex=hidden_index))),
    ('hidden mesh', lambda: model.Objects.AddMesh(grid_mesh(2, 2, -9), attrs(Visible=False))),
    ('material from object', lambda: model.Objects.AddMesh(grid_mesh(2, 2, -12), attrs(
        MaterialSource=r.ObjectMaterialSource.MaterialFromObject, MaterialIndex=red_index))),
    ('material from layer', lambda: model.Objects.AddMesh(grid_mesh(2, 2, -15), attrs(LayerIndex=lit_index))),
    ('point', lambda: model.Objects.AddPoint(P(1, 2, 3))),
    ('point cloud', lambda: model.Objects.AddPointCloud(cloud())),
    ('line', lambda: model.Objects.AddLine(P(0, -5, 0), P(10, -5, 0))),
    ('polyline', lambda: model.Objects.AddPolyline([P(0, -7, 0), P(3, -8, 0), P(6, -7, 1)])),
    ('circle', lambda: model.Objects.AddCircle(r.Circle(P(0, -12, 0), 3))),
    ('arc', lambda: model.Objects.AddArc(r.Arc(P(8, -12, 0), 2, 1.5))),
    ('nurbs degree 3', lambda: model.Objects.AddCurve(r.NurbsCurve.Create(False, 3, [P(0, -15, 0), P(2, -14, 1), P(4, -16, 0), P(6, -15, 2)]))),
    ('nurbs degree 1', lambda: model.Objects.AddCurve(r.NurbsCurve.Create(False, 1, [P(0, -18, 0), P(2, -17, 0), P(4, -18, 0)]))),
    ('polycurve', lambda: model.Objects.AddCurve(polycurve())),
    ('text dot', lambda: model.Objects.AddTextDot('probe', P(0, 0, 10))),
    ('block and two references', lambda: block()),
]


def cloud():
    pc = r.PointCloud()
    for k in range(10):
        pc.Add(P(k, 0, 5))
    return pc


def polycurve():
    pc = r.PolyCurve()
    pc.Append(r.LineCurve(P(0, -20, 0), P(4, -20, 0)))
    pc.Append(r.ArcCurve(r.Arc(P(4, -20, 0), P(6, -18, 0), P(8, -20, 0))))
    return pc


def block():
    index = model.InstanceDefinitions.Add('probe block', '', '', '', P(0, 0, 0), [grid_mesh(1, 1)], [r.ObjectAttributes()])
    model.Objects.AddInstanceObject(index, r.Transform.Translation(20, 0, 0))
    model.Objects.AddInstanceObject(index, r.Transform.Translation(24, 0, 0))


for label, add in ADDITIONS:
    try:
        add()
        print(json.dumps({'added': label}))
    except Exception as error:  # an API this rhino3dm lacks: reported, and the file is made without it
        print(json.dumps({'skipped': label, 'error': f'{type(error).__name__}: {error}'}))
model.Write(sys.argv[1], 8)
print(json.dumps({'objects': len(model.Objects)}))
```

Create `$R/make_many_3dm.py`. The spike's 300 MB Rhino test file had 139,183 objects, and three's rhino3dm.js showed only 14% of them in the browser.

```python
"""Many small mesh objects in one Rhino file, to see whether a reader drops objects.
usage: python -I make_many_3dm.py <out.3dm> <objects> <grid>"""
import json
import os
import sys
import time

import rhino3dm as r

out, count, grid = sys.argv[1], int(sys.argv[2]), int(sys.argv[3])
start = time.time()
model = r.File3dm()
for k in range(count):
    m = r.Mesh()
    ox, oy = (k % 400) * (grid + 1), (k // 400) * (grid + 1)
    for j in range(grid + 1):
        for i in range(grid + 1):
            m.Vertices.Add(ox + i, oy + j, ((i + j + k) % 7) * 0.1)
    for j in range(grid):
        for i in range(grid):
            a = j * (grid + 1) + i
            m.Faces.AddFace(a, a + 1, a + grid + 2, a + grid + 1)
    a = r.ObjectAttributes()
    a.Name = f'part {k}'
    model.Objects.AddMesh(m, a)
model.Write(out, 8)
print(json.dumps({'objects': count, 'MiB': round(os.path.getsize(out) / 2**20, 1), 'seconds': round(time.time() - start, 1)}))
```

Make both:

```bash
R=/Users/user/Desktop/stiko-large-samples/rhino-probe
V92=~/Desktop/stiko-large-samples/.venv/bin/python
$V92 -I $R/make_probe_3dm.py $R/files/probe.3dm
$V92 -I $R/make_many_3dm.py $R/files/many.3dm 140000 8
```

Expected:
- probe: one `added` line per addition. If a line says `skipped`, look the name up with `dir()` on the class and fix the call. Record each fix and each addition that stays impossible. Then a last line `{"objects": N}`.
- many: `{"objects": 140000, "MiB": …}`. If MiB is under 250, run it again with grid 12, and record the size used.

- [ ] **Step 3: The browser's side, `probe_js.cjs`**

Create `$R/probe_js.cjs`. It takes `curveToPoints` from three's own 3DMLoader.js text at run time, so the curve sampling is the browser's code, not a copy.

```js
// Rhino probe, browser side: what three's bundled rhino3dm.js gives for each object, with the same calls as
// three r169's 3DMLoader worker (extractObjectData; curveToPoints taken from 3DMLoader.js itself).
// usage: node probe_js.cjs <rhino3dm package dir> <in.3dm> <out.json> [--count-only]
const fs = require('fs');
const path = require('path');

const LOADER = '/Users/user/Desktop/STIKO-large-mesh-copies/node_modules/three/examples/jsm/loaders/3DMLoader.js';
const [pkg, input, output, flag] = process.argv.slice(2);

/** The text of `function name(...) {...}` in `src`, by brace matching. */
function functionText(src, name) {
  const start = src.indexOf(`function ${name}(`);
  if (start < 0) throw new Error(`3DMLoader.js has no ${name}`);
  let depth = 0;
  for (let i = src.indexOf('{', start); i < src.length; i++) {
    if (src[i] === '{') depth++;
    else if (src[i] === '}' && --depth === 0) return src.slice(start, i + 1);
  }
  throw new Error(`unbalanced ${name}`);
}

/** rhino3dm.js values as plain JSON: enums by name, colours as [r, g, b, a], arrays as arrays. */
function plain(v) {
  if (v === null || v === undefined || typeof v !== 'object') return v ?? null;
  if (Array.isArray(v) || ArrayBuffer.isView(v)) return Array.from(v, plain);
  if ('r' in v && 'g' in v && 'b' in v) return [v.r, v.g, v.b, v.a];
  if (v.constructor && /^[A-Za-z]+_[A-Za-z]/.test(v.constructor.name)) return v.constructor.name.replace(/^[A-Za-z]+_/, '');
  return String(v);
}

/** toThreejsJSON's {data: {index?, attributes}} as plain arrays. */
function meshJson(json) {
  const d = json.data;
  const out = { attributes: {} };
  if (d.index) {
    out.index = Array.from(d.index.array);
    out.indexType = d.index.type;
  }
  for (const [k, v] of Object.entries(d.attributes)) out.attributes[k] = Array.from(v.array);
  return out;
}

function describe(rhino, curveToPoints, doc, obj) {
  const g = obj.geometry();
  const a = obj.attributes();
  const o = {
    type: plain(g.objectType),
    layer: a.layerIndex,
    visible: a.visible,
    name: a.name,
    materialSource: plain(a.materialSource),
    materialIndex: a.materialIndex,
    idefObject: a.isInstanceDefinitionObject,
    drawColor: plain(a.drawColor(doc)),
  };
  try {
    switch (o.type) {
      case 'Mesh':
      case 'PointSet':
        o.mesh = meshJson(g.toThreejsJSON());
        break;
      case 'Brep': {
        const faces = g.faces();
        const mesh = new rhino.Mesh();
        for (let f = 0; f < faces.count; f++) {
          const face = faces.get(f);
          const m = face.getMesh(rhino.MeshType.Any);
          if (m) {
            mesh.append(m);
            m.delete();
          }
          face.delete();
        }
        if (mesh.faces().count > 0) {
          mesh.compact();
          o.mesh = meshJson(mesh.toThreejsJSON());
        } else o.noMesh = true;
        mesh.delete();
        break;
      }
      case 'Extrusion': {
        const m = g.getMesh(rhino.MeshType.Any);
        if (m) {
          o.mesh = meshJson(m.toThreejsJSON());
          m.delete();
        } else o.noMesh = true;
        break;
      }
      case 'SubD': {
        g.subdivide(3);
        const m = rhino.Mesh.createFromSubDControlNet(g, false);
        if (m) {
          o.mesh = meshJson(m.toThreejsJSON());
          m.delete();
        } else o.noMesh = true;
        break;
      }
      case 'Curve':
        o.points = plain(curveToPoints(g, 100)).flat();
        break;
      case 'Point':
        o.points = plain(g.location);
        break;
      case 'TextDot':
        o.dot = { text: g.text, point: plain(g.point), fontHeight: g.fontHeight, fontFace: g.fontFace };
        break;
      case 'Light':
        o.light = {
          style: plain(g.lightStyle), location: plain(g.location), direction: plain(g.direction),
          intensity: g.intensity, diffuse: plain(g.diffuse), spotAngleRadians: g.spotAngleRadians,
          width: plain(g.width), length: plain(g.length),
        };
        break;
      case 'InstanceReference':
        o.instance = { parentIdefId: g.parentIdefId, xform: Array.from(g.xform.toFloatArray(true)) };
        break;
      default:
        o.notConverted = true;
    }
  } catch (e) {
    o.error = String((e && e.message) || e);
  }
  return o;
}

function tables(doc) {
  const layers = [];
  for (let i = 0; i < doc.layers().count; i++) {
    const l = doc.layers().get(i);
    layers.push({ name: l.name, visible: l.visible, renderMaterialIndex: l.renderMaterialIndex, color: plain(l.color) });
  }
  const materials = [];
  for (let i = 0; i < doc.materials().count; i++) {
    const m = doc.materials().get(i);
    const row = {
      name: m.name, diffuseColor: plain(m.diffuseColor), emissionColor: plain(m.emissionColor),
      specularColor: plain(m.specularColor), transparency: m.transparency, reflectivity: m.reflectivity,
      indexOfRefraction: m.indexOfRefraction, disableLighting: m.disableLighting,
    };
    try {
      const pbr = m.physicallyBased();
      row.pbr = { supported: pbr.supported, baseColor: plain(pbr.baseColor), metallic: pbr.metallic, roughness: pbr.roughness, opacity: pbr.opacity };
    } catch (e) {
      row.pbr = { error: String((e && e.message) || e) };
    }
    materials.push(row);
  }
  return { layers, materials };
}

(async () => {
  const started = Date.now();
  const rhino = await require(path.resolve(pkg))();
  const curveToPoints = new Function('rhino', `${functionText(fs.readFileSync(LOADER, 'utf8'), 'curveToPoints')}\nreturn curveToPoints;`)(rhino);
  const doc = rhino.File3dm.fromByteArray(new Uint8Array(fs.readFileSync(input)));
  const reader = 'js-8.4.0';
  const usage = () => ({ seconds: (Date.now() - started) / 1000, peakRssGiB: +(process.resourceUsage().maxRSS / 1048576).toFixed(2) });
  if (!doc) {
    console.log(JSON.stringify({ reader, file: path.basename(input), error: 'unreadable', ...usage() }));
    return;
  }
  const objs = doc.objects();
  if (flag === '--count-only') {
    const counts = {};
    for (let i = 0; i < objs.count; i++) {
      const t = plain(objs.get(i).geometry().objectType);
      counts[t] = (counts[t] || 0) + 1;
    }
    console.log(JSON.stringify({ reader, file: path.basename(input), objects: objs.count, counts, ...usage() }));
    return;
  }
  const objects = [];
  for (let i = 0; i < objs.count; i++) objects.push(describe(rhino, curveToPoints, doc, objs.get(i)));
  fs.writeFileSync(output, JSON.stringify({ reader, objects, ...tables(doc) }));
  console.log(JSON.stringify({ reader, file: path.basename(input), objects: objects.length, ...usage() }));
})();
```

Run it on the four files:

```bash
R=/Users/user/Desktop/stiko-large-samples/rhino-probe
mkdir -p $R/out
for f in Rhino_Logo box-mesh sphere-no-render-mesh probe; do
  node $R/probe_js.cjs $R/js/node_modules/rhino3dm $R/files/$f.3dm $R/out/$f.js.json
done
```

Expected: one JSON line per file. `Rhino_Logo` shows `"objects":237`.

- [ ] **Step 4: Python's side, `probe_py.py`**

Create `$R/probe_py.py`. It must run on Python 3.9: no `match`, no `X | Y` types.

```python
"""Rhino probe, Python side: what Python rhino3dm gives for each object, in the shape probe_js.cjs writes.
Mesh data is rebuilt the way rhino3dm.js Mesh.toThreejsJSON() lays it out; curves are sampled as three
r169's 3DMLoader curveToPoints does.
usage: python -I probe_py.py <in.3dm> <out.json> [--count-only]
       python -I probe_py.py --properties"""
import json
import math
import os
import resource
import sys
import time

import rhino3dm as r

READER = 'py-' + r.__version__


def plain(v):
    """Python rhino3dm values as the JSON probe_js.cjs writes: points and vectors as [x, y, z], colours as
    [r, g, b, a], enums by name."""
    if v is None or isinstance(v, (bool, int, float, str)):
        return v
    if isinstance(v, (list, tuple)):
        return [plain(x) for x in v]
    for keys in (('X', 'Y', 'Z'), ('R', 'G', 'B', 'A')):
        if all(hasattr(v, k) for k in keys):
            return [plain(getattr(v, k)) for k in keys]
    text = str(v)
    return text.split('.')[-1] if '.' in text and ' ' not in text else text


def three_json(mesh):
    """rhino3dm.js Mesh.toThreejsJSON(), rebuilt: normals computed when missing, quads split (a,b,c)(c,d,a),
    colours r/255, g/255, b/255."""
    n = mesh.Vertices.Count
    if mesh.Normals.Count != n:
        mesh.Normals.ComputeNormals()
    attributes = {'position': list(mesh.Vertices.ToFloatArray()), 'normal': list(mesh.Normals.ToFloatArray())}
    if mesh.TextureCoordinates.Count == n:
        attributes['uv'] = list(mesh.TextureCoordinates.ToFloatArray())
    if mesh.VertexColors.Count == n:
        colours = []
        for i in range(n):
            c = mesh.VertexColors[i]
            colours += [c[0] / 255.0, c[1] / 255.0, c[2] / 255.0]
        attributes['color'] = colours
    return {'attributes': attributes, 'index': list(mesh.Faces.ToIntArray(True)),
            'indexType': 'Uint16Array' if n < 65536 else 'Uint32Array'}


def cloud_json(cloud):
    """PointCloud.toThreejsJSON(), rebuilt: positions, and colours when the cloud has them; no index."""
    attributes = {'position': [x for p in cloud.GetPoints() for x in (p.X, p.Y, p.Z)]}
    if cloud.ContainsColors:
        attributes['color'] = [x / 255.0 for c in cloud.GetColors() for x in plain(c)[:3]]
    return {'attributes': attributes}


def point(p):
    return [p.X, p.Y, p.Z]


def curve_to_points(curve, limit):
    """three r169 3DMLoader curveToPoints. Its angle test reads tan.x on an array (undefined), so the test is
    NaN and no sample is ever skipped: every t is kept here too."""
    count = limit
    if isinstance(curve, r.LineCurve):
        return [point(curve.PointAtStart), point(curve.PointAtEnd)]
    if isinstance(curve, r.PolylineCurve):
        return [point(curve.Point(i)) for i in range(curve.PointCount)]
    if isinstance(curve, r.PolyCurve):
        out = []
        for i in range(curve.SegmentCount):
            out += curve_to_points(curve.SegmentCurve(i), count)
        return out
    if isinstance(curve, r.ArcCurve):
        count = max(2, int(math.floor(curve.AngleDegrees / 5)))
    if isinstance(curve, r.NurbsCurve) and curve.Degree == 1:
        line = curve.TryGetPolyline()
        return [point(line[i]) for i in range(line.Count)]
    t0, t1 = curve.Domain.T0, curve.Domain.T1
    divisions = count - 1.0
    return [point(curve.PointAt(t0 + (j / divisions) * (t1 - t0))) for j in range(count)]


def type_name(geometry):
    return plain(geometry.ObjectType)


def describe(model, obj):
    g, a = obj.Geometry, obj.Attributes
    o = {
        'type': type_name(g), 'layer': a.LayerIndex, 'visible': a.Visible, 'name': a.Name,
        'materialSource': plain(a.MaterialSource), 'materialIndex': a.MaterialIndex,
        'idefObject': a.IsInstanceDefinitionObject, 'drawColor': plain(a.DrawColor(model)),
    }
    try:
        t = o['type']
        if t == 'Mesh':
            o['mesh'] = three_json(g)
        elif t == 'PointSet':
            o['mesh'] = cloud_json(g)
        elif t == 'Brep':
            mesh = r.Mesh()
            for f in range(len(g.Faces)):
                m = g.Faces[f].GetMesh(r.MeshType.Any)
                if m:
                    mesh.Append(m)
            if mesh.Faces.Count > 0:
                mesh.Compact()
                o['mesh'] = three_json(mesh)
            else:
                o['noMesh'] = True
        elif t == 'Extrusion':
            m = g.GetMesh(r.MeshType.Any)
            if m:
                o['mesh'] = three_json(m)
            else:
                o['noMesh'] = True
        elif t == 'SubD':
            g.Subdivide(3)
            m = r.Mesh.CreateFromSubDControlNet(g, False)
            if m:
                o['mesh'] = three_json(m)
            else:
                o['noMesh'] = True
        elif t == 'Curve':
            o['points'] = [x for p in curve_to_points(g, 100) for x in p]
        elif t == 'Point':
            o['points'] = point(g.Location)
        elif t == 'TextDot':
            o['dot'] = {'text': g.Text, 'point': point(g.Point), 'fontHeight': g.FontHeight, 'fontFace': g.FontFace}
        elif t == 'Light':
            o['light'] = {
                'style': plain(g.LightStyle), 'location': plain(g.Location), 'direction': plain(g.Direction),
                'intensity': g.Intensity, 'diffuse': plain(g.Diffuse), 'spotAngleRadians': g.SpotAngleRadians,
                'width': plain(g.Width), 'length': plain(g.Length),
            }
        elif t == 'InstanceReference':
            o['instance'] = {'parentIdefId': str(g.ParentIdefId), 'xform': list(g.Xform.ToFloatArray(True))}
        else:
            o['notConverted'] = True
    except Exception as error:
        o['error'] = f'{type(error).__name__}: {error}'
    return o


def tables(model):
    layers = [{'name': l.Name, 'visible': l.Visible, 'renderMaterialIndex': l.RenderMaterialIndex,
               'color': plain(l.Color)} for l in model.Layers]
    materials = []
    for m in model.Materials:
        row = {'name': m.Name, 'diffuseColor': plain(m.DiffuseColor), 'emissionColor': plain(m.EmissionColor),
               'specularColor': plain(m.SpecularColor), 'transparency': m.Transparency,
               'reflectivity': m.Reflectivity, 'indexOfRefraction': m.IndexOfRefraction,
               'disableLighting': m.DisableLighting}
        try:
            pbr = m.PhysicallyBased
            row['pbr'] = {'supported': pbr.Supported, 'baseColor': plain(pbr.BaseColor), 'metallic': pbr.Metallic,
                          'roughness': pbr.Roughness, 'opacity': pbr.Opacity}
        except Exception as error:
            row['pbr'] = {'error': f'{type(error).__name__}: {error}'}
        materials.append(row)
    return {'layers': layers, 'materials': materials}


# What three r169's 3DMLoader reads from rhino3dm.js, by class (from 3DMLoader.js), for --properties.
PROPERTIES = {
    'File3dm': ['objects', 'layers', 'materials', 'instanceDefinitions', 'settings', 'strings', 'views',
                'namedViews', 'groups', 'embeddedFiles', 'renderContent', 'dimstyles', 'bitmaps',
                'getEmbeddedFileAsBase64'],
    'ObjectAttributes': ['name', 'id', 'visible', 'layerIndex', 'castsShadows', 'receivesShadows',
                         'materialIndex', 'materialSource', 'isInstanceDefinitionObject', 'groupCount',
                         'userStringCount', 'drawColor', 'decals', 'getGroupList', 'getUserStrings'],
    'Material': ['name', 'id', 'diffuseColor', 'emissionColor', 'specularColor', 'transparency',
                 'reflectivity', 'indexOfRefraction', 'disableLighting', 'physicallyBased', 'getTexture'],
    'PhysicallyBasedMaterial': ['supported', 'baseColor', 'metallic', 'roughness', 'opacity', 'specular',
                                'sheen', 'subsurface', 'clearcoat', 'clearcoatRoughness', 'anisotropic',
                                'anisotropicRotation'],
    'Layer': ['name', 'visible', 'renderMaterialIndex', 'color'],
    'TextDot': ['text', 'point', 'fontHeight', 'fontFace'],
    'Light': ['lightStyle', 'location', 'direction', 'intensity', 'diffuse', 'spotAngleRadians', 'width',
              'length'],
    'InstanceReferenceGeometry': ['parentIdefId', 'xform'],
    'InstanceDefinitionGeometry': ['getObjectIds'],
    'Mesh': ['append', 'compact', 'createFromSubDControlNet'],
    'SubD': ['subdivide'],
    'Extrusion': ['getMesh'],
    'BrepFace': ['getMesh'],
}


def properties():
    for cls, keys in PROPERTIES.items():
        owner = getattr(r, cls, None)
        for key in keys:
            name = key[0].upper() + key[1:]
            print(json.dumps({'class': cls, 'js': key, 'python': name,
                              'present': owner is not None and hasattr(owner, name)}))


def main():
    if sys.argv[1] == '--properties':
        properties()
        return
    started = time.time()
    model = r.File3dm.Read(sys.argv[1])
    peak = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss
    usage = lambda: {'seconds': round(time.time() - started, 1),
                     'peakRssGiB': round(peak / (2**30 if sys.platform == 'darwin' else 2**20), 2)}
    name = os.path.basename(sys.argv[1])
    if model is None:
        print(json.dumps({'reader': READER, 'file': name, 'error': 'unreadable', **usage()}))
        return
    if len(sys.argv) > 3 and sys.argv[3] == '--count-only':
        counts = {}
        for obj in model.Objects:
            t = type_name(obj.Geometry)
            counts[t] = counts.get(t, 0) + 1
        peak = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss
        print(json.dumps({'reader': READER, 'file': name, 'objects': len(model.Objects), 'counts': counts, **usage()}))
        return
    objects = [describe(model, obj) for obj in model.Objects]
    with open(sys.argv[2], 'w') as f:
        json.dump({'reader': READER, 'objects': objects, **tables(model)}, f)
    peak = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss
    print(json.dumps({'reader': READER, 'file': name, 'objects': len(objects), **usage()}))


if __name__ == '__main__':
    main()
```

Run it with both Python versions, and print the properties table:

```bash
R=/Users/user/Desktop/stiko-large-samples/rhino-probe
V92=~/Desktop/stiko-large-samples/.venv/bin/python
for f in Rhino_Logo box-mesh sphere-no-render-mesh probe; do
  $R/py861/bin/python -I $R/probe_py.py $R/files/$f.3dm $R/out/$f.py861.json
  $V92 -I $R/probe_py.py $R/files/$f.3dm $R/out/$f.py92.json
done
$R/py861/bin/python -I $R/probe_py.py --properties > $R/out/properties.py861.jsonl
$V92 -I $R/probe_py.py --properties > $R/out/properties.py92.jsonl
grep -c '"present": false' $R/out/properties.py861.jsonl $R/out/properties.py92.jsonl
```

Expected: one JSON line per file and version, and a count of missing properties for each version.

An object whose `error` names a missing Python attribute means the probe used the wrong name, not that Python lacks the data. In that case:
1. find the right name with `dir()`;
2. fix `probe_py.py`;
3. rerun;
4. record the fix.

Only a value that Python's rhino3dm does not expose under any name counts as missing.

- [ ] **Step 5: Compare, object by object**

Create `$R/compare_probe.mjs`:

```js
// Rhino probe: probe_js.cjs's output against probe_py.py's, object by object, numbers compared as float32
// (as BufferGeometryLoader stores them). usage: node compare_probe.mjs <js.json> <py.json>
import fs from 'node:fs';

const [ja, pa] = process.argv.slice(2).map((p) => JSON.parse(fs.readFileSync(p, 'utf8')));
const f32 = (x) => (typeof x === 'number' ? Math.fround(x) : x);

function diff(a, b, where, out) {
  if (out.length >= 20) return;
  if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length !== b.length) {
      out.push(`${where}: length ${a.length} vs ${b.length}`);
      return;
    }
    let worst = 0;
    let at = -1;
    for (let i = 0; i < a.length; i++) {
      if (typeof a[i] === 'number' && typeof b[i] === 'number') {
        const d = Math.abs(f32(a[i]) - f32(b[i]));
        if (d > worst) [worst, at] = [d, i];
      } else diff(a[i], b[i], `${where}[${i}]`, out);
    }
    if (worst > 0) out.push(`${where}: largest float32 difference ${worst} at ${at}`);
    return;
  }
  if (a && b && typeof a === 'object' && typeof b === 'object') {
    for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) diff(a[k], b[k], `${where}.${k}`, out);
    return;
  }
  const same = typeof a === 'number' && typeof b === 'number' ? f32(a) === f32(b) : a === b;
  if (!same) out.push(`${where}: ${JSON.stringify(a)} vs ${JSON.stringify(b)}`);
}

const byType = {};
for (let i = 0; i < Math.max(ja.objects.length, pa.objects.length); i++) {
  const a = ja.objects[i];
  const b = pa.objects[i];
  const row = (byType[(a || b).type] ??= { objects: 0, same: 0, first: [] });
  row.objects += 1;
  const out = [];
  if (!a || !b) out.push(`objects[${i}]: only in ${a ? 'js' : 'py'}`);
  else diff(a, b, `objects[${i}]`, out);
  if (out.length === 0) row.same += 1;
  else if (row.first.length < 6) row.first.push(...out.slice(0, 3));
}
const tablesDiff = [];
diff(ja.layers, pa.layers, 'layers', tablesDiff);
diff(ja.materials, pa.materials, 'materials', tablesDiff);
console.log(JSON.stringify({ js: ja.reader, py: pa.reader, objects: [ja.objects.length, pa.objects.length], byType, tables: tablesDiff.slice(0, 10) }, null, 1));
```

Run it:

```bash
R=/Users/user/Desktop/stiko-large-samples/rhino-probe
for f in Rhino_Logo box-mesh sphere-no-render-mesh probe; do
  for v in py861 py92; do
    echo "== $f $v"; node $R/compare_probe.mjs $R/out/$f.js.json $R/out/$f.$v.json
  done
done 2>&1 | tee $R/out/compare.txt
```

How to read it: for each object type, `same` should equal `objects`.

A difference falls into one of two kinds, and you record which:
- **(a) the Python rebuild of `toThreejsJSON` or `curveToPoints` is wrong.** Fix `probe_py.py` against rhino3dm's public source for that version, then rerun. The source is `src/bindings/bnd_mesh.cpp` and `bnd_pointcloud.cpp` at the `8.4.0` tag of github.com/mcneel/rhino3dm. Record each fix.
- **(b) the two libraries really give different numbers**, such as SubD subdivision or Brep render meshes. Keep it. Record the largest difference.

- [ ] **Step 6: Many objects**

```bash
R=/Users/user/Desktop/stiko-large-samples/rhino-probe
node --max-old-space-size=8192 $R/probe_js.cjs $R/js/node_modules/rhino3dm $R/files/many.3dm /dev/null --count-only
$R/py861/bin/python -I $R/probe_py.py $R/files/many.3dm /dev/null --count-only
~/Desktop/stiko-large-samples/.venv/bin/python -I $R/probe_py.py $R/files/many.3dm /dev/null --count-only
```

Expected: three lines with `objects`, `seconds` and `peakRssGiB`. Record how many of the 140,000 objects each reader returns. If rhino3dm.js returns all of them here, that is a finding too: the browser's drop is then not in the library's file reading. Say so in the report.

- [ ] **Step 7: The report, then STOP**

Write `$R/report.md` with these sections, and fill every one from the outputs above:

```markdown
# Rhino probe (2b-B Task 11), <date>

## Versions
- three 0.169's rhino3dm.js: 8.4.0 (wasm sha256 …).
- Python: 8.6.1 (the closest with a Python 3.12 Linux wheel; the worker image is 3.12; 8.4.0 has wheels only for 3.10/3.11), and 9.2.0.

## Same objects? (from out/compare.txt)
| file | Python | objects js / py | types where every object agrees | types with differences (largest difference, kind a or b) |

## Many objects (from Step 6)
| reader | objects returned of 140,000 | seconds | peak memory |

## Properties 3DMLoader reads that Python lacks (from out/properties.*.jsonl)
| class | rhino3dm.js name | 8.6.1 | 9.2.0 |

## Fixes the probe needed (each with its reason)

## Not covered (no test file has them)
- Extrusion render meshes (need Rhino to make); material textures and embedded files; …

## What the Rhino route would take
- What must be rebuilt in Python (from the tables above), and whether 3DMLoader's main-thread code
  (_createObjects, _createMaterial, _createObject) can run unchanged in Node on that data.
- The choice of Python version: 8.6.1 on the existing 3.12 image, or 8.4.0 on a separate 3.11 image.
- Recommendation: build it / build it with the listed differences / leave Rhino out of 2b-B.
```

Then stop. Report to the controller: the report's path and a 5-line summary. **Do not start any Rhino build work.** The controller sends the user the summary and this question, in plain words:

> Rhino check done (report: …). [findings in two or three lines]. Should I build Rhino copies now as a follow-up task, or leave Rhino out of this piece, so Rhino files stay at 100 MB?

Tasks 10 and 11 can run back to back, so that the Modal question (Task 10 Step 11) and this question reach the user in one message. Task 12 needs neither answer, so the controller may run it while waiting. The release after Task 12 needs the Modal answer.

---

### Task 12: Browser checks, the spec brought up to date, and the final verification

Run on a local production build, with every `/api/*` call stubbed and the files served from a local static server, as in 2b-A's checks. Nothing here is committed except the spec update (Step 9).

**Files:**
- Modify: `docs/superpowers/specs/2026-12-15-large-mesh-copies-design.md` (Step 9)
- Scratch: `/private/tmp/claude-501/s/420706267724/scratchpad/mesh-check/`

**Interfaces:**
- Consumes:
  - `copy-worker/mesh/gen/make_big.mjs <kind> <out> <MiB>` and `copy-worker/mesh/build_mesh.mjs <format> <in> <out.glb>` (Tasks 6 and 10);
  - `copy-worker/mesh/three_env.mjs` (Task 5);
  - the 2b-A stubs `$S/large-check/stub.js` and `$S/large-check/static.mjs`, and `$S/copy-check/instr-pre.js`.
- Produces: screenshots and numbers in `$M/results.md`, and the updated spec.

- [ ] **Step 1: Build and start**

```bash
cd /Users/user/Desktop/STIKO-large-mesh-copies
mkdir -p public/rhino3dm && cp node_modules/occt-import-js/dist/occt-import-js.wasm public/ && cp node_modules/three/examples/jsm/libs/rhino3dm/rhino3dm.{js,wasm} public/rhino3dm/
AUTH_SECRET=dev-only-local-harness DATABASE_URL='postgresql://u:p@127.0.0.1:5432/db' R2_ACCESS_KEY_ID=dev R2_SECRET_ACCESS_KEY=dev R2_ENDPOINT_URL='https://example.invalid' R2_BUCKET_NAME=dev npm run build 2>&1 | tail -5
```

Expected: the build finishes. Then start it in the background, and note its task id so you can stop it later:

```bash
cd /Users/user/Desktop/STIKO-large-mesh-copies && AUTH_SECRET=dev-only-local-harness DATABASE_URL='postgresql://u:p@127.0.0.1:5432/db' R2_ACCESS_KEY_ID=dev R2_SECRET_ACCESS_KEY=dev R2_ENDPOINT_URL='https://example.invalid' R2_BUCKET_NAME=dev npx next start -p 3300
```

- [ ] **Step 2: Test files and their copies**

```bash
S=/private/tmp/claude-501/s/420706267724/scratchpad
M=$S/mesh-check
cd /Users/user/Desktop/STIKO-large-mesh-copies
mkdir -p $M
cp $S/large-check/stub.js $S/large-check/static.mjs $S/copy-check/bracket.stp $M/
cp $S/copy-check/instr-pre.js $M/instr.js
for k in obj stl ply dae 3mf 3ds; do node copy-worker/mesh/gen/make_big.mjs $k $M/small.$k 2; done
cp scripts/tests/fixtures/models/phong_cube.fbx $M/small.fbx
cp scripts/tests/fixtures/models/production_components.3mf $M/pins.3mf
node copy-worker/mesh/gen/make_big.mjs obj $M/merged.obj 130
for f in small.obj small.fbx small.3mf small.stl small.ply small.dae small.3ds pins.3mf merged.obj; do
  node --max-old-space-size=12288 copy-worker/mesh/build_mesh.mjs ${f##*.} $M/$f $M/$f.glb || echo "FAILED $f"
done
```

Expected:
- one JSON line per file and no `FAILED`;
- every line says `"mode":"exact"` except `merged.obj`, which says `"mode":"merged"`. If `merged.obj` says exact, make it again 30 MiB larger and build again.

The viewer decides by the stub's `fileSize`, not the real size. So a small file can play a big one, and `merged.obj` (130 MiB) can still be opened in the browser by giving it a small `fileSize`.

- [ ] **Step 3: The stub, the static server and the helpers**

In `$M/instr.js`, in the line that starts `const M = {`, add this entry after the `{`, so the timeline also records the failure view:

```js
failed: "Stiko couldn't prepare a viewing copy.", 
```

In `$M/stub.js`, inside the `if (p === '/api/files/f-step/server-copy' && method === 'POST') {` block, add this as its first line:

```js
      if (s.start === 'error') return json({ error: 'stub: start failed' }, 500);
```

Create `$M/init.sh`. It prints one case's init script:

```bash
#!/bin/sh
# usage: init.sh '<scenario object literal>'  → the init script for one case, on stdout
M=$(dirname "$0")
printf 'window.__scenario = %s;\n' "$1"
cat "$M/instr.js" "$M/stub.js"
```

Create `$M/diff_png.py`:

```python
"""Pixel difference of two screenshots, inside the viewer's canvas.
usage: diff_png.py <a.png> <b.png> <x,y,w,h in CSS px> <devicePixelRatio> <diff out.png>
Prints one JSON line: the share of canvas pixels whose largest channel difference is over 16."""
import json
import sys

from PIL import Image, ImageChops

a_path, b_path, rect, ratio, out = sys.argv[1:6]
x, y, w, h = (round(float(v) * float(ratio)) for v in rect.split(','))
a = Image.open(a_path).convert('RGB').crop((x, y, x + w, y + h))
b = Image.open(b_path).convert('RGB').crop((x, y, x + w, y + h))
d = ImageChops.difference(a, b)
px = d.load()
changed = sum(1 for j in range(h) for i in range(w) if max(px[i, j]) > 16)
d.point(lambda v: 255 if v > 16 else 0).save(out)
print(json.dumps({'changedPercent': round(100 * changed / (w * h), 3), 'pixels': w * h}))
```

Create `$M/pin_point.mjs`. It gives a pin position on `pins.3mf`: the centre of the top of its bounding box, after the viewer's upright turn.

```js
import { readFileSync } from 'node:fs';
import { THREE } from '/Users/user/Desktop/STIKO-large-mesh-copies/copy-worker/mesh/three_env.mjs';
import { ThreeMFLoader } from '/Users/user/Desktop/STIKO-large-mesh-copies/node_modules/three/examples/jsm/loaders/3MFLoader.js';

const bytes = readFileSync(process.argv[2]);
const root = new ThreeMFLoader().parse(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
root.rotation.x = -Math.PI / 2; // Z_UP_TO_Y_UP_X_ROTATION, as ModelViewerInner turns a 3MF
root.updateMatrixWorld(true);
const box = new THREE.Box3().setFromObject(root);
const c = box.getCenter(new THREE.Vector3());
console.log(JSON.stringify({ worldX: c.x, worldY: box.max.y, worldZ: c.z }));
```

Run `node $M/pin_point.mjs $M/pins.3mf` and keep its line for V4.

Start the static server in the background, and note its task id: `node /private/tmp/claude-501/s/420706267724/scratchpad/mesh-check/static.mjs` (port 3400; it serves `$M`).

**How to run a case:**
1. Open `http://127.0.0.1:3300/portal/p1` in the chrome-devtools MCP browser, with `initScript` set to the output of `sh $M/init.sh '<scenario>'` (`new_page`, or `navigate_page` on the same page).
2. Wait until `window.__seen` lists `canvas=N` with N above 0 (the page may hold more than one canvas), then wait 5 s more, so that the camera's fit animation has settled. Below, "`canvas`" means that entry.
3. Read `window.__seen` and `window.__stubLog` with `evaluate_script`.
4. Take a full-page screenshot.
5. Read the canvas rectangle with `evaluate_script`:

   ```js
   () => { const r = document.querySelector('canvas[data-engine]').getBoundingClientRect(); return [r.x, r.y, r.width, r.height, devicePixelRatio]; }
   ```
6. Read `list_console_messages`. The only errors allowed are the stub's own `stub: not found` 404s.

If the MCP browser fails with "browser is already running", stop and report it. Do not work around it.

- [ ] **Step 4: Small files unchanged, big files wait and open (V1, V2)**

For each format, `small.obj small.fbx small.3mf small.stl small.ply small.dae small.3ds`, run the two cases below, then the diff:

| Case | Scenario | Expected |
|---|---|---|
| V1 original | `{ file: 'small.obj', fileSize: 2 * 1048576 }` | `canvas`; `__stubLog` has `GET /api/files/url?key=bench%2Fsmall.obj` and no `POST /api/files/f-step/server-copy`. Screenshot `$M/V1-obj.png` |
| V2 copy | `{ file: 'small.obj', fileSize: 300 * 1048576, start: 'processing', copyAfter: 1, final: 'completed' }` | `waiting=true` before `canvas`; `__stubLog` has `…key=bench%2Fsmall.obj.glb` and no request for the original's URL. Screenshot `$M/V2-obj.png` |

Then run `/private/tmp/claude-501/s/420706267724/scratchpad/copyw-venv/bin/python $M/diff_png.py $M/V1-obj.png $M/V2-obj.png <x,y,w,h> <ratio> $M/D-obj.png`.

Expected `changedPercent`:
- 0.2 or less for every exact copy;
- 0.5 or less for STL, whose copy shades from its triangles rather than the file's stored normals (spec, Known differences).

A larger number is a finding. Look at `D-<format>.png`, report the number with the picture, and do not change the threshold.

- [ ] **Step 5: A merged copy, pins, and the fallback (V3–V8)**

| Case | Scenario | Expected |
|---|---|---|
| V3 merged | original `{ file: 'merged.obj', fileSize: 50 * 1048576 }`, then copy `{ file: 'merged.obj', fileSize: 300 * 1048576, hasCopy: true }` | both `canvas`; the diff is 1.0% or less (spec: joined pieces can change drawing order where surfaces overlap) |
| V4 pins on 3MF | original `{ file: 'pins.3mf', fileSize: 2 * 1048576, comments: [PIN] }`, then copy `{ file: 'pins.3mf', fileSize: 300 * 1048576, hasCopy: true, comments: [PIN] }` | the pin shows in both screenshots at the same place on the model; the diff is 0.2% or less |
| V5 switched off | `{ file: 'small.obj', fileSize: 300 * 1048576, start: 'disabled' }` | `__stubLog` has the `POST …/server-copy` and then `GET /api/files/url?key=bench%2Fsmall.obj` (the original); `canvas`; `__seen` never has `failed=true` |
| V6 start fails | `{ file: 'small.obj', fileSize: 300 * 1048576, start: 'error' }` | as V5 |
| V7 copy fails | `{ file: 'small.obj', fileSize: 300 * 1048576, start: 'processing', copyAfter: 1, final: 'failed' }` | `failed=true`, and the page reads "Try opening it again later, or download it."; no request for the original's URL |
| V8 STEP as before | `{ file: 'bracket.stp', fileSize: 300 * 1048576, start: 'disabled' }` | `failed=true` at once; no `/api/files/url` request at all (2b-A's behaviour) |

`PIN` is this, with Step 3's `pin_point.mjs` numbers:

```js
{ id: 'c1', fileId: 'f-step', userId: 'u1', parentCommentId: null, content: 'Pin check', xPosition: null, yPosition: null, worldX: 0, worldY: 0, worldZ: 0, pageNumber: null, timestamp: null, author: 'Bench', createdAt: '2026-12-15T00:00:00.000Z', snapshotUrl: null, attachments: [], mentions: [] }
```

Measurements use the same surface hits as clicks. The gate's ray check (Task 10) compares those hits on every copy, so this pass checks pins only.

- [ ] **Step 6: Click times and memory on a 500 MB-class STL copy (V9)**

```bash
M=/private/tmp/claude-501/s/420706267724/scratchpad/mesh-check
cd /Users/user/Desktop/STIKO-large-mesh-copies
node copy-worker/mesh/gen/make_big.mjs stl $M/big.stl 500
/usr/bin/time -l node --max-old-space-size=12288 copy-worker/mesh/build_mesh.mjs stl $M/big.stl $M/big.stl.glb 2>&1 | tail -20
```

Expected: a JSON line with `"mode":"merged"` and about 10 million triangles. If this 16 GiB Mac kills the build for memory, use 300 instead of 500 and say so in the results.

Open the case `{ file: 'big.stl', fileSize: 500 * 1048576, hasCopy: true }`. When `canvas` appears, note the time. Then run this `evaluate_script` every 5 s until two runs in a row have every click under 150 ms, for at most 3 minutes:

```js
async () => {
  const canvas = document.querySelector('canvas[data-engine]');
  const r = canvas.getBoundingClientRect();
  const fire = (type, x, y) => {
    const Make = type === 'click' ? MouseEvent : PointerEvent;
    const e = new Make(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0, pointerId: 1, isPrimary: true });
    Object.defineProperty(e, 'offsetX', { value: x - r.left }); // R3F picks with offsetX/Y, which the constructor cannot set
    Object.defineProperty(e, 'offsetY', { value: y - r.top });
    canvas.dispatchEvent(e);
  };
  const times = [];
  for (const [fx, fy] of [[0.5, 0.5], [0.42, 0.46], [0.58, 0.54], [0.46, 0.6], [0.55, 0.42]]) {
    const x = r.left + r.width * fx;
    const y = r.top + r.height * fy;
    fire('pointerdown', x, y);
    fire('pointerup', x, y);
    const t = performance.now();
    fire('click', x, y);
    times.push(Math.round(performance.now() - t));
    await new Promise((done) => setTimeout(done, 300));
  }
  return { times, heapMiB: Math.round(performance.memory.usedJSHeapSize / 1048576), at: Math.round(performance.now()) };
}
```

Record:
- the seconds from `canvas` to the first fast run (the click index build);
- the last run's five click times;
- `heapMiB` at the first run and at the last.

Expected: fast clicks within 60 s, and every click under 150 ms after that. Piece 1 measured 137 ms or less on its copies. The bytes each chunk sends to the click-index worker are measured in Node in Task 3, Step 5, before and after the change, so they are not measured again here.

- [ ] **Step 7: Write the results**

Write `$M/results.md`:
- for each case V1–V9: the expected result, what happened, and the numbers (diff percentages, click times, heap);
- every console error that was not a stub 404.

Take the merged copy's pair (V3) and the pin pair (V4) as the screenshots to show the user.

- [ ] **Step 8: Clean up**

Stop the two servers you started, by their task ids. Then:

```bash
cd /Users/user/Desktop/STIKO-large-mesh-copies && git status --short
```

Expected: nothing listed. The copied `public/` wasm files are gitignored.

- [ ] **Step 9: Bring the spec up to date**

The plan refined the spec in three places: the copy layout, the merge steps, and the gate's comparison. It also added one rule: the exact/merged choice counts visible triangles. Apply the four replacements with this script. It fails if any old text is not found exactly once.

```bash
cd /Users/user/Desktop/STIKO-large-mesh-copies
python3 - <<'EOF'
path = 'docs/superpowers/specs/2026-12-15-large-mesh-copies-design.md'
s = open(path).read()
def rep(old, new):
    global s
    assert s.count(old) == 1, old[:60]
    s = s.replace(old, new)

rep("""  decoder. The copy describes itself in glTF extras:
  - `stikoCopyOf` (the source format) on the scene;
  - `stikoMaterial` (`{type, params}`, the material the original loader built) on each material;
  - `stikoHidden` on nodes the original showed hidden.
""", """  decoder. The copy describes itself in glTF extras, layout v1, read and written only through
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
""")

rep("""  - Up to 1.5M triangles, the loader's structure is kept as built. Stiko's crease edges are read from it,
    and are only drawn up to `EDGE_MAX_TRIANGLES`.
  - Above that, pieces are deduplicated, flattened, welded and joined: the same steps as `optimizeGlb`'s
    unsegmented mode, with the linear `fastDedup` and `unshareAccessors` from the spike in place of the
    quadratic steps.
""", """  - Up to 1.5M visible triangles (counted as the edge budget counts them), the loader's structure is kept
    as built. Stiko's crease edges are read from it, and are only drawn up to `EDGE_MAX_TRIANGLES`.
  - Above that, pieces are deduplicated, flattened, welded and joined: the same steps as `optimizeGlb`'s
    unsegmented mode, with the linear `fastDedup` and `unshareAccessors` from the spike in place of the
    quadratic steps. In order: `fastDedup`, `flatten({cleanup: false})`, `fastDedup`, `unshareAccessors`,
    `weld`, `join({keepNamed: false, cleanup: false})`, `prune` (nodes, meshes, primitives and accessors,
    keeping attributes, indices and extras), `reorder`. `cleanup: false` keeps lights and light targets,
    which are empty nodes with extras. Line strips and loops are written as segments, because joined strips
    need `KHR_mesh_primitive_restart`, which GLTFLoader refuses.
""")

rep("""    - world positions exact (hashed on a grid of 1e-7 of the model's size);
""", """    - world positions: an exact copy within 1e-7 of the model's size, item by item in order; a merged copy
      matched one to one within 1e-6 of the model's size on each axis, with nothing left over on either
      side (a hash grid gave false mismatches where `join` rounds a part into another node's frame);
""")

rep("""    - normals within 32-bit rounding;
""", """    - normals within 32-bit rounding (1e-6 on each axis of the unit normal; not for STL, whose copies
      drop their normals on purpose);
""")
open(path, 'w').write(s)
print('spec updated')
EOF
git diff --stat
```

Expected: `spec updated`, and one file changed.

- [ ] **Step 10: Final verification**

```bash
cd /Users/user/Desktop/STIKO-large-mesh-copies
npm test 2>&1 | tail -5
npx tsc --noEmit -p . && echo TSC-CLEAN
npx next lint --file lib/serverCopy.ts --file lib/modelLimits.ts --file 'app/api/files/[id]/server-copy/route.ts' --file lib/uploadEngine.ts --file lib/useUpload.ts --file lib/model/clickIndex.ts --file lib/model/meshCopy.ts --file lib/model/meshCopyTextures.ts --file lib/model/meshCopyLoader.ts --file components/viewers/ModelViewerInner.tsx --file components/viewers/useServerCopy.ts --file components/viewers/ViewerContainer.tsx --file 'app/portal/[id]/page.tsx'
node --test copy-worker/mesh/tests/ 2>&1 | grep -E '^ℹ (pass|fail)'
(cd copy-worker && /private/tmp/claude-501/s/420706267724/scratchpad/copyw-venv/bin/python -m pytest tests -q 2>&1 | tail -2)
(cd /Users/user/Desktop/stiko-large-samples/mesh-copy-harness && node --import ./register.mjs --test start.test.mjs callback.test.mjs mesh.test.mjs 2>&1 | grep -E '^ℹ (pass|fail)')
(cd /Users/user/Desktop/stiko-large-samples/mesh-limits-harness && node --import ./register.mjs --test limits.test.mjs 2>&1 | grep -E '^ℹ (pass|fail)')
AUTH_SECRET=dev-only-local-harness DATABASE_URL='postgresql://u:p@127.0.0.1:5432/db' R2_ACCESS_KEY_ID=dev R2_SECRET_ACCESS_KEY=dev R2_ENDPOINT_URL='https://example.invalid' R2_BUCKET_NAME=dev npm run build 2>&1 | tail -3
git log --oneline origin/main..HEAD
```

Expected:
- `ℹ fail 0` from every Node run;
- `TSC-CLEAN`;
- `✔ No ESLint warnings or errors`;
- pytest with `0 failed` (more than 2b-A's 65 passed);
- the build succeeds;
- the branch's commits: the spec, the plan, and Tasks 1–10.

Any failure stops the task, and you report it.

- [ ] **Step 11: Commit the spec update**

```bash
cd /Users/user/Desktop/STIKO-large-mesh-copies
git add docs/superpowers/specs/2026-12-15-large-mesh-copies-design.md
git commit -m "docs(spec): copy layout v1, the merge steps and the gate's one-to-one matching, as built

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

## After the plan (each step needs the user's go)

1. **Merge** `feature/large-mesh-copies` into main and push (fetch first; main auto-deploys).
   - Until a format is in `SERVER_COPY_FORMATS`, its files open as today.
   - One visible difference: a file of that format over 100 MiB (only old uploads exist) first shows "Preparing model…" while the start route answers `disabled`, then opens in the browser.
2. **Redeploy the worker** from main: `~/Desktop/stiko-large-samples/.venv-modal/bin/modal deploy copy-worker/app.py`. Then check that the start URL still answers 401 with no secret.
   - The deploy rebuilds the image (its `npm install` has no lockfile) and STEP copies are live, so rerun the STEP, IGES and BREP gate (`copy-worker/README.md`, "Fidelity gate", both routes) and read its results as that section says. If it fails, stop and tell the user before going on.
3. **Switch the seven formats on.** Set `SERVER_COPY_FORMATS` on Vercel (Production) to `step,iges,brep,obj,fbx,3mf,stl,ply,dae,3ds`, then redeploy production. Check the current value in the Vercel dashboard first: it was set to the STEP formats on 2026-12-15, and the new value must keep them.
   - Leave `3dm` out: the worker does not accept it in this plan, and the switch ignores it (`parseServerCopyFormats`).
   - A format whose Modal gate line failed stays off.
4. **Production check:**
   - an admin uploads a generated ~300 MB STL or OBJ (`make_big.mjs`; synthetic, never a customer file);
   - waits for the copy;
   - places a pin;
   - checks that a generated 600 MB file is refused with the admin message.

**Rollback:**
- **One format:** remove it from `SERVER_COPY_FORMATS` and redeploy. Its big files then open in the browser as today, and the admins' limit for it returns to 100 MB.
- **Full:** first detach the mesh copies with the SQL in `copy-worker/README.md` ("Rollback"). Never revert the viewer while mesh copies are still attached. Then `git revert -m 1 <merge>`, push, and redeploy the worker from main.
