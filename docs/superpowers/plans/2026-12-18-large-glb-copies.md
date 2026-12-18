# Server Copies of Big GLB and glTF Files (2b-C): Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A GLB or glTF file over 100 MiB is never opened in the browser: the copy worker runs on it the browser's own tidy-up (`optimizeGlb`), compresses the result losslessly, and the viewer opens that copy, Parts panel included, except for a file with more than `PARTS_LINE` parts, whose copy is joined across parts and whose Parts panel says so.

**Architecture:** `optimizeGlb`'s two quadratic steps get linear stand-ins (`lib/model/fastDedup.ts`, byte-identical output), and a `partsLine` option that tidies a file with too many parts as one without parts. A new worker route, `copy-worker/gltf/build_gltf.mjs`, reads a `.glb` or self-contained `.gltf`, runs `optimizeGlb`, records `stikoParts` in the scene's extras when parts were dropped, and writes the copy with `EXT_meshopt_compression` (lossless). The app gets a third copy family, `gltf`, behind the same `SERVER_COPY_FORMATS` switch; the viewer's Parts panel shows one line for a copy that dropped its parts, and the model cache counts the bytes a copy really downloaded. The mesh gate's `compare_copy.mjs` learns to compare GLB and glTF copies, with four new synthetic gate files.

**Tech Stack:** TypeScript (Next.js 14 app, `lib/` modules run by `node --test` through Node's type stripping), glTF Transform 4.4.2 (`@gltf-transform/core`, `extensions`, `functions`), meshoptimizer 1.0.1, three.js 0.169 (`GLTFLoader` with `MeshoptDecoder`, the gate's judge), Python 3 (`copy-worker/copy_core.py`, pytest), Modal (image definition only; nothing is deployed by this plan).

**Spec:** `docs/superpowers/specs/2026-12-18-large-glb-copies-design.md`. Read it before Task 1. Its "Decisions" 3 to 7 explain why the family is new, why the variant route changes, why dedup is replaced, why the output cap is the original's size, and why part colours need no migration.

## Global Constraints

- Only synthetic or public sample files, in the tests and in the gate. Never use anything under `~/Desktop/stiko-large-samples/gen/`, never files made by the spike's `gen_mesh.mjs` (it tiles real exports), never customer files.
- Worker script output never holds names, paths or file content: counts and error classes (or fixed words) only.
- This is a 16 GB RAM Mac whose swap is nearly full. Tests and checks run at small sizes. Nothing over about 150 MiB of XML or JSON, or about 300 MiB of file, is processed locally, except in Task 8, which has its own memory rule.
- JS tests run with `node --test <explicit file list>`: the folder form (`node --test dir/`) fails on Node 25.9.
- App tests: `npm test` (1700 pass today). Type check: `npx tsc --noEmit -p .` (no output).
- Python tests: `/private/tmp/claude-501/s/420706267724/scratchpad/copyw-venv/bin/python -m pytest -q -p no:cacheprovider cad-worker/tests/test_worker_core.py copy-worker/tests` (200 pass today). See "Commands" if that venv is broken.
- Builds only with `AUTH_SECRET=dev-only-local-harness DATABASE_URL='postgresql://u:p@127.0.0.1:5432/db' R2_ACCESS_KEY_ID=dev R2_SECRET_ACCESS_KEY=dev R2_ENDPOINT_URL='https://example.invalid' R2_BUCKET_NAME=dev`. Never read, copy or source `.env.local`.
- Commits add files by name. Never `git add -A` or `git add .`. The untracked `design_handoff_*`, `logo/` and `stiko_handoff/` folders are never added. Every commit message ends with the line `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.
- `lib/` modules that `node --test` runs use relative imports with the `.ts` suffix, never the `@/` alias, and their imports from `lib/queries` are `import type`.
- No `modal deploy`, no `modal run`, no Vercel change and no push inside this plan. Rollout follows the spec, each step with the user's go ("After the plan").
- Exact strings: the Parts panel note is **`This model has too many parts to list them here.`**; the scene extras key is **`stikoParts`**, holding **`{ dropped: true, count }`**; **`PARTS_LINE`** is **10,000** to start (Task 8 may change it by measuring).
- three stays at 0.169 and glTF Transform at 4.4.2; no package is added to `package.json` or to the Modal image.

## Commands

Run everything from the worktree root, `/Users/user/Desktop/STIKO-large-mesh-copies`, on branch `feature/large-glb-copies`. Never switch branches.

- One app test file: `node --test scripts/tests/glbCopy.test.mjs`
- Every app test: `npm test`. 1700 pass at a85665a; 1746 after Task 1, 1753 after Task 2, 1755 after Task 3, 1758 after Task 6.
- Type check: `npx tsc --noEmit -p .`. No output, exit 0.
- Every mesh test: `node --test copy-worker/mesh/tests/*.test.mjs`. 109 pass at a85665a and after every task.
- Every GLB and glTF worker test: `node --test copy-worker/gltf/tests/*.test.mjs`. 8 after Task 4, 17 after Task 7.
- Python worker tests: `/private/tmp/claude-501/s/420706267724/scratchpad/copyw-venv/bin/python -m pytest -q -p no:cacheprovider cad-worker/tests/test_worker_core.py copy-worker/tests`. 200 pass at a85665a; 221 after Task 5. First check the venv works: `/private/tmp/claude-501/s/420706267724/scratchpad/copyw-venv/bin/python -m pytest --version`. On 2026-12-18 it did not (its pytest files had been cleaned away). If it prints an error, remake it, then use it as above:

  ```bash
  V=/private/tmp/claude-501/s/420706267724/scratchpad/copyw-venv
  rm -rf $V && /opt/homebrew/opt/python@3.14/bin/python3.14 -m venv $V && $V/bin/pip install -q -r copy-worker/requirements-dev.txt
  ```

The mesh and gate tests print glTF Transform's log lines (`prune: Removed types...`) and Node's `MODULE_TYPELESS_PACKAGE_JSON` warnings between results. Both are expected; only the `ℹ` summary lines matter.

## How the edit steps are written

- **Create** gives a whole file.
- **Replace** gives the exact text to find, which occurs exactly once in the file at that point, and the text that takes its place. Use an exact string replacement (the Edit tool), never a regular expression. An insertion is written as a Replace whose new text repeats the text found and adds to it.
- **Move** is a `git mv` command.
- Edits are in order: a later step's text to find already includes the earlier steps' edits.

## Files

| File | Change | Responsibility |
|---|---|---|
| `lib/model/fastDedup.ts` | Move from `copy-worker/mesh/fastDedup.ts` and rewrite (Task 1) | `fastDedup`, `unshareAccessors`, `unshareMeshes`: linear stand-ins for glTF Transform steps, browser-safe |
| `lib/model/optimizeGlb.ts` | Modify (Tasks 1, 2) | Uses `fastDedup` and `unshareAccessors`; new `partsLine` option |
| `copy-worker/mesh/scene_to_glb.mjs` | Modify (Task 1) | Imports the moved `fastDedup`; still merges meshes and skins only |
| `copy-worker/mesh/tests/fast_dedup.test.mjs` | Modify (Task 1) | Import path |
| `scripts/tests/helpers/optimizeGlbFixtures.mjs` | Create (Task 1) | 11 synthetic GLBs covering every `optimizeGlb` path |
| `scripts/tests/optimizeGlbBytes.test.mjs` | Create (Task 1) | `optimizeGlb`'s output on each fixture, hashed on main 48cb44d: must never change |
| `scripts/tests/fastDedup.test.mjs` | Create (Task 1) | `fastDedup` writes exactly what `dedup` writes |
| `copy-worker/app.py` | Modify (Tasks 1, 5) | The image gains the three `lib/model` files and `gltf/`; the gate takes `.glb` and `.gltf` |
| `lib/model/glbCopy.ts` | Create (Task 2; Task 8 may change `PARTS_LINE`) | `PARTS_LINE`, the `stikoParts` record, the Parts panel note |
| `scripts/tests/glbCopy.test.mjs` | Create (Task 2) | The record, the note, and `optimizeGlb`'s part line |
| `lib/serverCopy.ts` | Modify (Task 3) | `GLTF_COPY_FORMATS`, family `gltf`, `serverMakesCopy` |
| `lib/modelLimits.ts` | Modify (Task 3) | Display names `GLB`, `glTF` |
| `app/api/files/[id]/variant/route.ts` | Modify (Task 3) | Refuses the browser's copy only when the server makes this file's copy |
| `lib/useUpload.ts` | Modify (Task 3, a comment) | Names GLB and glTF among the copied formats |
| `scripts/tests/serverCopy.test.mjs`, `scripts/tests/modelLimits.test.mjs` | Modify (Task 3) | The new formats |
| `copy-worker/gltf/gltf_copy.mjs` | Create (Task 4) | Read and refuse, then `optimizeGlb`, `stikoParts`, meshopt |
| `copy-worker/gltf/build_gltf.mjs` | Create (Task 4) | The command `copy_core.py` runs: exit codes, counts line |
| `copy-worker/gltf/tests/build_gltf.test.mjs` | Create (Task 4) | The command on small hand-made files |
| `copy-worker/copy_core.py` | Modify (Task 5) | `.glb` and `.gltf` go to `build_gltf.mjs`; output cap = the original's size |
| `copy-worker/tests/test_copy_core.py` | Modify (Task 5) | The route, its verdicts and its gate line |
| `lib/model/modelCache.ts`, `scripts/tests/modelCache.test.mjs` | Modify (Task 6) | Counts the bytes a url's loader downloaded |
| `components/viewers/ModelViewerInner.tsx`, `components/viewers/ViewerContainer.tsx`, `app/portal/[id]/page.tsx`, `components/viewers/PartsPanel.tsx` | Modify (Task 6) | `partsDropped` from the scene to the Parts panel; downloaded bytes to the cache |
| `copy-worker/mesh/describe.mjs` | Modify (Task 7) | `drawnItems` options for comparing a GLB copy |
| `copy-worker/mesh/compare_copy.mjs` | Modify (Task 7) | `glb` and `gltf`: `referenceGltf`, `expectedParts`, `compareGltfCopy` |
| `copy-worker/mesh/gen/make_big.mjs` | Modify (Task 7) | Kinds `glb-parts`, `glb-many`, `glb-textured`, `gltf-big` |
| `copy-worker/gltf/tests/gate.test.mjs` | Create (Task 7) | The gate's pieces on small generated files |
| `copy-worker/README.md` | Modify (Tasks 8, 9) | The route, the image, the gate's 17 files, the part line's numbers |

Outside the repo (never committed): Task 3 adds two test files to the PGlite route harness at `~/Desktop/stiko-large-samples/mesh-copy-harness/` and changes one test there; Task 8 makes a temporary bench page and deletes it.

## Spec coverage

| Spec rule | Task | Test |
|---|---|---|
| Decision 5: linear `fastDedup` and `unshareAccessors` in `lib/model/`, used by `optimizeGlb` in the browser and on the worker, byte-identical output on every fixture | 1 | `optimizeGlbBytes.test.mjs` (hashes recorded on main 48cb44d), `fastDedup.test.mjs` |
| The part line: over `PARTS_LINE` parts, `optimizeGlb`'s unsegmented steps, no markers, `stikoParts: { dropped: true, count }` in the scene's extras | 2, 4 | `glbCopy.test.mjs` "optimizeGlb over the part line ..."; `build_gltf.test.mjs` "over the part line ..." |
| `stikoParts` read and written only through `lib/model/glbCopy.ts` | 2, 4, 6, 7 | `glbCopy.test.mjs` "stikoParts: ..." (2 tests); every reader and writer imports it |
| `GLTF_COPY_FORMATS`, family `gltf`, order after the mesh formats, `wantsServerCopy` over 100 MiB, `noCopyOutcome` as mesh, switchable | 3 | `serverCopy.test.mjs` (6 tests changed) |
| Admins' 520 MiB for `.glb` and `.gltf` when switched on; display names | 3 | `modelLimits.test.mjs` "GLB and glTF get the large limit only when switched on ..." |
| Decision 4: the variant route refuses only a file the server copies | 3 | `serverCopy.test.mjs` "the server makes the copy only of a file that wants one ..."; harness `variant.test.mjs` (4 tests) |
| Files of 100 MiB or less: no change | 3 | the same two tests; the uploader already tidies only GLBs up to 100 MiB (`MAX_OPTIMIZE_BYTES`) |
| Worker read: `.glb` bytes; `.gltf` through `NodeIO` with `data:` URIs; refused with exit 2: external buffer or image, Draco (and every other required extension but meshopt); meshopt input decoded | 4 | `build_gltf.test.mjs` (refusals, `.gltf`, meshopt input) |
| Tidy up = `optimizeGlb` with part markers; compress with lossless meshopt; no `stikoCopy` | 4 | `build_gltf.test.mjs` "under the part line ..." |
| Exit codes 0 / 2 / 3, anything else transient; 24 GiB heap, 720 s | 4, 5 | `build_gltf.test.mjs` "nothing to draw", "usage"; `test_copy_core.py` gltf section |
| Decision 6: output cap = the original's size; `bad_glb` | 5 | `test_copy_core.py` "a GLB copy may be as big as its original ...", "... bigger than its original is a verdict", "... not a GLB is a verdict" |
| `copy_core.py` accepts `.glb` and `.gltf`; the gate's filter takes them | 5 | `test_copy_core.py` `test_input_suffix`, gate tests |
| The image gains `optimizeGlb.ts`, `fastDedup.ts`, `glbCopy.ts` and `gltf/` | 1, 5 | `app.py` parses (Step in Task 5); the deploy is rollout |
| The viewer: a copy opens through the existing path | none | unchanged code (`convertedStorageKey`, `GLTFLoader` with meshopt) |
| The Parts panel shows the note for a copy that dropped its parts | 2, 6 | `glbCopy.test.mjs` "the Parts panel: ..."; type check |
| Decision 2 (user): the model cache counts the copy's size | 6 | `modelCache.test.mjs` (3 new tests) |
| Measuring the part line, the README records the numbers; swap under 1 GB keeps 10,000 | 8 | the bench's numbers |
| Gate: `compare_copy.mjs` for `glb` and `gltf` (three's `GLTFLoader` with meshopt as reference; items one to one within 1e-6 of the size; materials; box; 64 rays; markers or `stikoParts`) | 7 | `gate.test.mjs` (9 tests) |
| New gate files `parts.glb`, `many.glb`, `textured.glb`, `big.gltf`; 13 → 17 files | 7, 9 | `gate.test.mjs` (small sizes); README commands |
| Rollout and rollback | none | "After the plan" |

---
### Task 1: Linear dedup in `lib/model`, byte for byte what `dedup` writes

`optimizeGlb` (the browser's tidy-up of every GLB up to 100 MiB) calls glTF Transform's `dedup()`, whose accessor step compares every pair of same-shaped accessors: 48 s on 12,000 primitives in the 2026-12-13 tests. After it, `weld()` is quadratic too when one index accessor is shared by every primitive. The mesh route (2b-B) already has linear stand-ins in `copy-worker/mesh/fastDedup.ts`, but that file is Node-only (`node:crypto`), never merges materials or textures, and skips nothing a browser needs. This task moves it to `lib/model/fastDedup.ts`, makes it browser-safe and faithful to `dedup()` in every case (sparse accessors included), and makes `optimizeGlb` use it. The proof is byte-for-byte: `optimizeGlb`'s output on 11 fixtures, hashed on main before this change, must not move.

**Files:**
- Create: `scripts/tests/helpers/optimizeGlbFixtures.mjs`, `scripts/tests/optimizeGlbBytes.test.mjs`, `scripts/tests/fastDedup.test.mjs`
- Move and rewrite: `copy-worker/mesh/fastDedup.ts` → `lib/model/fastDedup.ts`
- Modify: `lib/model/optimizeGlb.ts`, `copy-worker/mesh/scene_to_glb.mjs`, `copy-worker/mesh/tests/fast_dedup.test.mjs`, `copy-worker/app.py`

**Interfaces:**
- Consumes: nothing from other tasks.
- Produces:
  - `scripts/tests/helpers/optimizeGlbFixtures.mjs`: `OPTIMIZE_FIXTURES: Array<[name: string, build: () => Document]>`, 11 entries (glTF Transform `Document`s, fresh on each call).
  - `lib/model/fastDedup.ts`: `fastDedup(propertyTypes?: readonly string[]): Transform` (default: `[MESH, TEXTURE, MATERIAL, SKIN]`, what `dedup()` merges after accessors; accessors are always merged), `unshareAccessors(): Transform`, `unshareMeshes(): Transform`. No Node built-ins.
  - `optimizeGlb(input: ArrayBuffer)` output unchanged byte for byte.

- [ ] **Step 1: Write the fixtures and the byte test**

**Fixtures.** Create `scripts/tests/helpers/optimizeGlbFixtures.mjs` with exactly this content:

```js
// Inputs for optimizeGlb's byte-for-byte test (scripts/tests/optimizeGlbBytes.test.mjs): every shape the
// tests in optimizeGlb.test.mjs build, plus the ones the linear dedup and unshareAccessors must get right
// (accessors, images and materials to merge; one index accessor shared by many primitives; points sharing
// a position accessor with triangles; animation samplers; sparse accessors). Each is a function, so
// every call builds a fresh document.
import { Document, Primitive } from '@gltf-transform/core';
import { PART_MARKER } from '../../../lib/model/partTree.ts';

/** A 1 × 1 PNG: real image bytes for the texture fixtures. */
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');

function start() {
  const doc = new Document();
  return { doc, buffer: doc.createBuffer(), scene: doc.createScene() };
}

const vec3 = (doc, buffer, values) => doc.createAccessor().setType('VEC3').setArray(new Float32Array(values)).setBuffer(buffer);

/** fragmentedGlb in optimizeGlb.test.mjs: one unnamed node, mesh and triangle per primitive. */
function fragments(primitiveCount, materialCount) {
  const { doc, buffer, scene } = start();
  const materials = Array.from({ length: materialCount }, (_, m) => doc.createMaterial().setBaseColorFactor([m / materialCount, 0.5, 0.5, 1]));
  for (let i = 0; i < primitiveCount; i++) {
    const prim = doc.createPrimitive().setAttribute('POSITION', vec3(doc, buffer, [i, 0, 0, i + 1, 0, 0, i, 1, 0])).setMaterial(materials[i % materialCount]);
    scene.addChild(doc.createNode().setMesh(doc.createMesh().addPrimitive(prim)));
  }
  return doc;
}

/** fragmentedLineGlb: unnamed LINE_STRIP polylines. */
function lineStrips(stripCount, materialCount) {
  const { doc, buffer, scene } = start();
  const materials = Array.from({ length: materialCount }, (_, m) => doc.createMaterial().setBaseColorFactor([m / materialCount, 0.2, 0.8, 1]));
  for (let i = 0; i < stripCount; i++) {
    const x = i * 10;
    const prim = doc.createPrimitive().setMode(Primitive.Mode.LINE_STRIP)
      .setAttribute('POSITION', vec3(doc, buffer, [x, 0, 0, x + 1, 0, 0, x + 1, 1, 0, x + 2, 1, 0])).setMaterial(materials[i % materialCount]);
    scene.addChild(doc.createNode().setMesh(doc.createMesh().addPrimitive(prim)));
  }
  return doc;
}

/** fragmentedParts: named parts, already stamped, each in fragments. */
function namedParts(partCount, fragmentsPerPart, materialCount) {
  const { doc, buffer, scene } = start();
  const materials = Array.from({ length: materialCount }, (_, m) => doc.createMaterial(`mat_${m}`).setBaseColorFactor([m / materialCount, 0.5, 0.5, 1]));
  for (let p = 0; p < partCount; p++) {
    const mesh = doc.createMesh(`part_${p}`);
    for (let f = 0; f < fragmentsPerPart; f++) {
      mesh.addPrimitive(doc.createPrimitive().setAttribute('POSITION', vec3(doc, buffer, [f, p, 0, f + 1, p, 0, f, p + 1, 0])).setMaterial(materials[f % materialCount]));
    }
    scene.addChild(doc.createNode(`part_${p}`).setMesh(mesh).setExtras({ [PART_MARKER]: true }));
  }
  return doc;
}

/** Two sibling nodes both named "Rim" (one per material) and a "Tire". */
function sameNamedSiblings() {
  const { doc, buffer, scene } = start();
  const materials = [doc.createMaterial('Steel').setBaseColorFactor([0.6, 0.6, 0.62, 1]), doc.createMaterial('Chrome').setBaseColorFactor([0.9, 0.9, 0.92, 1])];
  [['Rim', 0], ['Rim', 1], ['Tire', 0]].forEach(([name, m], i) => {
    const prim = doc.createPrimitive().setAttribute('POSITION', vec3(doc, buffer, [i, 0, 0, i + 1, 0, 0, i, 1, 0])).setMaterial(materials[m]);
    scene.addChild(doc.createNode(name).setMesh(doc.createMesh(name).addPrimitive(prim)));
  });
  return doc;
}

/** One named ancestor over unnamed fragments: one part, so the unsegmented path. */
function namedAncestor() {
  const { doc, buffer, scene } = start();
  const material = doc.createMaterial('Steel').setBaseColorFactor([0.6, 0.6, 0.62, 1]);
  const root = doc.createNode('RootNode');
  for (let i = 0; i < 5; i++) {
    const prim = doc.createPrimitive().setAttribute('POSITION', vec3(doc, buffer, [i, 0, 0, i + 1, 0, 0, i, 1, 0])).setMaterial(material);
    root.addChild(doc.createNode('').setMesh(doc.createMesh('').addPrimitive(prim)));
  }
  scene.addChild(root);
  return doc;
}

/** Four named bolts with byte-identical local geometry: dedup gives them one mesh. */
function repeatedBolts() {
  const { doc, buffer, scene } = start();
  const material = doc.createMaterial('Steel').setBaseColorFactor([0.6, 0.6, 0.62, 1]);
  for (let i = 0; i < 4; i++) {
    const prim = doc.createPrimitive().setAttribute('POSITION', vec3(doc, buffer, [0, 0, 0, 1, 0, 0, 0, 1, 0])).setMaterial(material);
    scene.addChild(doc.createNode(`Bolt_${i}`).setTranslation([i * 10, 0, 0]).setMesh(doc.createMesh(`Bolt_${i}`).addPrimitive(prim)).setExtras({ [PART_MARKER]: true }));
  }
  return doc;
}

/** A named part with LINES and TRIANGLES under one material, and a decoy part. */
function linesAndTriangles() {
  const { doc, buffer, scene } = start();
  const material = doc.createMaterial('Steel').setBaseColorFactor([0.6, 0.6, 0.62, 1]);
  const mesh = doc.createMesh('Frame');
  for (let i = 0; i < 2; i++) {
    mesh.addPrimitive(doc.createPrimitive().setAttribute('POSITION', vec3(doc, buffer, [i, 0, 0, i + 1, 0, 0, i, 1, 0])).setMaterial(material));
    const x = 100 + i * 10;
    mesh.addPrimitive(doc.createPrimitive().setMode(Primitive.Mode.LINES).setAttribute('POSITION', vec3(doc, buffer, [x, 0, 0, x + 1, 0, 0])).setMaterial(material));
  }
  scene.addChild(doc.createNode('Frame').setMesh(mesh).setExtras({ [PART_MARKER]: true }));
  const decoy = doc.createPrimitive().setAttribute('POSITION', vec3(doc, buffer, [50, 0, 0, 51, 0, 0, 50, 1, 0])).setMaterial(material);
  scene.addChild(doc.createNode('Decoy').setMesh(doc.createMesh('Decoy').addPrimitive(decoy)).setExtras({ [PART_MARKER]: true }));
  return doc;
}

/**
 * `count` named quads, indexed, with normals and UVs. Every quad's index array is the same bytes, so dedup
 * leaves ONE index accessor drawn by every primitive (what unshareAccessors is for). Two textures hold the
 * same PNG and two materials are equal, so dedup merges images and materials too. Every third quad has a
 * second, unnamed fragment under the same node.
 */
function indexedNamedQuads(count) {
  const { doc, buffer, scene } = start();
  const textures = [0, 1].map((k) => doc.createTexture(`tex_${k}`).setImage(new Uint8Array(PNG)).setMimeType('image/png'));
  const materials = [0, 1].map((k) => doc.createMaterial(`paint_${k}`).setBaseColorTexture(textures[k]).setRoughnessFactor(0.5));
  for (let q = 0; q < count; q++) {
    const mesh = doc.createMesh(`quad_${q}`);
    const pieces = q % 3 === 0 ? 2 : 1;
    for (let f = 0; f < pieces; f++) {
      const x = q * 3;
      const z = f;
      const prim = doc.createPrimitive()
        .setAttribute('POSITION', vec3(doc, buffer, [x, 0, z, x + 1, 0, z, x + 1, 1, z, x, 1, z]))
        .setAttribute('NORMAL', vec3(doc, buffer, [0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1]))
        .setAttribute('TEXCOORD_0', doc.createAccessor().setType('VEC2').setArray(new Float32Array([0, 0, 1, 0, 1, 1, 0, 1])).setBuffer(buffer))
        .setIndices(doc.createAccessor().setType('SCALAR').setArray(new Uint16Array([0, 1, 2, 0, 2, 3])).setBuffer(buffer))
        .setMaterial(materials[q % 2]);
      mesh.addPrimitive(prim);
    }
    scene.addChild(doc.createNode(`quad_${q}`).setMesh(mesh));
  }
  return doc;
}

/** Unnamed indexed triangles sharing index bytes, and a POINTS primitive drawing one of their position accessors. */
function unnamedIndexedWithPoints(count) {
  const { doc, buffer, scene } = start();
  const material = doc.createMaterial().setBaseColorFactor([0.3, 0.6, 0.9, 1]);
  const dots = doc.createMaterial().setBaseColorFactor([0.9, 0.1, 0.1, 1]);
  let shared = null;
  for (let i = 0; i < count; i++) {
    const position = vec3(doc, buffer, [i, 0, 0, i + 1, 0, 0, i, 1, 0]);
    shared ??= position;
    const prim = doc.createPrimitive().setAttribute('POSITION', position)
      .setIndices(doc.createAccessor().setType('SCALAR').setArray(new Uint32Array([0, 1, 2])).setBuffer(buffer)).setMaterial(material);
    scene.addChild(doc.createNode().setMesh(doc.createMesh().addPrimitive(prim)));
  }
  const points = doc.createPrimitive().setMode(Primitive.Mode.POINTS).setAttribute('POSITION', shared).setMaterial(dots);
  scene.addChild(doc.createNode().setMesh(doc.createMesh().addPrimitive(points)));
  return doc;
}

/** Named parts with sparse position accessors (two of them equal) and an animation whose samplers repeat. */
function animatedAndSparse() {
  const { doc, buffer, scene } = start();
  const material = doc.createMaterial('Steel').setBaseColorFactor([0.6, 0.6, 0.62, 1]);
  const nodes = [];
  for (let i = 0; i < 3; i++) {
    const values = i < 2 ? [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 0] : [0, 0, 0, 2, 0, 0, 0, 2, 0, 0, 0, 0];
    const position = vec3(doc, buffer, values).setSparse(true);
    const prim = doc.createPrimitive().setAttribute('POSITION', position)
      .setIndices(doc.createAccessor().setType('SCALAR').setArray(new Uint16Array([0, 1, 2])).setBuffer(buffer)).setMaterial(material);
    const node = doc.createNode(`Arm_${i}`).setTranslation([i * 5, 0, 0]).setMesh(doc.createMesh(`Arm_${i}`).addPrimitive(prim));
    scene.addChild(node);
    nodes.push(node);
  }
  const animation = doc.createAnimation('swing');
  for (const node of nodes) {
    const input = doc.createAccessor().setType('SCALAR').setArray(new Float32Array([0, 1, 2])).setBuffer(buffer);
    const output = doc.createAccessor().setType('VEC3').setArray(new Float32Array([0, 0, 0, 0, 1, 0, 0, 0, 0])).setBuffer(buffer);
    const sampler = doc.createAnimationSampler().setInput(input).setOutput(output).setInterpolation('LINEAR');
    animation.addSampler(sampler).addChannel(doc.createAnimationChannel().setTargetNode(node).setTargetPath('translation').setSampler(sampler));
  }
  return doc;
}

