# 100 MB Limit for 3D Files: Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Refuse any 3D file over 100 MB at upload: in the drop area before anything is sent, and on the server twice.

**Architecture:** One rule, `isModelTooLarge(filename, bytes)` in `lib/fileFormats.ts`, used everywhere a size is checked. `FileDropzone` refuses oversized 3D files beside the unsupported-format refusal it already has, with the notice wording kept in the pure `lib/uploadMessages.ts`. The presign route refuses before it signs a URL. The complete route refuses on the size R2 actually holds and deletes the stored object.

**Tech Stack:** Next.js 14 App Router, TypeScript, React 18. Unit tests use `node --test` on `.mjs` files that import `.ts` directly (Node 25 type stripping).

**Spec:** `docs/superpowers/specs/2026-11-24-3d-file-size-limit-design.md` (commit 1c280d4). Read it first.

## Global Constraints

- Limit: `MAX_MODEL_BYTES = 100 * 1024 * 1024` (104,857,600 bytes). A file is refused when its size is **greater than** this; exactly 100 MiB is allowed.
- Copy always says "100 MB", taken from `MAX_MODEL_LABEL` and never typed by hand.
- "3D" means `MODEL_FORMATS` from `lib/fileFormats.ts`, matched through `extensionOf`. PDFs, images, video, DWG and DXF are never limited.
- The same limit applies on every plan, with `BILLING_ENABLED` on or off. A refusal is **413** with `code: 'file_too_large'`, never 402, and never opens the upgrade dialog.
- Files already stored over 100 MB are untouched.
- Copy must never suggest compressing or zipping, and must never use the retired words "version" or "portal".
- The limit is not mentioned anywhere before someone hits it: no dropzone hint, FAQ, pricing or Webflow change.
- A `lib/` module with `node --test` tests uses **relative** imports with the `.ts` extension, never `@/`.
- Analytics never carries a file name.
- **Never `git add -A` or `git add .`** in this repo: untracked handoff folders get swept in. Always add named paths.
- Every commit message ends with the line `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.
- Work in the worktree `/Users/user/Desktop/STIKO-3d-size-limit` on branch `feature/3d-size-limit`. Never switch branches in `/Users/user/Desktop/STIKO-main`.

---

### Task 1: The rule

**Files:**
- Modify: `lib/fileFormats.ts`, inserting after `isSupportedFilename` (currently around line 200)
- Test: `scripts/tests/fileFormats.test.mjs`, appended

**Interfaces:**
- Produces:
  - `MAX_MODEL_BYTES: number`, which is 104857600
  - `MAX_MODEL_LABEL: string`, which is `'100 MB'`
  - `isModelTooLarge(filename: string, bytes: number, models?: readonly string[]): boolean`

- [ ] **Step 1: Write the failing tests**

Add `MAX_MODEL_BYTES`, `MAX_MODEL_LABEL` and `isModelTooLarge` to the existing import list at the top of `scripts/tests/fileFormats.test.mjs`. `MODEL_FORMATS` and `formatTables` are already imported. Then append:

```js
const MIB = 1024 * 1024;

test('a 3D file of exactly 100 MiB is accepted and one byte more is refused', () => {
  assert.equal(MAX_MODEL_BYTES, 104_857_600);
  assert.equal(isModelTooLarge('part.glb', 104_857_600), false);
  assert.equal(isModelTooLarge('part.glb', 104_857_601), true);
});

test('every 3D format this build opens is limited', () => {
  for (const ext of MODEL_FORMATS) {
    assert.equal(isModelTooLarge(`model.${ext}`, MAX_MODEL_BYTES + 1), true, ext);
  }
});

test('files that are not 3D are never limited by size', () => {
  for (const name of ['set.pdf', 'walkthrough.mp4', 'render.png', 'plan.dwg', 'plan.dxf']) {
    assert.equal(isModelTooLarge(name, 500 * MIB), false, name);
  }
});

test('the extension is matched however the name is written', () => {
  assert.equal(isModelTooLarge('MODEL.GLB', MAX_MODEL_BYTES + 1), true);
  assert.equal(isModelTooLarge('Rev1.2/assembly.step', MAX_MODEL_BYTES + 1), true);
  assert.equal(isModelTooLarge('Rev1.2/sheet', MAX_MODEL_BYTES + 1), false);
});

test('a converted CAD format counts as 3D only while it is switched on', () => {
  const prtOn = formatTables(['prt']).model;
  const allOff = formatTables([]).model;
  // Creo saves versions as name.prt.<n>; extensionOf reads that as prt.
  assert.equal(isModelTooLarge('bracket.prt.5', MAX_MODEL_BYTES + 1, prtOn), true);
  assert.equal(isModelTooLarge('bracket.prt.5', MAX_MODEL_BYTES + 1, allOff), false);
});

test('the limit reads as 100 MB in copy', () => {
  assert.equal(MAX_MODEL_LABEL, '100 MB');
});
```

- [ ] **Step 2: Run the tests and confirm they fail**

Run: `cd /Users/user/Desktop/STIKO-3d-size-limit && node --test scripts/tests/fileFormats.test.mjs`
Expected: FAIL with `SyntaxError: The requested module '../../lib/fileFormats.ts' does not provide an export named 'MAX_MODEL_BYTES'`.

- [ ] **Step 3: Implement**

In `lib/fileFormats.ts`, directly after the `isSupportedFilename` function, insert:

```ts
/**
 * The largest 3D file Stiko accepts. 100 MiB, so a file Stiko lists as "100.0 MB" (sizes are shown
 * 1024-based) is the largest that gets in. It is what the viewer opens well, not a plan limit: the
 * same on every plan, with billing on or off. Checked by the dropzone, the presign and the complete
 * route; see docs/superpowers/specs/2026-11-24-3d-file-size-limit-design.md.
 */
export const MAX_MODEL_BYTES = 100 * 1024 * 1024;

/** The limit as copy says it. */
export const MAX_MODEL_LABEL = `${MAX_MODEL_BYTES / (1024 * 1024)} MB`;

/**
 * Whether a file is a 3D format over MAX_MODEL_BYTES. Only 3D files are limited: a 500 MB PDF or
 * video is not. `models` is for tests; it defaults to the formats this build opens, which includes
 * every converted CAD format switched on.
 */
export function isModelTooLarge(
  filename: string,
  bytes: number,
  models: readonly string[] = MODEL_FORMATS
): boolean {
  return bytes > MAX_MODEL_BYTES && models.includes(extensionOf(filename));
}
```

- [ ] **Step 4: Run the tests and confirm they pass**

Run: `node --test scripts/tests/fileFormats.test.mjs`
Expected: PASS, every test including the existing ones.

- [ ] **Step 5: Commit**

```bash
git add lib/fileFormats.ts scripts/tests/fileFormats.test.mjs
git commit -m "$(printf 'feat(upload): one rule for the 100 MB limit on 3D files\n\nCo-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>')"
```

---

### Task 2: The refusal notice's wording

**Files:**
- Modify: `lib/uploadMessages.ts`
- Test: `scripts/tests/uploadMessages.test.mjs`, appended

**Interfaces:**
- Consumes: `MAX_MODEL_LABEL` from Task 1.
- Produces:
  - `type RefusalReason = 'format' | 'size'`
  - `interface Refusal { name: string; reason: RefusalReason; bytes: number }`
  - `refusalSentence(refusals: readonly Refusal[]): string`
  - `formatLargeSize(bytes: number): string`
  - `sizeRefusalText(bytes: number): string`
  - `unsupportedFormatText(ext: string): string`

- [ ] **Step 1: Write the failing tests**

Change the import line at the top of `scripts/tests/uploadMessages.test.mjs` to:

```js
import {
  notUploadedMessage, refusalSentence, formatLargeSize, sizeRefusalText, unsupportedFormatText,
} from '../../lib/uploadMessages.ts';
```

Then append:

```js
const MIB = 1024 * 1024;
const fmt = (name) => ({ name, reason: 'format', bytes: 10 });
const big = (name, bytes = 150 * MIB) => ({ name, reason: 'size', bytes });

test('format-only refusals keep the sentence the notice has always shown', () => {
  assert.equal(refusalSentence([fmt('a.skp')]), "stiko can't open this format yet. Everything else was added.");
  assert.equal(
    refusalSentence([fmt('a.skp'), fmt('b.xyz')]),
    "stiko can't open these formats yet. Everything else was added."
  );
});

test('once any file is refused for size, each line gives its own reason', () => {
  assert.equal(refusalSentence([big('a.glb')]), 'Everything else was added.');
  assert.equal(refusalSentence([fmt('a.skp'), big('b.stl')]), 'Everything else was added.');
});

test('a too-large file reads its size, the limit and what to do', () => {
  assert.equal(
    sizeRefusalText(150 * MIB),
    '150.0 MB. 3D files can be up to 100 MB. Export a lighter version, then upload.'
  );
});

test('a size just over the limit never reads as within it', () => {
  // 1 byte over rounds to "100.0" with toFixed; rounding up keeps it visibly over.
  assert.equal(formatLargeSize(100 * MIB + 1), '100.1 MB');
});

test('multi-gigabyte files read in GB', () => {
  assert.equal(formatLargeSize(3 * 1024 * MIB), '3.0 GB');
});

test('an unsupported file says so on its own line', () => {
  assert.equal(unsupportedFormatText('skp'), "stiko can't open .skp files yet.");
  assert.equal(unsupportedFormatText(''), "stiko can't open files with no extension yet.");
});

test('refusal copy never suggests compressing and never uses the retired words', () => {
  const all = [
    refusalSentence([fmt('a.skp')]),
    refusalSentence([big('a.glb')]),
    sizeRefusalText(150 * MIB),
    unsupportedFormatText('skp'),
  ];
  for (const s of all) {
    assert.doesNotMatch(s, /compress|zip|draco/i);
    assert.doesNotMatch(s, /version|portal/i);
  }
});
```

- [ ] **Step 2: Run the tests and confirm they fail**

Run: `node --test scripts/tests/uploadMessages.test.mjs`
Expected: FAIL with `does not provide an export named 'refusalSentence'`.

- [ ] **Step 3: Implement**

In `lib/uploadMessages.ts`, first replace the header comment's second paragraph:

```
 * Pure and dependency-free so it can be unit tested under plain `node --test`
```

with:

```
 * Pure (its one import, lib/fileFormats.ts, is pure too) so it can be unit tested under plain `node --test`