/** [name, build] for every input, in a fixed order. */
export const OPTIMIZE_FIXTURES = [
  ['unnamed fragments', () => fragments(600, 5)],
  ['one material', () => fragments(200, 1)],
  ['line strips', () => lineStrips(6, 2)],
  ['named parts', () => namedParts(6, 50, 2)],
  ['same-named siblings', sameNamedSiblings],
  ['named ancestor', namedAncestor],
  ['repeated bolts', repeatedBolts],
  ['lines and triangles in a part', linesAndTriangles],
  ['indexed named quads', () => indexedNamedQuads(40)],
  ['unnamed indexed with points', () => unnamedIndexedWithPoints(30)],
  ['animated and sparse', animatedAndSparse],
];
```

**Byte test.** Create `scripts/tests/optimizeGlbBytes.test.mjs` with exactly this content:

```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { WebIO } from '@gltf-transform/core';
import { optimizeGlb } from '../../lib/model/optimizeGlb.ts';
import { OPTIMIZE_FIXTURES } from './helpers/optimizeGlbFixtures.mjs';

// optimizeGlb's output, byte for byte, as glTF Transform's own dedup() made it: sha256 of the GLB each fixture
// gives, recorded 2026-12-18 on main 48cb44d (glTF Transform 4.4.2). The linear steps (lib/model/fastDedup.ts)
// must not change one byte. A new glTF Transform version may: record them again then, from the old steps.
const EXPECTED = {
  'unnamed fragments': 'e93ddd0caafe8b754239e016e0448f4618a8a82871a0bb53ead90c4930aa6dbe',
  'one material': '5ce4e0ac1a17686b8ce51cd04e448037a2cd06107b613f99852f9bbb902ccf0c',
  'line strips': '5e79cdb797674e9d8ad77bcb493a9ea0a4a33986208ff569c6bc51d6492a6515',
  'named parts': '47e10118a4906219893306d6554e9bbd455c28d20b0cd729617b97fdb26c0530',
  'same-named siblings': 'fcc9a7b825aa6b35137de56e5a45545e07817405e85d9f046ca5906c01248199',
  'named ancestor': '865fd7c300f17a4f20538813a824a7ee975aa0fa7b2c361444dbf0a231bd4afd',
  'repeated bolts': 'b379dc300b5b7c32ff0f6f16489a628495f3f3c75a32a4da5cc0e7d08e904761',
  'lines and triangles in a part': 'be7b08a489170fdeaa74732dec07d576a17c0520287a1e22271ceb6f3f0edd6f',
  'indexed named quads': 'cf9d32d9edfb153d4dbf9c87c9134ec204dcceff8974931bf7cc6a01e6c2ed01',
  'unnamed indexed with points': '319dc19883d8b440ab5484d40aca83d474f8081f9cdcebc47b67746c4179e3c5',
  'animated and sparse': 'e4934910242a0cd9cafb8639e74f256cc6359dba8ad958e28344e6f207dfcf6d',
};

test('every fixture has a recorded output', () => {
  assert.deepEqual(OPTIMIZE_FIXTURES.map(([name]) => name), Object.keys(EXPECTED));
});

for (const [name, build] of OPTIMIZE_FIXTURES) {
  test(`optimizeGlb's output is byte for byte what it was: ${name}`, async () => {
    const glb = await new WebIO().writeBinary(build());
    const { buffer } = await optimizeGlb(glb.buffer.slice(glb.byteOffset, glb.byteOffset + glb.byteLength));
    assert.equal(createHash('sha256').update(new Uint8Array(buffer)).digest('hex'), EXPECTED[name]);
  });
}
```

- [ ] **Step 2: Run the byte test on today's `optimizeGlb`: it must already pass**

Run: `node --test scripts/tests/optimizeGlbBytes.test.mjs`
Expected: `ℹ tests 12`, `ℹ pass 12`, `ℹ fail 0`. The hashes were recorded from today's code. If any fails, stop and report: the fixtures or the installed glTF Transform differ from 48cb44d, and nothing below can be trusted.

- [ ] **Step 3: Write the failing `fastDedup` test**

Create `scripts/tests/fastDedup.test.mjs` with exactly this content:

```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PropertyType, WebIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { dedup, weld } from '@gltf-transform/functions';
import { fastDedup, unshareAccessors } from '../../lib/model/fastDedup.ts';
import { OPTIMIZE_FIXTURES } from './helpers/optimizeGlbFixtures.mjs';

const io = new WebIO().registerExtensions(ALL_EXTENSIONS);
const bytesAfter = async (build, ...transforms) => {
  const doc = build();
  await doc.transform(...transforms);
  return Buffer.from(await io.writeBinary(doc));
};

for (const [name, build] of OPTIMIZE_FIXTURES) {
  test(`fastDedup() writes what dedup() writes: ${name}`, async () => {
    assert.ok((await bytesAfter(build, fastDedup())).equals(await bytesAfter(build, dedup())));
  });

  test(`fastDedup([MESH, SKIN]) writes what dedup({ ACCESSOR, MESH, SKIN }) writes: ${name}`, async () => {
    const types = [PropertyType.MESH, PropertyType.SKIN];
    const theirs = await bytesAfter(build, dedup({ propertyTypes: [PropertyType.ACCESSOR, ...types] }));
    assert.ok((await bytesAfter(build, fastDedup(types))).equals(theirs));
  });

  test(`unshareAccessors() before weld() changes nothing weld() writes: ${name}`, async () => {
    const plain = await bytesAfter(build, fastDedup(), weld());
    assert.ok((await bytesAfter(build, fastDedup(), unshareAccessors(), weld())).equals(plain));
  });
}

test('one index accessor drawn by many primitives: each gets its own after unshareAccessors, on the same array', async () => {
  const doc = OPTIMIZE_FIXTURES.find(([name]) => name === 'indexed named quads')[1]();
  await doc.transform(fastDedup());
  const primitives = doc.getRoot().listMeshes().flatMap((mesh) => mesh.listPrimitives());
  assert.equal(new Set(primitives.map((p) => p.getIndices())).size, 1, 'dedup left one index accessor');
  await doc.transform(unshareAccessors());
  assert.equal(new Set(primitives.map((p) => p.getIndices())).size, primitives.length);
  assert.equal(new Set(primitives.map((p) => p.getIndices().getArray())).size, 1, 'no index data is copied');
});
```

- [ ] **Step 4: Run it and watch it fail**

Run: `node --test scripts/tests/fastDedup.test.mjs`
Expected: FAIL. `Error [ERR_MODULE_NOT_FOUND]: Cannot find module '.../lib/model/fastDedup.ts'`, `ℹ fail 1`.

- [ ] **Step 5: Move `fastDedup.ts` and rewrite it**

**Move.**

Run: `git mv copy-worker/mesh/fastDedup.ts lib/model/fastDedup.ts`

**Rewrite.** Replace the whole of `lib/model/fastDedup.ts` with exactly this content:

```ts
import { PropertyType, type Accessor, type Document, type Mesh, type Transform } from '@gltf-transform/core';
import { dedup } from '@gltf-transform/functions';

/**
 * Linear stand-ins for two quadratic steps of glTF Transform 4.4.2, which give the same output.
 * Browser-safe (no Node built-ins): optimizeGlb uses them in the browser's worker (lib/model/optimizeWorker.ts)
 * and on the copy worker (copy-worker/gltf/build_gltf.mjs), and the mesh copies use them too
 * (copy-worker/mesh/scene_to_glb.mjs).
 *
 * Measured in the 2026-12-13 tests: dedup() took 48 s on 12,000 primitives; weld() after it is
 * quadratic too, when dedup leaves one index accessor shared by every primitive.
 */

/** What glTF Transform's dedup() merges after accessors, by default. */
const DEDUP_AFTER_ACCESSORS: readonly string[] = [PropertyType.MESH, PropertyType.TEXTURE, PropertyType.MATERIAL, PropertyType.SKIN];

/**
 * dedup(), with its accessor step made linear: `fastDedup()` merges what `dedup()` merges, and
 * `fastDedup([PropertyType.MESH, PropertyType.SKIN])` what `dedup({ propertyTypes: [ACCESSOR, MESH, SKIN] })`
 * merges. Accessors are always merged.
 *
 * glTF Transform's dedupAccessors puts accessors in groups by role (vertex attributes, indices, animation
 * inputs, animation outputs) and by count, type, component type, normalized and sparse, then compares
 * every pair inside a group byte by byte. A CAD export has thousands of small parts with the same vertex
 * count, so one group holds thousands of accessors. Here each group is split again by a hash of the
 * bytes, and a hash match is confirmed byte by byte, so the same accessor survives (the first in the
 * group) and the same ones are swapped for it. The other types are glTF Transform's own dedup.
 */
export function fastDedup(propertyTypes: readonly string[] = DEDUP_AFTER_ACCESSORS): Transform {
  return async (document: Document) => {
    dedupAccessorsLinear(document);
    if (propertyTypes.length > 0) await document.transform(dedup({ propertyTypes: [...propertyTypes] }));
  };
}

function bytesOf(a: Accessor): Uint8Array {
  const array = a.getArray()!;
  return new Uint8Array(array.buffer, array.byteOffset, array.byteLength);
}

/** FNV-1a over 32-bit words (bytes where the view is not aligned to 4): only ever compared within one run. */
function hashBytes(bytes: Uint8Array): number {
  let h = 0x811c9dc5 ^ bytes.byteLength;
  const words = bytes.byteLength >>> 2;
  let i = 0;
  if (bytes.byteOffset % 4 === 0) {
    const view = new Uint32Array(bytes.buffer, bytes.byteOffset, words);
    for (; i < words; i++) h = Math.imul(h ^ view[i], 0x01000193);
    i = words * 4;
  }
  for (; i < bytes.byteLength; i++) h = Math.imul(h ^ bytes[i], 0x01000193);
  return h >>> 0;
}

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.byteLength !== b.byteLength) return false;
  for (let i = 0; i < a.byteLength; i++) if (a[i] !== b[i]) return false;
  return true;
}

function dedupAccessorsLinear(document: Document): void {
  const root = document.getRoot();
  // dedupAccessors' four groups, in its order, each keyed as it keys them.
  const attributes = new Map<string, Set<Accessor>>();
  const indices = new Map<string, Set<Accessor>>();
  const inputs = new Map<string, Set<Accessor>>();
  const outputs = new Map<string, Set<Accessor>>();
  const add = (group: Map<string, Set<Accessor>>, a: Accessor | null) => {
    if (!a) return;
    const key = [a.getCount(), a.getType(), a.getComponentType(), a.getNormalized(), a.getSparse()].join(':');
    let set = group.get(key);
    if (!set) group.set(key, (set = new Set<Accessor>()));
    set.add(a);
  };
  const meshes = root.listMeshes();
  meshes.forEach((mesh) => mesh.listPrimitives().forEach((primitive) => {
    primitive.listAttributes().forEach((a) => add(attributes, a));
    add(indices, primitive.getIndices());
  }));
  for (const animation of root.listAnimations()) {
    for (const sampler of animation.listSamplers()) {
      add(inputs, sampler.getInput());
      add(outputs, sampler.getOutput());
    }
  }

  // In each group, the first accessor with some bytes is kept and every later one with the same bytes
  // becomes its duplicate: the pairs dedupAccessors' all-pairs comparison finds. An accessor already
  // a duplicate (from an earlier group) is skipped, as there.
  const duplicates = new Map<Accessor, Accessor>();
  for (const group of [attributes, indices, inputs, outputs]) {
    group.forEach((set) => {
      const kept = new Map<number, Accessor[]>();
      set.forEach((a) => {
        if (duplicates.has(a)) return;
        const bytes = bytesOf(a);
        const hash = hashBytes(bytes);
        const same = kept.get(hash);
        const twin = same?.find((k) => sameBytes(bytesOf(k), bytes));
        if (twin) duplicates.set(a, twin);
        else if (same) same.push(a);
        else kept.set(hash, [a]);
      });
    });
  }

  // From here on, dedupAccessors' own steps.
  meshes.forEach((mesh) => mesh.listPrimitives().forEach((primitive) => {
    primitive.listAttributes().forEach((a) => {
      const twin = duplicates.get(a);
      if (twin) primitive.swap(a, twin);
    });
    const index = primitive.getIndices();
    const twin = index && duplicates.get(index);
    if (index && twin) primitive.swap(index, twin);
  }));
  for (const animation of root.listAnimations()) {
    for (const sampler of animation.listSamplers()) {
      const input = sampler.getInput();
      const output = sampler.getOutput();
      const inputTwin = input && duplicates.get(input);
      if (input && inputTwin) sampler.swap(input, inputTwin);
      const outputTwin = output && duplicates.get(output);
      if (output && outputTwin) sampler.swap(output, outputTwin);
    }
  }
  duplicates.forEach((_, a) => a.dispose());
}

/**
 * Run right before weld(). weld() compacts each primitive with compactPrimitive(), which asks every source
 * accessor for listParents() to decide whether to dispose it. After dedup one index accessor can be
 * shared by hundreds of thousands of primitives (every box has the same indices), so that check costs
 * O(parents) per primitive: quadratic, 72 s at 40k primitives, hours at 400k (a 600 MB 3DS file).
 *
 * weld() gives every primitive fresh compacted accessors anyway, so a private accessor per primitive
 * first changes nothing in the output. The copy SHARES the typed array (no memory cost): weld only reads
 * it. POINTS primitives, which weld skips (and join may transform in place), are left alone.
 */
export function unshareAccessors(): Transform {
  return (document: Document) => {
    const owner = new Map<Accessor, unknown>();
    for (const mesh of document.getRoot().listMeshes()) {
      for (const prim of mesh.listPrimitives()) {
        if (prim.getMode() === 0) continue; // POINTS: weld() skips these
        const mine = new Map<Accessor, Accessor>();
        const own = (a: Accessor): Accessor => {
          const first = owner.get(a);
          if (first === undefined) {
            owner.set(a, prim);
            return a;
          }
          if (first === prim) return a;
          let copy = mine.get(a);
          if (!copy) {
            copy = document.createAccessor(a.getName()).setType(a.getType()).setArray(a.getArray())
              .setNormalized(a.getNormalized()).setBuffer(a.getBuffer()).setExtras({ ...a.getExtras() });
            mine.set(a, copy);
          }
          return copy;
        };
        for (const semantic of prim.listSemantics()) {
          const a = prim.getAttribute(semantic)!;
          const b = own(a);
          if (b !== a) prim.setAttribute(semantic, b);
        }
        const idx = prim.getIndices();
        if (idx) {
          const b = own(idx);
          if (b !== idx) prim.setIndices(b);
        }
        for (const target of prim.listTargets()) {
          for (const semantic of target.listSemantics()) {
            const a = target.getAttribute(semantic)!;
            const b = own(a);
            if (b !== a) target.setAttribute(semantic, b);
          }
        }
      }
    }
  };
}

/**
 * Run right before join(). After dedup, every copy of one part (a model's bolts, a 3MF plate's repeated
 * objects) is a node drawing the same Mesh. join() asks that mesh for listParents() once per node, and
 * each of its primitives for listParents() once per copy, to decide what to clone: quadratic, 10 s at 20k
 * copies, 45 s at 40k, past the worker's time limit long before a few hundred thousand.
 *
 * join() compacts every primitive it joins into new arrays before moving it, so a mesh and primitives of
 * their own per node change nothing that is drawn: the scene's node order and every draw stay the same.
 * They can change the order of the meshes in the written GLB, because meshes are listed in the order they
 * were created and these copies are created in between the others, so optimizeGlb does not use it (its
 * output must stay byte for byte what it was). Their accessors SHARE the typed arrays, as
 * unshareAccessors' copies do: join only reads them.
 */
export function unshareMeshes(): Transform {
  return (document: Document) => {
    const own = (a: Accessor): Accessor => document.createAccessor(a.getName()).setType(a.getType()).setArray(a.getArray())
      .setNormalized(a.getNormalized()).setBuffer(a.getBuffer()).setExtras({ ...a.getExtras() });
    const seen = new Set<Mesh>();
    for (const node of document.getRoot().listNodes()) {
      const mesh = node.getMesh();
      if (!mesh) continue;
      if (!seen.has(mesh)) {
        seen.add(mesh);
        continue;
      }
      const copy = mesh.clone();
      for (const prim of copy.listPrimitives()) {
        const mine = prim.clone();
        for (const semantic of mine.listSemantics()) mine.setAttribute(semantic, own(mine.getAttribute(semantic)!));
        const idx = mine.getIndices();
        if (idx) mine.setIndices(own(idx));
        // Removed and added in turn, so the primitives keep their order.
        copy.removePrimitive(prim).addPrimitive(mine);
      }
      node.setMesh(copy);
    }
  };
}
```

- [ ] **Step 6: Use it in `optimizeGlb`, the mesh route and the image**

**`optimizeGlb`'s import.** In `lib/model/optimizeGlb.ts`, replace this text (it occurs once):

```ts
  convertPrimitiveToTriangles,
  dedup,
  flatten,
```

with:

```ts
  convertPrimitiveToTriangles,
  flatten,