```

Next, add the import as the file's first line:

```ts
import { MAX_MODEL_LABEL } from './fileFormats.ts';
```

Finally, append after `notUploadedMessage`:

```ts
/** Why the dropzone turned a file away: a format Stiko can't open, or a 3D file over the limit. */
export type RefusalReason = 'format' | 'size';

/** One line of the dropzone's red notice. */
export interface Refusal {
  name: string;
  reason: RefusalReason;
  bytes: number;
}

/**
 * The sentence under the notice's heading. With only format refusals it is the sentence the notice
 * has always shown. Once any file is refused for size, the reasons differ line by line, so each line
 * carries its own and this only says the rest went in.
 */
export function refusalSentence(refusals: readonly Refusal[]): string {
  if (refusals.some((r) => r.reason === 'size')) return 'Everything else was added.';
  return refusals.length === 1
    ? "stiko can't open this format yet. Everything else was added."
    : "stiko can't open these formats yet. Everything else was added.";
}

/** Tenths, rounded UP: a file 1 byte over the limit must not read as "100.0 MB". */
function ceilTenths(n: number): string {
  return (Math.ceil(n * 10) / 10).toFixed(1);
}

/** A refused file's size in the dropzone's own 1024-based units. */
export function formatLargeSize(bytes: number): string {
  const mb = bytes / (1024 * 1024);
  return mb < 1024 ? `${ceilTenths(mb)} MB` : `${ceilTenths(mb / 1024)} GB`;
}

/**
 * What follows a too-large file's name. Never suggests compressing: Draco- and meshopt-compressed
 * GLBs don't open (the viewer has no decoders) and archives aren't accepted.
 */
export function sizeRefusalText(bytes: number): string {
  return `${formatLargeSize(bytes)}. 3D files can be up to ${MAX_MODEL_LABEL}. Export a lighter version, then upload.`;
}

/** What follows an unsupported file's name when the notice's sentence no longer says why. */
export function unsupportedFormatText(ext: string): string {
  return ext ? `stiko can't open .${ext} files yet.` : "stiko can't open files with no extension yet.";
}
```

- [ ] **Step 4: Run the tests and confirm they pass**

Run: `node --test scripts/tests/uploadMessages.test.mjs`
Expected: PASS, every test including the existing ones.

- [ ] **Step 5: Commit**

```bash
git add lib/uploadMessages.ts scripts/tests/uploadMessages.test.mjs
git commit -m "$(printf 'feat(upload): wording for files refused over the 3D size limit\n\nCo-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>')"
```

---

### Task 3: The drop area refuses oversized 3D files

**Files:**
- Modify: `components/ui/FileDropzone.tsx`: the imports at lines 3–10, the `rejected` state at line 98, `addFiles` at lines 100–120, and the notice at lines 281–347

**Interfaces:**
- Consumes:
  - from Task 1: `isModelTooLarge`;
  - from Task 2: `Refusal`, `refusalSentence`, `sizeRefusalText`, `unsupportedFormatText`;
  - existing: `captureClient(event: string, properties?: Record<string, unknown>): void` from `@/lib/analytics/client`.
- Produces: no new exports. Both upload screens (`app/new/page.tsx`, `components/portal/NewVersionDrawer.tsx`) get the behaviour through this component.

There is no unit test: this is a React component, and the repo's unit tests are `node --test` on pure modules. Its wording is tested in Task 2, and its behaviour is checked in a real browser in Task 5.

- [ ] **Step 1: Update the imports**

Replace lines 3–10:

```tsx
import React, { useRef, useState, useCallback } from 'react';
import { FileChip } from './Primitives';
import {
  ACCEPT_ATTRIBUTE,
  adviceFor,
  extensionOf,
  partitionBySupport,
} from '@/lib/fileFormats';
```

with:

```tsx
import React, { useRef, useState, useCallback } from 'react';
import { FileChip } from './Primitives';
import {
  ACCEPT_ATTRIBUTE,
  adviceFor,
  extensionOf,
  isModelTooLarge,
  partitionBySupport,
} from '@/lib/fileFormats';
import {
  refusalSentence,
  sizeRefusalText,
  unsupportedFormatText,
  type Refusal,
} from '@/lib/uploadMessages';
import { captureClient } from '@/lib/analytics/client';
```

- [ ] **Step 2: Replace the `rejected` state and `addFiles`**

Replace the block from the comment `// Names refused by the last add, shown until the next one.` down to the end of the `addFiles` `useCallback` (lines 95–120) with:

```tsx
  // Files refused by the last add, shown until the next one. Drag-drop, the
  // file picker and the folder picker all funnel through addFiles, so this is
  // the only gate the feature needs: an unsupported format, or a 3D file over
  // MAX_MODEL_BYTES. A refused file never reaches onFilesChange, so nothing of
  // it uploads and no storage is used.
  const [rejected, setRejected] = useState<Refusal[]>([]);

  const addFiles = useCallback(
    (newFiles: FileWithPath[]) => {
      const { accepted: supported, rejected: unsupported } = partitionBySupport(
        newFiles,
        (f) => f.file.name
      );
      // The format check runs first, so a file both unsupported and huge is a format refusal.
      const accepted: FileWithPath[] = [];
      const tooLarge: FileWithPath[] = [];
      for (const f of supported) {
        (isModelTooLarge(f.file.name, f.file.size) ? tooLarge : accepted).push(f);
      }
      setRejected([
        ...unsupported.map((f) => ({ name: f.file.name, reason: 'format' as const, bytes: f.file.size })),
        ...tooLarge.map((f) => ({ name: f.file.name, reason: 'size' as const, bytes: f.file.size })),
      ]);
      if (unsupported.length > 0) {
        // Demand data for formats stiko can't open: extensions only, never names. Nothing
        // waits on this and a failure changes nothing for the person uploading. Size
        // refusals are NOT sent here: that table counts formats stiko can't open.
        fetch('/api/uploads/rejected', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ extensions: unsupported.map((f) => extensionOf(f.file.name)) }),
          keepalive: true,
        }).catch(() => {});
      }
      for (const f of tooLarge) {
        // How often the limit bites, by format and by how much: the evidence for raising it.
        // Never the name. The extension is always a 3D format Stiko knows (isModelTooLarge
        // only matches MODEL_FORMATS), so it can't be a fragment of a file name.
        captureClient('file_upload_failed', {
          extension: extensionOf(f.file.name),
          reason_code: 'too_large',
          size_mb: Math.round(f.file.size / (1024 * 1024)),
        });
      }
      if (accepted.length > 0) onFilesChange([...files, ...accepted]);
    },
    [files, onFilesChange]
  );
```

- [ ] **Step 3: Add `hasSizeRefusal` just before the component's `return (`**

Directly above the line `  return (` (after the `groupedFiles` loop that ends `if (folder !== null) groupedFiles.push({ folder, items });\n  }`), insert:

```tsx
  // With a size refusal in the notice, its sentence no longer explains the format lines.
  const hasSizeRefusal = rejected.some((r) => r.reason === 'size');

```

- [ ] **Step 4: Replace the notice's sentence and list**

Inside the `{rejected.length > 0 && (` block, replace everything from `<p className="mt-[3px] leading-[1.5]">` through the closing `</ul>` with:

```tsx
              <p className="mt-[3px] leading-[1.5]">{refusalSentence(rejected)}</p>
              <ul className="mt-[6px] flex flex-col gap-[2px]">
                {rejected.slice(0, 5).map((r, i) => {
                  if (r.reason === 'size') {
                    return (
                      <li key={`${r.name}-${i}`} className="font-medium [overflow-wrap:anywhere]">
                        {r.name}
                        <span className="ml-1 font-normal">— {sizeRefusalText(r.bytes)}</span>
                      </li>
                    );
                  }
                  const advice = adviceFor(r.name);
                  const ext = extensionOf(r.name);
                  return (
                    <li
                      key={`${r.name}-${i}`}
                      className={
                        advice || hasSizeRefusal
                          ? 'font-medium [overflow-wrap:anywhere]'
                          : 'truncate font-medium'
                      }
                    >
                      {r.name}
                      {advice ? (
                        <span className="ml-1 font-normal">
                          — {advice.app}. {advice.advice}
                        </span>
                      ) : hasSizeRefusal ? (
                        <span className="ml-1 font-normal">— {unsupportedFormatText(ext)}</span>
                      ) : (
                        <span className="ml-1 opacity-70">
                          ({ext ? `.${ext}` : 'no extension'})
                        </span>
                      )}
                    </li>
                  );
                })}
                {rejected.length > 5 && (
                  <li className="opacity-70">+{rejected.length - 5} more</li>
                )}
              </ul>
```

The heading above it (`"1 file can't be added"` or `` `${rejected.length} files can't be added` ``) and the Dismiss button (`setRejected([])`) stay as they are. Both still type-check against `Refusal[]`.

- [ ] **Step 5: Type-check and lint**

The worktree needs dependencies once. Link the main checkout's (`/node_modules` is gitignored, symlink included):

```bash
cd /Users/user/Desktop/STIKO-3d-size-limit
[ -e node_modules ] || ln -s /Users/user/Desktop/STIKO-main/node_modules node_modules
npx tsc --noEmit && npm run lint
```

Expected: `tsc` prints nothing, and lint reports `✔ No ESLint warnings or errors`.

- [ ] **Step 6: Commit**

```bash
git add components/ui/FileDropzone.tsx
git commit -m "$(printf 'feat(upload): the drop area refuses 3D files over 100 MB\n\nCo-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>')"
```

---

### Task 4: The server refuses them too

**Files:**
- Create: `lib/modelSizeGate.ts`
- Modify: `app/api/files/upload/route.ts`, at the imports and lines 20–32
- Modify: `app/api/files/complete/route.ts`, at the imports, lines 104–136 and the helpers at the end
- Verify with a throwaway route harness in the session scratchpad. Nothing is committed for it.

**Interfaces:**
- Consumes: `isModelTooLarge`, `MAX_MODEL_BYTES` and `MAX_MODEL_LABEL` from Task 1.
- Produces: `modelTooLargeResponse(): NextResponse`, which answers 413 with the body `{ error: '3D files can be up to 100 MB.', code: 'file_too_large', maxBytes: 104857600 }`.

**Why the harness has no PGlite:** the spec says "PGlite route checks". This change adds no SQL, so a stubbed `sql` is enough to check the route logic. The routes' existing SQL is unchanged.