```

In `lib/model/optimizeGlb.ts`, replace this text (it occurs once):

```ts
} from '@gltf-transform/functions';
import { PART_MARKER } from './partTree.ts';
```

with:

```ts
} from '@gltf-transform/functions';
import { fastDedup, unshareAccessors } from './fastDedup.ts';
import { PART_MARKER } from './partTree.ts';
```

**The unsegmented steps.** In `lib/model/optimizeGlb.ts`, replace this text (it occurs once):

```ts
    await doc.transform(
      dedup(),
      flatten(),
      dedup(),
      weld(),
```

with:

```ts
    await doc.transform(
      fastDedup(),
      flatten(),
      fastDedup(),
      unshareAccessors(),
      weld(),
```

**The segmented steps.** In `lib/model/optimizeGlb.ts`, replace this text (it occurs once):

```ts
      dedup(),                      // merge identical accessors / materials / textures
```

with:

```ts
      fastDedup(),                  // merge identical accessors / materials / textures
      unshareAccessors(),           // keeps weld() linear (lib/model/fastDedup.ts)
```

**The mesh route's import.** In `copy-worker/mesh/scene_to_glb.mjs`, replace this text (it occurs once):

```js
import { fastDedup, unshareAccessors, unshareMeshes } from './fastDedup.ts';
```

with:

```js
import { fastDedup, unshareAccessors, unshareMeshes } from '../../lib/model/fastDedup.ts';
```

**The mesh route keeps merging meshes and skins only** (the old `fastDedup()` did exactly that; the new default also merges materials and textures, which a mesh copy must not). In `copy-worker/mesh/scene_to_glb.mjs`, replace this text (it occurs once):

```js
  if (mode === 'merged') {
    await doc.transform(
      fastDedup(),
      // cleanup: false on flatten and join: their own prune drops every empty node, extras or not, and
      // lights and light targets are empty nodes with extras. The prune below keeps them.
      flatten({ cleanup: false }),
      fastDedup(),
```

with:

```js
  if (mode === 'merged') {
    // Accessors, meshes and skins only: a copy's materials and images are its own records (lib/model/meshCopy.ts),
    // which dedup cannot see, so they are never merged.
    const dedupTypes = [PropertyType.MESH, PropertyType.SKIN];
    await doc.transform(
      fastDedup(dedupTypes),
      // cleanup: false on flatten and join: their own prune drops every empty node, extras or not, and
      // lights and light targets are empty nodes with extras. The prune below keeps them.
      flatten({ cleanup: false }),
      fastDedup(dedupTypes),
```

(`PropertyType` is already imported in `scene_to_glb.mjs` from `@gltf-transform/core`; check with `grep -n "PropertyType" copy-worker/mesh/scene_to_glb.mjs | head -3`.)

**The mesh test's import.** In `copy-worker/mesh/tests/fast_dedup.test.mjs`, replace this text (it occurs once):

```js
import { unshareMeshes } from '../fastDedup.ts';
```

with:

```js
import { unshareMeshes } from '../../../lib/model/fastDedup.ts';
```

**The image.** The mesh route's folder no longer holds `fastDedup.ts`, so the image must copy it from `lib/model/`. In `copy-worker/app.py`, replace this text (it occurs once):

```python
    .add_local_file(REPO / 'lib' / 'model' / 'creaseEdges.ts', f'{APP_DIR}/lib/model/creaseEdges.ts')  # the gate's edges
```

with:

```python
    .add_local_file(REPO / 'lib' / 'model' / 'creaseEdges.ts', f'{APP_DIR}/lib/model/creaseEdges.ts')  # the gate's edges
    # The linear dedup (the mesh and GLB routes).
    .add_local_file(REPO / 'lib' / 'model' / 'fastDedup.ts', f'{APP_DIR}/lib/model/fastDedup.ts')
```

- [ ] **Step 7: Run everything this touches**

Run: `node --test scripts/tests/optimizeGlbBytes.test.mjs scripts/tests/fastDedup.test.mjs`
Expected: `ℹ tests 46`, `ℹ pass 46`, `ℹ fail 0`.

Run: `node --test copy-worker/mesh/tests/*.test.mjs`
Expected: `ℹ tests 109`, `ℹ pass 109`, `ℹ fail 0`.

Run: `npm test`
Expected: `ℹ pass 1746`, `ℹ fail 0`.

Run: `npx tsc --noEmit -p .`
Expected: no output, exit 0.

Run: `grep -rn --exclude-dir=node_modules --include='*.mjs' --include='*.ts' --include='*.py' "mesh/fastDedup\|'./fastDedup.ts'\|'../fastDedup.ts'" copy-worker lib`
Expected: only `lib/model/optimizeGlb.ts: import { fastDedup, unshareAccessors } from './fastDedup.ts';` (nothing still points at the old place).

- [ ] **Step 8: Commit**

```bash
git add lib/model/fastDedup.ts copy-worker/mesh/fastDedup.ts lib/model/optimizeGlb.ts \
  copy-worker/mesh/scene_to_glb.mjs copy-worker/mesh/tests/fast_dedup.test.mjs copy-worker/app.py \
  scripts/tests/helpers/optimizeGlbFixtures.mjs scripts/tests/optimizeGlbBytes.test.mjs scripts/tests/fastDedup.test.mjs
git commit -m "$(cat <<'EOF'
perf(model): optimizeGlb's dedup and weld in linear time, byte for byte the same output

fastDedup moves from copy-worker/mesh to lib/model, browser-safe and faithful to dedup() (sparse
accessors included); a byte test pins optimizeGlb's output on 11 fixtures as main wrote it.

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
EOF
)"
```

`git add copy-worker/mesh/fastDedup.ts` stages its removal (the `git mv` already did; adding it again is harmless).

### Task 2: The part line and the `stikoParts` record

`lib/model/glbCopy.ts` holds everything the copy, the viewer and the gate share about a GLB copy: `PARTS_LINE`, the `stikoParts` record in the scene's extras, and the Parts panel's note. `optimizeGlb` gains an option, `partsLine`: a file stamped with more parts than that is tidied exactly as a file without parts (its unsegmented steps, which clear every marker). Only the worker passes it; in the browser nothing changes.

The spec's step 3 says "throw the result away and run the unsegmented steps on the original". Deciding inside `optimizeGlb`, on the part count it has just stamped, gives the same copy (the same-name wrappers it adds have no mesh and are pruned) without reading and tidying the file twice; see Decisions.

**Files:**
- Create: `lib/model/glbCopy.ts`, `scripts/tests/glbCopy.test.mjs`
- Modify: `lib/model/optimizeGlb.ts`

**Interfaces:**
- Consumes: `OPTIMIZE_FIXTURES` (Task 1).
- Produces (`lib/model/glbCopy.ts`, no imports):
  - `PARTS_LINE = 10_000`, `STIKO_PARTS = 'stikoParts'`, `TOO_MANY_PARTS_NOTE = 'This model has too many parts to list them here.'`
  - `interface DroppedParts { dropped: true; count: number }`
  - `droppedPartsExtras(count: number): Record<string, DroppedParts>`: `{ stikoParts: { dropped: true, count } }`
  - `droppedPartsOf(extras: unknown): DroppedParts | null`: the record from glTF Transform's `Scene#getExtras()` or three's `scene.userData`, or null
  - `partsPanelContent(partCount: number, dropped: boolean): 'list' | 'note' | 'none'`
- Produces (`lib/model/optimizeGlb.ts`): `interface OptimizeOptions { partsLine?: number }`; `optimizeGlb(input: ArrayBuffer, options?: OptimizeOptions): Promise<OptimizeResult>`. With `stats.before.parts > partsLine` the result has no part markers (`stats.after.parts === 0`); `stats.before.parts` still counts them.

- [ ] **Step 1: Write the failing test**

Create `scripts/tests/glbCopy.test.mjs` with exactly this content:

```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { WebIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import {
  PARTS_LINE, STIKO_PARTS, TOO_MANY_PARTS_NOTE, droppedPartsExtras, droppedPartsOf, partsPanelContent,
} from '../../lib/model/glbCopy.ts';
import { optimizeGlb } from '../../lib/model/optimizeGlb.ts';
import { PART_MARKER } from '../../lib/model/partTree.ts';
import { OPTIMIZE_FIXTURES } from './helpers/optimizeGlbFixtures.mjs';

test('the part line starts at 10,000 and the note is the spec\'s', () => {
  assert.equal(PARTS_LINE, 10_000);
  assert.equal(STIKO_PARTS, 'stikoParts');
  assert.equal(TOO_MANY_PARTS_NOTE, 'This model has too many parts to list them here.');
});

test('stikoParts: written as { dropped: true, count } and read back', () => {
  assert.deepEqual(droppedPartsExtras(12_345), { stikoParts: { dropped: true, count: 12_345 } });
  assert.deepEqual(droppedPartsOf(droppedPartsExtras(12_345)), { dropped: true, count: 12_345 });
  assert.deepEqual(droppedPartsOf({ other: 1, ...droppedPartsExtras(0) }), { dropped: true, count: 0 });
});

test('stikoParts: anything else reads as no record', () => {
  for (const extras of [
    undefined, null, 'x', 7, {}, { stikoParts: null }, { stikoParts: 'yes' }, { stikoParts: { dropped: 'true', count: 3 } },
    { stikoParts: { dropped: true } }, { stikoParts: { dropped: true, count: '3' } }, { stikoParts: { dropped: true, count: 2.5 } },
    { stikoParts: { dropped: true, count: -1 } }, { stikoParts: { dropped: false, count: 3 } },
  ]) {
    assert.equal(droppedPartsOf(extras), null, JSON.stringify(extras));
  }
});

test('the Parts panel: the list when there are parts, the note when the copy dropped them, else nothing', () => {
  assert.equal(partsPanelContent(3, false), 'list');
  assert.equal(partsPanelContent(3, true), 'list');
  assert.equal(partsPanelContent(0, true), 'note');
  assert.equal(partsPanelContent(0, false), 'none');
});

async function optimized(name, options) {
  const doc = OPTIMIZE_FIXTURES.find(([fixture]) => fixture === name)[1]();
  const glb = await new WebIO().writeBinary(doc);
  const result = await optimizeGlb(glb.buffer.slice(glb.byteOffset, glb.byteOffset + glb.byteLength), options);
  const out = await new WebIO().registerExtensions(ALL_EXTENSIONS).readBinary(new Uint8Array(result.buffer));
  const markers = out.getRoot().listNodes().filter((node) => node.getExtras()[PART_MARKER] === true).length;
  return { stats: result.stats, markers };
}

test('optimizeGlb: at or under the part line a file keeps its parts', async () => {
  for (const options of [undefined, {}, { partsLine: 6 }, { partsLine: PARTS_LINE }]) {
    const { stats, markers } = await optimized('named parts', options);
    assert.equal(stats.before.parts, 6);
    assert.equal(stats.after.parts, 6);
    assert.equal(markers, 6);
    assert.equal(stats.after.primitives, 12, 'joined within each part only');
  }
});

test('optimizeGlb: over the part line a file is tidied as one without parts, and says how many it had', async () => {
  const { stats, markers } = await optimized('named parts', { partsLine: 5 });
  assert.equal(stats.before.parts, 6);
  assert.equal(stats.after.parts, 0);
  assert.equal(markers, 0);
  assert.equal(stats.after.primitives, 2, 'one per material, across parts');
  assert.equal(stats.after.triangles, stats.before.triangles);
});

test('optimizeGlb: same-named siblings count once against the line, as the panel counts them', async () => {
  assert.equal((await optimized('same-named siblings', { partsLine: 2 })).stats.after.parts, 2);
  const over = await optimized('same-named siblings', { partsLine: 1 });
  assert.equal(over.stats.before.parts, 2);
  assert.equal(over.markers, 0);
});
```

- [ ] **Step 2: Run it and watch it fail**

Run: `node --test scripts/tests/glbCopy.test.mjs`
Expected: FAIL. `Error [ERR_MODULE_NOT_FOUND]: Cannot find module '.../lib/model/glbCopy.ts'`, `ℹ fail 1`.

- [ ] **Step 3: Write `glbCopy.ts`**

Create `lib/model/glbCopy.ts` with exactly this content:

```ts
/**
 * The server copy of a big GLB or glTF file (copy-worker/gltf/build_gltf.mjs): what it records in its scene's
 * extras, and what the viewer reads from them. Spec: docs/superpowers/specs/2026-12-18-large-glb-copies-design.md.
 *
 * The only reader and writer of the `stikoParts` extras key. No imports: the worker, the viewer, the gate
 * and `node --test` share it.
 */

/**
 * The most parts a copy keeps. A file with more is copied as a file without parts (optimizeGlb's unsegmented
 * steps: one draw call per material), and its Parts panel shows TOO_MANY_PARTS_NOTE instead of a list.
 * 10,000 to start; set by measuring the viewer (copy-worker/README.md, "The part line").
 */
export const PARTS_LINE = 10_000;

/** The scene extras key. */
export const STIKO_PARTS = 'stikoParts';

/** What a copy that dropped its parts records: `count`, the parts the file has. */
export interface DroppedParts {
  dropped: true;
  count: number;
}

/** The scene extras for a copy that dropped its `count` parts. */
export function droppedPartsExtras(count: number): Record<string, DroppedParts> {
  return { [STIKO_PARTS]: { dropped: true, count } };
}

/**
 * The record in a scene's extras (glTF Transform's Scene#getExtras(), or the userData three's GLTFLoader
 * copies them into), or null when there is none or it is not one this file writes.
 */
export function droppedPartsOf(extras: unknown): DroppedParts | null {
  if (typeof extras !== 'object' || extras === null) return null;
  const value = (extras as Record<string, unknown>)[STIKO_PARTS];
  if (typeof value !== 'object' || value === null) return null;
  const { dropped, count } = value as { dropped?: unknown; count?: unknown };
  if (dropped !== true || typeof count !== 'number' || !Number.isInteger(count) || count < 0) return null;
  return { dropped: true, count };
}

/** The Parts panel's one line for a copy that dropped its parts. */
export const TOO_MANY_PARTS_NOTE = 'This model has too many parts to list them here.';

/** What the Parts panel shows: its list when there are parts, the note when the copy dropped them, else nothing. */
export function partsPanelContent(partCount: number, dropped: boolean): 'list' | 'note' | 'none' {
  if (partCount > 0) return 'list';
  return dropped ? 'note' : 'none';
}
```

Run: `node --test scripts/tests/glbCopy.test.mjs`
Expected: `ℹ tests 7`, `ℹ pass 5`, `ℹ fail 2`: the two tests of `optimizeGlb` over the line, which has no option yet.

- [ ] **Step 4: Give `optimizeGlb` the part line**

**The option.** In `lib/model/optimizeGlb.ts`, replace this text (it occurs once):

```ts
export interface OptimizeResult {
```

with:

```ts
export interface OptimizeOptions {
  /**
   * The most parts the result keeps. A file stamped with more is tidied as a file without parts (the
   * unsegmented steps below) and keeps no markers; `stats.before.parts` still says how many it had. Only the
   * server copy sets it (copy-worker/gltf/build_gltf.mjs, PARTS_LINE in lib/model/glbCopy.ts). No line by default.
   */
  partsLine?: number;
}

export interface OptimizeResult {
```

**The signature.** In `lib/model/optimizeGlb.ts`, replace this text (it occurs once):

```ts
export async function optimizeGlb(input: ArrayBuffer): Promise<OptimizeResult> {
```

with:

```ts
export async function optimizeGlb(input: ArrayBuffer, { partsLine = Infinity }: OptimizeOptions = {}): Promise<OptimizeResult> {
```

**The branch.** In `lib/model/optimizeGlb.ts`, replace this text (it occurs once):

```ts
  if (before.parts < 2) {
    // UNSEGMENTED MODE
```

with:

```ts
  //
  // A file with more parts than `partsLine` takes the same path: its parts are too many to list or to draw one
  // by one, so it is tidied as if it named none.
  if (before.parts < 2 || before.parts > partsLine) {
    // UNSEGMENTED MODE
```

- [ ] **Step 5: Run it and watch it pass**

Run: `node --test scripts/tests/glbCopy.test.mjs scripts/tests/optimizeGlbBytes.test.mjs`
Expected: `ℹ tests 19`, `ℹ pass 19`, `ℹ fail 0` (no line by default: the browser's output is unchanged).

Run: `npm test`
Expected: `ℹ pass 1753`, `ℹ fail 0`.

Run: `npx tsc --noEmit -p .`
Expected: no output, exit 0.

- [ ] **Step 6: Commit**

```bash
git add lib/model/glbCopy.ts lib/model/optimizeGlb.ts scripts/tests/glbCopy.test.mjs
git commit -m "$(cat <<'EOF'
feat(model): the GLB copy's part line and its stikoParts record

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
EOF
)"
```

### Task 3: GLB and glTF in the app's copy rules; the variant route refuses only a file the server copies

`glb` and `gltf` become server-copy formats of a third family, `gltf` (spec decision 3: not mesh formats, whose list is the mesh copy layout's vocabulary). They behave as the mesh formats do: a copy only over 100 MiB, the browser fallback up to 210 MiB when no copy is coming, switched on by `SERVER_COPY_FORMATS`. Admins get 520 MiB for them when switched on (that follows from the list). The variant route today refuses a browser variant whenever the file's format is switched on; with `glb` on, that would stop the browser's tidy-up of every small GLB (spec decision 4). A new pure rule, `serverMakesCopy` (switched on AND wants a copy), decides instead.

**Files:**
- Modify: `lib/serverCopy.ts`, `lib/modelLimits.ts`, `app/api/files/[id]/variant/route.ts`, `lib/useUpload.ts` (a comment)
- Test: `scripts/tests/serverCopy.test.mjs`, `scripts/tests/modelLimits.test.mjs`
- Outside the repo (not committed): `~/Desktop/stiko-large-samples/mesh-copy-harness/variant.test.mjs`, `gltf.test.mjs`, `mesh.test.mjs`

**Interfaces:**
- Consumes: nothing from other tasks.
- Produces (`lib/serverCopy.ts`):
  - `GLTF_COPY_FORMATS = ['glb', 'gltf'] as const`; `type GltfCopyFormat`; `ServerCopyFormat` now includes it; `type CopyFamily = 'cad' | 'mesh' | 'gltf'`.
  - `SERVER_COPY_FORMAT_ORDER` ends `..., '3ds', '3dm', 'glb', 'gltf'`.
  - `serverCopyFormatOf('x.GLB') === 'glb'`, `copyFamilyOf('glb') === 'gltf'`, `wantsServerCopy('x.glb', n) === n > 100 MiB`.
  - `serverMakesCopy(filename: string, fileSize: number, value = process.env.SERVER_COPY_FORMATS): boolean` = `serverCopyEnabled(filename, value) && wantsServerCopy(filename, fileSize)`.

- [ ] **Step 1: Write the failing tests**

**`serverCopy.test.mjs`: the imports.** In `scripts/tests/serverCopy.test.mjs`, replace this text (it occurs once):

```js
  MESH_COPY_FORMATS, SERVER_COPY_FORMAT_ORDER,
```

with:

```js
  GLTF_COPY_FORMATS, MESH_COPY_FORMATS, SERVER_COPY_FORMAT_ORDER,
```

In `scripts/tests/serverCopy.test.mjs`, replace this text (it occurs once):

```js
  serverCopyKey, skipsBrowser, wantsServerCopy,
```

with:

```js
  serverCopyKey, serverMakesCopy, skipsBrowser, wantsServerCopy,
```

**The formats.** In `scripts/tests/serverCopy.test.mjs`, replace this text (it occurs once):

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
```

with:

```js
test('the formats are STEP, IGES, BREP, the eight mesh formats, GLB and glTF, by extension', () => {
  for (const [name, format] of [
    ['a.STEP', 'step'], ['a.stp', 'step'], ['b.igs', 'iges'], ['b.IGES', 'iges'], ['c.brep', 'brep'],
    ['m.obj', 'obj'], ['m.FBX', 'fbx'], ['m.3mf', '3mf'], ['m.stl', 'stl'], ['m.ply', 'ply'],
    ['m.dae', 'dae'], ['m.3DS', '3ds'], ['m.3dm', '3dm'],
    ['d.glb', 'glb'], ['d.GLB', 'glb'], ['d.gltf', 'gltf'], ['e.sldprt', null], ['x.constructor', null], ['noext', null], ['.obj', null],
    ['.glb', null], ['d.glb.zip', null],
  ]) {
    assert.equal(serverCopyFormatOf(name), format, name);
    assert.equal(isServerCopyFilename(name), format !== null, name);
  }
  assert.deepEqual([...MESH_COPY_FORMATS], ['obj', 'fbx', '3mf', 'stl', 'ply', 'dae', '3ds', '3dm']);
  assert.deepEqual([...GLTF_COPY_FORMATS], ['glb', 'gltf']);
  assert.deepEqual([...SERVER_COPY_FORMAT_ORDER], ['step', 'iges', 'brep', 'obj', 'fbx', '3mf', 'stl', 'ply', 'dae', '3ds', '3dm', 'glb', 'gltf']);
});

test('families: STEP, IGES and BREP are cad; the eight are mesh; GLB and glTF are gltf', () => {
  for (const f of ['step', 'iges', 'brep']) assert.equal(copyFamilyOf(f), 'cad', f);
  for (const f of MESH_COPY_FORMATS) assert.equal(copyFamilyOf(f), 'mesh', f);
  for (const f of GLTF_COPY_FORMATS) assert.equal(copyFamilyOf(f), 'gltf', f);
});

test('a cad file wants a copy at every size; a mesh, GLB or glTF file only over 100 MiB', () => {
  for (const name of ['a.step', 'b.igs', 'c.brep']) {
    assert.equal(wantsServerCopy(name, 1), true, name);
    assert.equal(wantsServerCopy(name, 300 * MIB), true, name);
  }
  for (const name of ['m.obj', 'm.fbx', 'm.3mf', 'm.stl', 'm.ply', 'm.dae', 'm.3ds', 'm.3dm', 'd.glb', 'd.gltf']) {
    assert.equal(wantsServerCopy(name, 100 * MIB), false, name);
    assert.equal(wantsServerCopy(name, 100 * MIB + 1), true, name);
  }
  for (const name of ['e.sldprt', 'f.pdf']) assert.equal(wantsServerCopy(name, 300 * MIB), false, name);
});
```

**No copy coming.** In `scripts/tests/serverCopy.test.mjs`, replace this text (it occurs once):

```js
  for (const name of ['m.obj', 'm.fbx', 'm.3mf', 'm.stl', 'm.ply', 'm.dae', 'm.3ds']) {
    for (const [label, [ok, body]] of Object.entries(answers)) {
```

with:

```js
  for (const name of ['m.obj', 'm.fbx', 'm.3mf', 'm.stl', 'm.ply', 'm.dae', 'm.3ds', 'd.glb', 'd.gltf']) {
    for (const [label, [ok, body]] of Object.entries(answers)) {
```

In `scripts/tests/serverCopy.test.mjs`, replace this text (it occurs once):

```js
  assert.equal(noCopyOutcome('r.3dm', 217 * MIB, false, disabled), 'browser');
});
```

with:

```js
  assert.equal(noCopyOutcome('r.3dm', 217 * MIB, false, disabled), 'browser');
  // A big GLB from before the 100 MB limit opens as it did before copies, while glb is switched off.
  assert.equal(noCopyOutcome('d.glb', 300 * MIB, false, disabled), 'browser');
});
```

In `scripts/tests/serverCopy.test.mjs`, replace this text (it occurs once):

```js
    assert.equal(noCopyOutcome('m.obj', size, true, failed), 'failed', String(size));
```

with:

```js
    assert.equal(noCopyOutcome('m.obj', size, true, failed), 'failed', String(size));
    assert.equal(noCopyOutcome('d.glb', size, true, failed), 'failed', String(size));
```

**The switch.** In `scripts/tests/serverCopy.test.mjs`, replace this text (it occurs once):

```js
  assert.deepEqual(parseServerCopyFormats('glb,gltf,rhino'), []);
```

with:

```js
  assert.deepEqual(parseServerCopyFormats('glb,GLTF,rhino'), ['glb', 'gltf']);
```

In `scripts/tests/serverCopy.test.mjs`, replace this text (it occurs once):

```js
  assert.equal(serverCopyEnabled('x.glb', 'step,iges,brep'), false);
```

with:

```js
  assert.equal(serverCopyEnabled('x.glb', 'step,iges,brep'), false);
  assert.equal(serverCopyEnabled('x.glb', 'step,glb'), true);
  assert.equal(serverCopyEnabled('x.gltf', 'step,glb'), false);
```

**Skipping the browser.** In `scripts/tests/serverCopy.test.mjs`, replace this text (it occurs once):

```js
    for (const name of ['d.glb', 'f.pdf', 'g.sldprt']) {
      assert.equal(skipsBrowser(name, 300 * MIB, null), false, name);
    }
    for (const name of ['e.obj', 'e.stl', 'e.3mf', 'e.3dm']) {
```

with:

```js
    for (const name of ['f.pdf', 'g.sldprt']) {
      assert.equal(skipsBrowser(name, 300 * MIB, null), false, name);
    }
    for (const name of ['e.obj', 'e.stl', 'e.3mf', 'e.3dm', 'e.glb', 'e.gltf']) {
```

**The new rule.** In `scripts/tests/serverCopy.test.mjs`, replace this text (it occurs once):

```js
  assert.equal(copyPollStep(null, null, false, t, t + 1, L), 'show-failed');
});
```

with:

```js
  assert.equal(copyPollStep(null, null, false, t, t + 1, L), 'show-failed');
});

test('the server makes the copy only of a file that wants one, its format switched on', () => {
  const on = 'step,iges,brep,obj,glb,gltf';
  for (const name of ['d.glb', 'd.gltf', 'm.obj']) {
    assert.equal(serverMakesCopy(name, 100 * MIB, on), false, `${name} at 100 MiB keeps the browser's own copy`);
    assert.equal(serverMakesCopy(name, 100 * MIB + 1, on), true, `${name} over 100 MiB`);
    assert.equal(serverMakesCopy(name, 300 * MIB, 'step'), false, `${name} switched off`);
  }
  assert.equal(serverMakesCopy('a.step', 1, on), true, 'a STEP file at any size');
  assert.equal(serverMakesCopy('a.step', 1, 'glb'), false);
  assert.equal(serverMakesCopy('f.pdf', 300 * MIB, on), false);
  assert.equal(serverMakesCopy('d.glb', 300 * MIB, undefined), false);
});
```

**`modelLimits.test.mjs`.** `glb,gltf` was this test's example of a setting that switches nothing on; it now switches two formats on. In `scripts/tests/modelLimits.test.mjs`, replace this text (it occurs once):

```js
  for (const setting of [undefined, '', 'glb,gltf']) {
```

with:

```js
  for (const setting of [undefined, '', 'sldprt,rhino', '3dm']) {
```

In `scripts/tests/modelLimits.test.mjs`, replace this text (it occurs once):

```js
  assert.deepEqual(parseUploadLimits({ ...admin, largeModelFormats: ['brep', 'glb', 'step'] }).largeModelFormats, ['step', 'brep']);
```

with:

```js
  assert.deepEqual(parseUploadLimits({ ...admin, largeModelFormats: ['brep', 'sldprt', 'step'] }).largeModelFormats, ['step', 'brep']);
  assert.deepEqual(parseUploadLimits({ ...admin, largeModelFormats: ['gltf', 'brep', 'glb'] }).largeModelFormats, ['brep', 'glb', 'gltf']);
```

In `scripts/tests/modelLimits.test.mjs`, replace this text (it occurs once):

```js
  assert.equal(tooLargeMessage(uploadLimitsFor('someone@example.com', LIST, MESH)), '3D files can be up to 100 MB.');
});
```

with:

```js
  assert.equal(tooLargeMessage(uploadLimitsFor('someone@example.com', LIST, MESH)), '3D files can be up to 100 MB.');
});

test('GLB and glTF get the large limit only when switched on, and the message names them last', () => {
  const on = uploadLimitsFor('admin@example.com', LIST, 'step,iges,brep,obj,fbx,3mf,stl,ply,dae,3ds,glb,gltf');
  assert.deepEqual(on.largeModelFormats, ['step', 'iges', 'brep', 'obj', 'fbx', '3mf', 'stl', 'ply', 'dae', '3ds', 'glb', 'gltf']);
  for (const name of ['d.glb', 'd.GLB', 'd.gltf']) {
    assert.equal(modelLimitFor(name, on), LARGE_MODEL_BYTES, name);
    assert.equal(modelLimitFor(name, person), MAX_MODEL_BYTES, name);
  }
  assert.equal(
    tooLargeMessage(on),
    'STEP, IGES, BREP, OBJ, FBX, 3MF, STL, PLY, DAE, 3DS, GLB and glTF files can be up to 500 MB. Other 3D files can be up to 100 MB.'
  );
  const glbOnly = uploadLimitsFor('admin@example.com', LIST, 'glb');
  assert.equal(tooLargeMessage(glbOnly), 'GLB files can be up to 500 MB. Other 3D files can be up to 100 MB.');
  assert.equal(modelLimitFor('d.gltf', glbOnly), MAX_MODEL_BYTES);
});
```

- [ ] **Step 2: Run them and watch them fail**

Run: `node --test scripts/tests/serverCopy.test.mjs scripts/tests/modelLimits.test.mjs`
Expected: FAIL. `serverCopy.test.mjs` cannot load: `SyntaxError: The requested module '../../lib/serverCopy.ts' does not provide an export named 'GLTF_COPY_FORMATS'`. In `modelLimits.test.mjs`, 2 tests fail ("the limits answer is checked before it is trusted" and the new GLB test).

- [ ] **Step 3: The formats, the family and the rule**

**The doc comment.** In `lib/serverCopy.ts`, replace this text (it occurs once):

```ts
 * Two families:
 *   cad   STEP, IGES, BREP: copied at every size (spec 2026-12-13-step-server-copies-design.md)
 *   mesh  OBJ, FBX, 3MF, STL, PLY, DAE, 3DS, Rhino: copied only over MAX_MODEL_BYTES, the files a
 *         browser is never given (spec 2026-12-15-large-mesh-copies-design.md)
```

with:

```ts
 * Three families:
 *   cad   STEP, IGES, BREP: copied at every size (spec 2026-12-13-step-server-copies-design.md)
 *   mesh  OBJ, FBX, 3MF, STL, PLY, DAE, 3DS, Rhino: copied only over MAX_MODEL_BYTES, the files a
 *         browser is never given (spec 2026-12-15-large-mesh-copies-design.md)
 *   gltf  GLB, glTF: as mesh, only over MAX_MODEL_BYTES; the copy is the browser's own tidy-up, made
 *         on the server, and keeps the Parts panel (spec 2026-12-18-large-glb-copies-design.md)
```

**The list and the family type.** In `lib/serverCopy.ts`, replace this text (it occurs once):

```ts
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
```

with:

```ts
/** GLB and glTF: their copy is lib/model/optimizeGlb.ts run by the worker (copy-worker/gltf/). */
export const GLTF_COPY_FORMATS = ['glb', 'gltf'] as const;
export type GltfCopyFormat = (typeof GLTF_COPY_FORMATS)[number];
export type ServerCopyFormat = OcctFormat | MeshCopyFormat | GltfCopyFormat;
export type CopyFamily = 'cad' | 'mesh' | 'gltf';

/** Every server-copy format, in the order messages name them. */
export const SERVER_COPY_FORMAT_ORDER: readonly ServerCopyFormat[] = ['step', 'iges', 'brep', ...MESH_COPY_FORMATS, ...GLTF_COPY_FORMATS];

const MESH_SET: ReadonlySet<string> = new Set(MESH_COPY_FORMATS);
const GLTF_SET: ReadonlySet<string> = new Set(GLTF_COPY_FORMATS);

/** 'a.stp' → 'step', 'b.igs' → 'iges', 'c.brep' → 'brep', 'd.OBJ' → 'obj', 'e.glb' → 'glb', …; null for anything else. */
export function serverCopyFormatOf(filename: string): ServerCopyFormat | null {
  const occt = occtFormatOf(filename);
  if (occt) return occt;
  const ext = extensionOf(filename);
  if (MESH_SET.has(ext)) return ext as MeshCopyFormat;
  return GLTF_SET.has(ext) ? (ext as GltfCopyFormat) : null;
}
```

**The family, and who wants a copy.** In `lib/serverCopy.ts`, replace this text (it occurs once):

```ts
  return MESH_SET.has(format) ? 'mesh' : 'cad';
}

/**
 * Whether this file gets a server copy at all: every STEP / IGES / BREP file, and a mesh-format file
 * over MAX_MODEL_BYTES. The one question the viewer, the uploader and the start route ask.
 */
```

with:

```ts
  if (MESH_SET.has(format)) return 'mesh';
  return GLTF_SET.has(format) ? 'gltf' : 'cad';
}

/**
 * Whether this file gets a server copy at all: every STEP / IGES / BREP file, and a mesh-format, GLB or
 * glTF file over MAX_MODEL_BYTES. The one question the viewer, the uploader and the start route ask.
 */
```

**`serverMakesCopy`.** In `lib/serverCopy.ts`, replace this text (it occurs once):

```ts
export const COPY_CLAIM_PREFIX = 'copy:';
```

with:

```ts
/**
 * Whether the server, not the browser, makes this file's viewing copy: its format is switched on and the file
 * wants a copy (wantsServerCopy). The variant route refuses the browser's own copy only then: a GLB of 100 MiB
 * or less keeps the browser's tidy-up while `glb` is switched on. Server-only, as serverCopyEnabled.
 */
export function serverMakesCopy(
  filename: string,
  fileSize: number,
  value: string | undefined = process.env.SERVER_COPY_FORMATS
): boolean {
  return serverCopyEnabled(filename, value) && wantsServerCopy(filename, fileSize);
}

export const COPY_CLAIM_PREFIX = 'copy:';
```

**`noCopyOutcome`'s comment.** In `lib/serverCopy.ts`, replace this text (it occurs once):

```ts
 * A STEP / IGES / BREP file always fails: the browser cannot convert it at this size. A mesh-format
 * file is decided by what the route said:
```

with:

```ts
 * A STEP / IGES / BREP file always fails: the browser cannot convert it at this size. A mesh-format,
 * GLB or glTF file is decided by what the route said:
```

**Display names.** In `lib/modelLimits.ts`, replace this text (it occurs once):

```ts
  obj: 'OBJ', fbx: 'FBX', '3mf': '3MF', stl: 'STL', ply: 'PLY', dae: 'DAE', '3ds': '3DS', '3dm': 'Rhino',
};
```

with:

```ts
  obj: 'OBJ', fbx: 'FBX', '3mf': '3MF', stl: 'STL', ply: 'PLY', dae: 'DAE', '3ds': '3DS', '3dm': 'Rhino',
  glb: 'GLB', gltf: 'glTF',
};
```

In `lib/modelLimits.ts`, replace this text (it occurs once):

```ts
 * DAE, 3DS; Rhino is ignored there until its route is built): a file that large never opens in a
```

with:

```ts
 * DAE, 3DS, and from 2b-C GLB and glTF; Rhino is ignored there until its route is built): a file that large never opens in a