- [ ] **Step 1: Create `lib/modelSizeGate.ts`**

```ts
import { NextResponse } from 'next/server';
import { MAX_MODEL_BYTES, MAX_MODEL_LABEL } from '@/lib/fileFormats';

/**
 * 413 for a 3D file over MAX_MODEL_BYTES, from the presign and the complete route alike. Not
 * planLimitResponse's 402: the limit is what the viewer opens well, the same on every plan, so it
 * must never open the upgrade dialog.
 */
export function modelTooLargeResponse(): NextResponse {
  return NextResponse.json(
    {
      error: `3D files can be up to ${MAX_MODEL_LABEL}.`,
      code: 'file_too_large',
      maxBytes: MAX_MODEL_BYTES,
    },
    { status: 413 }
  );
}
```

- [ ] **Step 2: Refuse in the presign route (`app/api/files/upload/route.ts`)**

First, add to the imports:

```ts
import { isModelTooLarge } from '@/lib/fileFormats';
import { modelTooLargeResponse } from '@/lib/modelSizeGate';
import { track } from '@/lib/analytics/server';
import { extensionOf } from '@/lib/analytics/events';
```

Next, replace:

```ts
  if (!versionId || !filename) {
```

with this, so the size check below can't throw a 500 on a non-string name:

```ts
  if (!versionId || typeof filename !== 'string' || !filename) {
```

Finally, directly after the closing `}` of the `if (!isDeclaredFileSize(fileSize)) { ... }` block, insert:

```ts

  // 3D files over 100 MB are refused before anything is signed, on every plan: the limit is
  // what the viewer opens well, not a plan limit, so this is a 413 and never the upgrade
  // dialog's 402. It needs only the body, so it runs before the version lookup. The dropzone
  // refuses these first; this is for tabs opened before the limit shipped, and for scripts.
  if (isModelTooLarge(filename, fileSize)) {
    await track('file_upload_failed', {
      userId: session.user.id,
      properties: { extension: extensionOf(filename), reason_code: 'too_large' },
    });
    return modelTooLargeResponse();
  }
```

- [ ] **Step 3: Refuse in the complete route (`app/api/files/complete/route.ts`)**

First, add to the imports:

```ts
import { isModelTooLarge } from '@/lib/fileFormats';
import { modelTooLargeResponse } from '@/lib/modelSizeGate';
```

Next, add this helper at the end of the file, after `isRegistered`:

```ts
/** Delete an upload nothing will reference: the object, and its variant when the type has one. */
async function deleteUpload(storageKey: string, filename: string): Promise<void> {
  // Deleting a key that does not exist is a no-op, and deleteObjects never throws.
  await deleteObjects([
    storageKey,
    isOptimizableFilename(filename) ? optimizedVariantKey(storageKey) : null,
  ]);
}
```

Then, in the storage refusal branch, replace:

```ts
    await deleteObjects([
      storageKey,
      isOptimizableFilename(filename) ? optimizedVariantKey(storageKey) : null,
    ]);
```

with:

```ts
    await deleteUpload(storageKey, filename);
```

Finally, directly after:

```ts
  if (storedSize === null) {
    return NextResponse.json({ error: 'The upload was not found in storage' }, { status: 400 });
  }
```

insert:

```ts

  // The 3D size limit again, on the bytes R2 actually holds. The presign signed the declared
  // length, but R2 has never been shown to enforce a signed ContentLength, so without this a
  // script could presign 1 byte, PUT 500 MB and register it. Before the plan check: this is
  // not a plan limit and must not answer 402. Same steps as the storage refusal below.
  if (isModelTooLarge(filename, storedSize)) {
    if (await isRegistered(fileId, storageKey)) {
      return NextResponse.json({ error: 'This file is already registered' }, { status: 409 });
    }
    await deleteUpload(storageKey, filename);
    await track('file_upload_failed', {
      userId: session.user.id,
      properties: { extension: extensionOf(filename), reason_code: 'too_large' },
    });
    return modelTooLargeResponse();
  }
```

- [ ] **Step 4: Type-check and lint**

Run: `npx tsc --noEmit && npm run lint`
Expected: no output from `tsc`, and `✔ No ESLint warnings or errors` from lint.

- [ ] **Step 5: Build the route harness in the scratchpad**

Use `$SCRATCH` = this session's scratchpad directory plus `/routes`. In each file below, replace `<SCRATCH>` with that absolute path. Create these files there.

`$SCRATCH/register.mjs`:

```js
import { register } from 'node:module';
register('./hooks.mjs', import.meta.url);
```

`$SCRATCH/hooks.mjs`:

```js
import { statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const REPO = process.env.REPO;
const STUBS = new URL('./stubs/', import.meta.url);
const STUBBED = {
  '@/lib/db': 'db.mjs',
  '@/lib/auth': 'auth.mjs',
  '@/lib/access': 'access.mjs',
  '@/lib/s3': 's3.mjs',
  '@/lib/planGate': 'planGate.mjs',
  '@/lib/analytics/server': 'analytics.mjs',
};
const isFile = (p) => { try { return statSync(p).isFile(); } catch { return false; } };
function fileUrl(p) {
  for (const c of [p, `${p}.ts`, `${p}.tsx`, path.join(p, 'index.ts')]) if (isFile(c)) return pathToFileURL(c).href;
  return null;
}

export async function resolve(specifier, context, next) {
  if (STUBBED[specifier]) return { url: new URL(STUBBED[specifier], STUBS).href, shortCircuit: true };
  if (specifier.startsWith('@/')) {
    const url = fileUrl(path.join(REPO, specifier.slice(2)));
    if (url) return { url, shortCircuit: true };
  }
  if (specifier.startsWith('.') && context.parentURL?.startsWith('file:')) {
    const url = fileUrl(path.resolve(path.dirname(fileURLToPath(context.parentURL)), specifier));
    if (url) return { url, shortCircuit: true };
  }
  try {
    return await next(specifier, context);
  } catch (err) {
    // next/server has no "exports" map: the bare specifier needs its .js.
    if (!specifier.startsWith('.') && !specifier.startsWith('/')) return next(`${specifier}.js`, context);
    throw err;
  }
}
```

`$SCRATCH/stubs/db.mjs`:

```js
export const sql = (strings, ...values) => {
  const text = strings.join('?');
  globalThis.__queries.push(text);
  if (/FROM versions v/.test(text)) return Promise.resolve([{ portalId: 'po1', projectId: 'pr1', ownerId: 'u1' }]);
  if (/SELECT 1 FROM files/.test(text)) return Promise.resolve(globalThis.__registered ? [{ x: 1 }] : []);
  if (/INSERT INTO files/.test(text)) {
    return Promise.resolve([{ id: values[0], versionId: values[1], filename: values[2], storageKey: values[3], fileSize: String(values[4]) }]);
  }
  return Promise.resolve([]);
};
```

`$SCRATCH/stubs/auth.mjs`:

```js
export const auth = async () => globalThis.__session;
```

`$SCRATCH/stubs/access.mjs`:

```js
export const getPackageAccess = async () => ({ canUpload: true });
```

`$SCRATCH/stubs/s3.mjs`:

```js
export const getUploadPresignedUrl = async (key) => `https://signed.invalid/${key}`;
export const getPublicUrl = (key) => `https://public.invalid/${key}`;
export const headObjectSize = async () => {
  if (globalThis.__headThrows) throw new Error('HEAD failed');
  return globalThis.__storedSize;
};
export const deleteObjects = async (keys) => { globalThis.__deleted.push(...keys.filter(Boolean)); };
```

`$SCRATCH/stubs/planGate.mjs`:

```js
export const storageLimitRefusal = async () => null;
export const planLimitResponse = () => { throw new Error('a plan refusal was not expected'); };
```

`$SCRATCH/stubs/analytics.mjs`:

```js
export const track = async (event, opts) => { globalThis.__events.push({ event, ...opts.properties }); };
```

`$SCRATCH/routes.mjs`:

```js
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';

const REPO = process.env.REPO;
const load = (p) => import(pathToFileURL(`${REPO}/${p}`).href);
const upload = await load('app/api/files/upload/route.ts');
const complete = await load('app/api/files/complete/route.ts');
const { uploadStorageKey, optimizedVariantKey } = await load('lib/storageKeys.ts');

const MIB = 1024 * 1024;
const LIMIT = 100 * MIB;
function reset() {
  Object.assign(globalThis, {
    __session: { user: { id: 'u1' } }, __queries: [], __deleted: [], __events: [],
    __registered: false, __storedSize: null, __headThrows: false,
  });
}
const post = (handler, body) => handler(new Request('http://localhost/api', {
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
}));
const keyFor = (fileId, filename) =>
  uploadStorageKey({ projectId: 'pr1', portalId: 'po1', versionId: 'v1', fileId, filename });
const completeBody = (fileId, filename, fileSize) => ({
  fileId, versionId: 'v1', filename, storageKey: keyFor(fileId, filename), fileSize,
  fileType: 'application/octet-stream', folderPath: null, hasOptimizedVariant: false,
});
let n = 0;
async function check(name, fn) { reset(); await fn(); n++; console.log(`ok ${n} - ${name}`); }

await check('presign refuses an oversized 3D file without querying the database', async () => {
  const res = await post(upload.POST, { versionId: 'v1', filename: 'big.glb', contentType: 'model/gltf-binary', fileSize: LIMIT + 1 });
  assert.equal(res.status, 413);
  assert.deepEqual(await res.json(), { error: '3D files can be up to 100 MB.', code: 'file_too_large', maxBytes: LIMIT });
  assert.equal(globalThis.__queries.length, 0);
  assert.deepEqual(globalThis.__events, [{ event: 'file_upload_failed', extension: 'glb', reason_code: 'too_large' }]);
});

await check('presign signs an oversized PDF as before', async () => {
  const res = await post(upload.POST, { versionId: 'v1', filename: 'set.pdf', contentType: 'application/pdf', fileSize: 500 * MIB });
  assert.equal(res.status, 200);
  assert.ok((await res.json()).presignedUrl);
});

await check('presign signs a 3D file of exactly 100 MiB', async () => {
  const res = await post(upload.POST, { versionId: 'v1', filename: 'edge.glb', contentType: 'model/gltf-binary', fileSize: LIMIT });
  assert.equal(res.status, 200);
});

await check('presign answers 400, not 500, for a filename that is not a string', async () => {
  const res = await post(upload.POST, { versionId: 'v1', filename: 42, fileSize: 10 });
  assert.equal(res.status, 400);
});