```

**The variant route.** In `app/api/files/[id]/variant/route.ts`, replace this text (it occurs once):

```ts
import { serverCopyEnabled } from '@/lib/serverCopy';
```

with:

```ts
import { serverMakesCopy } from '@/lib/serverCopy';
```

In `app/api/files/[id]/variant/route.ts`, replace this text (it occurs once):

```ts
  // While the server makes this format's copies (lib/serverCopy.ts), the browser no longer keeps its
  // own: a tab opened before that was switched on must not attach one either.
  if (serverCopyEnabled(file.filename)) {
```

with:

```ts
  // While the server makes this file's copy (lib/serverCopy.ts), the browser no longer keeps its own: a
  // tab opened before that was switched on must not attach one either. Only for a file that gets a server
  // copy: a GLB of 100 MiB or less keeps the uploader's tidy-up while `glb` is switched on.
  if (serverMakesCopy(file.filename, Number(file.fileSize))) {
```

(A STEP, IGES or BREP file wants a copy at every size, so for those the route refuses exactly as before. The mesh formats never reach this line: `producesViewerVariant` is false for them.)

**The uploader's comment.** In `lib/useUpload.ts`, replace this text (it occurs once):

```ts
  // A server viewing copy (lib/serverCopy.ts): every STEP / IGES / BREP file, and an OBJ, FBX, 3MF, STL,
  // PLY, DAE, 3DS or Rhino file over 100 MB. Started now so it is usually ready before anyone opens the
```

with:

```ts
  // A server viewing copy (lib/serverCopy.ts): every STEP / IGES / BREP file, and an OBJ, FBX, 3MF, STL,
  // PLY, DAE, 3DS, Rhino, GLB or glTF file over 100 MB. Started now so it is usually ready before anyone opens the
```

(The uploader's own tidy-up already stops at 100 MiB: `shouldOptimize` in `lib/model/runOptimize.ts` uses `MAX_OPTIMIZE_BYTES`, 100 MiB, so a bigger GLB is uploaded as it is and its copy is asked for here. No code change.)

- [ ] **Step 4: Run them and watch them pass**

Run: `node --test scripts/tests/serverCopy.test.mjs scripts/tests/modelLimits.test.mjs`
Expected: `ℹ fail 0`; every test in both files passes.

Run: `npm test`
Expected: `ℹ pass 1755`, `ℹ fail 0`.

Run: `npx tsc --noEmit -p .`
Expected: no output, exit 0.

- [ ] **Step 5: Check the routes in the PGlite harness (outside the repo, never committed)**

The harness at `~/Desktop/stiko-large-samples/mesh-copy-harness/` runs Stiko's route handlers against an in-memory Postgres; its `setup.mjs` points `REPO` at this worktree. If the folder is missing, skip this step and say so in the task report. Its existing test "GLB and glTF are not copied: 400" now describes old behaviour.

In `~/Desktop/stiko-large-samples/mesh-copy-harness/mesh.test.mjs`, replace this text (it occurs once):

```js
test('GLB and glTF are not copied: 400', async () => {
  await insertFile('g1', { filename: 'a.glb', storage_key: 'k/g1/a.glb', file_size: 300 * MIB });
  assert.equal((await start('g1')).status, 400);
});
```

with:

```js
test('GLB and glTF, switched off: 503 disabled (2b-C makes them server-copy formats)', async () => {
  await insertFile('g1', { filename: 'a.glb', storage_key: 'k/g1/a.glb', file_size: 300 * MIB });
  const { status, body } = await start('g1');
  assert.equal(status, 503);
  assert.equal(body.reason, 'disabled');
});
```

Create `~/Desktop/stiko-large-samples/mesh-copy-harness/variant.test.mjs` with exactly this content:

```js
import { test, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { REPO, baseEnv, freshDb, insertFile, signIn } from './setup.mjs';

// The variant route (app/api/files/[id]/variant/route.ts) refuses the browser's own copy only while the
// server makes this file's copy: its format is switched on AND the file wants a server copy (lib/serverCopy.ts).
const MIB = 1024 * 1024;
let POST;
before(async () => {
  await freshDb();
  signIn('u1', { canUpload: true, role: 'editor' });
  ({ POST } = await import(`${REPO}/app/api/files/[id]/variant/route.ts`));
});
beforeEach(() => {
  baseEnv();
  process.env.SERVER_COPY_FORMATS = 'step,iges,brep,glb,gltf';
});

async function sign(id, size = 500) {
  const res = await POST(new Request(`https://app.stiko.design/api/files/${id}/variant`, {
    method: 'POST', body: JSON.stringify({ size }), headers: { 'Content-Type': 'application/json' },
  }), { params: { id } });
  return { status: res.status, body: await res.json() };
}

const glb = (id, mib) => insertFile(id, { filename: 'model.glb', storage_key: `k/${id}/model.glb`, file_size: mib * MIB });

test('glb switched on: a GLB of 100 MiB or less still gets the browser tidy-up', async () => {
  await glb('g1', 50);
  const { status, body } = await sign('g1');
  assert.equal(status, 200);
  assert.ok(body.url.includes('k/g1/model.optimized.glb'), body.url);
  await insertFile('g2', { filename: 'edge.glb', storage_key: 'k/g2/edge.glb', file_size: 100 * MIB });
  assert.equal((await sign('g2')).status, 200);
});

test('glb switched on: a GLB over 100 MiB is the server copy\'s', async () => {
  await insertFile('g3', { filename: 'big.glb', storage_key: 'k/g3/big.glb', file_size: 100 * MIB + 1 });
  assert.deepEqual(await sign('g3'), { status: 403, body: { error: 'The server makes this copy' } });
});

test('glb switched off: a big GLB is not refused', async () => {
  process.env.SERVER_COPY_FORMATS = 'step,iges,brep';
  await glb('g4', 300);
  assert.notEqual((await sign('g4')).status, 403);
});

test('a STEP file is refused at every size while step is switched on, as before', async () => {
  await insertFile('s1', { file_size: 1000 });
  assert.deepEqual(await sign('s1'), { status: 403, body: { error: 'The server makes this copy' } });
});
```

Create `~/Desktop/stiko-large-samples/mesh-copy-harness/gltf.test.mjs` with exactly this content:

```js
import { test, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { REPO, baseEnv, freshDb, insertFile, row, signIn, workerCalls } from './setup.mjs';

// The start route for GLB and glTF (piece 2b-C): over 100 MiB and switched on, claimed and sent to the worker.
const MIB = 1024 * 1024;
let POST;
before(async () => {
  await freshDb();
  baseEnv();
  signIn();
  ({ POST } = await import(`${REPO}/app/api/files/[id]/server-copy/route.ts`));
});
beforeEach(() => {
  process.env.SERVER_COPY_FORMATS = 'step,iges,brep,glb,gltf';
});

async function start(id) {
  const res = await POST(new Request(`https://app.stiko.design/api/files/${id}/server-copy`, { method: 'POST' }), { params: { id } });
  return { status: res.status, body: await res.json() };
}
const callsFor = (id) => workerCalls.filter((c) => c.body.fileId === id);

test('a big GLB and a big glTF are claimed and sent under their own names', async () => {
  for (const [id, filename] of [['b1', 'plant.glb'], ['b2', 'plant.gltf']]) {
    await insertFile(id, { filename, storage_key: `k/${id}/${filename}`, file_size: 100 * MIB + 1 });
    const { status, body } = await start(id);
    assert.equal(status, 200, filename);
    assert.deepEqual(body, { conversionStatus: 'processing', convertedStorageKey: null });
    assert.match((await row(id)).conversion_job_id, /^copy:1:/);
    assert.equal(callsFor(id)[0].body.filename, filename);
  }
});

test('a GLB of 100 MiB or less gets no server copy: 400', async () => {
  await insertFile('s1', { filename: 'small.glb', storage_key: 'k/s1/small.glb', file_size: 100 * MIB });
  assert.equal((await start('s1')).status, 400);
  assert.equal(callsFor('s1').length, 0);
});

test('glb switched on, gltf not: a big glTF is disabled', async () => {
  process.env.SERVER_COPY_FORMATS = 'step,glb';
  await insertFile('t1', { filename: 'x.gltf', storage_key: 'k/t1/x.gltf', file_size: 300 * MIB });
  const { status, body } = await start('t1');
  assert.equal(status, 503);
  assert.equal(body.reason, 'disabled');
});
```

Run: `(cd ~/Desktop/stiko-large-samples/mesh-copy-harness && node --import ./register.mjs --test callback.test.mjs mesh.test.mjs start.test.mjs variant.test.mjs gltf.test.mjs)`
Expected: `ℹ tests 38`, `ℹ pass 38`, `ℹ fail 0`. (Before Step 3, `variant.test.mjs` has 1 failure: the 50 MiB GLB is refused with 403.)

- [ ] **Step 6: Commit**

```bash
git add lib/serverCopy.ts lib/modelLimits.ts "app/api/files/[id]/variant/route.ts" lib/useUpload.ts \
  scripts/tests/serverCopy.test.mjs scripts/tests/modelLimits.test.mjs
git commit -m "$(cat <<'EOF'
feat(server-copy): GLB and glTF over 100 MiB get server copies; the variant route keeps small GLBs' tidy-up

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
EOF
)"
```

### Task 4: The worker's GLB and glTF route, `build_gltf.mjs`

The command `copy_core.py` will run for a `.glb` or `.gltf` file (Task 5). `gltf_copy.mjs` does the work: read and refuse, `optimizeGlb` with the part line, the `stikoParts` record, lossless meshopt. `build_gltf.mjs` is the command around it, with the mesh route's exit codes: 0 written (one JSON line of counts), 2 refused or unreadable (a verdict), 3 nothing to draw (a verdict), 64 usage; any other exit, a crash or running out of memory included, is transient. A failure in `optimizeGlb` or the writer exits 1, never 2, so running out of memory is retried and never becomes a permanent verdict.

Refusals, each a fixed word on stderr after `refused: `: `not-gltf` (not glTF 2.0, a bad GLB header, JSON that does not parse), `external` (a buffer or image that is not a `data:` URI), `extension` (any required extension but `EXT_meshopt_compression`: Draco and KTX2, which the viewer cannot decode either, and `KHR_mesh_quantization` and `EXT_mesh_gpu_instancing`; see Decisions), `too-long` (a `.gltf` past V8's string limit, about 512 MiB).

**Files:**
- Create: `copy-worker/gltf/gltf_copy.mjs`, `copy-worker/gltf/build_gltf.mjs`
- Test: `copy-worker/gltf/tests/build_gltf.test.mjs`

**Interfaces:**
- Consumes: `optimizeGlb(input, { partsLine })` (Task 2), `PARTS_LINE`, `droppedPartsExtras`, `droppedPartsOf` (Task 2, `lib/model/glbCopy.ts`), `PART_MARKER` (`lib/model/partTree.ts`, existing).
- Produces:
  - `node --max-old-space-size=24576 copy-worker/gltf/build_gltf.mjs <in.glb|in.gltf> <out.glb> [--parts-line N]`. On exit 0, stdout's last line is JSON with exactly the numeric keys `parts`, `droppedParts`, `primitivesBefore`, `primitives`, `triangles`, `lineIndices`, `glbBytes`, `seconds`, `peakRssGiB`. `--parts-line` is for tests; `copy_core.py` never passes it.
  - `copy-worker/gltf/gltf_copy.mjs`: `class Refused extends Error { reason }`, `glbJson(bytes)`, `refusal(json): string | null`, `plainGlb(path): Promise<Uint8Array>`, `copyOf(input, { partsLine? }): Promise<{ glb: Uint8Array | null, counts }>`.
  - The copy: `EXT_meshopt_compression` required; part markers when the file has `PARTS_LINE` parts or fewer; otherwise no markers and `stikoParts: { dropped: true, count }` in the default scene's extras. No `stikoCopy`.

- [ ] **Step 1: Write the failing test**

Create `copy-worker/gltf/tests/build_gltf.test.mjs` with exactly this content:

```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Document, NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS, EXTMeshoptCompression } from '@gltf-transform/extensions';
import { MeshoptDecoder, MeshoptEncoder } from 'meshoptimizer';
import { droppedPartsOf } from '../../../lib/model/glbCopy.ts';
import { PART_MARKER } from '../../../lib/model/partTree.ts';

const SCRIPT = fileURLToPath(new URL('../build_gltf.mjs', import.meta.url));
// A 2 × 2 PNG of four colours. Not one colour: optimizeGlb's prune turns a single-colour texture into a factor.
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAFklEQVR4nGOQk4v6/wyIGeSeARlADABIYAl1iERAQQAAAABJRU5ErkJggg==', 'base64');
const SECRET = 'secret-part-name';

await MeshoptDecoder.ready;
await MeshoptEncoder.ready;
const io = new NodeIO().registerExtensions(ALL_EXTENSIONS)
  .registerDependencies({ 'meshopt.decoder': MeshoptDecoder, 'meshopt.encoder': MeshoptEncoder });

/** `parts` named parts (the first named SECRET), each two triangles under its own node, sharing one textured material. */
function partsDoc(parts, { texture = false } = {}) {
  const doc = new Document();
  const buffer = doc.createBuffer();
  const material = doc.createMaterial('paint').setBaseColorFactor([0.8, 0.3, 0.2, 1]);
  if (texture) material.setBaseColorTexture(doc.createTexture('skin').setImage(new Uint8Array(PNG)).setMimeType('image/png'));
  const scene = doc.createScene('s');
  for (let p = 0; p < parts; p++) {
    const x = p * 2;
    const prim = doc.createPrimitive()
      .setAttribute('POSITION', doc.createAccessor().setType('VEC3').setBuffer(buffer)
        .setArray(new Float32Array([x, 0, 0, x + 1, 0, 0, x + 1, 1, 0, x, 1, 0])))
      .setAttribute('TEXCOORD_0', doc.createAccessor().setType('VEC2').setBuffer(buffer)
        .setArray(new Float32Array([0, 0, 1, 0, 1, 1, 0, 1])))
      .setIndices(doc.createAccessor().setType('SCALAR').setBuffer(buffer).setArray(new Uint16Array([0, 1, 2, 0, 2, 3])))
      .setMaterial(material);
    const name = p === 0 ? SECRET : `part_${p}`;
    scene.addChild(doc.createNode(name).setMesh(doc.createMesh(name).addPrimitive(prim)));
  }
  return doc;
}

/** A GLB made by hand from `json` and `bin`, for inputs glTF Transform will not write. */
function glbOf(json, bin = Buffer.alloc(0)) {
  const text = Buffer.from(JSON.stringify(json));
  const jsonChunk = Buffer.concat([text, Buffer.alloc((4 - (text.length % 4)) % 4, 0x20)]);
  const binChunk = Buffer.concat([bin, Buffer.alloc((4 - (bin.length % 4)) % 4)]);
  const chunk = (type, data) => {
    const head = Buffer.alloc(8);
    head.writeUInt32LE(data.length, 0);
    head.writeUInt32LE(type, 4);
    return Buffer.concat([head, data]);
  };
  const body = Buffer.concat([chunk(0x4e4f534a, jsonChunk), ...(bin.length ? [chunk(0x004e4942, binChunk)] : [])]);
  const header = Buffer.alloc(12);
  header.write('glTF', 0, 'latin1');
  header.writeUInt32LE(2, 4);
  header.writeUInt32LE(12 + body.length, 8);
  return Buffer.concat([header, body]);
}

/** The document as a .gltf whose buffers and images are data: URIs; `edit` may change the JSON first. */
async function gltfText(doc, edit = () => {}) {
  const { json, resources } = await io.writeJSON(doc);
  for (const item of [...(json.buffers ?? []), ...(json.images ?? [])]) {
    if (item.uri) item.uri = `data:application/octet-stream;base64,${Buffer.from(resources[item.uri]).toString('base64')}`;
  }
  edit(json);
  return JSON.stringify(json);
}

/** The document as GLB JSON + BIN, so a test can edit the JSON and pack it again (glbOf). */
async function glbParts(doc) {
  const glb = Buffer.from(await io.writeBinary(doc));
  const length = glb.readUInt32LE(12);
  const json = JSON.parse(glb.subarray(20, 20 + length).toString('utf8'));
  const bin = glb.subarray(20 + length + 8);
  return { json, bin };
}

function run(name, data, ...args) {
  const dir = mkdtempSync(join(tmpdir(), 'build-gltf-'));
  try {
    const src = join(dir, name);
    writeFileSync(src, data);
    const out = join(dir, 'copy.glb');
    const p = spawnSync(process.execPath, [SCRIPT, src, out, ...args], { encoding: 'utf8' });
    let copy = null;
    try {
      copy = readFileSync(out);
    } catch {}
    return { status: p.status, stdout: p.stdout, stderr: p.stderr, copy };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

async function opened(copy) {
  const doc = await io.readBinary(new Uint8Array(copy));
  const nodes = doc.getRoot().listNodes();
  const triangles = nodes.reduce((sum, node) => sum + (node.getMesh()?.listPrimitives() ?? [])
    .reduce((s, p) => s + (p.getIndices()?.getCount() ?? p.getAttribute('POSITION').getCount()) / 3, 0), 0);
  return {
    doc,
    markers: nodes.filter((node) => node.getExtras()[PART_MARKER] === true).length,
    dropped: droppedPartsOf((doc.getRoot().getDefaultScene() ?? doc.getRoot().listScenes()[0]).getExtras()),
    required: doc.getRoot().listExtensionsRequired().map((e) => e.extensionName),
    triangles,
  };
}

const counts = (stdout) => JSON.parse(stdout.trim().split('\n').at(-1));

test('a GLB under the part line keeps its parts, compressed losslessly with meshopt', async () => {
  const r = run('in.glb', await io.writeBinary(partsDoc(5)));
  assert.equal(r.status, 0, r.stderr);
  const c = counts(r.stdout);
  assert.equal(c.parts, 5);
  assert.equal(c.droppedParts, 0);
  assert.equal(c.triangles, 10);
  assert.equal(c.glbBytes, r.copy.length);
  const copy = await opened(r.copy);
  assert.equal(copy.markers, 5);
  assert.equal(copy.dropped, null);
  assert.deepEqual(copy.required, ['EXT_meshopt_compression']);
  assert.equal(copy.triangles, 10);
});

test('over the part line the copy has no parts and its scene says how many it dropped', async () => {
  const r = run('in.glb', await io.writeBinary(partsDoc(5)), '--parts-line', '4');
  assert.equal(r.status, 0, r.stderr);
  assert.equal(counts(r.stdout).droppedParts, 5);
  assert.equal(counts(r.stdout).parts, 0);
  const copy = await opened(r.copy);
  assert.equal(copy.markers, 0);
  assert.deepEqual(copy.dropped, { dropped: true, count: 5 });
  assert.equal(copy.triangles, 10);
  assert.equal(copy.doc.getRoot().listMeshes().length, 1, 'joined across parts: one draw call for the one material');
});

test('a .gltf with data: URIs is copied, its image bytes kept', async () => {
  const r = run('in.gltf', await gltfText(partsDoc(3, { texture: true })));
  assert.equal(r.status, 0, r.stderr);
  const copy = await opened(r.copy);
  assert.equal(copy.markers, 3);
  const images = copy.doc.getRoot().listTextures().map((t) => Buffer.from(t.getImage()));
  assert.deepEqual(images, [PNG]);
});

test('an input already compressed with meshopt is decoded, then copied', async () => {
  const doc = partsDoc(4);
  doc.createExtension(EXTMeshoptCompression).setRequired(true)
    .setEncoderOptions({ method: EXTMeshoptCompression.EncoderMethod.QUANTIZE });
  const r = run('in.glb', await io.writeBinary(doc));
  assert.equal(r.status, 0, r.stderr);
  const copy = await opened(r.copy);
  assert.equal(copy.markers, 4);
  assert.equal(copy.triangles, 8);
});

test('refused with exit 2: an external buffer, an external image, Draco, quantization, and not glTF', async () => {
  const external = await gltfText(partsDoc(2), (json) => { json.buffers[0].uri = 'model.bin'; });
  const { json, bin } = await glbParts(partsDoc(2, { texture: true }));
  const image = glbOf({ ...json, images: [{ uri: 'skin.png' }] }, bin);
  const draco = glbOf({ ...json, extensionsUsed: ['KHR_draco_mesh_compression'], extensionsRequired: ['KHR_draco_mesh_compression'] }, bin);
  const quantized = await gltfText(partsDoc(2), (j) => { j.extensionsUsed = ['KHR_mesh_quantization']; j.extensionsRequired = ['KHR_mesh_quantization']; });
  for (const [name, data, reason] of [
    ['in.gltf', external, 'external'], ['in.glb', image, 'external'], ['in.glb', draco, 'extension'],
    ['in.gltf', quantized, 'extension'], ['in.glb', Buffer.from('not a model at all'), 'not-gltf'],
    ['in.gltf', '{"asset":{"version":"1.0"}}', 'not-gltf'], ['in.gltf', '{ nope', 'not-gltf'],
  ]) {
    const r = run(name, data);
    assert.equal(r.status, 2, `${reason}: ${r.stderr}`);
    assert.equal(r.stderr, `refused: ${reason}\n`);
    assert.equal(r.copy, null);
  }
});

test('nothing to draw: exit 3', async () => {
  const doc = new Document();
  doc.createScene('s').addChild(doc.createNode(SECRET));
  const r = run('in.glb', await io.writeBinary(doc));
  assert.equal(r.status, 3, r.stderr);
  assert.equal(r.stderr, 'no displayable geometry\n');
});

test('usage: exit 64', () => {
  for (const args of [[], ['only.glb'], ['in.obj', 'out.glb'], ['in.glb', 'out.glb', '--parts-line'], ['in.glb', 'out.glb', '--parts-line', 'x'], ['in.glb', 'out.glb', '--other', '3']]) {
    const p = spawnSync(process.execPath, [SCRIPT, ...args], { encoding: 'utf8' });
    assert.equal(p.status, 64, args.join(' '));
  }
});

test('no name, path or file content in the output, whatever happens', async () => {
  const runs = [
    run('in.glb', await io.writeBinary(partsDoc(3))),
    run('in.glb', await io.writeBinary(partsDoc(3)), '--parts-line', '1'),
    run('in.gltf', await gltfText(partsDoc(2), (json) => { json.buffers[0].uri = `${SECRET}.bin`; })),
  ];
  for (const r of runs) {
    assert.ok(!`${r.stdout}${r.stderr}`.includes('secret'), `${r.stdout}${r.stderr}`);
    assert.ok(!`${r.stdout}${r.stderr}`.includes('build-gltf-'), 'no path');
  }
  const line = counts(runs[0].stdout);
  for (const value of Object.values(line)) assert.equal(typeof value, 'number');
});
```

- [ ] **Step 2: Run it and watch it fail**

Run: `node --test copy-worker/gltf/tests/build_gltf.test.mjs`
Expected: FAIL. `ℹ tests 8`, `ℹ pass 0`, `ℹ fail 8`: `build_gltf.mjs` does not exist yet, so every run exits 1 with Node's "Cannot find module".

- [ ] **Step 3: Write the route**

Create `copy-worker/gltf/gltf_copy.mjs` with exactly this content:

```js
// The GLB and glTF route's copy (build_gltf.mjs runs it): the browser's own tidy-up, lib/model/optimizeGlb.ts,
// made on the server. Spec: docs/superpowers/specs/2026-12-18-large-glb-copies-design.md.
//   1. Read. A .glb as its bytes; a .gltf through glTF Transform's NodeIO (its data: buffers and images) and
//      written out as GLB bytes. An input already using EXT_meshopt_compression is decoded first, and one with
//      several buffers has them made one: optimizeGlb reads a plain GLB only. Refused (Refused): a file that is
//      not glTF 2.0, one that needs a buffer or image outside itself, and one requiring any extension but
//      EXT_meshopt_compression (Draco and KTX2, which the viewer cannot decode either, and quantization or GPU
//      instancing, which optimizeGlb refuses to keep).
//   2. Tidy up. optimizeGlb stamps a part marker on each named part. With more parts than the part line
//      (PARTS_LINE, lib/model/glbCopy.ts) it tidies the file as one without parts, and the scene records
//      stikoParts { dropped: true, count }.
//   3. Compress. EXT_meshopt_compression on the original floats, no quantization (lossless), as
//      copy-worker/mesh/scene_to_glb.mjs does.
// The copy carries no stikoCopy extras: to the viewer it is a plain GLB.
import { readFileSync } from 'node:fs';
import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS, EXTMeshoptCompression } from '@gltf-transform/extensions';
import { unpartition } from '@gltf-transform/functions';
import { MeshoptDecoder, MeshoptEncoder } from 'meshoptimizer';
import { optimizeGlb } from '../../lib/model/optimizeGlb.ts';
import { PARTS_LINE, droppedPartsExtras } from '../../lib/model/glbCopy.ts';

const MESHOPT = 'EXT_meshopt_compression';

/** A file this route does not copy. `reason` is a fixed word, never text from the file. */
export class Refused extends Error {
  constructor(reason) {
    super(reason);
    this.name = 'Refused';
    this.reason = reason;
  }
}

/** The JSON chunk of a GLB, parsed. Refused('not-gltf') for anything that is not a GLB 2.0. */
export function glbJson(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.byteLength < 20 || view.getUint32(0, true) !== 0x46546c67 || view.getUint32(4, true) !== 2) throw new Refused('not-gltf');
  const length = view.getUint32(12, true);
  if (view.getUint32(16, true) !== 0x4e4f534a || 20 + length > bytes.byteLength) throw new Refused('not-gltf');
  try {
    return JSON.parse(Buffer.from(bytes.buffer, bytes.byteOffset + 20, length).toString('utf8'));
  } catch {
    throw new Refused('not-gltf');
  }
}

/** Why this route does not copy a file with this glTF JSON, or null when it does. */
export function refusal(json) {
  if (typeof json?.asset?.version !== 'string' || !json.asset.version.startsWith('2.')) return 'not-gltf';
  const outside = (item) => typeof item?.uri === 'string' && !item.uri.startsWith('data:');
  if ((json.buffers ?? []).some(outside) || (json.images ?? []).some(outside)) return 'external';
  if ((json.extensionsRequired ?? []).some((name) => name !== MESHOPT)) return 'extension';
  return null;
}

const io = () => new NodeIO().registerExtensions(ALL_EXTENSIONS)
  .registerDependencies({ 'meshopt.decoder': MeshoptDecoder, 'meshopt.encoder': MeshoptEncoder });

/** The bytes' own ArrayBuffer when they fill it (readFileSync's, for a big file), else a copy. */
const arrayBufferOf = (bytes) => (bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength
  ? bytes.buffer
  : bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));

/** The file at `path` (.glb or .gltf) as the plain GLB optimizeGlb reads: a .glb as it is when it already is one. */
export async function plainGlb(path) {
  const gltf = /\.gltf$/i.test(path);
  let json;
  let bytes = null;
  if (gltf) {
    let text;
    try {
      text = readFileSync(path, 'utf8');
    } catch (error) {
      if (error?.code === 'ERR_STRING_TOO_LONG') throw new Refused('too-long'); // over V8's ~512 MiB string
      throw error;
    }
    try {
      json = JSON.parse(text);
    } catch {
      throw new Refused('not-gltf');
    }
  } else {
    bytes = readFileSync(path);
    json = glbJson(bytes);
  }
  const why = refusal(json);
  if (why) throw new Refused(why);
  if (!gltf && !(json.extensionsUsed ?? []).includes(MESHOPT) && (json.buffers ?? []).length <= 1) return bytes;
  await MeshoptDecoder.ready;
  const doc = gltf ? await io().readJSON({ json, resources: {} }) : await io().readBinary(bytes);
  for (const extension of doc.getRoot().listExtensionsUsed()) if (extension.extensionName === MESHOPT) extension.dispose();
  await doc.transform(unpartition());
  return io().writeBinary(doc);
}

/**
 * The copy of `input` (plainGlb's bytes): { glb, counts }, or { glb: null, counts } when it draws nothing.
 * counts are numbers only. partsLine: PARTS_LINE; the tests give a smaller one.
 */
export async function copyOf(input, { partsLine = PARTS_LINE } = {}) {
  const { buffer, stats } = await optimizeGlb(arrayBufferOf(input), { partsLine });
  const dropped = stats.before.parts > partsLine;
  const counts = {
    parts: stats.after.parts,
    droppedParts: dropped ? stats.before.parts : 0,
    primitivesBefore: stats.before.primitives,
    primitives: stats.after.primitives,
    triangles: stats.after.triangles,
    lineIndices: stats.after.lineIndices,
  };
  if (stats.after.primitives === 0) return { glb: null, counts };
  await MeshoptEncoder.ready;
  const doc = await io().readBinary(new Uint8Array(buffer));
  if (dropped) {
    const scene = doc.getRoot().getDefaultScene() ?? doc.getRoot().listScenes()[0];
    scene.setExtras({ ...scene.getExtras(), ...droppedPartsExtras(stats.before.parts) });
  }
  doc.createExtension(EXTMeshoptCompression).setRequired(true)
    .setEncoderOptions({ method: EXTMeshoptCompression.EncoderMethod.QUANTIZE });
  return { glb: await io().writeBinary(doc), counts };
}
```

Create `copy-worker/gltf/build_gltf.mjs` with exactly this content:

```js
// The copy worker's GLB and glTF route (copy_core.py runs it):
//   node --max-old-space-size=24576 build_gltf.mjs <in.glb|in.gltf> <out.glb> [--parts-line N]
// What the copy is: gltf_copy.mjs. --parts-line is for tests only; copy_core.py never passes it.
// exit 0: copy written, one JSON line of counts on stdout; 2: refused or unreadable; 3: nothing to draw;
// 64: usage. Any other exit (a crash, out of memory) is transient for the worker.
// The output never holds a name, a path or file content: console output is silenced (glTF Transform logs
// through it), and errors are reported by class or by a fixed word only, including an error nothing here
// catches (below).
import { writeFileSync } from 'node:fs';

for (const key of ['log', 'info', 'warn', 'error', 'debug']) console[key] = () => {};
// As in mesh/build_mesh.mjs: an error that escapes every try block would make Node print its message and
// stack, which can quote the file. Only a fixed line with the class goes out, and the exit is 1: a crash.
const errorClass = (error) => (typeof error?.name === 'string' && /^\w{1,64}$/.test(error.name) ? error.name : 'Error');
process.on('uncaughtException', (error) => {
  process.stderr.write(`uncaught exception: ${errorClass(error)}\n`);
  process.exit(1);
});
process.on('unhandledRejection', (reason) => {
  process.stderr.write(`unhandled rejection: ${errorClass(reason)}\n`);
  process.exit(1);
});
const [src, dst, flag, value] = process.argv.slice(2);
if (!src || !dst || !/\.(glb|gltf)$/i.test(src) || (flag !== undefined && (flag !== '--parts-line' || !/^\d+$/.test(value ?? '')))) {
  process.stderr.write('usage: build_gltf.mjs <in.glb|in.gltf> <out.glb> [--parts-line N]\n');
  process.exit(64);
}

const { Refused, copyOf, plainGlb } = await import('./gltf_copy.mjs');
const started = Date.now();
let input;
try {
  input = await plainGlb(src);
} catch (error) {
  // A verdict on the file: a refusal names its fixed reason; a file glTF Transform cannot read, its class.
  process.stderr.write(error instanceof Refused ? `refused: ${error.reason}\n` : `unreadable: ${errorClass(error)}\n`);
  process.exit(2);
}
let copy;
try {
  copy = await copyOf(input, flag ? { partsLine: Number(value) } : {});
  if (copy.glb) writeFileSync(dst, copy.glb);
} catch (error) {
  // Not a verdict: running out of memory ends here too, and the worker retries a crash.
  process.stderr.write(`writer failed: ${errorClass(error)}\n`);
  process.exit(1);
}
if (!copy.glb) {
  process.stderr.write('no displayable geometry\n');
  process.exit(3);
}
process.stdout.write(`${JSON.stringify({
  ...copy.counts,
  glbBytes: copy.glb.byteLength,
  seconds: (Date.now() - started) / 1000,
  peakRssGiB: +(process.resourceUsage().maxRSS / 2 ** 20).toFixed(2),
})}\n`);
```

- [ ] **Step 4: Run it and watch it pass**

Run: `node --test copy-worker/gltf/tests/build_gltf.test.mjs`
Expected: `ℹ tests 8`, `ℹ pass 8`, `ℹ fail 0`.

Run: `npx tsc --noEmit -p .`
Expected: no output, exit 0 (the `.mjs` files are not type-checked; this checks nothing else moved).

- [ ] **Step 5: Commit**

```bash
git add copy-worker/gltf/gltf_copy.mjs copy-worker/gltf/build_gltf.mjs copy-worker/gltf/tests/build_gltf.test.mjs
git commit -m "$(cat <<'EOF'
feat(copy-worker): build_gltf.mjs, the GLB and glTF copy: the browser's own tidy-up, made on the server

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
EOF
)"
```

### Task 5: The worker sends `.glb` and `.gltf` to `build_gltf.mjs`; the image carries the route

`copy_core.py` routes `.glb` and `.gltf` to `build_gltf.mjs` with the mesh route's heap (24 GiB), time limit (720 s) and exit handling. Its output cap is the original's size, not `MAX_OUTPUT_BYTES` (400 MiB): a texture-heavy GLB's copy cannot shrink (spec decision 6). The mesh gate takes `.glb` and `.gltf` too. The image gains `optimizeGlb.ts`, `glbCopy.ts` and the `gltf/` folder (`fastDedup.ts` came in Task 1).

**Files:**
- Modify: `copy-worker/copy_core.py`, `copy-worker/app.py`
- Test: `copy-worker/tests/test_copy_core.py`

**Interfaces:**
- Consumes: the `build_gltf.mjs` command and its counts line (Task 4).
- Produces (`copy-worker/copy_core.py`):
  - `GLTF_SCRIPT = HERE / 'gltf' / 'build_gltf.mjs'`, `GLTF_SUFFIXES = {'.glb', '.gltf'}`, `GLTF_COUNT_KEYS` (the nine keys above).
  - `input_suffix('Plant.GLB') == '.glb'`, `input_suffix('n.gltf') == '.gltf'`.
  - `check_glb(glb, max_bytes=None)`: `max_bytes` None means `MAX_OUTPUT_BYTES`, read when called.
  - `mesh_counts(stdout, keys=MESH_COUNT_KEYS)`.
  - `run_gltf(src, glb, run=subprocess.run, node=NODE) -> dict`: verdicts `unreadable` (exit 2), `no displayable geometry` (exit 3), `timeout`; any other non-zero exit raises `RuntimeError` (transient). Logs `copy-worker: gltf copy {counts}`.
  - `convert(...)` returns `'gltf'` for them; `gate_file` copies them with `run_gltf` and compares with `compare_copy.mjs glb|gltf`.

- [ ] **Step 1: Write the failing tests**

**Suffixes.** In `copy-worker/tests/test_copy_core.py`, replace this text (it occurs once):

```python
    ('dir/x.stp', '.step'), ('e.sldprt', None), ('f.glb', None), ('.step', None), ('noext', None), ('', None),
```

with:

```python
    ('dir/x.stp', '.step'), ('e.sldprt', None), ('f.glb', '.glb'), ('.step', None), ('noext', None), ('', None),
```

In `copy-worker/tests/test_copy_core.py`, replace this text (it occurs once):

```python
    ('k.dae', '.dae'), ('l.3ds', '.3ds'), ('m.3dm', None), ('n.gltf', None),
```

with:

```python
    ('k.dae', '.dae'), ('l.3ds', '.3ds'), ('m.3dm', None), ('n.gltf', '.gltf'), ('Plant.GLB', '.glb'), ('.glb', None),
```

**The gate's fake runner builds with either script.** In `copy-worker/tests/test_copy_core.py`, replace this text (it occurs once):

```python
        if cmd[2] == str(copy_core.MESH_SCRIPT):
```

with:

```python
        if cmd[2] in (str(copy_core.MESH_SCRIPT), str(copy_core.GLTF_SCRIPT)):
```

**The gate takes GLB and glTF.** In `copy-worker/tests/test_copy_core.py`, replace this text (it occurs once):

```python
def test_the_gate_takes_mesh_files_only(tmp_path):
    assert copy_core.gate_file('part.step', b'x', tmp_path, run=gate_runner()) == {'name': 'part.step', 'error': 'not a mesh file this worker copies'}
```

with:

```python
def test_the_gate_takes_mesh_glb_and_gltf_files_only(tmp_path):
    assert copy_core.gate_file('part.step', b'x', tmp_path, run=gate_runner()) == {
        'name': 'part.step', 'error': 'not a mesh, GLB or glTF file this worker copies'}


@pytest.mark.parametrize('name,fmt', [('parts.glb', 'glb'), ('big.gltf', 'gltf')])
def test_a_gate_glb_or_gltf_file_is_copied_by_build_gltf_then_compared(tmp_path, name, fmt):
    calls = []
    line = copy_core.gate_file(name, b'glTF' + bytes(60), tmp_path, run=gate_runner(calls=calls))
    assert 'error' not in line and line['compare']['ok'] is True
    assert calls[0][0] == ['node', '--max-old-space-size=24576', str(copy_core.GLTF_SCRIPT),
                           str(tmp_path / ('input.' + fmt)), str(tmp_path / 'copy.glb')]
    assert calls[1][0][3:] == [fmt, str(tmp_path / ('input.' + fmt)), str(tmp_path / 'copy.glb')]


def test_a_gate_glb_copy_bigger_than_its_original_is_its_own_failed_line(tmp_path):
    # The fake build writes a 12-byte copy; this original is 11 bytes.
    assert copy_core.gate_file('tiny.glb', b'glTF' + bytes(7), tmp_path, run=gate_runner()) == {
        'name': 'tiny.glb', 'error': 'too_large_output'}
```

**The route.** In `copy-worker/tests/test_copy_core.py`, replace this text (it occurs once):

```python
def test_a_gate_with_no_files_does_not_pass():
    assert copy_core.gate_verdict([]) == {'gate': 'FAIL', 'files': 0, 'passed': 0, 'failed': 0, 'failing': []}
```

with:

```python
def test_a_gate_with_no_files_does_not_pass():
    assert copy_core.gate_verdict([]) == {'gate': 'FAIL', 'files': 0, 'passed': 0, 'failed': 0, 'failing': []}


# ---- The GLB and glTF route (gltf/build_gltf.mjs) ----

GLTF = ('.glb', '.gltf')
GLTF_COUNTS = ('{"parts":5,"droppedParts":0,"primitivesBefore":9,"primitives":5,"triangles":10,"lineIndices":0,'
               '"glbBytes":4000,"seconds":0.5,"peakRssGiB":0.2}\n')
MIB = 1024 * 1024


def gltf_runner(rc=0, copy_size=len(GLB), calls=None, stdout=GLTF_COUNTS):
    """A fake subprocess.run for build_gltf.mjs: rc 0 writes a GLB of copy_size bytes (sparse past its header)
    and prints the counts line; 'timeout' raises."""
    def run(cmd, **kw):
        if calls is not None:
            calls.append((cmd, kw))
        if rc == 'timeout':
            raise subprocess.TimeoutExpired(cmd=cmd, timeout=kw.get('timeout'))
        r = R(rc)
        if rc == 0:
            out = Path(cmd[-1])
            out.write_bytes(GLB)
            with open(out, 'r+b') as f:
                f.truncate(copy_size)
            r.stdout = stdout
        return r
    return run


@pytest.mark.parametrize('suffix', GLTF)
def test_a_glb_or_gltf_file_goes_to_build_gltf_and_nothing_else(tmp_path, suffix):
    calls = []
    src, glb = sized(tmp_path / ('input' + suffix), 300 * MIB), tmp_path / 'copy.glb'
    assert copy_core.convert(src, tmp_path, glb, run=gltf_runner(calls=calls)) == 'gltf'
    assert len(calls) == 1
    cmd, kw = calls[0]
    assert cmd == ['node', '--max-old-space-size=24576', str(copy_core.GLTF_SCRIPT), str(src), str(glb)]
    assert kw['timeout'] == 720


def test_a_glb_copy_may_be_as_big_as_its_original_even_over_400_mib(tmp_path):
    src = sized(tmp_path / 'input.glb', 500 * MIB)
    assert copy_core.convert(src, tmp_path, tmp_path / 'copy.glb', run=gltf_runner(copy_size=500 * MIB)) == 'gltf'


@pytest.mark.parametrize('suffix', GLTF)
def test_a_glb_copy_bigger_than_its_original_is_a_verdict(tmp_path, suffix):
    src = sized(tmp_path / ('input' + suffix), 150 * MIB)
    with pytest.raises(JobFailed, match='too_large_output'):
        copy_core.convert(src, tmp_path, tmp_path / 'copy.glb', run=gltf_runner(copy_size=150 * MIB + 1))


@pytest.mark.parametrize('rc,reason', [(2, 'unreadable'), (3, 'no displayable geometry'), ('timeout', 'timeout')])
def test_gltf_verdicts(tmp_path, rc, reason):
    src = sized(tmp_path / 'input.glb', 200 * MIB)
    with pytest.raises(JobFailed, match=reason):
        copy_core.convert(src, tmp_path, tmp_path / 'copy.glb', run=gltf_runner(rc=rc))


@pytest.mark.parametrize('rc', [1, -9, 64, 137])
def test_a_gltf_build_that_crashes_is_transient(tmp_path, rc):
    src = sized(tmp_path / 'input.gltf', 200 * MIB)
    with pytest.raises(RuntimeError) as e:
        copy_core.convert(src, tmp_path, tmp_path / 'copy.glb', run=gltf_runner(rc=rc))
    assert not isinstance(e.value, JobFailed)


def test_a_gltf_copy_that_is_not_a_glb_is_a_verdict(tmp_path):
    src = sized(tmp_path / 'input.glb', 200 * MIB)
    with pytest.raises(JobFailed, match='bad_glb'):
        copy_core.convert(src, tmp_path, tmp_path / 'copy.glb', run=mesh_runner(write_glb=b'nope'))


def test_the_gltf_route_logs_counts_and_no_names(tmp_path, capsys):
    secret = '{"parts":3,"droppedParts":0,"name":"secret-part-name","mode":"exact","triangles":7}\n'
    counts = copy_core.run_gltf(tmp_path / 'input.glb', tmp_path / 'copy.glb', run=gltf_runner(stdout=secret))
    out = capsys.readouterr().out
    assert counts == {'mode': 'exact', 'parts': 3, 'droppedParts': 0, 'triangles': 7}
    assert out == 'copy-worker: gltf copy {"mode": "exact", "parts": 3, "droppedParts": 0, "triangles": 7}\n'


def test_the_gltf_counts_keep_their_own_keys():
    assert copy_core.mesh_counts(GLTF_COUNTS, copy_core.GLTF_COUNT_KEYS) == json.loads(GLTF_COUNTS)
    assert copy_core.mesh_counts(GLTF_COUNTS) == {'triangles': 10, 'glbBytes': 4000, 'seconds': 0.5, 'peakRssGiB': 0.2}


def test_a_gltf_job_is_saved_under_its_suffix(server, tmp_path):
    seen = []

    def convert(src, workdir, glb):
        seen.append(src.name)
        glb.write_bytes(GLB)
        return 'gltf'

    payload = copy_core.process_job(job(server, filename='Plant.GLTF'), tmp_path, convert=convert, sleep=lambda s: None)
    assert seen == ['input.gltf'] and payload['ok'] is True
```

- [ ] **Step 2: Run them and watch them fail**

Run: `/private/tmp/claude-501/s/420706267724/scratchpad/copyw-venv/bin/python -m pytest -q -p no:cacheprovider copy-worker/tests/test_copy_core.py`
Expected: FAIL, `24 failed, 97 passed`. Among the failures: `AttributeError: module 'copy_core' has no attribute 'GLTF_COUNT_KEYS'` and `... no attribute 'run_gltf'`, `TypeError: can only concatenate str (not "NoneType") to str` (the gate's tests, which ask `check_glb` for no cap), and `test_input_suffix` for `f.glb`, `n.gltf` and `Plant.GLB`.

- [ ] **Step 3: Route GLB and glTF in `copy_core.py`**

**The docstring.** In `copy-worker/copy_core.py`, replace this text (it occurs once):

```python
  loaders in Node (mesh/build_mesh.mjs), the copy written in layout v1 (lib/model/meshCopy.ts). Spec:
  docs/superpowers/specs/2026-12-15-large-mesh-copies-design.md.
```

with:

```python
  loaders in Node (mesh/build_mesh.mjs), the copy written in layout v1 (lib/model/meshCopy.ts). Spec:
  docs/superpowers/specs/2026-12-15-large-mesh-copies-design.md.
- GLB / glTF (only files over 100 MiB are ever sent): the browser's own tidy-up, lib/model/optimizeGlb.ts,
  run here (gltf/build_gltf.mjs). Spec: docs/superpowers/specs/2026-12-18-large-glb-copies-design.md.
```

**The constants.** In `copy-worker/copy_core.py`, replace this text (it occurs once):

```python
MESH_SUFFIXES = {'.obj', '.fbx', '.3mf', '.stl', '.ply', '.dae', '.3ds'}
```

with:

```python
MESH_SUFFIXES = {'.obj', '.fbx', '.3mf', '.stl', '.ply', '.dae', '.3ds'}
# The GLB and glTF route: the same heap, time limit and exit codes as the mesh route. Its copy may be as big
# as its original (textures cannot shrink without changing the look), so its output cap is the original's
# size, not MAX_OUTPUT_BYTES (convert).
GLTF_SCRIPT = HERE / 'gltf' / 'build_gltf.mjs'
GLTF_SUFFIXES = {'.glb', '.gltf'}
# What a GLB copy's log line may hold: counts only.
GLTF_COUNT_KEYS = ('parts', 'droppedParts', 'primitivesBefore', 'primitives', 'triangles', 'lineIndices',
                   'glbBytes', 'seconds', 'peakRssGiB')
```

**Which reader a file goes to.** In `copy-worker/copy_core.py`, replace this text (it occurs once):

```python
# Which reader a file goes to. Keep in step with occtFormatOf in lib/storageKeys.ts and MESH_COPY_FORMATS
# in lib/serverCopy.ts, which SERVER_COPY_FORMATS draws from. Rhino (3dm) is not taken until its own
# check passes (plan Task 11): the start route must never send one.
SUFFIX_BY_EXTENSION = {
    'step': '.step', 'stp': '.step', 'iges': '.iges', 'igs': '.iges', 'brep': '.brep',
    **{s[1:]: s for s in MESH_SUFFIXES},
}
```

with:

```python
# Which reader a file goes to. Keep in step with occtFormatOf in lib/storageKeys.ts, and MESH_COPY_FORMATS
# and GLTF_COPY_FORMATS in lib/serverCopy.ts, which SERVER_COPY_FORMATS draws from. Rhino (3dm) is not taken
# until its own check passes (plan Task 11): the start route must never send one.
SUFFIX_BY_EXTENSION = {
    'step': '.step', 'stp': '.step', 'iges': '.iges', 'igs': '.iges', 'brep': '.brep',
    **{s[1:]: s for s in MESH_SUFFIXES},
    **{s[1:]: s for s in GLTF_SUFFIXES},
}
```

**The output check takes a cap.** In `copy-worker/copy_core.py`, replace this text (it occurs once):

```python
def check_glb(glb):
    glb = Path(glb)
```

with:

```python
def check_glb(glb, max_bytes=None):
    """A GLB, of at most max_bytes (MAX_OUTPUT_BYTES when None)."""
    glb = Path(glb)
```

In `copy-worker/copy_core.py`, replace this text (it occurs once):

```python
    if glb.stat().st_size > MAX_OUTPUT_BYTES:
        raise JobFailed('too_large_output')
```

with:

```python
    if glb.stat().st_size > (MAX_OUTPUT_BYTES if max_bytes is None else max_bytes):
        raise JobFailed('too_large_output')
```

(`None`, not `MAX_OUTPUT_BYTES`, as the default: a default is fixed when the function is defined, and an existing test changes `copy_core.MAX_OUTPUT_BYTES` with `monkeypatch`.)

**The counts take a key list.** In `copy-worker/copy_core.py`, replace this text (it occurs once):

```python
def mesh_counts(stdout):
    """build_mesh.mjs's JSON line (its last line), keeping only the known numeric keys and the mode, so a
    log line can never carry text from the file, whatever the script printed."""
```

with:

```python
def mesh_counts(stdout, keys=MESH_COUNT_KEYS):
    """build_mesh.mjs's (or build_gltf.mjs's, with GLTF_COUNT_KEYS) JSON line (its last line), keeping only
    the known numeric keys and the mode, so a log line can never carry text from the file, whatever the
    script printed."""
```

In `copy-worker/copy_core.py`, replace this text (it occurs once):

```python
    for key in MESH_COUNT_KEYS:
```

with:

```python
    for key in keys:
```

**The gate.** In `copy-worker/copy_core.py`, replace this text (it occurs once):

```python
    if suffix not in MESH_SUFFIXES:
        return {'name': name, 'error': 'not a mesh file this worker copies'}
    workdir = Path(workdir)
    src, glb = workdir / ('input' + suffix), workdir / 'copy.glb'
    src.write_bytes(data)
    t = time.time()
    try:
        counts = run_mesh(src, glb, run=run, node=node)
        check_glb(glb)
```

with:

```python
    if suffix not in MESH_SUFFIXES and suffix not in GLTF_SUFFIXES:
        return {'name': name, 'error': 'not a mesh, GLB or glTF file this worker copies'}
    workdir = Path(workdir)
    src, glb = workdir / ('input' + suffix), workdir / 'copy.glb'
    src.write_bytes(data)
    t = time.time()
    try:
        if suffix in GLTF_SUFFIXES:
            counts = run_gltf(src, glb, run=run, node=node)
            check_glb(glb, max_bytes=src.stat().st_size)
        else:
            counts = run_mesh(src, glb, run=run, node=node)
            check_glb(glb)
```

**`run_gltf`.** In `copy-worker/copy_core.py`, replace this text (it occurs once):

```python
def run_browser(src, glb, run=subprocess.run, node=NODE):
```

with:

```python
def run_gltf(src, glb, run=subprocess.run, node=NODE):
    """gltf/build_gltf.mjs: the copy of a GLB or glTF file, optimizeGlb's as the browser makes it. A refusal or
    an unreadable file, nothing to draw and a timeout are verdicts; anything else (a crash, an out-of-memory
    kill) is transient. Logs and returns the counts."""
    cmd = [node, f'--max-old-space-size={MESH_HEAP_MB}', str(GLTF_SCRIPT), str(src), str(glb)]
    try:
        p = run(cmd, capture_output=True, text=True, timeout=MESH_TIMEOUT_S)
    except subprocess.TimeoutExpired:
        raise JobFailed('timeout') from None
    if p.returncode == MESH_UNREADABLE:
        raise JobFailed('unreadable')
    if p.returncode == MESH_EMPTY:
        raise JobFailed('no displayable geometry')
    if p.returncode != 0:
        raise RuntimeError(f'build_gltf.mjs exited {p.returncode}: ' + (p.stderr or '').strip()[-300:])
    counts = mesh_counts(p.stdout, GLTF_COUNT_KEYS)
    print(f'copy-worker: gltf copy {json.dumps(counts)}')
    return counts


def run_browser(src, glb, run=subprocess.run, node=NODE):
```

**`convert`.** In `copy-worker/copy_core.py`, replace this text (it occurs once):

```python
    without them, its curves; otherwise a verdict. Returns which route made the copy: 'browser', 'ocp' or
    'mesh'. use_browser=False forces the OCP route for a CAD file, for the fidelity gate only; a mesh file
    always takes the mesh route."""
    if Path(src).suffix in MESH_SUFFIXES:
        run_mesh(src, glb, run=run)
        check_glb(glb)
        return 'mesh'
```

with:

```python
    without them, its curves; otherwise a verdict. Returns which route made the copy: 'browser', 'ocp',
    'mesh' or 'gltf'. use_browser=False forces the OCP route for a CAD file, for the fidelity gate only; a
    mesh file always takes the mesh route, and a GLB or glTF file the gltf route, whose copy may be no bigger
    than its original."""
    if Path(src).suffix in MESH_SUFFIXES:
        run_mesh(src, glb, run=run)
        check_glb(glb)
        return 'mesh'
    if Path(src).suffix in GLTF_SUFFIXES:
        run_gltf(src, glb, run=run)
        check_glb(glb, max_bytes=Path(src).stat().st_size)
        return 'gltf'
```

- [ ] **Step 4: Put the route in the image**

**The docstring.** In `copy-worker/app.py`, replace this text (it occurs once):

```python
Mesh files (OBJ, FBX, 3MF, STL, PLY, DAE, 3DS): docs/superpowers/specs/2026-12-15-large-mesh-copies-design.md.
```

with:

```python
Mesh files (OBJ, FBX, 3MF, STL, PLY, DAE, 3DS): docs/superpowers/specs/2026-12-15-large-mesh-copies-design.md.
GLB and glTF files: docs/superpowers/specs/2026-12-18-large-glb-copies-design.md.
```

**The `lib/model` files.** In `copy-worker/app.py`, replace this text (it occurs once):

```python
    # The linear dedup (the mesh and GLB routes).
    .add_local_file(REPO / 'lib' / 'model' / 'fastDedup.ts', f'{APP_DIR}/lib/model/fastDedup.ts')
```

with:

```python
    # The linear dedup (the mesh and GLB routes), and the browser's own GLB tidy-up with its part line (the GLB route).
    .add_local_file(REPO / 'lib' / 'model' / 'fastDedup.ts', f'{APP_DIR}/lib/model/fastDedup.ts')
    .add_local_file(REPO / 'lib' / 'model' / 'optimizeGlb.ts', f'{APP_DIR}/lib/model/optimizeGlb.ts')
    .add_local_file(REPO / 'lib' / 'model' / 'glbCopy.ts', f'{APP_DIR}/lib/model/glbCopy.ts')
```

(`optimizeGlb.ts` imports `./partTree.ts`, which the image already copies for the STEP route.)

**The `gltf/` folder.** In `copy-worker/app.py`, replace this text (it occurs once):

```python
                   ignore=lambda p: bool(p.parts) and p.parts[0] in ('tests', 'gen', 'node_modules'))
```

with:

```python
                   ignore=lambda p: bool(p.parts) and p.parts[0] in ('tests', 'gen', 'node_modules'))
    # The GLB and glTF route, without its tests.
    .add_local_dir(HERE / 'gltf', f'{WORK}/gltf', ignore=lambda p: bool(p.parts) and p.parts[0] == 'tests')
```

**The time-limit note.** In `copy-worker/app.py`, replace this text (it occurs once):

```python
# The mesh route has two phases: build_mesh.mjs (720 s) and the PUT (600 s), 1320 s plus the download.
```

with:

```python
# The mesh route has two phases: build_mesh.mjs (720 s) and the PUT (600 s), 1320 s plus the download; the GLB
# and glTF route the same, with build_gltf.mjs.
```

**The mesh gate.** In `copy-worker/app.py`, replace this text (it occurs once):

```python
    """The mesh fidelity gate: every OBJ / FBX / 3MF / STL / PLY / DAE / 3DS file directly in `samples` is
```

with:

```python
    """The mesh fidelity gate: every OBJ / FBX / 3MF / STL / PLY / DAE / 3DS / GLB / glTF file directly in `samples` is
```

In `copy-worker/app.py`, replace this text (it occurs once):

```python
    files = sorted(p for p in Path(samples).iterdir() if p.is_file() and p.suffix.lower() in copy_core.MESH_SUFFIXES)
```

with:

```python
    taken = copy_core.MESH_SUFFIXES | copy_core.GLTF_SUFFIXES
    files = sorted(p for p in Path(samples).iterdir() if p.is_file() and p.suffix.lower() in taken)
```

- [ ] **Step 5: Run them and watch them pass**

Run: `/private/tmp/claude-501/s/420706267724/scratchpad/copyw-venv/bin/python -m pytest -q -p no:cacheprovider cad-worker/tests/test_worker_core.py copy-worker/tests`
Expected: `221 passed`.

Run: `python3 -c "import ast; ast.parse(open('copy-worker/app.py').read()); print('app.py parses')"`
Expected: `app.py parses`. (The image itself is built only by `modal deploy`, a rollout step.)

- [ ] **Step 6: Commit**

```bash
git add copy-worker/copy_core.py copy-worker/app.py copy-worker/tests/test_copy_core.py
git commit -m "$(cat <<'EOF'
feat(copy-worker): GLB and glTF files go to build_gltf.mjs, capped at their own size; the image carries the route

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
EOF
)"
```

### Task 6: The viewer: the Parts panel's note, and the cache counts what was downloaded

A copy that dropped its parts has none to list, so today's Parts panel would vanish. It shows its pill instead, opening on one line, the note. And the model cache's eviction budget (lib/model/modelCache.ts) counts each model at the file's size, which for a converted copy is its original's: a 500 MB GLB's 100 MB copy would count five times over. The loader's progress events say how many bytes really came down; the cache counts those, and the file's size only when no event came (spec decision 2, the user's).

**Files:**
- Modify: `lib/model/modelCache.ts`, `components/viewers/ModelViewerInner.tsx`, `components/viewers/ViewerContainer.tsx`, `app/portal/[id]/page.tsx`, `components/viewers/PartsPanel.tsx`
- Test: `scripts/tests/modelCache.test.mjs`

**Interfaces:**
- Consumes: `droppedPartsOf`, `TOO_MANY_PARTS_NOTE`, `partsPanelContent` (Task 2, `lib/model/glbCopy.ts`).
- Produces:
  - `lib/model/modelCache.ts`: `noteDownloadedBytes(url: string, loaded: number): void` (keeps the largest finite positive value per url), `cacheBytesFor(url: string, fileSize: number): number` (downloaded bytes, else `Number(fileSize)`). An evicted url forgets its bytes; `resetModelCacheForTests` clears them.
  - `onPartsLoaded(parts, authored, baseColors, partsDropped: boolean)` everywhere it is declared (`ModelViewerInner`, its inner `Model`, `ViewerContainer`), and `PartsPanel`'s new optional prop `partsDropped`.

- [ ] **Step 1: Write the failing cache tests**

In `scripts/tests/modelCache.test.mjs`, replace this text (it occurs once):

```js
  resetModelCacheForTests,
} from '../../lib/model/modelCache.ts';
```

with:

```js
  resetModelCacheForTests,
  noteDownloadedBytes,
  cacheBytesFor,
} from '../../lib/model/modelCache.ts';
```

In `scripts/tests/modelCache.test.mjs`, replace this text (it occurs once):

```js
  assert.equal(isRegisteredModel('old'), false);
  assert.equal(isRegisteredModel('new'), true);
});
```

with:

```js
  assert.equal(isRegisteredModel('old'), false);
  assert.equal(isRegisteredModel('new'), true);
});