await check('complete refuses an oversized stored GLB and deletes it and its variant', async () => {
  const body = completeBody('f1', 'big.glb', 10);
  globalThis.__storedSize = LIMIT + 1;
  const res = await post(complete.POST, body);
  assert.equal(res.status, 413);
  assert.equal((await res.json()).code, 'file_too_large');
  assert.deepEqual(globalThis.__deleted, [body.storageKey, optimizedVariantKey(body.storageKey)]);
  assert.ok(!globalThis.__queries.some((q) => /INSERT INTO files/.test(q)));
  assert.deepEqual(globalThis.__events, [{ event: 'file_upload_failed', extension: 'glb', reason_code: 'too_large' }]);
});

await check('complete refuses an oversized STL and deletes only the object', async () => {
  const body = completeBody('f2', 'scan.stl', LIMIT + 1);
  globalThis.__storedSize = LIMIT + 1;
  const res = await post(complete.POST, body);
  assert.equal(res.status, 413);
  assert.deepEqual(globalThis.__deleted, [body.storageKey]);
});

await check('complete falls back to the declared size when the HEAD fails', async () => {
  globalThis.__headThrows = true;
  const res = await post(complete.POST, completeBody('f3', 'big.step', LIMIT + 1));
  assert.equal(res.status, 413);
});

await check('complete answers 409 for a registered file and deletes nothing', async () => {
  globalThis.__registered = true;
  globalThis.__storedSize = LIMIT + 1;
  const res = await post(complete.POST, completeBody('f4', 'big.glb', LIMIT + 1));
  assert.equal(res.status, 409);
  assert.deepEqual(globalThis.__deleted, []);
});

await check('complete registers a 3D file under the limit as before', async () => {
  globalThis.__storedSize = 99 * MIB;
  const res = await post(complete.POST, completeBody('f5', 'part.glb', 99 * MIB));
  assert.equal(res.status, 201);
  assert.ok(globalThis.__queries.some((q) => /INSERT INTO files/.test(q)));
  assert.deepEqual(globalThis.__deleted, []);
});

await check('complete registers an oversized PDF as before', async () => {
  globalThis.__storedSize = 500 * MIB;
  const res = await post(complete.POST, completeBody('f6', 'set.pdf', 500 * MIB));
  assert.equal(res.status, 201);
});

console.log(`all ${n} route checks passed`);
```

- [ ] **Step 6: Run the harness**

```bash
cd <SCRATCH>
REPO=/Users/user/Desktop/STIKO-3d-size-limit node --import ./register.mjs routes.mjs
```

Expected: ten `ok N - …` lines, then `all 10 route checks passed`.

As a sanity check that the harness can fail, temporarily change `>` to `>=` in `isModelTooLarge`. The 'exactly 100 MiB' check should now fail. Revert the change before committing.

- [ ] **Step 7: Commit**

```bash
cd /Users/user/Desktop/STIKO-3d-size-limit
git add lib/modelSizeGate.ts app/api/files/upload/route.ts app/api/files/complete/route.ts
git commit -m "$(printf 'feat(upload): presign and complete refuse 3D files over 100 MB\n\nCo-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>')"
```

---

### Task 5: Full verification, browser check and hand-off

**Files:**
- Create, then delete before finishing: `app/portal/harness-dropzone/page.tsx`. It is never committed.

- [ ] **Step 1: The whole test suite, types, lint and a production build**

```bash
cd /Users/user/Desktop/STIKO-3d-size-limit
npm test 2>&1 | tail -5
npx tsc --noEmit && npm run lint
AUTH_SECRET=dev-only-local-harness DATABASE_URL='postgresql://u:p@127.0.0.1:5432/db' \
R2_ACCESS_KEY_ID=dev R2_SECRET_ACCESS_KEY=dev \
R2_ENDPOINT_URL='https://example.invalid' R2_BUCKET_NAME=dev npm run build 2>&1 | tail -15
```

Expected: `# fail 0`, a clean `tsc` and lint, and a build that ends in the route table with no error.

- [ ] **Step 2: Add the harness route**

`app/portal/harness-dropzone/page.tsx`. It sits under `/portal/` because middleware lets that prefix through signed out, and the folder name has no leading underscore because Next would hide it:

```tsx
'use client';

import { useState } from 'react';
import FileDropzone, { type FileWithPath } from '@/components/ui/FileDropzone';

export default function HarnessDropzone() {
  const [files, setFiles] = useState<FileWithPath[]>([]);
  return (
    <div style={{ maxWidth: 560, margin: '40px auto' }}>
      <FileDropzone files={files} onFilesChange={setFiles} />
      <p id="listed">{files.map((f) => f.path).join('|')}</p>
      <button id="clear" onClick={() => setFiles([])}>clear</button>
    </div>
  );
}
```

Start it, rebuilding so the route exists, and keep it running in the background:

```bash
AUTH_SECRET=dev-only-local-harness DATABASE_URL='postgresql://u:p@127.0.0.1:5432/db' \
R2_ACCESS_KEY_ID=dev R2_SECRET_ACCESS_KEY=dev \
R2_ENDPOINT_URL='https://example.invalid' R2_BUCKET_NAME=dev \
sh -c 'npm run build >/dev/null && npx next start -p 3210'
```