test('a copy is counted at the bytes its loader downloaded, not at the original file size', () => {
  resetModelCacheForTests();
  for (const loaded of [10 * MB, 40 * MB, 25 * MB]) noteDownloadedBytes('copy', loaded); // progress, then a stray smaller event
  assert.equal(cacheBytesFor('copy', 500 * MB), 40 * MB);
  assert.equal(cacheBytesFor('original', 80 * MB), 80 * MB, 'no progress: the file size');
  assert.equal(cacheBytesFor('original', String(80 * MB)), 80 * MB, 'a BIGINT string is a number');
  for (const bad of [0, -5, NaN, Infinity]) noteDownloadedBytes('odd', bad);
  assert.equal(cacheBytesFor('odd', 7), 7);
});

test('three 100 MB copies of 500 MB originals fit the budget together', () => {
  resetModelCacheForTests();
  const cleared = [];
  for (const url of ['a', 'b', 'c']) {
    noteDownloadedBytes(url, 100 * MB);
    registerModel({ url, loader: 'L', root: {}, bytes: cacheBytesFor(url, 500 * MB), clearLoaderCache: (l, u) => cleared.push(u) });
  }
  assert.deepEqual(cleared, []);
});

test('an evicted url forgets its download, so a reopen counts afresh', () => {
  resetModelCacheForTests();
  noteDownloadedBytes('old', 200 * MB);
  const clear = () => {};
  for (const url of ['old', 'mid', 'new']) registerModel({ url, loader: 'L', root: {}, bytes: cacheBytesFor(url, 200 * MB), clearLoaderCache: clear });
  assert.equal(isRegisteredModel('old'), false);
  assert.equal(cacheBytesFor('old', 3), 3);
});
```

- [ ] **Step 2: Run them and watch them fail**

Run: `node --test scripts/tests/modelCache.test.mjs`
Expected: FAIL. `SyntaxError: The requested module '../../lib/model/modelCache.ts' does not provide an export named ...` (`noteDownloadedBytes` or `cacheBytesFor`), `ℹ fail 1`.

- [ ] **Step 3: Count downloaded bytes in the cache**

In `lib/model/modelCache.ts`, replace this text (it occurs once):

```ts
const registry = new Map<string, Registered>();
```

with:

```ts
const registry = new Map<string, Registered>();

/**
 * The bytes each url's loader downloaded, from its progress events (noteDownloadedBytes). The viewer's
 * `bytes` is the FILE's size, which for a converted copy is the original's: a big GLB's copy can be a
 * fraction of it, and the budget would evict sooner than it needs to. Spec 2026-12-18-large-glb-copies.
 */
const downloaded = new Map<string, number>();

/** A loader progress event for `url` (ProgressEvent#loaded): keeps the largest byte count seen. */
export function noteDownloadedBytes(url: string, loaded: number): void {
  if (!Number.isFinite(loaded) || loaded <= 0) return;
  if (loaded > (downloaded.get(url) ?? 0)) downloaded.set(url, loaded);
}

/**
 * What the budget counts for `url`: the bytes its loader downloaded, or `fileSize` when it reported none (a
 * loader with no progress events). For an original the two are the same number.
 */
export function cacheBytesFor(url: string, fileSize: number): number {
  return downloaded.get(url) ?? Number(fileSize);
}
```

In `lib/model/modelCache.ts`, replace this text (it occurs once):

```ts
    registry.delete(victim);
```

with:

```ts
    registry.delete(victim);
    downloaded.delete(victim);
```

In `lib/model/modelCache.ts`, replace this text (it occurs once):

```ts
  registry.clear();
  useCounter = 0;
```

with:

```ts
  registry.clear();
  downloaded.clear();
  useCounter = 0;
```

Run: `node --test scripts/tests/modelCache.test.mjs`
Expected: `ℹ fail 0`; the three new tests pass with the old ones.

- [ ] **Step 4: Carry `partsDropped` and the downloaded bytes through the viewer**

**Imports.** In `components/viewers/ModelViewerInner.tsx`, replace this text (it occurs once):

```tsx
import { isRegisteredModel, registerModel } from '@/lib/model/modelCache';
```

with:

```tsx
import { cacheBytesFor, isRegisteredModel, noteDownloadedBytes, registerModel } from '@/lib/model/modelCache';
import { droppedPartsOf } from '@/lib/model/glbCopy';
```

**The `bytes` prop's doc.** In `components/viewers/ModelViewerInner.tsx`, replace this text (it occurs once):

```tsx
   * Source size of the file being displayed, for the model cache's eviction budget.
   *
   * This is the ORIGINAL's size while the viewer may be loading a smaller optimized
   * variant, so it overestimates. That is the safe direction — the budget evicts
   * sooner than strictly necessary — and it avoids both a schema change and threading
   * a byte count back out of the loader.
   */
```

with:

```tsx
   * Source size of the file being displayed, for the model cache's eviction budget when the
   * loader reports no download. This is the ORIGINAL's size while the viewer may be loading a
   * converted copy, so the cache counts the bytes the loader actually downloaded whenever it
   * reports them (cacheBytesFor in lib/model/modelCache.ts): a big GLB's copy can be a fraction
   * of its original. No schema change.
   */
```

**The callback's type, in the props.** In `components/viewers/ModelViewerInner.tsx`, replace this text (it occurs once):

```tsx
   * fallback, replacing a fixed grey that disagreed with whatever the viewport actually showed.
   */
  onPartsLoaded?: (parts: PartNode[], authored: boolean, baseColors: Map<string, string>) => void;
```

with:

```tsx
   * fallback, replacing a fixed grey that disagreed with whatever the viewport actually showed.
   * `partsDropped`: the model is a server copy that dropped its parts, too many to list
   * (lib/model/glbCopy.ts); `parts` is then empty and the panel shows a note instead.
   */
  onPartsLoaded?: (parts: PartNode[], authored: boolean, baseColors: Map<string, string>, partsDropped: boolean) => void;
```

**The callback's type, in `Model`.** In `components/viewers/ModelViewerInner.tsx`, replace this text (it occurs once):

```tsx
  onPartsLoaded?: (parts: PartNode[], authored: boolean, baseColors: Map<string, string>) => void;
  /** Hands the batches to SceneInteraction so a click can be mapped back to a part. */
```

with:

```tsx
  onPartsLoaded?: (parts: PartNode[], authored: boolean, baseColors: Map<string, string>, partsDropped: boolean) => void;
  /** Hands the batches to SceneInteraction so a click can be mapped back to a part. */
```

**The loader's progress.** In `components/viewers/ModelViewerInner.tsx`, replace this text (it occurs once):

```tsx
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const loaded = useLoader(LoaderClass as any, url, configureLoader as any);
```

with:

```tsx
  // The progress events say how many bytes this url really downloaded: the model cache counts those
  // (a converted copy's own size), not the original's `bytes`.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const loaded = useLoader(LoaderClass as any, url, configureLoader as any, (event: ProgressEvent) => noteDownloadedBytes(url, event.loaded));
```

(react-three-fiber 8's `useLoader(loader, input, extensions, onProgress)`: the fourth argument receives the loader's progress events. Its cache is keyed by loader and url only, so the extra argument does not change caching.)

**What the cache counts.** In `components/viewers/ModelViewerInner.tsx`, replace this text (it occurs once):

```tsx
      root: loaded,
      bytes,
```

with:

```tsx
      root: loaded,
      bytes: cacheBytesFor(url, bytes),
```

**Whether the copy dropped its parts.** In `components/viewers/ModelViewerInner.tsx`, replace this text (it occurs once):

```tsx
  const parts = useMemo(() => (root && marked ? buildPartTree(root) : []), [root, marked]);
```

with:

```tsx
  const parts = useMemo(() => (root && marked ? buildPartTree(root) : []), [root, marked]);
  // A server copy of a GLB with too many parts to list keeps none, and its scene says so (lib/model/glbCopy.ts).
  const partsDropped = useMemo(() => (root ? droppedPartsOf(root.userData) !== null : false), [root]);
```

In `components/viewers/ModelViewerInner.tsx`, replace this text (it occurs once):

```tsx
    onPartsLoadedRef.current?.(parts, authored, partBaseColors);
  }, [parts, authored, partBaseColors]);
```

with:

```tsx
    onPartsLoadedRef.current?.(parts, authored, partBaseColors, partsDropped);
  }, [parts, authored, partBaseColors, partsDropped]);
```

(`root` is the loaded scene, or its clone: three's `Object3D#clone` copies `userData`, and `GLTFLoader` puts the scene's extras there.)

**`ViewerContainer`.** In `components/viewers/ViewerContainer.tsx`, replace this text (it occurs once):

```tsx
  onPartsLoaded: (parts: PartNode[], authored: boolean, baseColors: Map<string, string>) => void;
```

with:

```tsx
  onPartsLoaded: (parts: PartNode[], authored: boolean, baseColors: Map<string, string>, partsDropped: boolean) => void;
```

**The portal page's state.** In `app/portal/[id]/page.tsx`, replace this text (it occurs once):

```tsx
  const [parts, setParts] = useState<PartNode[]>([]);
```

with:

```tsx
  const [parts, setParts] = useState<PartNode[]>([]);
  // The model is a server copy that dropped its parts (too many to list): the panel shows a note.
  const [partsDropped, setPartsDropped] = useState(false);
```

In `app/portal/[id]/page.tsx`, replace this text (it occurs once):

```tsx
    setParts([]);
    setAuthored(false);
```

with:

```tsx
    setParts([]);
    setPartsDropped(false);
    setAuthored(false);
```

In `app/portal/[id]/page.tsx`, replace this text (it occurs once):

```tsx
  const handlePartsLoaded = useCallback((next: PartNode[], nextAuthored: boolean, baseColors: Map<string, string>) => {
    setParts(next);
    setAuthored(nextAuthored);
    setPartBaseColors(baseColors);
    // PartsPanel renders nothing for a model with no parts, so an open panel would be invisible
    // and the sidebar it collapsed would have no way back.
    if (next.length === 0) setPartsPanelOpen(false);
```

with:

```tsx
  const handlePartsLoaded = useCallback((next: PartNode[], nextAuthored: boolean, baseColors: Map<string, string>, dropped: boolean) => {
    setParts(next);
    setPartsDropped(dropped);
    setAuthored(nextAuthored);
    setPartBaseColors(baseColors);
    // PartsPanel renders nothing for a model with no parts (unless its copy dropped them: then it
    // shows a note), so an open panel would be invisible and the sidebar it collapsed would have no
    // way back.
    if (next.length === 0 && !dropped) setPartsPanelOpen(false);
```

In `app/portal/[id]/page.tsx`, replace this text (it occurs once):

```tsx
                <PartsPanel
                  parts={parts}
```

with:

```tsx
                <PartsPanel
                  parts={parts}
                  partsDropped={partsDropped}
```

**The panel.** In `components/viewers/PartsPanel.tsx`, replace this text (it occurs once):

```tsx
import { cascadeToDescendants, flattenParts, type PartNode } from '@/lib/model/partTree';
```

with:

```tsx
import { cascadeToDescendants, flattenParts, type PartNode } from '@/lib/model/partTree';
import { TOO_MANY_PARTS_NOTE, partsPanelContent } from '@/lib/model/glbCopy';
```

In `components/viewers/PartsPanel.tsx`, replace this text (it occurs once):

```tsx
export default function PartsPanel({
  parts,
  hiddenParts,
```

with:

```tsx
export default function PartsPanel({
  parts,
  partsDropped = false,
  hiddenParts,
```

In `components/viewers/PartsPanel.tsx`, replace this text (it occurs once):

```tsx
  parts: PartNode[];
  hiddenParts: string[];
```

with:

```tsx
  parts: PartNode[];
  /**
   * The model is a server copy that dropped its parts, too many to list (lib/model/glbCopy.ts):
   * `parts` is empty, and the pill opens on TOO_MANY_PARTS_NOTE instead of a list.
   */
  partsDropped?: boolean;
  hiddenParts: string[];
```

In `components/viewers/PartsPanel.tsx`, replace this text (it occurs once):

```tsx
  if (parts.length === 0) return null;
```

with:

```tsx
  // The one exception is a server copy that dropped its parts (partsDropped): it says so.
  const content = partsPanelContent(parts.length, partsDropped);
  if (content === 'none') return null;
  if (content === 'note') {
    return (
      <div className="relative select-none">
        {open && (
          <div className="mb-1.5 w-72 overflow-hidden rounded-panel bg-white shadow-stiko-sheet border border-stiko-border">
            <div className="px-3 py-3 text-xs text-stiko-muted">{TOO_MANY_PARTS_NOTE}</div>
          </div>
        )}
        <button
          onClick={() => onOpenChange(!open)}
          aria-expanded={open}
          className="flex items-center gap-1.5 rounded-full bg-white px-3 py-1.5 text-xs shadow-stiko-sheet border border-stiko-border"
        >
          Parts
        </button>
      </div>
    );
  }
```

(Every hook in `PartsPanel` is above this line, as it was above the old early return. The panel and pill classes are the list's own, from the same file.)

- [ ] **Step 5: Run everything this touches**

Run: `npx tsc --noEmit -p .`
Expected: no output, exit 0.

Run: `npm test`
Expected: `ℹ pass 1758`, `ℹ fail 0`.

- [ ] **Step 6: Commit**

```bash
git add lib/model/modelCache.ts scripts/tests/modelCache.test.mjs components/viewers/ModelViewerInner.tsx \
  components/viewers/ViewerContainer.tsx "app/portal/[id]/page.tsx" components/viewers/PartsPanel.tsx
git commit -m "$(cat <<'EOF'
feat(viewer): the Parts panel says when a copy has too many parts; the cache counts the bytes a copy downloaded

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
EOF
)"
```

### Task 7: The gate compares GLB and glTF copies, with four new generated files

`compare_copy.mjs` gains `glb` and `gltf`. The reference is the original as the browser opens it: three's `GLTFLoader` with the meshopt decoder, no copy plugin. The tidy-up welds, joins and flattens by design, so objects and crease edges are not compared; what is drawn is: every triangle, segment and point one to one within 1e-6 of the model's size, with its normals, the UVs a map reads, its colours and its material (names aside, because dedup merges equal materials and textures whatever their names); the same distinct materials; the same drawn box and the box of every vertex (what the viewer centres on); the 64 fixed rays; and the parts: one marker per part the original has (from 2), or, over the line, none and `stikoParts` with the original's count. `make_big.mjs` gains the four gate files' kinds. Every run here is at a few MiB; the full sizes run on Modal (rollout).

**Files:**
- Modify: `copy-worker/mesh/describe.mjs`, `copy-worker/mesh/compare_copy.mjs`, `copy-worker/mesh/gen/make_big.mjs`
- Test: `copy-worker/gltf/tests/gate.test.mjs`

**Interfaces:**
- Consumes: `build_gltf.mjs` (Task 4), `PARTS_LINE` and `droppedPartsOf` (Task 2), `optimizeGlb` (Tasks 1, 2), `OPTIMIZE_FIXTURES` (Task 1), `PART_MARKER` (`lib/model/partTree.ts`).
- Produces:
  - `drawnItems(root, { normals?, materialNames? = true, mappedUvs? = false })`; its result gains `kinds`: the sorted distinct material-summary hashes.
  - `compare_copy.mjs`: `referenceGltf(format, path): Promise<{ root, by: 'three', fallback: null }>`, `expectedParts(root): number`, `compareGltfCopy(format, reference, gltf, { partsLine? = PARTS_LINE }): Promise<result>`; the command `compare_copy.mjs <glb|gltf> <original> <copy.glb> [--parts-line N]` (a mesh format still takes only `[--stream]`; any other flag is a usage error, exit 2). Its JSON line for a GLB: `format`, `reference`, `size`, `drawnBoxOff`, `allBoxOff`, `boundsOff`, `triangles`, `drawn`, `items`, `materials`, `parts: { expected, markers, dropped, line }`, `rays`, `failed`, `ok`, `seconds`, `peakRssGiB`.
  - `make_big.mjs` kinds: `glb-parts <out> [MiB]`, `glb-many <out> [parts, default PARTS_LINE + 1000]`, `glb-textured <out> [MiB]`, `gltf-big <out> [MiB of text]`. Every node and mesh is named `part_<i>`.

- [ ] **Step 1: Write the failing test**

Create `copy-worker/gltf/tests/gate.test.mjs` with exactly this content:

```js
// The GLB and glTF gate's pieces at small sizes: make_big.mjs's four GLB and glTF kinds, copied by build_gltf.mjs
// and checked by compare_copy.mjs, as the gate runs them on Modal at full size (README "Fidelity gate").
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { expectedParts, referenceGltf } from '../../mesh/compare_copy.mjs';
import { PARTS_LINE } from '../../../lib/model/glbCopy.ts';
import { optimizeGlb } from '../../../lib/model/optimizeGlb.ts';
import { OPTIMIZE_FIXTURES } from '../../../scripts/tests/helpers/optimizeGlbFixtures.mjs';

const at = (path) => fileURLToPath(new URL(path, import.meta.url));
const MAKE = at('../../mesh/gen/make_big.mjs');
const BUILD = at('../build_gltf.mjs');
const COMPARE = at('../../mesh/compare_copy.mjs');

const node = (...args) => spawnSync(process.execPath, args, { encoding: 'utf8' });
const dir = mkdtempSync(join(tmpdir(), 'gltf-gate-'));
test.after(() => rmSync(dir, { recursive: true, force: true }));

const made = new Map();

/**
 * make_big → build_gltf → compare_copy, as copy_core.gate_file runs them; `line` is the part line given to both.
 * Each file is made and copied once: a later test asking for it again gets the first run's result.
 */
function gate(kind, size, file, line) {
  if (!made.has(file)) made.set(file, run(kind, size, file, line));
  return made.get(file);
}

function run(kind, size, file, line) {
  const src = join(dir, file);
  const copy = `${src}.copy.glb`;
  const written = node(MAKE, kind, src, String(size));
  assert.equal(written.status, 0, written.stderr);
  const flag = line === undefined ? [] : ['--parts-line', String(line)];
  const built = node(BUILD, src, copy, ...flag);
  assert.equal(built.status, 0, built.stderr);
  const compared = node(COMPARE, file.endsWith('.gltf') ? 'gltf' : 'glb', src, copy, ...flag);
  return { src, copy, build: JSON.parse(built.stdout), status: compared.status, compare: JSON.parse(compared.stdout) };
}

test('parts.glb: every named tile is a part, and the copy draws what the original draws', () => {
  const { build, status, compare } = gate('glb-parts', 2, 'parts.glb');
  assert.equal(status, 0, JSON.stringify(compare));
  assert.equal(compare.ok, true);
  assert.equal(compare.reference, 'three');
  assert.deepEqual(compare.parts, { expected: 3, markers: 3, dropped: null, line: PARTS_LINE });
  assert.equal(build.parts, 3);
  assert.equal(build.droppedParts, 0);
});

test('textured.glb: each tile has its own image, all kept', () => {
  const { status, compare } = gate('glb-textured', 2, 'textured.glb');
  assert.equal(status, 0, JSON.stringify(compare));
  assert.deepEqual(compare.materials, [3, 3]);
  assert.equal(compare.parts.markers, 3);
});

test('big.gltf: one base64 buffer, read as the browser reads it', () => {
  const { src, status, compare } = gate('gltf-big', 2, 'big.gltf');
  assert.equal(status, 0, JSON.stringify(compare));
  assert.equal(compare.format, 'gltf');
  const json = JSON.parse(readFileSync(src, 'utf8'));
  assert.equal(json.buffers.length, 1);
  assert.match(json.buffers[0].uri, /^data:application\/octet-stream;base64,/);
});

test('many.glb over the line: no markers, stikoParts says dropped with the count', () => {
  const { build, status, compare } = gate('glb-many', 30, 'many.glb', 20);
  assert.equal(status, 0, JSON.stringify(compare));
  assert.deepEqual(compare.parts, { expected: 30, markers: 0, dropped: 30, line: 20 });
  assert.equal(build.parts, 0);
  assert.equal(build.droppedParts, 30);
  assert.equal(build.primitives, 3); // one per material, joined across parts
});

test('many.glb under the line keeps every part', () => {
  const { status, compare } = gate('glb-many', 30, 'many-kept.glb');
  assert.equal(status, 0, JSON.stringify(compare));
  assert.deepEqual(compare.parts, { expected: 30, markers: 30, dropped: null, line: PARTS_LINE });
});

test('a copy made over the line fails the parts check at a line it is under', () => {
  const { src, copy } = gate('glb-many', 30, 'many.glb', 20);
  const compared = node(COMPARE, 'glb', src, copy);
  assert.equal(compared.status, 1);
  assert.deepEqual(JSON.parse(compared.stdout).failed, ['parts']);
});

test('another file\'s copy fails', () => {
  const { src } = gate('glb-parts', 2, 'parts.glb');
  const { copy } = gate('glb-textured', 2, 'textured.glb');
  const compared = node(COMPARE, 'glb', src, copy);
  assert.equal(compared.status, 1);
  const { failed } = JSON.parse(compared.stdout);
  assert.ok(failed.includes('items') && failed.includes('materials'), failed.join(','));
});

test('usage: a GLB takes --parts-line, a mesh format --stream', () => {
  for (const args of [['glb', 'a', 'b', '--stream'], ['obj', 'a', 'b', '--parts-line', '5'], ['glb', 'a', 'b', '--parts-line', 'x']]) {
    const r = node(COMPARE, ...args);
    assert.equal(r.status, 2, args.join(' '));
    assert.match(r.stderr, /^usage: compare_copy\.mjs /m); // after any warning Node prints first
  }
});

test('expectedParts counts what optimizeGlb stamps, on every optimizeGlb fixture', async () => {
  const io = new WebIO().registerExtensions(ALL_EXTENSIONS);
  for (const [name, build] of OPTIMIZE_FIXTURES) {
    const bytes = await io.writeBinary(build());
    const file = join(dir, `fixture-${name.replaceAll(' ', '-')}.glb`);
    writeFileSync(file, bytes);
    const { root } = await referenceGltf('glb', file);
    const input = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
    assert.equal(expectedParts(root), (await optimizeGlb(input)).stats.before.parts, name);
  }
});
```

- [ ] **Step 2: Run it and watch it fail**

Run: `node --test copy-worker/gltf/tests/gate.test.mjs`
Expected: FAIL. `SyntaxError: The requested module '../../mesh/compare_copy.mjs' does not provide an export named 'expectedParts'`, `ℹ fail 1`.

- [ ] **Step 3: `drawnItems` options for a GLB copy**

In `copy-worker/mesh/describe.mjs`, replace this text (it occurs once):

```js
 * hashes as a set. `materials` is how many material objects are drawn with. `{ normals: false }` leaves
 * normals out (`nrm` is null).
 */
export async function drawnItems(root, { normals = true } = {}) {
```

with:

```js
 * hashes as a set. `materials` is how many material objects are drawn with, and `kinds` the distinct material
 * summaries among them, as sorted hashes. `{ normals: false }` leaves normals out (`nrm` is null).
 * `{ materialNames: false }` leaves the material's and its textures' names out of the summary: a GLB copy's
 * dedup merges equal materials and textures whatever their names (lib/model/optimizeGlb.ts).
 * `{ mappedUvs: true }` hashes only the UV sets a map of the item's material reads: a GLB copy's prune drops
 * the others, which nothing draws (a copy that renumbers its UV sets still fails: the maps' channels are
 * in the material summary).
 */
export async function drawnItems(root, { normals = true, materialNames = true, mappedUvs = false } = {}) {
```

In `copy-worker/mesh/describe.mjs`, replace this text (it occurs once):

```js
    const at = (k) => (g.index ? g.index.getX(k) : k);
    const hashed = HASHED.map((name, slot) => [slot, g.attributes[name]]).filter(([, attribute]) => attribute);
    const attrOf = (vi) => {
      let h = FNV;
      for (const [slot, attribute] of hashed) {
        h = mix(h, slot + 1);
        for (let k = 0; k < attribute.itemSize; k++) h = mix(h, bitsOf(attribute.getComponent(vi, k)));
      }
      return h;
    };
    for (const [start, end, material] of drawnRanges(o)) {
      if (!material) continue;
      if (!materialHashes.has(material)) materialHashes.set(material, hashString(JSON.stringify(await materialSummary(material))));
```

with:

```js
    const at = (k) => (g.index ? g.index.getX(k) : k);
    for (const [start, end, material] of drawnRanges(o)) {
      if (!material) continue;
      const read = mappedUvs ? mappedUvNames(material) : null;
      const hashed = HASHED.map((name, slot) => [slot, g.attributes[name]])
        .filter(([slot, attribute]) => attribute && (!read || HASHED[slot] === 'color' || read.has(HASHED[slot])));
      const attrOf = (vi) => {
        let h = FNV;
        for (const [slot, attribute] of hashed) {
          h = mix(h, slot + 1);
          for (let k = 0; k < attribute.itemSize; k++) h = mix(h, bitsOf(attribute.getComponent(vi, k)));
        }
        return h;
      };
      if (!materialHashes.has(material)) {
        const summary = await materialSummary(material);
        materialHashes.set(material, hashString(JSON.stringify(materialNames ? summary : withoutNames(summary))));
      }
```

In `copy-worker/mesh/describe.mjs`, replace this text (it occurs once):

```js
  out.materials = materialHashes.size;
  return out;
}
```

with:

```js
  out.materials = materialHashes.size;
  out.kinds = [...new Set(materialHashes.values())].sort((x, y) => x - y);
  return out;
}

/** The UV attributes a material's maps read ('uv' for channel 0, 'uv1' to 'uv3' for the others). */
function mappedUvNames(material) {
  const names = new Set();
  for (const value of Object.values(material)) if (value?.isTexture) names.add(value.channel ? `uv${value.channel}` : 'uv');
  return names;
}

/** A material summary without the material's own name and its textures' names. */
function withoutNames(summary) {
  const { name: _material, ...props } = summary.props;
  const maps = {};
  for (const [key, map] of Object.entries(summary.maps)) {
    const { name: _texture, ...textureProps } = map.props;
    maps[key] = { ...map, props: textureProps };
  }
  return { ...summary, props, maps };
}
```

(The mesh comparison passes neither new option, so its lines are unchanged: the attribute hashes are the same values, now built per drawn range.)

- [ ] **Step 4: `compare_copy.mjs` compares GLB and glTF copies**

**The usage lines.** In `copy-worker/mesh/compare_copy.mjs`, replace this text (it occurs once):

```js
//   node --max-old-space-size=28672 copy-worker/mesh/compare_copy.mjs <format> <original> <copy.glb> [--stream]
// (copy_core.COMPARE_HEAP_MB: the heap the worker gives it)
```

with:

```js
//   node --max-old-space-size=28672 copy-worker/mesh/compare_copy.mjs <format> <original> <copy.glb> [--stream]
//   node --max-old-space-size=28672 copy-worker/mesh/compare_copy.mjs <glb|gltf> <original> <copy.glb> [--parts-line N]
// A GLB or glTF copy (copy-worker/gltf/) is checked by compareGltfCopy, below; everything from here to it is
// about the mesh formats' copies.
// (copy_core.COMPARE_HEAP_MB: the heap the worker gives it)
```

**Imports.** In `copy-worker/mesh/compare_copy.mjs`, replace this text (it occurs once):

```js
import { TDSLoader } from 'three/examples/jsm/loaders/TDSLoader.js';
```

with:

```js
import { TDSLoader } from 'three/examples/jsm/loaders/TDSLoader.js';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';
```

In `copy-worker/mesh/compare_copy.mjs`, replace this text (it occurs once):

```js
import { Z_UP_TO_Y_UP_X_ROTATION } from '../../lib/model/upAxis.ts';
```

with:

```js
import { Z_UP_TO_Y_UP_X_ROTATION } from '../../lib/model/upAxis.ts';
import { PARTS_LINE, droppedPartsOf } from '../../lib/model/glbCopy.ts';
import { PART_MARKER } from '../../lib/model/partTree.ts';
```

(The Modal image already has `partTree.ts`, and `glbCopy.ts` from Task 5.)

**The GLB comparison.** In `copy-worker/mesh/compare_copy.mjs`, replace this text (it occurs once):

```js
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
```

with:

```js
// ---- GLB and glTF copies (copy-worker/gltf/build_gltf.mjs; spec 2026-12-18-large-glb-copies-design.md) ----

const GLTF_FORMATS = new Set(['glb', 'gltf']);

/**
 * The original as the browser opens it: GLTFLoader with the meshopt decoder, without the copy plugin. A .gltf
 * is read as text (its buffers and images are data: URIs, three_env.mjs reads those). { root, by: 'three' }.
 */
export async function referenceGltf(format, path) {
  const loader = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder);
  const bytes = readFileSync(path);
  const data = format === 'gltf' ? bytes.toString('utf8') : bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
  const gltf = await new Promise((resolve, reject) => loader.parse(data, '', resolve, reject));
  return { root: gltf.scene, by: 'three', fallback: null };
}

/**
 * The parts optimizeGlb stamps (lib/model/optimizeGlb.ts), counted on three's reading of the original, where
 * GLTFLoader keeps each node's own name in userData.name: every named node that draws something, itself or
 * below it. Same-named siblings that draw are one part (optimizeGlb wraps them in one), and none under a parent
 * of that same name (the parent is the part).
 */
export function expectedParts(root) {
  const nameOf = (o) => (typeof o.userData?.name === 'string' ? o.userData.name : '');
  const draws = (o) => drawableType(o) !== null || o.children.some(draws);
  let parts = 0;
  const visit = (parent) => {
    const siblings = new Map();
    for (const child of parent.children) {
      const name = nameOf(child);
      if (name && draws(child)) siblings.set(name, (siblings.get(name) ?? 0) + 1);
    }
    siblings.forEach((count, name) => {
      if (count === 1 || nameOf(parent) !== name) parts++;
    });
    parent.children.forEach(visit);
  };
  visit(root);
  return parts;
}

/** How many objects of the copy carry optimizeGlb's part marker. */
function partMarkers(root) {
  let n = 0;
  root.traverse((o) => { if (o.userData?.[PART_MARKER] === true) n++; });
  return n;
}

/**
 * A GLB or glTF copy against its original. The copy is optimizeGlb's tidy-up, which welds, joins and flattens by
 * design, so objects and crease edges are not compared; what is drawn is:
 *   size       the original's drawn box has a size (every tolerance is a fraction of it)
 *   copy size  the box of the vertices each side draws, and the box of every vertex (what the viewer's
 *              <Center precise> centres on), agree within the tolerance; every stored box is its vertices' box
 *   triangles  the same count
 *   items      every triangle, segment and point one to one within 1e-6 × size, with its normals, UVs, colours
 *              and material (names aside: dedup merges equal materials and textures whatever their names)
 *   materials  the same distinct materials, names aside
 *   parts      at or under the part line, one part marker per part the original has (2 or more), else none; over
 *              it, no marker and the scene's stikoParts says dropped, with the original's count
 *   rays       the 64 fixed rays hit both alike
 */
export async function compareGltfCopy(format, reference, gltf, { partsLine = PARTS_LINE } = {}) {
  const a = reference.root;
  const b = gltf.scene;
  const original = vertexBoxes(a, true);
  const copy = vertexBoxes(b, true);
  const box = original.drawn;
  const size = box.getSize(new THREE.Vector3()).length();
  const tol = MERGED_TOLERANCE * size;
  const ia = await drawnItems(a, { materialNames: false, mappedUvs: true });
  const ib = await drawnItems(b, { materialNames: false, mappedUvs: true });
  const expected = expectedParts(a);
  const markers = partMarkers(b);
  const dropped = droppedPartsOf(b.userData);
  const result = {
    format,
    reference: reference.by,
    size: shown(size),
    drawnBoxOff: shown(boxOff(original.drawn, copy.drawn)),
    allBoxOff: shown(boxOff(original.all, copy.all)),
    boundsOff: storedBoundsOff(b, tol),
    triangles: [triangleCount(ia), triangleCount(ib)],
    drawn: [ia.n, ib.n],
    items: unmatchedItems(ia, ib, tol),
    materials: [ia.kinds.length, ib.kinds.length],
    parts: { expected, markers, dropped: dropped?.count ?? null, line: partsLine },
  };
  const partsOk = expected > partsLine
    ? markers === 0 && dropped?.count === expected
    : dropped === null && markers === (expected >= 2 ? expected : 0);
  result.rays = rayMismatches(a, b, box, size, tol);
  const checks = [
    ['size', Number.isFinite(size) && size > 0],
    ['copy size', near(boxOff(original.drawn, copy.drawn), 0, tol) && near(boxOff(original.all, copy.all), 0, tol) && result.boundsOff === 0],
    ['triangles', result.triangles[0] === result.triangles[1]],
    ['items', result.items.original === 0 && result.items.copy === 0],
    ['materials', JSON.stringify(ia.kinds) === JSON.stringify(ib.kinds)],
    ['parts', partsOk],
    ['rays', result.rays.mismatches === 0],
  ];
  result.failed = checks.filter(([, pass]) => !pass).map(([name]) => name);
  result.ok = result.failed.length === 0;
  return result;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
```

**The command.** In `copy-worker/mesh/compare_copy.mjs`, replace this text (it occurs once):

```js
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
```

with:

```js
  const [format, original, copy, flag, value] = process.argv.slice(2);
  const gltfFormat = GLTF_FORMATS.has(format);
  const flagOk = flag === undefined || (gltfFormat ? flag === '--parts-line' && /^\d+$/.test(value ?? '') : flag === '--stream');
  if (!format || !original || !copy || !flagOk) {
    process.stderr.write('usage: compare_copy.mjs <format> <original> <copy.glb> [--stream]; <glb|gltf> <original> <copy.glb> [--parts-line N]\n');
    process.exit(2);
  }
  try {
    const started = Date.now();
    const reference = gltfFormat ? await referenceGltf(format, original) : await referenceScene(format, original, { stream: flag === '--stream' });
    const bytes = readFileSync(copy);
    const gltf = await loadCopy(new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength));
    const result = gltfFormat
      ? await compareGltfCopy(format, reference, gltf, flag ? { partsLine: Number(value) } : {})
      : await compareCopy(format, reference, gltf);
```

(`loadCopy` opens the copy as the viewer does: `GLTFLoader` with the meshopt decoder and the mesh copy plugin, which leaves a GLB with no `stikoCopy` extras alone.)

- [ ] **Step 5: The four GLB and glTF kinds in `make_big.mjs`**

**The header and the import.** In `copy-worker/mesh/gen/make_big.mjs`, replace this text (it occurs once):

```js
//   node copy-worker/mesh/gen/make_big.mjs <kind> <out> [MiB, default 300]
// obj-exact and dae-exact have a fixed size; every other kind is written until it reaches [MiB].
import { closeSync, openSync, statSync, writeSync } from 'node:fs';
import { crc32, deflateSync } from 'node:zlib';
import { Zip, ZipDeflate, ZipPassThrough, strToU8 } from 'fflate';
```

with:

```js
//   glb-parts  a GLB, one named node per tile (a part), positions, normals and UVs, three materials
//              (colours); every tile has the same index and UV bytes, so the copy's dedup shares them
//   glb-many   a GLB of [parts] named parts (default PARTS_LINE + 1000, lib/model/glbCopy.ts), each a small
//              8 × 8-quad patch (128 triangles) placed by its node's translation: more parts than a copy keeps
//   glb-textured  a GLB, one named tile per texture, each its own material with its own generated PNG
//              (4096 × 4096 at 64 MiB and over, else 128 × 128): mostly images, so its copy is near its size
//   gltf-big   glb-parts as a .gltf: one buffer, embedded as a base64 data: URI, [MiB] the size of the text
//   node copy-worker/mesh/gen/make_big.mjs <kind> <out> [MiB, default 300; for glb-many the part count]
// obj-exact and dae-exact have a fixed size; every other kind is written until it reaches [MiB].
import { closeSync, openSync, statSync, writeSync } from 'node:fs';
import { crc32, deflateSync } from 'node:zlib';
import { Zip, ZipDeflate, ZipPassThrough, strToU8 } from 'fflate';
import { PARTS_LINE } from '../../../lib/model/glbCopy.ts';
```

**Textures that differ.** In `copy-worker/mesh/gen/make_big.mjs`, replace this text (it occurs once):

```js
/** Earth colours by height band, and fine noise in the low bits: the noise keeps the PNG from shrinking. */
function terrainTexture(size) {
  return png(size, size, (x, y, rgb) => {
    const band = Math.floor(4 + 4 * Math.sin(x / 97) * Math.cos(y / 131)) & 7;
    const n = hash2(x, y);
```

with:

```js
/**
 * Earth colours by height band, and fine noise in the low bits: the noise keeps the PNG from shrinking. Each
 * seed gives other noise, so two textures are never the same bytes (a GLB copy's dedup would merge them).
 */
function terrainTexture(size, seed = 0) {
  return png(size, size, (x, y, rgb) => {
    const band = Math.floor(4 + 4 * Math.sin(x / 97) * Math.cos(y / 131)) & 7;
    const n = hash2(x, y + seed * size);
```

(Seed 0, the existing callers' default, gives exactly today's bytes: the 3MF gate files do not change.)

**The GLB writer and the kinds.** In `copy-worker/mesh/gen/make_big.mjs`, replace this text (it occurs once):

```js
const [kind, out, mib] = process.argv.slice(2);
const target = Number(mib ?? 300) * MIB;
const KINDS = { obj, stl, ply, dae, '3mf': threeMf, '3ds': tds };
const FIXED = ['obj-exact', 'dae-exact', '3mf-colour'];
if (!(kind in KINDS) && !FIXED.includes(kind)) {
  process.stderr.write('usage: make_big.mjs <obj|obj-exact|stl|ply|dae|dae-exact|3mf|3mf-colour|3ds> <out> [MiB]\n');
  process.exit(64);
}
```

with:

```js
// ---- GLB and glTF (copy-worker/gltf/): one named node per part, each with one mesh of one primitive ----

const TILE_BYTES = V * 32 + T * 12; // positions, normals and UVs (32 bytes a vertex), and the uint32 index
const PATCH = 8; // quads per glb-many patch side
const PATCH_V = (PATCH + 1) * (PATCH + 1);
const PLAIN = COLORS.map((c, k) => ({
  name: `material_${k}`,
  pbrMetallicRoughness: { baseColorFactor: [...c.map((x) => x / 255), 1], metallicFactor: 0, roughnessFactor: 0.8 },
}));

/** glb-many's part i: an 8 × 8-quad patch about its own origin; its node puts it on a 200-wide grid. */
function patch(i) {
  const positions = new Float32Array(PATCH_V * 3);
  const normals = new Float32Array(PATCH_V * 3);
  for (let j = 0, v = 0; j <= PATCH; j++) {
    for (let k = 0; k <= PATCH; k++, v++) {
      positions.set([k, j, 0.25 * Math.sin((k + i) * 0.7) * Math.cos(j * 0.9)], v * 3);
      normals.set([0, 0, 1], v * 3);
    }
  }
  const index = new Uint32Array(PATCH * PATCH * 6);
  for (let j = 0, q = 0; j < PATCH; j++) {
    for (let k = 0; k < PATCH; k++, q += 6) {
      const a = j * (PATCH + 1) + k;
      index.set([a, a + 1, a + PATCH + 2, a, a + PATCH + 2, a + PATCH + 1], q);
    }
  }
  return { positions, normals, index, translation: [(i % 200) * 10, Math.floor(i / 200) * 10, 0] };
}

/**
 * Writes a GLB (or, with { gltf: true }, a .gltf whose one buffer is a base64 data: URI) in two passes over its
 * parts: the JSON first, which needs every buffer view's length and every position's bounds, then the binary,
 * part by part, so only one part is ever held. part(i) gives { positions, normals?, uvs?, index, translation? }
 * (Float32Array, Uint32Array) and is called twice for each i. Part i is node `part_<i>` with mesh `part_<i>`,
 * drawn with materials[materialOf(i)]. images: PNG bytes, held whole, one texture each, written first.
 */
function writeGltf(w, count, part, { materials, materialOf, images = [], gltf = false }) {
  const json = {
    asset: { version: '2.0', generator: 'Stiko fidelity gate (make_big.mjs)' },
    scene: 0,
    scenes: [{ nodes: Array.from({ length: count }, (_, i) => i) }],
    nodes: [], meshes: [], materials, accessors: [], bufferViews: [],
  };
  let offset = 0;
  const view = (byteLength, target) => {
    json.bufferViews.push({ buffer: 0, byteOffset: offset, byteLength, ...(target ? { target } : {}) });
    offset += byteLength;
    return json.bufferViews.length - 1;
  };
  if (images.length) {
    json.images = images.map((bytes) => ({ bufferView: view(bytes.length), mimeType: 'image/png' }));
    json.textures = images.map((_, k) => ({ source: k }));
  }
  const padding = (4 - (offset % 4)) % 4; // accessors start on 4 bytes
  offset += padding;
  for (let i = 0; i < count; i++) {
    const p = part(i);
    const min = [Infinity, Infinity, Infinity];
    const max = [-Infinity, -Infinity, -Infinity];
    for (let k = 0; k < p.positions.length; k++) {
      min[k % 3] = Math.min(min[k % 3], p.positions[k]);
      max[k % 3] = Math.max(max[k % 3], p.positions[k]);
    }
    const n = p.positions.length / 3;
    const accessor = (array, type, extra = {}) => {
      json.accessors.push({ bufferView: view(array.byteLength, array instanceof Uint32Array ? 34963 : 34962),
        componentType: array instanceof Uint32Array ? 5125 : 5126, count: array instanceof Uint32Array ? array.length : n, type, ...extra });
      return json.accessors.length - 1;
    };
    const attributes = { POSITION: accessor(p.positions, 'VEC3', { min, max }) };
    if (p.normals) attributes.NORMAL = accessor(p.normals, 'VEC3');
    if (p.uvs) attributes.TEXCOORD_0 = accessor(p.uvs, 'VEC2');
    const indices = accessor(p.index, 'SCALAR');
    json.meshes.push({ name: `part_${i}`, primitives: [{ attributes, indices, material: materialOf(i) }] });
    json.nodes.push({ name: `part_${i}`, mesh: i, ...(p.translation ? { translation: p.translation } : {}) });
  }
  const bytes = offset;
  const parts = function* () {
    yield* images;
    yield Buffer.alloc(padding);
    for (let i = 0; i < count; i++) {
      const p = part(i);
      for (const a of [p.positions, p.normals, p.uvs, p.index]) if (a) yield Buffer.from(a.buffer, a.byteOffset, a.byteLength);
    }
  };
  if (gltf) {
    json.buffers = [{ byteLength: bytes, uri: 'data:application/octet-stream;base64,' }];
    const text = JSON.stringify(json);
    const cut = text.lastIndexOf('"}]}'); // the uri's closing quote, the buffer, the list and the document
    w.write(text.slice(0, cut));
    let carry = Buffer.alloc(0); // base64 goes 3 bytes at a time: what is left over waits for the next chunk
    for (const chunk of parts()) {
      const all = carry.length ? Buffer.concat([carry, chunk]) : chunk;
      const whole = all.length - (all.length % 3);
      w.write(all.subarray(0, whole).toString('base64'));
      carry = Buffer.from(all.subarray(whole));
    }
    w.write(carry.toString('base64'));
    w.write(text.slice(cut));
    return;
  }
  json.buffers = [{ byteLength: bytes }];
  const text = Buffer.from(JSON.stringify(json));
  const jsonChunk = Buffer.concat([text, Buffer.alloc((4 - (text.length % 4)) % 4, 0x20)]);
  const header = Buffer.alloc(20);
  header.write('glTF', 0, 'latin1');
  header.writeUInt32LE(2, 4);
  header.writeUInt32LE(12 + 8 + jsonChunk.length + 8 + bytes, 8);
  header.writeUInt32LE(jsonChunk.length, 12);
  header.writeUInt32LE(0x4e4f534a, 16); // JSON
  w.write(header);
  w.write(jsonChunk);
  const bin = Buffer.alloc(8);
  bin.writeUInt32LE(bytes, 0);
  bin.writeUInt32LE(0x004e4942, 4); // BIN
  w.write(bin);
  for (const chunk of parts()) w.write(chunk);
}

const tilePart = (i) => {
  const { positions, normals, uvs, index } = tile(i);
  return { positions, normals, uvs, index };
};

function glbParts(w, target, gltf = false) {
  const binary = gltf ? (target * 3) / 4 : target; // a .gltf's text holds 4 base64 characters per 3 bytes
  writeGltf(w, Math.max(1, Math.ceil(binary / TILE_BYTES)), tilePart, { materials: PLAIN, materialOf: (i) => i % 3, gltf });
}

function glbMany(w, count) {
  writeGltf(w, count, patch, { materials: PLAIN, materialOf: (i) => i % 3 });
}

function glbTextured(w, target) {
  const side = target >= 64 * MIB ? 4096 : 128;
  const images = [];
  let bytes = 0;
  while (images.length === 0 || bytes < target) {
    const image = terrainTexture(side, images.length);
    images.push(image);
    bytes += image.length + TILE_BYTES;
  }
  const materials = images.map((_, k) => ({
    name: `textured_${k}`, pbrMetallicRoughness: { baseColorTexture: { index: k }, metallicFactor: 0, roughnessFactor: 0.8 },
  }));
  writeGltf(w, images.length, tilePart, { materials, materialOf: (i) => i, images });
}

const [kind, out, mib] = process.argv.slice(2);
const target = Number(mib ?? 300) * MIB;
const KINDS = {
  obj, stl, ply, dae, '3mf': threeMf, '3ds': tds,
  'glb-parts': glbParts, 'glb-textured': glbTextured, 'gltf-big': (w, bytes) => glbParts(w, bytes, true),
};
const FIXED = ['obj-exact', 'dae-exact', '3mf-colour', 'glb-many'];
if (!(kind in KINDS) && !FIXED.includes(kind)) {
  process.stderr.write('usage: make_big.mjs <obj|obj-exact|stl|ply|dae|dae-exact|3mf|3mf-colour|3ds|glb-parts|glb-many|glb-textured|gltf-big> <out> [MiB | parts]\n');
  process.exit(64);
}
```

(`tile`, `V`, `T`, `MIB`, `COLORS`, `png`, `hash2` and `sink` are the file's own, above. `writeGltf` holds one part at a time and streams the binary, so a 400 MiB `.gltf` needs no more memory than its JSON and its biggest part.)

**`glb-many`'s part count.** In `copy-worker/mesh/gen/make_big.mjs`, replace this text (it occurs once):

```js
  note = `, model XML ${(xml / MIB).toFixed(1)} MiB, ${tiles} tiles + 2 in a component`;
} else KINDS[kind](w, target);
```

with:

```js
  note = `, model XML ${(xml / MIB).toFixed(1)} MiB, ${tiles} tiles + 2 in a component`;
} else if (kind === 'glb-many') {
  const parts = Number(mib ?? PARTS_LINE + 1000);
  glbMany(w, parts);
  note = `, ${parts} parts`;
} else KINDS[kind](w, target);
```

- [ ] **Step 6: Run it and watch it pass**

Run: `node --test copy-worker/gltf/tests/gate.test.mjs`
Expected: `ℹ tests 9`, `ℹ pass 9`, `ℹ fail 0` (about 10 s).

Run: `node --test copy-worker/gltf/tests/*.test.mjs`
Expected: `ℹ tests 17`, `ℹ pass 17`, `ℹ fail 0`.

Run: `node --test copy-worker/mesh/tests/*.test.mjs`
Expected: `ℹ tests 109`, `ℹ pass 109`, `ℹ fail 0` (the mesh comparison is unchanged).

Run: `S=$(mktemp -d) && node copy-worker/mesh/gen/make_big.mjs glb-many $S/m.glb 12 && node copy-worker/mesh/gen/make_big.mjs nope $S/x; echo "exit $?"; rm -rf $S`
Expected: `glb-many: 0.0 MiB, 12 parts`, then the usage line naming the four new kinds, then `exit 64`.

- [ ] **Step 7: Commit**

```bash
git add copy-worker/mesh/describe.mjs copy-worker/mesh/compare_copy.mjs copy-worker/mesh/gen/make_big.mjs \
  copy-worker/gltf/tests/gate.test.mjs
git commit -m "$(cat <<'EOF'
feat(copy-worker): the mesh gate compares GLB and glTF copies; make_big writes their four gate files

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
EOF
)"
```

### Task 8: Measure the part line

`PARTS_LINE` should be the largest part count whose copy the viewer still draws at 30 frames a second or more while orbiting and answers a click in under 150 ms (spec, "Measuring the part line"). This task measures copies of `glb-many` files at 5,000, 10,000, 20,000 and 40,000 parts in the real viewer (a production build, Chrome with its GPU, the 2026-12-13 bench method), writes the numbers into the README, and changes `PARTS_LINE` only if they say so.

**Memory rule.** The 40,000-part original is about 160 MiB and its copy-making needs a few GiB; Chrome needs more. Before Step 2 and again before each bench run, check swap. If swap free is under 1 GB at Step 1, measure nothing: keep 10,000, go straight to Step 7's second README text, and say so in the report. If it drops under 1 GB later, stop the runs there and use the counts measured so far.

**Files:**
- Modify: `copy-worker/README.md` (always); `lib/model/glbCopy.ts` and `scripts/tests/glbCopy.test.mjs` (only if the line changes)
- Temporary, never committed: `app/portal/bench-3d/page.tsx`, files under `~/Desktop/stiko-large-samples/partline/`

**Interfaces:**
- Consumes: `make_big.mjs glb-many` (Task 7), `build_gltf.mjs --parts-line` (Task 4), the bench runner `~/Desktop/stiko-large-samples/runner/bench.mjs` (outside the repo; it prints one JSON line with `outcome`, `readyS`, `orbitFps`, `clickBlockMs`, `jsHeapMiB`, `peakRssMiB`).
- Produces: the README section "The part line"; `PARTS_LINE`'s value (10,000 unless measured otherwise).

- [ ] **Step 1: Check memory**

Run: `sysctl vm.swapusage`
Expected: one line, `vm.swapusage: total = ...M  used = ...M  free = ...M`. If `free` is under 1024M, skip to Step 7 (second text). On 2026-12-18, while this plan was written, it was 705M.

- [ ] **Step 2: Make the copies, one at a time**

```bash
P=~/Desktop/stiko-large-samples/partline
mkdir -p $P
for n in 5000 10000 20000 40000; do
  node copy-worker/mesh/gen/make_big.mjs glb-many $P/many-$n.glb $n
  node --max-old-space-size=8192 copy-worker/gltf/build_gltf.mjs $P/many-$n.glb $P/many-$n.copy.glb --parts-line 1000000
  rm $P/many-$n.glb
  sysctl vm.swapusage
done
```

Expected, for each count: the `glb-many: ... MiB, <n> parts` line, then build_gltf's JSON line with `"parts":<n>` and `"droppedParts":0` (`--parts-line 1000000` keeps every part, so the copy is what a line above `n` would give), then the swap line. Stop the loop (Ctrl-C) if swap free drops under 1 GB, and measure only the copies made.

- [ ] **Step 3: The bench page (temporary)**

Create `app/portal/bench-3d/page.tsx` with exactly this content (the 2026-12-13 spike's page; `/portal` pages need no sign-in, `lib/routeAccess.ts`):

```tsx
'use client';

// SPIKE HARNESS (spike/large-3d-files) — not for main. Mounts the real viewer exactly as
// ViewerContainer does (ModelErrorBoundary > ModelViewer) for a file served from
// public/uploads/bench/, and records on window when it is on screen or has failed.
import { useEffect, useState } from 'react';
import ModelViewer from '@/components/viewers/ModelViewer';
import ModelErrorBoundary from '@/components/viewers/ModelErrorBoundary';

declare global {
  interface Window {
    __bench?: { start: number; ready?: number; failed?: boolean; message?: string };
  }
}

export default function Bench() {
  const [file, setFile] = useState<{ url: string; bytes: number } | null>(null);

  useEffect(() => {
    const q = new URLSearchParams(location.search);
    window.__bench = { start: performance.now() };
    // Files come from a separate static server (cross-origin, like R2 in production): `next start`
    // only serves public/ files that existed at build time.
    setFile({ url: q.get('u') ?? `${location.origin}/uploads/bench/${q.get('f')}`, bytes: Number(q.get('bytes') || 0) });
  }, []);

  if (!file) return null;
  return (
    <div style={{ width: 1280, height: 800, position: 'relative' }}>
      <ModelErrorBoundary
        onReady={() => {
          // The boundary calls this on failure; the viewer calls it on success. Tell them apart
          // by whether the boundary's message is on screen a tick later.
          setTimeout(() => {
            const b = window.__bench!;
            if (b.ready === undefined) b.ready = performance.now();
            const msg = document.querySelector('[role="alert"], .text-red-500, .text-red-600');
            if (msg) { b.failed = true; b.message = msg.textContent ?? ''; }
          }, 50);
        }}
        onFailed={() => {
          const b = window.__bench!;
          b.failed = true;
          b.message = document.body.innerText.slice(0, 400);
          if (b.ready === undefined) b.ready = performance.now();
        }}
      >
        <ModelViewer
          url={file.url}
          bytes={file.bytes}
          partColors={{}}
          hiddenParts={[]}
          highlightedPart={null}
          measurePreviewColor="#ff0000"
          onReady={() => {
            const b = window.__bench!;
            if (b.ready === undefined) b.ready = performance.now();
          }}
        />
      </ModelErrorBoundary>
    </div>
  );
}
```

- [ ] **Step 4: Build and start the app (two terminals)**

In terminal 1, from the worktree root:

```bash
export AUTH_SECRET=dev-only-local-harness DATABASE_URL='postgresql://u:p@127.0.0.1:5432/db' R2_ACCESS_KEY_ID=dev R2_SECRET_ACCESS_KEY=dev R2_ENDPOINT_URL='https://example.invalid' R2_BUCKET_NAME=dev
npx next build && npx next start -p 3300
```

Expected: the build ends with its route table (including `/portal/bench-3d`), then `Ready` on port 3300. Leave it running.

In terminal 2, serve the copies with CORS (as R2 serves files to the app):

```bash
node -e "const h=require('http'),f=require('fs'),p=require('path');const R=process.argv[1];h.createServer((q,s)=>{const x=p.join(R,p.basename(decodeURIComponent(new URL(q.url,'http://x').pathname)));if(!f.existsSync(x)||!f.statSync(x).isFile()){s.writeHead(404,{'Access-Control-Allow-Origin':'*'});return s.end()}s.writeHead(200,{'Access-Control-Allow-Origin':'*','Content-Length':f.statSync(x).size,'Content-Type':'application/octet-stream'});f.createReadStream(x).pipe(s)}).listen(3401,'127.0.0.1')" ~/Desktop/stiko-large-samples/partline
```

Leave it running.

- [ ] **Step 5: Bench each copy (a third terminal, from the worktree root)**

```bash
for n in 5000 10000 20000 40000; do
  [ -f ~/Desktop/stiko-large-samples/partline/many-$n.copy.glb ] || continue
  sysctl vm.swapusage
  BENCH_URL=http://127.0.0.1:3401/many-$n.copy.glb node ~/Desktop/stiko-large-samples/runner/bench.mjs ../partline/many-$n.copy.glb --timeout=300
done
```

Expected: for each copy, one JSON line ending the run, `"outcome":"rendered"` with numbers for `readyS`, `orbitFps` and `clickBlockMs` (the runner also appends it to `~/Desktop/stiko-large-samples/results/bench.jsonl`). The file argument is resolved from the runner's `gen/` folder, so `../partline/...` points at these copies; `BENCH_URL` is where the browser fetches them. Any other `outcome` (`failed`, `crashed`, `hung`) counts as a failed count. Stop if swap free drops under 1 GB.

- [ ] **Step 6: Decide the line**

The line is the largest measured count with `"outcome":"rendered"`, `orbitFps` 30 or more and `clickBlockMs` under 150. The counts are already round.
- If that is 10,000: change no code.
- If it is 5,000, 20,000 or 40,000: in `lib/model/glbCopy.ts` replace `export const PARTS_LINE = 10_000;` with that number (`5_000`, `20_000` or `40_000`) and the doc's `10,000 to start; set by measuring the viewer` with `<n> (measured <date>); set by measuring the viewer`; in `scripts/tests/glbCopy.test.mjs` replace `test('the part line starts at 10,000 and the note is the spec\'s', () => {` with the same title naming the new number and `assert.equal(PARTS_LINE, 10_000);` with the new number. Then run `npm test` (expected `ℹ pass 1758`, `ℹ fail 0`) and `node --test copy-worker/gltf/tests/*.test.mjs` (expected `ℹ pass 17`, `ℹ fail 0`; `glb-many`'s default and the gate test follow `PARTS_LINE`).
- If even 5,000 fails: change no code, and report it to the controller as a finding (the spec's 10,000 then has no measured support).

- [ ] **Step 7: Write the numbers into the README**

In `copy-worker/README.md`, replace this text (it occurs once):

```markdown
## Secret and deploy
```

with the first text below if you measured, filling each `<...>` from Step 5's JSON lines (copy size from `ls -l`, in MiB to one decimal; a count not measured gets a row saying why), or with the second if Step 1 or 2 stopped you.

First text (measured):

```markdown
## The part line

`PARTS_LINE` in `lib/model/glbCopy.ts` is the most parts a GLB or glTF copy keeps. A file with more gets a
copy joined across parts, as a file without names does, and its Parts panel shows one line, "This model
has too many parts to list them here." The line is the largest part count whose copy the viewer drew at 30
frames a second or more while orbiting and answered a click in under 150 ms. Measured <date> on this laptop
(16 GB, Apple GPU), in Chrome on a production build, with the 2026-12-13 bench method
(`~/Desktop/stiko-large-samples/runner/bench.mjs`, which mounts the real viewer on a temporary page), on
copies of `make_big.mjs glb-many <parts>` made with `build_gltf.mjs --parts-line 1000000` (every part kept):

| Parts | Copy (MiB) | Opened in (s) | Orbit (fps) | Click (ms) |
|---|---|---|---|---|
| 5,000 | <size> | <readyS> | <orbitFps> | <clickBlockMs> |
| 10,000 | <size> | <readyS> | <orbitFps> | <clickBlockMs> |
| 20,000 | <size> | <readyS> | <orbitFps> | <clickBlockMs> |
| 40,000 | <size> | <readyS> | <orbitFps> | <clickBlockMs> |

So `PARTS_LINE` is <line>. Measure again after changing how the viewer draws or picks parts.

## Secret and deploy
```

Second text (not measured):

```markdown
## The part line

`PARTS_LINE` in `lib/model/glbCopy.ts` is the most parts a GLB or glTF copy keeps. A file with more gets a
copy joined across parts, as a file without names does, and its Parts panel shows one line, "This model
has too many parts to list them here." It is 10,000, the spec's starting value, not yet measured: on <date>
this laptop had <free> MB of swap free, under the 1 GB the measurement needs. Measure it as Task 8 of
`docs/superpowers/plans/2026-12-18-large-glb-copies.md` says (copies of `make_big.mjs glb-many` at 5,000,
10,000, 20,000 and 40,000 parts in the real viewer; the line is the largest count at 30 frames a second or
more while orbiting and clicks under 150 ms).

## Secret and deploy
```

- [ ] **Step 8: Clean up**

Stop the static server (terminal 2) and the app (terminal 1) with Ctrl-C. Then:

```bash
rm -rf app/portal/bench-3d ~/Desktop/stiko-large-samples/partline
git status --short
```

Expected: ` M copy-worker/README.md`, plus ` M lib/model/glbCopy.ts` and ` M scripts/tests/glbCopy.test.mjs` if Step 6 changed the line, and nothing else from this task (no `app/portal/bench-3d/`; untracked handoff folders, if they show, are never added). `.next/` is ignored by git.

- [ ] **Step 9: Commit**

If the line did not change:

```bash
git add copy-worker/README.md
git commit -m "$(cat <<'EOF'
docs(copy-worker): the GLB copy's part line and how it was measured

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
EOF
)"
```

If it changed, add `lib/model/glbCopy.ts scripts/tests/glbCopy.test.mjs` to the same `git add`, and start the message with `feat(model): the part line is <n>, measured in the viewer` instead.

### Task 9: README, and every suite

The README's opening, its "How a copy is made", its Files table, the image paragraph, the test commands, the mesh gate's 17 files and the rollback SQL describe the GLB and glTF route. Then every suite runs once more.

**Files:**
- Modify: `copy-worker/README.md`

**Interfaces:**
- Consumes: the names from Tasks 1 to 8 (`build_gltf.mjs`, `gltf_copy.mjs`, `PARTS_LINE`, `stikoParts`, the four `make_big.mjs` kinds, the section "The part line" Task 8 wrote).
- Produces: documentation only.

- [ ] **Step 1: Edit the README**

**The opening.** In `copy-worker/README.md`, replace this text (it occurs once):

```markdown
Makes the viewing copy (a GLB) of every STEP, IGES and BREP file, and of OBJ, FBX, 3MF, STL, PLY, DAE
and 3DS files over 100 MiB, on CPUs, so no browser has to convert or parse those files on every open.
Specs: `docs/superpowers/specs/2026-12-13-step-server-copies-design.md` (CAD) and
`docs/superpowers/specs/2026-12-15-large-mesh-copies-design.md` (mesh files).
```

with:

```markdown
Makes the viewing copy (a GLB) of every STEP, IGES and BREP file, and of OBJ, FBX, 3MF, STL, PLY, DAE,
3DS, GLB and glTF files over 100 MiB, on CPUs, so no browser has to convert or parse those files on every
open. Specs: `docs/superpowers/specs/2026-12-13-step-server-copies-design.md` (CAD),
`docs/superpowers/specs/2026-12-15-large-mesh-copies-design.md` (mesh files) and
`docs/superpowers/specs/2026-12-18-large-glb-copies-design.md` (GLB and glTF files).
```

**How a GLB or glTF copy is made.** In `copy-worker/README.md`, replace this text (it occurs once):

```markdown
transient. The log line holds counts only (`copy-worker: mesh copy {...}`).
```

with:

```markdown
transient. The log line holds counts only (`copy-worker: mesh copy {...}`).

**GLB and glTF files** (Stiko only sends those over 100 MiB) take `gltf/build_gltf.mjs`: the browser's own
tidy-up, `lib/model/optimizeGlb.ts` (the one the uploader runs on every GLB up to 100 MiB), made on the
server, then compressed losslessly (meshopt, no quantization). A `.gltf` must be one file, its buffers and
images `data:` URIs. Refused with exit 2 (`unreadable`): a file that needs a buffer or image outside
itself, one requiring any extension but `EXT_meshopt_compression` (Draco, KTX2, quantization, GPU
instancing), and a `.gltf` past V8's string limit (about 512 MiB). The copy keeps the file's parts (its
named nodes, as the Parts panel lists them) up to `PARTS_LINE` ("The part line", below); a file with more
is joined across parts, as a file without names is, and its scene's extras say
`stikoParts: { dropped: true, count }`, so the Parts panel shows a note instead of a list. A copy may be as
big as its original (images cannot shrink without changing the look), so this route's output cap is the
original's size, not 400 MiB. Limits, exit codes and the log line (`copy-worker: gltf copy {...}`, counts
only) are the mesh route's. The copy is a plain GLB: no layout extras, no copy plugin needed.
```

**The Files table.** In `copy-worker/README.md`, replace this text (it occurs once):

```markdown
and the gate's `compare_copy.mjs` (with `zip_directory.mjs`, which reads a zip's entry sizes from its central directory) |
```

with:

```markdown
and the gate's `compare_copy.mjs` (with `zip_directory.mjs`, which reads a zip's entry sizes from its central directory; it also compares GLB and glTF copies) |
| `gltf/` | The GLB and glTF route: `build_gltf.mjs` (the command) and `gltf_copy.mjs` (read and refuse, tidy up, compress) |
```

**The image.** In `copy-worker/README.md`, replace this text (it occurs once):

```markdown
(change the pin in app.py to match), or mesh copies will drift from what browsers load.
```

with:

```markdown
(change the pin in app.py to match), or mesh copies will drift from what browsers load.

It also copies lib/model/optimizeGlb.ts, fastDedup.ts and glbCopy.ts: redeploy after changing any of them,
or GLB and glTF copies will drift from the tidy-up browsers make of every GLB up to 100 MiB.
```

**The tests.** In `copy-worker/README.md`, replace this text (it occurs once):

```markdown
node --test copy-worker/mesh/tests/*.test.mjs
```

with:

```markdown
node --test copy-worker/mesh/tests/*.test.mjs
node --test copy-worker/gltf/tests/*.test.mjs   # the GLB and glTF route, and the gate's pieces on small files
```

**When to run the mesh gate.** In `copy-worker/README.md`, replace this text (it occurs once):

```markdown
Run it before switching any mesh format on in `SERVER_COPY_FORMATS`. Also run it again after changing
anything under `copy-worker/mesh/`, `lib/model/meshCopy.ts`, the three pin, or the glTF Transform pins.
```

with:

```markdown
Run it before switching any mesh format, `glb` or `gltf` on in `SERVER_COPY_FORMATS`. Also run it again
after changing anything under `copy-worker/mesh/` or `copy-worker/gltf/`, `lib/model/meshCopy.ts`,
`optimizeGlb.ts`, `fastDedup.ts` or `glbCopy.ts`, the three pin, or the glTF Transform pins.
```

**The four new files.** In `copy-worker/README.md`, replace this text (it occurs once):

```markdown
node copy-worker/mesh/gen/make_big.mjs 3ds $G/full/big.3ds 200
```

with:

```markdown
node copy-worker/mesh/gen/make_big.mjs 3ds $G/full/big.3ds 200
node copy-worker/mesh/gen/make_big.mjs glb-parts $G/full/parts.glb 300
node copy-worker/mesh/gen/make_big.mjs glb-many $G/full/many.glb
node copy-worker/mesh/gen/make_big.mjs glb-textured $G/full/textured.glb 200
node copy-worker/mesh/gen/make_big.mjs gltf-big $G/full/big.gltf 400
```

**The count, and what each new file checks.** In `copy-worker/README.md`, replace this text (it occurs once):

```markdown
That is 13 files (about 2.5 GB: the first 12 measured 2026-12-16, plus the 67 MiB of `colour-mid.3mf`),
so 13 lines and the verdict. `exact.obj`, `exact.dae`, `exact.fbx` and
`textured.fbx` get exact copies; `colour.3mf` (5.6M triangles), `colour-mid.3mf` (1,966,080 triangles)
and the seven `big.*` files merged ones.
```

with:

```markdown
That is 17 files (about 3.5 GB: the first 12 measured 2026-12-16, plus the 67 MiB of `colour-mid.3mf` and
about 975 MiB of GLB and glTF), so 17 lines and the verdict. `exact.obj`, `exact.dae`, `exact.fbx` and
`textured.fbx` get exact copies; `colour.3mf` (5.6M triangles), `colour-mid.3mf` (1,966,080 triangles)
and the seven mesh `big.*` files merged ones. The four GLB and glTF files get the tidy-up's copies, and
their lines say `"parts":{"expected":…,"markers":…,"dropped":…,"line":…}`:
- `parts.glb` (300 MiB, 340 named parts in three colours) and `big.gltf` (400 MiB of text: the same kind
  of model in one base64 buffer) keep their parts: `markers` equals `expected` (340), `dropped` is null.
- `many.glb` (about 43 MiB, `PARTS_LINE` + 1,000 parts of 128 triangles) has more parts than a copy keeps:
  `markers` is 0 and `dropped` equals `expected`. It is under 100 MiB, so Stiko itself would never send it,
  but the gate runs the worker directly.
- `textured.glb` (about 230 MiB, five 4096 × 4096 PNGs, one per part) is mostly images, so its copy is
  close to its own size, under this route's cap (the original's size). Its `build.peakRssGiB` is the
  route's memory on images: glTF Transform's prune decodes every texture to find single-colour ones.
```

**The reference rule's count.** In `copy-worker/README.md`, replace this text (it occurs once):

```markdown
13 files is one, so no line may say that.
```

with:

```markdown
17 files is one, so no line may say that.
```

**Switching them on.** In `copy-worker/README.md`, replace this text (it occurs once):

```markdown
    format whose gate line failed stays off. `3dm` (Rhino) is ignored there
```

with:

```markdown
    format whose gate line failed stays off. `glb` and `gltf` are added the same way once their four
    gate lines pass. `3dm` (Rhino) is ignored there
```

**Rollback.** In `copy-worker/README.md`, replace this text (it occurs once):

```markdown
in this viewer. STEP, IGES and BREP copies are ordinary GLBs at `converted_storage_key`; mesh copies are
not.
```

with:

```markdown
in this viewer. STEP, IGES and BREP copies are ordinary GLBs at `converted_storage_key`; mesh copies are
not. GLB and glTF copies are ordinary GLBs too, but meshopt-compressed: a viewer without the meshopt
decoder (any deployment older than the 2b-B merge) cannot open them either, so the SQL below detaches
them with the mesh copies.
```

In `copy-worker/README.md`, replace this text (it occurs once):

```markdown
SELECT count(*) FROM files
WHERE converted_storage_key = storage_key || '.glb'
  AND lower(filename) ~ '\.(obj|fbx|3mf|stl|ply|dae|3ds)$';

UPDATE files SET converted_storage_key = NULL, conversion_status = NULL, conversion_job_id = NULL
WHERE converted_storage_key = storage_key || '.glb'
  AND lower(filename) ~ '\.(obj|fbx|3mf|stl|ply|dae|3ds)$';
```

with:

```markdown
SELECT count(*) FROM files
WHERE converted_storage_key = storage_key || '.glb'
  AND lower(filename) ~ '\.(obj|fbx|3mf|stl|ply|dae|3ds|glb|gltf)$';

UPDATE files SET converted_storage_key = NULL, conversion_status = NULL, conversion_job_id = NULL
WHERE converted_storage_key = storage_key || '.glb'
  AND lower(filename) ~ '\.(obj|fbx|3mf|stl|ply|dae|3ds|glb|gltf)$';
```

(A small GLB's own browser copy ends in `.optimized.glb`, never `storage_key || '.glb'`, so it is never detached.)

- [ ] **Step 2: Check the README reads right**

Run: `grep -c "glb-parts\|glb-many\|glb-textured\|gltf-big\|17 files\|build_gltf\|stikoParts\|glb|gltf" copy-worker/README.md`
Expected: `12` (the same whichever text Task 8 wrote).

Run: `grep -n "13 files\|13 lines" copy-worker/README.md`
Expected: no output.

- [ ] **Step 3: Run every suite**

Run: `npm test`
Expected: `ℹ pass 1758`, `ℹ fail 0`.

Run: `npx tsc --noEmit -p .`
Expected: no output, exit 0.

Run: `node --test copy-worker/mesh/tests/*.test.mjs`
Expected: `ℹ tests 109`, `ℹ pass 109`, `ℹ fail 0`.

Run: `node --test copy-worker/gltf/tests/*.test.mjs`
Expected: `ℹ tests 17`, `ℹ pass 17`, `ℹ fail 0`.

Run: `/private/tmp/claude-501/s/420706267724/scratchpad/copyw-venv/bin/python -m pytest -q -p no:cacheprovider cad-worker/tests/test_worker_core.py copy-worker/tests`
Expected: `221 passed`.

Run: `git status --short`
Expected: ` M copy-worker/README.md` and nothing else (Tasks 1 to 8 are committed). Untracked handoff folders (`design_handoff_*`, `logo/`, `stiko_handoff/`), if they show, are never added.

- [ ] **Step 4: Commit**

```bash
git add copy-worker/README.md
git commit -m "$(cat <<'EOF'
docs(copy-worker): the GLB and glTF route, its image files, the gate's 17 files and the rollback SQL

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
EOF
)"
```

## Decisions (for the controller)

These were settled while writing the plan, from the code; each departs from or adds to the spec. Change any before Task 1 if you disagree.

- **`fastDedup` already existed, so it moves rather than arriving from the spike** (Task 1). 2b-B put a Node-only `copy-worker/mesh/fastDedup.ts` in the mesh route (`node:crypto`, meshes and skins only). It moves to `lib/model/` with a browser-safe hash, `dedup()`'s defaults (materials and textures too), and sparse accessors handled exactly as `dedupAccessors` handles them: the spike's version skipped sparse accessors and changed the bytes of the "animated and sparse" fixture. `scene_to_glb.mjs` now passes `[MESH, SKIN]` so mesh copies are unchanged.
- **The part line is decided inside `optimizeGlb`** (Task 2), by a `partsLine` option on the count it has just stamped, not by throwing the segmented result away and rerunning the unsegmented steps on the original (spec step 3). Same copy, read and tidied once instead of twice. The browser never passes the option.
- **Every required extension but meshopt is refused** (Task 4), not only Draco: KTX2, `KHR_mesh_quantization`, `EXT_mesh_gpu_instancing` and any unknown one. The refusal is a verdict (`unreadable`), so once `glb` is on, a 100–210 MiB GLB that requires one of them and that browsers open today (only files uploaded before the 100 MB limit of 2026-12-01) shows "failed" instead of opening. Allowing quantization and instancing would need checking what `optimizeGlb` does to them first.
- **A copy over its original's size is `too_large_output`** (decision 6 as written). Measured here: a 92.4 MiB two-texture `glb-textured` file gave a 91.2 MiB copy. A GLB that is nearly all images and already well packed could end a few bytes over and fail for good; the gate's `textured.glb` checks the common case only.
- **The model cache counts downloaded bytes for every model**, originals and browser variants included, not only server copies (Task 6). For an original the number is the same.
- **The variant route's rule is a pure `serverMakesCopy`** in `lib/serverCopy.ts` (Task 3), unit-tested; the route itself is checked in the PGlite harness outside the repo (not committed), whose old "GLB and glTF are not copied: 400" test changes to "switched off: 503".
- **The gate compares a GLB copy's materials with names left out, and hashes only the UV sets a map reads** (Task 7): `optimizeGlb`'s dedup merges equal materials and textures whatever their names, and its prune drops UVs no texture reads (both invisible). Without the second rule `parts.glb`'s untextured tiles fail every item. `expectedParts` counts on three's tree of the default scene only; a file whose other scenes hold parts would count differently from `optimizeGlb` (no gate file has two scenes).
- **Prune decodes every texture** (glTF Transform's `keepSolidTextures: false`, through sharp, all at once) to turn single-colour ones into factors. That is the browser's behaviour too, and it costs memory on texture-heavy files; `textured.glb`'s `build.peakRssGiB` shows how much.
- **Test counts:** Python goes from 200 to 221, app tests from 1700 to 1758, and the mesh tests stay 109; `copy-worker/gltf/tests` is new (17).
- **The venv the constraints name is broken** (its pytest files were cleaned away on 2026-12-18); "Commands" gives the one-line rebuild.

Spec points found wrong or risky:
- **Decision 7 is not quite true.** Before the 100 MB limit (LIVE 2026-12-01), GLBs of 100–210 MiB could be uploaded and opened in browsers, so some may carry pins, measurements and calibrations made on the original. Once `glb` is on they open from the copy. The copy keeps the original's centre unless the file has orphan vertices (weld and join drop them, and the box moves); pins would then shift. Part colours are safe: the browser never tidied files that big, so they had no part markers and no part colours. Worth a query of production before switching `glb` on: big GLBs with comments or calibrations.
- **The spec's rollback names `modal app rollback stiko-copy-worker v5`.** Check the live version number before deploying (Modal's dashboard, or `modal app history stiko-copy-worker`); "v5" is right only if nothing else deploys first.
- **The Parts panel note has not been seen in a browser.** Task 8's bench page has no Parts panel. The production check (rollout step 5) should use a file over both 100 MiB and the part line, for example `make_big.mjs glb-many <out> 30000` (about 118 MiB), or the note goes unchecked.

## Controller amendments (2026-12-18, binding: they override the task text where they differ)

- **A1, `KHR_mesh_quantization` is copied, not refused** (Tasks 4, 7). It is the commonest required extension (gltfpack and many exporters write it) and three's GLTFLoader reads it with no decoder, so browsers open such files today. In `gltf_copy.mjs`'s `refusal`, the required extensions allowed are exactly `EXT_meshopt_compression` and `KHR_mesh_quantization`; every other required extension is still `extension` (Draco, KTX2, `EXT_mesh_gpu_instancing`, unknown ones). Task 4's `quantized` fixture moves from the refused cases to the copied ones (exit 0, a copy written). Task 7 adds a gate test: a small quantized GLB's copy passes `compareGltfCopy` against three's own reading. If it cannot pass without weakening the comparison, stop and report; do not weaken it.
  - **A1, how (added while preparing Task 4):** `optimizeGlb` throws on any document that still requires an extension (its guard before writing), so a quantized file must reach it dequantized. `plainGlb` sends a file whose `extensionsUsed` or `extensionsRequired` names `KHR_mesh_quantization` through its glTF Transform path (never the `return bytes` shortcut) and runs `dequantize()` (`@gltf-transform/functions`: every attribute but JOINTS_ to float32, the extension removed) after reading, so what `optimizeGlb` reads is plain floats. Decoding a normalized integer is the division three's shader does, so what is drawn is the same to float32 precision; the copy is bigger than a quantized original before compression, which A2's cap allows. A test: a GLB written by glTF Transform's `quantize()` gives exit 0 and a copy with no `KHR_mesh_quantization`.
- **A2, this route's output cap is 520 MiB** (Task 5): `MAX_INPUT_BYTES`, the largest original the worker accepts, not the original's own size. A GLB that is nearly all images and already well packed can come out a few bytes bigger than itself and must not fail for that. The other routes keep 400 MiB.
- **A3, the copy keeps the original's centring box** (Tasks 4, 7), as mesh copies do. The viewer centres a model on the box of every vertex (`<Center precise>`), and pins, measurements and markup are stored around that centre; GLBs of 100–210 MiB uploaded before 2026-12-01 may carry them, and `optimizeGlb`'s weld and join drop orphan vertices, which can shrink the box. So `build_gltf.mjs` measures the original's box as the viewer will (every POSITION vertex of the default scene's meshes, node transforms composed as three composes them: the walk `keepCentringBox` in `copy-worker/mesh/scene_to_glb.mjs` already does), and after `optimizeGlb`, before compression, calls `keepCentringBox(doc, box, false)` on the copy (export it from `scene_to_glb.mjs`; mesh copies keep calling it as today). Task 4 adds a test: an original with one orphan vertex far outside its drawn triangles gives a copy whose box, measured as the viewer measures (`new THREE.Box3().setFromObject(root, true)` on GLTFLoader's scene), equals the original's within `compare_copy.mjs`'s `centringAllowance`. Task 7 checks the centring box for `glb` and `gltf` lines as it does for mesh lines.
  - **A3, how (added while preparing Task 4):** the box of the original is the same walk `keepCentringBox` makes over the copy (default scene, nodes composed as three composes them, every POSITION vertex). Move that walk into an exported `centringBoxOf(doc, single = false)` in `scene_to_glb.mjs` that `keepCentringBox` calls (the mesh route's bytes must not change: its tests pass untouched), export `keepCentringBox`, and in `copyOf` read the input (`plainGlb`'s bytes) with glTF Transform to measure it before `optimizeGlb`, then call `keepCentringBox(doc, box, false)` on the copy's document before the compression extension is added. Add `centringVertices` to the counts.
- **A4, the production check** (rollout step 5) uses a file over both 100 MiB and the part line, so the Parts-panel note is seen in a browser. Task 8 measured the line at 40,000 (README "The part line"), so that file is `make_big.mjs glb-many <out> 41000` (about 165 MiB; 30,000 parts would now be under the line). Its copy keeps no parts, so also open a second file under the line, `make_big.mjs glb-many <out> 30000` (about 118 MiB), to see a 30,000-row Parts panel and click a part: Task 8's bench mounted no Parts panel and its click measure shows no stall, not a pick time. Third, after the final review: open one GLB of 100–210 MiB that the route refuses (for example one using `EXT_mesh_gpu_instancing`, synthetic) and see it open in the browser, as `noCopyOutcome`'s gltf rule and `useServerCopy`'s fallback say (neither has run in a browser yet); and open several big copies in a row while watching the tab's memory (the cache now counts downloaded bytes).
- **A5, the Python venv** was rebuilt by the controller on 2026-12-18 with the "Commands" line; 200 pass.

## After the plan

Rollout is not part of this plan. It follows the spec's "Rollout" section, and each step needs the user's go: review and merge to main (the user pushes); the 17-file mesh gate on Modal (Volume route, README "Mesh files"), checking by hand that `many.glb`'s line says `"markers":0` with `dropped` equal to `expected` and the other three keep their parts; `modal deploy copy-worker/app.py`, then the STEP gate and the 401 check (the deploy rebuilds the image, which now holds `optimizeGlb.ts`, `fastDedup.ts`, `glbCopy.ts` and `gltf/`); `SERVER_COPY_FORMATS` gains `glb,gltf` on Vercel, then a redeploy; the user uploads a synthetic big GLB as an admin (see the Parts-panel note above). Rollback: drop `glb,gltf` from `SERVER_COPY_FORMATS` and redeploy; the worker rolls back with `modal app rollback stiko-copy-worker <the version live before this deploy>`.