- [ ] **Step 3: Drive it in a browser**

Use chrome-devtools MCP if its profile is free; otherwise use Playwright from the scratchpad (`npm i playwright` there). Find the cached headless shell with `ls ~/Library/Caches/ms-playwright`. Script `<SCRATCH>/browser/check.cjs`:

```js
const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const MIB = 1024 * 1024;

(async () => {
  const browser = await chromium.launch({ executablePath: process.env.CHROME });
  const page = await browser.newPage({ viewport: { width: 900, height: 900 } });
  await page.goto('http://localhost:3210/portal/harness-dropzone');
  await page.waitForSelector('input[type=file][multiple]', { state: 'attached' });

  // Real bytes, so file.size is genuine; the check reads only name and size.
  async function add(specs) {
    await page.evaluate(({ specs }) => {
      const input = document.querySelector('input[type=file][multiple]');
      const dt = new DataTransfer();
      for (const [name, bytes] of specs) dt.items.add(new File([new Uint8Array(bytes)], name));
      input.files = dt.files;
      input.dispatchEvent(new Event('change', { bubbles: true }));
    }, { specs });
    await page.waitForTimeout(200);
  }
  const alertText = async () => ((await page.$('[role=alert]')) ? page.textContent('[role=alert]') : '');
  const listed = () => page.textContent('#listed');
  const clear = () => page.click('#clear');

  await add([['big.glb', 120 * MIB], ['set.pdf', 10]]);
  let t = await alertText();
  assert.match(t, /1 file can't be added/);
  assert.match(t, /Everything else was added\./);
  assert.match(t, /big\.glb— 120\.0 MB\. 3D files can be up to 100 MB\. Export a lighter version, then upload\./);
  assert.equal(await listed(), 'set.pdf');
  await page.screenshot({ path: 'size-refusal.png' });
  await clear();

  await add([['house.skp', 10], ['scan.stl', 120 * MIB]]);
  t = await alertText();
  assert.match(t, /2 files can't be added/);
  assert.match(t, /house\.skp— SketchUp\. Export FBX or OBJ, then upload\./);
  assert.match(t, /scan\.stl— 120\.0 MB/);
  await page.screenshot({ path: 'mixed-refusal.png' });

  await add([['notes.xyz', 10], ['scan.stl', 120 * MIB]]);
  assert.match(await alertText(), /notes\.xyz— stiko can't open \.xyz files yet\./);

  await add([['only.xyz', 10]]);
  t = await alertText();
  assert.match(t, /stiko can't open this format yet\. Everything else was added\./);
  assert.match(t, /\(\.xyz\)/);

  await clear();
  await add([['edge.glb', 100 * MIB]]);
  assert.equal(await alertText(), '');
  assert.equal(await listed(), 'edge.glb');

  await clear();
  await add([['over.glb', 100 * MIB + 1]]);
  assert.match(await alertText(), /over\.glb— 100\.1 MB/);
  assert.equal(await listed(), '');

  console.log('all dropzone checks passed');
  await browser.close();
})().catch((e) => { console.error(e); process.exit(1); });
```

Run: `cd <SCRATCH>/browser && CHROME=<path to chrome-headless-shell> node check.cjs`
Expected: `all dropzone checks passed`, and two screenshots. Open `size-refusal.png` and `mixed-refusal.png` and look at them. The notice should read cleanly and the long names should wrap, not overflow.

The assertion regexes rely on how the text joins: the name and the `<span>` join with no space in `textContent`, which is why they read `big\.glb—`. If an assertion fails only on that spacing, print `t` and adjust the regex. Do not change the component to suit the test.

**Not covered here, and say so in the hand-off:**
- Folder picks: `webkitRelativePath` can't be set on a synthetic `File`. All three entry points call the same `addFiles`, so the code covers them, but no browser test does.
- A real 99 MB upload end to end: no R2 locally. That is the production check.

- [ ] **Step 4: Clean up the harness**

```bash
cd /Users/user/Desktop/STIKO-3d-size-limit
# stop the next start process from Step 2 first
rm -rf app/portal/harness-dropzone .next/types/app/portal/harness-dropzone
git status --short   # expected: only the untracked node_modules symlink, nothing else
```

- [ ] **Step 5: Final review, then hand off to the user**

Request a code review of `git diff origin/main...feature/3d-size-limit` (superpowers:requesting-code-review), and fix anything it confirms. Then give the user:

1. **What shipped and what was verified:**
   - the unit test counts;
   - the 10 route checks;
   - the browser checks, with the two screenshots sent via SendUserFile;
   - the two gaps above.
2. **One merge-and-push paste block**, for the user's own terminal. The user pushes main; see memory `stiko-user-pushes-main`:

```bash
cd ~/Desktop/STIKO-main
git fetch origin
git checkout main && git pull --ff-only
git merge --no-ff feature/3d-size-limit -m "merge: 100 MB limit for 3D files"
git push origin main
```

3. **Rollback:** `git revert -m 1 <merge sha> && git push origin main`. There is no migration and no environment change, so nothing is orphaned.
4. **Production check after the deploy:**
   - on app.stiko.design/new, add a file over 100 MB: the notice appears and nothing uploads;
   - add a 99 MB GLB: it uploads and opens.
