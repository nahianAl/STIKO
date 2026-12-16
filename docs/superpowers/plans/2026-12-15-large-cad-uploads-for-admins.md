# Large STEP, IGES and BREP uploads for the admins: implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The people listed in a server-only setting can upload STEP, IGES and BREP files up to 520 MiB; a STEP / IGES / BREP file over 100 MiB is never opened in the browser, only from its server copy, which the worker makes without trying the browser's converter.

**Architecture:** One pure rules module (`lib/modelLimits.ts`) decides each person's limits from their email, `LARGE_MODEL_EMAILS` and `SERVER_COPY_FORMATS`. The presign and complete routes apply the uploader's limits, a new `GET /api/me/upload-limits` hands them to the upload box, and the viewer waits for the server copy of any STEP / IGES / BREP file over 100 MiB. The copy worker sends files over 100 MiB straight to its OCP reader.

**Tech Stack:** Next.js App Router (TypeScript, React), `node --test` with Node 25 type stripping, PGlite for route tests outside the repo, Python 3 + pytest for the worker, Modal for the worker's fidelity gate.

**Spec:** `docs/superpowers/specs/2026-12-15-large-cad-uploads-for-admins-design.md`

## Global Constraints

- `LARGE_MODEL_BYTES = 520 * 1024 * 1024` (545,259,520 bytes); `LARGE_MODEL_LABEL = '500 MB'` (written out, not derived from the bytes).
- `MAX_MODEL_BYTES` (100 MiB, lib/fileFormats.ts) and `isModelTooLarge` stay as they are. Someone off the list gets exactly today's rule.
- Admin message: `STEP, IGES and BREP files can be up to 500 MB. Other 3D files can be up to 100 MB.` It names only the formats switched on in `SERVER_COPY_FORMATS`, in the order STEP, IGES, BREP ("STEP files …", "STEP and BREP files …").
- Everyone else's messages do not change: the 413 says `3D files can be up to 100 MB.` and the upload box says `<size>. 3D files can be up to 100 MB. Export a lighter file, then upload.`
- `LARGE_MODEL_EMAILS` is server-only: comma-, semicolon- or space-separated, case-insensitive. Unset or empty means nobody. The list itself never leaves the server.
- The limit follows the uploader (the signed-in person), not the project owner.
- If no format is switched on in `SERVER_COPY_FORMATS`, nobody gets the large limit.
- The 413 keeps `code: 'file_too_large'`; its `maxBytes` is the limit that applied to this file.
- Viewer: `LARGE_COPY_WAIT_LIMIT_MS = 15 * 60_000`; `COPY_WAIT_LIMIT_MS` stays 5 minutes. Large-file lines: waiting `Preparing model…` / `Large files take a few minutes.`; failed `This model is too large to open in the browser, and Stiko couldn't prepare a viewing copy.` / `Try opening it again later, or download it.`; slow is shared (`Still preparing this model.` / `Check back in a few minutes.`).
- Worker: `BROWSER_MAX_BYTES = 100 * 1024 * 1024`. The browser's converter runs only on inputs of at most that size. The fidelity gate (26 small files) must stay byte-identical.
- Lib modules tested by `node --test` use relative `.ts` imports only (no `@/`), and anything from lib/queries is `import type`.
- Never `git add -A` or `git add .`: add files by name. Every commit message ends with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.
- Never read, copy or source `.env.local`. Builds use the fake env: `AUTH_SECRET=dev-only-local-harness DATABASE_URL='postgresql://u:p@127.0.0.1:5432/db' R2_ACCESS_KEY_ID=dev R2_SECRET_ACCESS_KEY=dev R2_ENDPOINT_URL='https://example.invalid' R2_BUCKET_NAME=dev`.
- No migration. Synthetic data only in every test (example.com emails, generated files).
- Worktree: `/Users/user/Desktop/STIKO-large-cad-admins`, branch `feature/large-cad-admins`. Its `node_modules` is a symlink to STIKO-main's.

## Files

| File | Task | What |
|---|---|---|
| `lib/modelLimits.ts` (new) | 1 | Every limit rule, the two messages, the client loader |
| `scripts/tests/modelLimits.test.mjs` (new) | 1 | Its tests |
| `lib/uploadMessages.ts` | 1 | `sizeRefusalText(bytes, limits)` |
| `scripts/tests/uploadMessages.test.mjs` | 1 | The admin's refusal line |
| `lib/modelSizeGate.ts` | 2 | `sessionUploadLimits`, `modelTooLargeResponse(filename, limits)` |
| `app/api/files/upload/route.ts` | 2 | Presign uses the uploader's limits |
| `app/api/files/complete/route.ts` | 2 | Complete uses the uploader's limits |
| `app/api/me/upload-limits/route.ts` (new) | 2 | `GET` the signed-in person's limits |
| `.env.local.example` | 2 | Documents `LARGE_MODEL_EMAILS` |
| `~/Desktop/stiko-large-samples/limits-harness/` (new, outside the repo) | 2 | Route tests on PGlite |
| `components/ui/FileDropzone.tsx` | 3 | Judges files by the person's limits |
| `lib/serverCopy.ts` | 4 | `skipsBrowser`, `LARGE_COPY_WAIT_LIMIT_MS`, `copyPollStep(…, waitLimitMs)` |
| `scripts/tests/serverCopy.test.mjs` | 4 | Their tests |
| `components/viewers/useServerCopy.ts` | 4 | `skipBrowser` option |
| `components/viewers/ServerCopyWaiter.tsx` | 4 | `large` lines |
| `components/viewers/ViewerContainer.tsx` | 4 | Never loads the original of a skipped file |
| `copy-worker/copy_core.py` | 5 | `BROWSER_MAX_BYTES`, `browser_can_open` |
| `copy-worker/tests/test_copy_core.py` | 5 | Inputs exist; the 100 MiB boundary |
| `copy-worker/README.md` | 5 | The route rule, the 2026-12-15 timings |

---

### Task 1: The limit rules and the refusal line

**Files:**
- Create: `lib/modelLimits.ts`
- Create: `scripts/tests/modelLimits.test.mjs`
- Modify: `lib/uploadMessages.ts` (line 1 import, header comment lines 10–12, `sizeRefusalText` at lines 84–90)
- Modify: `scripts/tests/uploadMessages.test.mjs`

**Interfaces:**
- Consumes: `MAX_MODEL_BYTES`, `MAX_MODEL_LABEL`, `MODEL_FORMATS`, `extensionOf` from `lib/fileFormats.ts`; `parseServerCopyFormats`, `serverCopyFormatOf`, `type ServerCopyFormat` (`'step' | 'iges' | 'brep'`) from `lib/serverCopy.ts`.
- Produces (all from `lib/modelLimits.ts`):
  - `LARGE_MODEL_BYTES: number`, `LARGE_MODEL_LABEL: string`
  - `interface UploadLimits { maxModelBytes: number; largeModelBytes: number | null; largeModelFormats: ServerCopyFormat[] }`
  - `DEFAULT_UPLOAD_LIMITS: UploadLimits` (`{ maxModelBytes: MAX_MODEL_BYTES, largeModelBytes: null, largeModelFormats: [] }`)
  - `parseLargeModelEmails(value: string | undefined): Set<string>`
  - `uploadLimitsFor(email: string | null | undefined, emailsSetting: string | undefined, copyFormatsSetting: string | undefined): UploadLimits`
  - `modelLimitFor(filename: string, limits: UploadLimits, models?: readonly string[]): number | null`
  - `isModelTooLargeFor(filename: string, bytes: number, limits: UploadLimits, models?: readonly string[]): boolean`
  - `tooLargeMessage(limits: UploadLimits): string`
  - `parseUploadLimits(body: unknown): UploadLimits | null`
  - `createUploadLimitsLoader(fetchLimits: () => Promise<Response>): () => Promise<UploadLimits>`
  - From `lib/uploadMessages.ts`: `sizeRefusalText(bytes: number, limits?: UploadLimits): string` (default `DEFAULT_UPLOAD_LIMITS`).

- [ ] **Step 1: Write the failing tests**

Create `scripts/tests/modelLimits.test.mjs`:

```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_UPLOAD_LIMITS, LARGE_MODEL_BYTES, LARGE_MODEL_LABEL, createUploadLimitsLoader, isModelTooLargeFor,
  modelLimitFor, parseLargeModelEmails, parseUploadLimits, tooLargeMessage, uploadLimitsFor,
} from '../../lib/modelLimits.ts';
import { MAX_MODEL_BYTES, isModelTooLarge } from '../../lib/fileFormats.ts';

const MIB = 1024 * 1024;
const LIST = ' Admin@Example.com ;other@example.com,,  third@example.com ';
const ALL = 'step,iges,brep';
const admin = uploadLimitsFor('admin@example.com', LIST, ALL);
const person = uploadLimitsFor('someone@example.com', LIST, ALL);

test('the large limit is 520 MiB, said as 500 MB', () => {
  assert.equal(LARGE_MODEL_BYTES, 545_259_520);
  assert.equal(LARGE_MODEL_LABEL, '500 MB');
});

test('the list is lenient about case, spaces, commas and semicolons, and unset means nobody', () => {
  assert.deepEqual([...parseLargeModelEmails(LIST)], ['admin@example.com', 'other@example.com', 'third@example.com']);
  assert.equal(parseLargeModelEmails(undefined).size, 0);
  assert.equal(parseLargeModelEmails('').size, 0);
  assert.equal(parseLargeModelEmails(' , ; ').size, 0);
});

test('someone on the list gets the large limit for every format with copies switched on', () => {
  assert.deepEqual(admin, {
    maxModelBytes: MAX_MODEL_BYTES, largeModelBytes: LARGE_MODEL_BYTES, largeModelFormats: ['step', 'iges', 'brep'],
  });
  assert.deepEqual(uploadLimitsFor(' ADMIN@example.COM ', LIST, ALL), admin);
});

test('the large formats follow the copy switch, always in the order STEP, IGES, BREP', () => {
  assert.deepEqual(uploadLimitsFor('admin@example.com', LIST, 'brep, STEP').largeModelFormats, ['step', 'brep']);
  assert.deepEqual(uploadLimitsFor('admin@example.com', LIST, 'step').largeModelFormats, ['step']);
});

test('with copies switched off, nobody gets the large limit', () => {
  for (const setting of [undefined, '', 'glb,obj']) {
    assert.deepEqual(uploadLimitsFor('admin@example.com', LIST, setting), DEFAULT_UPLOAD_LIMITS, String(setting));
  }
});

test("off the list, with no list, or with no email: today's rule", () => {
  assert.deepEqual(DEFAULT_UPLOAD_LIMITS, { maxModelBytes: MAX_MODEL_BYTES, largeModelBytes: null, largeModelFormats: [] });
  assert.deepEqual(person, DEFAULT_UPLOAD_LIMITS);
  assert.deepEqual(uploadLimitsFor('admin@example.com', undefined, ALL), DEFAULT_UPLOAD_LIMITS);
  assert.deepEqual(uploadLimitsFor('', LIST, ALL), DEFAULT_UPLOAD_LIMITS);
  assert.deepEqual(uploadLimitsFor(null, LIST, ALL), DEFAULT_UPLOAD_LIMITS);
});

test('the limit per file: large formats, other 3D formats, and none for anything else', () => {
  for (const name of ['a.step', 'a.STP', 'b.iges', 'b.igs', 'c.brep']) {
    assert.equal(modelLimitFor(name, admin), LARGE_MODEL_BYTES, name);
    assert.equal(modelLimitFor(name, person), MAX_MODEL_BYTES, name);
  }
  for (const name of ['d.glb', 'e.obj']) {
    assert.equal(modelLimitFor(name, admin), MAX_MODEL_BYTES, name);
    assert.equal(modelLimitFor(name, person), MAX_MODEL_BYTES, name);
  }
  for (const name of ['g.pdf', 'h.mp4', 'noext']) {
    assert.equal(modelLimitFor(name, admin), null, name);
    assert.equal(modelLimitFor(name, person), null, name);
  }
  assert.equal(modelLimitFor('b.igs', uploadLimitsFor('admin@example.com', LIST, 'step')), MAX_MODEL_BYTES);
});

test('520 MiB exactly is accepted and one byte over is not', () => {
  assert.equal(isModelTooLargeFor('a.step', LARGE_MODEL_BYTES, admin), false);
  assert.equal(isModelTooLargeFor('a.step', LARGE_MODEL_BYTES + 1, admin), true);
  assert.equal(isModelTooLargeFor('d.glb', MAX_MODEL_BYTES, admin), false);
  assert.equal(isModelTooLargeFor('d.glb', MAX_MODEL_BYTES + 1, admin), true);
  assert.equal(isModelTooLargeFor('a.step', MAX_MODEL_BYTES + 1, person), true);
  assert.equal(isModelTooLargeFor('g.pdf', 5000 * MIB, admin), false);
});

test('off the list it is exactly isModelTooLarge', () => {
  for (const [name, bytes] of [
    ['a.step', MAX_MODEL_BYTES], ['a.step', MAX_MODEL_BYTES + 1], ['d.glb', 300 * MIB], ['g.pdf', 300 * MIB],
  ]) {
    assert.equal(isModelTooLargeFor(name, bytes, person), isModelTooLarge(name, bytes), `${name} ${bytes}`);
  }
});

test('the messages: the admin one names only the formats switched on', () => {
  assert.equal(tooLargeMessage(person), '3D files can be up to 100 MB.');
  assert.equal(
    tooLargeMessage(admin),
    'STEP, IGES and BREP files can be up to 500 MB. Other 3D files can be up to 100 MB.'
  );
  assert.equal(
    tooLargeMessage(uploadLimitsFor('admin@example.com', LIST, 'step,brep')),
    'STEP and BREP files can be up to 500 MB. Other 3D files can be up to 100 MB.'
  );
  assert.equal(
    tooLargeMessage(uploadLimitsFor('admin@example.com', LIST, 'iges')),
    'IGES files can be up to 500 MB. Other 3D files can be up to 100 MB.'
  );
});

test('the limits answer is checked before it is trusted', () => {
  assert.deepEqual(parseUploadLimits(admin), admin);
  assert.deepEqual(parseUploadLimits(DEFAULT_UPLOAD_LIMITS), DEFAULT_UPLOAD_LIMITS);
  assert.deepEqual(parseUploadLimits({ ...admin, largeModelFormats: ['brep', 'glb', 'step'] }).largeModelFormats, ['step', 'brep']);
  for (const bad of [
    null, 'x', {}, { ...admin, maxModelBytes: '100' }, { ...admin, maxModelBytes: 0 },
    { ...admin, largeModelBytes: 'big' }, { ...admin, largeModelFormats: 'step' },
  ]) {
    assert.equal(parseUploadLimits(bad), null, JSON.stringify(bad));
  }
});

test('the loader asks once and shares the answer', async () => {
  let asks = 0;
  const load = createUploadLimitsLoader(async () => {
    asks += 1;
    return new Response(JSON.stringify(admin));
  });
  const [a, b] = await Promise.all([load(), load()]);
  assert.deepEqual(a, admin);
  assert.equal(a, b);
  await load();
  assert.equal(asks, 1);
});

test("a failed ask falls back to today's rule and is asked again next time", async () => {
  const failures = [
    async () => { throw new TypeError('Failed to fetch'); },
    async () => new Response(JSON.stringify({ error: 'Unauthorized' }), { status: 401 }),
    async () => new Response(JSON.stringify({ nonsense: true })),
    async () => new Response('not json'),
  ];
  for (const fail of failures) {
    let asks = 0;
    const load = createUploadLimitsLoader(async () => {
      asks += 1;
      return fail();
    });
    assert.deepEqual(await load(), DEFAULT_UPLOAD_LIMITS);
    await load();
    assert.equal(asks, 2);
  }
});
```

In `scripts/tests/uploadMessages.test.mjs`, add this import below the existing one:

```js
import { uploadLimitsFor } from '../../lib/modelLimits.ts';
```

and this test at the end of the file:

```js
test("an admin's size refusal names the large formats and gives no export advice", () => {
  const admin = uploadLimitsFor('admin@example.com', 'admin@example.com', 'step,iges,brep');
  assert.equal(
    sizeRefusalText(600 * MIB, admin),
    '600.0 MB. STEP, IGES and BREP files can be up to 500 MB. Other 3D files can be up to 100 MB.'
  );
  const person = uploadLimitsFor('someone@example.com', 'admin@example.com', 'step,iges,brep');
  assert.equal(sizeRefusalText(150 * MIB, person), sizeRefusalText(150 * MIB));
});
```

(`MIB` is already defined in that file, above the refusal tests. Leave the existing `sizeRefusalText` tests as they are: they prove the default text is unchanged.)

- [ ] **Step 2: Run the tests to see them fail**

Run: `cd /Users/user/Desktop/STIKO-large-cad-admins && node --test scripts/tests/modelLimits.test.mjs scripts/tests/uploadMessages.test.mjs`
Expected: FAIL. `modelLimits.test.mjs` cannot find `lib/modelLimits.ts` (ERR_MODULE_NOT_FOUND), and so neither can the new import in `uploadMessages.test.mjs`.

- [ ] **Step 3: Write `lib/modelLimits.ts`**

```ts
import { MAX_MODEL_BYTES, MAX_MODEL_LABEL, MODEL_FORMATS, extensionOf } from './fileFormats.ts';
import { parseServerCopyFormats, serverCopyFormatOf, type ServerCopyFormat } from './serverCopy.ts';

/**
 * How large a 3D file each person may upload. Everyone gets MAX_MODEL_BYTES (100 MiB). The people
 * listed in LARGE_MODEL_EMAILS (server-only) get LARGE_MODEL_BYTES for the formats the server makes
 * viewing copies of (SERVER_COPY_FORMATS): a file that large never opens in a browser, only from its
 * copy, so with copies switched off nobody gets it. Temporary: the Premium plan replaces the list.
 * Spec: docs/superpowers/specs/2026-12-15-large-cad-uploads-for-admins-design.md.
 *
 * Pure, so the routes, the upload box and `node --test` share one definition. Relative imports only.
 */

/** 520 MiB: the 500 MB the copy promises, plus the tiers' hidden buffer. Counted like MAX_MODEL_BYTES. */
export const LARGE_MODEL_BYTES = 520 * 1024 * 1024;

/** What copy says: the advertised number, deliberately not derived from LARGE_MODEL_BYTES. */
export const LARGE_MODEL_LABEL = '500 MB';

export interface UploadLimits {
  /** Every 3D format not in largeModelFormats. */
  maxModelBytes: number;
  /** null for everyone not on the list, and for everyone when copies are switched off. */
  largeModelBytes: number | null;
  /** The formats largeModelBytes applies to, in the order STEP, IGES, BREP. */
  largeModelFormats: ServerCopyFormat[];
}

export const DEFAULT_UPLOAD_LIMITS: UploadLimits = {
  maxModelBytes: MAX_MODEL_BYTES,
  largeModelBytes: null,
  largeModelFormats: [],
};

const ORDER: readonly ServerCopyFormat[] = ['step', 'iges', 'brep'];
const NAMES: Record<ServerCopyFormat, string> = { step: 'STEP', iges: 'IGES', brep: 'BREP' };

/** LARGE_MODEL_EMAILS: separated by commas, semicolons or spaces; case and padding ignored. Unset is nobody. */
export function parseLargeModelEmails(value: string | undefined): Set<string> {
  const emails = new Set<string>();
  for (const part of (value ?? '').split(/[\s,;]+/)) {
    const email = part.trim().toLowerCase();
    if (email) emails.add(email);
  }
  return emails;
}

/** The limits of the person signed in as `email`, from the two settings as the server reads them. */
export function uploadLimitsFor(
  email: string | null | undefined,
  emailsSetting: string | undefined,
  copyFormatsSetting: string | undefined
): UploadLimits {
  const listed = !!email && parseLargeModelEmails(emailsSetting).has(email.trim().toLowerCase());
  const switchedOn = parseServerCopyFormats(copyFormatsSetting);
  const formats = ORDER.filter((f) => switchedOn.includes(f));
  if (!listed || formats.length === 0) return { ...DEFAULT_UPLOAD_LIMITS, largeModelFormats: [] };
  return { maxModelBytes: MAX_MODEL_BYTES, largeModelBytes: LARGE_MODEL_BYTES, largeModelFormats: formats };
}

/**
 * The largest this file may be, or null when it is not a 3D file (only 3D files are limited).
 * `models` is for tests, as in isModelTooLarge.
 */
export function modelLimitFor(
  filename: string,
  limits: UploadLimits,
  models: readonly string[] = MODEL_FORMATS
): number | null {
  if (!models.includes(extensionOf(filename))) return null;
  const format = serverCopyFormatOf(filename);
  if (limits.largeModelBytes !== null && format !== null && limits.largeModelFormats.includes(format)) {
    return limits.largeModelBytes;
  }
  return limits.maxModelBytes;
}

export function isModelTooLargeFor(
  filename: string,
  bytes: number,
  limits: UploadLimits,
  models: readonly string[] = MODEL_FORMATS
): boolean {
  const limit = modelLimitFor(filename, limits, models);
  return limit !== null && bytes > limit;
}

function formatList(formats: readonly ServerCopyFormat[]): string {
  const names = formats.map((f) => NAMES[f]);
  return names.length === 1 ? names[0] : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
}

/** Why a 3D file was refused. Everyone off the list keeps the sentence the 413 has always sent. */
export function tooLargeMessage(limits: UploadLimits): string {
  if (limits.largeModelBytes === null || limits.largeModelFormats.length === 0) {
    return `3D files can be up to ${MAX_MODEL_LABEL}.`;
  }
  return `${formatList(limits.largeModelFormats)} files can be up to ${LARGE_MODEL_LABEL}. Other 3D files can be up to ${MAX_MODEL_LABEL}.`;
}

/** GET /api/me/upload-limits's answer, or null when it is not one. */
export function parseUploadLimits(body: unknown): UploadLimits | null {
  if (!body || typeof body !== 'object') return null;
  const { maxModelBytes, largeModelBytes, largeModelFormats } = body as Record<string, unknown>;
  if (typeof maxModelBytes !== 'number' || !Number.isFinite(maxModelBytes) || maxModelBytes <= 0) return null;
  if (largeModelBytes !== null && (typeof largeModelBytes !== 'number' || !Number.isFinite(largeModelBytes))) return null;
  if (!Array.isArray(largeModelFormats)) return null;
  const formats = ORDER.filter((f) => (largeModelFormats as unknown[]).includes(f));
  return { maxModelBytes, largeModelBytes, largeModelFormats: formats };
}

/**
 * For the upload box: asks for the limits once and shares the answer. A failed ask answers today's
 * rule (the server still enforces the real one) and is asked again on the next call.
 */
export function createUploadLimitsLoader(fetchLimits: () => Promise<Response>): () => Promise<UploadLimits> {
  let pending: Promise<UploadLimits> | null = null;
  return () => {
    pending ??= fetchLimits()
      .then(async (res) => (res.ok ? parseUploadLimits(await res.json()) : null))
      .catch(() => null)
      .then((limits) => {
        if (limits) return limits;
        pending = null;
        return DEFAULT_UPLOAD_LIMITS;
      });
    return pending;
  };
}
```

- [ ] **Step 4: Change `sizeRefusalText` in `lib/uploadMessages.ts`**

Replace line 1:

```ts
import { MAX_MODEL_LABEL } from './fileFormats.ts';
```

with:

```ts
import { DEFAULT_UPLOAD_LIMITS, tooLargeMessage, type UploadLimits } from './modelLimits.ts';
```

In the header comment, replace `Pure (its one import, lib/fileFormats.ts, is pure too, and imports stay relative `.ts` ones)` with `Pure (lib/modelLimits.ts and what it imports are pure too, and imports stay relative `.ts` ones)`.

Replace the `sizeRefusalText` doc comment and function (lines 84–90) with:

```ts
/**
 * What follows a too-large file's name. Never suggests compressing: Draco- and meshopt-compressed
 * GLBs don't open (the viewer has no decoders) and archives aren't accepted. `limits` are the
 * person's (lib/modelLimits.ts); the default gives the line everyone off the admin list has always
 * seen. The admins' line names their two limits instead of advising a lighter export.
 */
export function sizeRefusalText(bytes: number, limits: UploadLimits = DEFAULT_UPLOAD_LIMITS): string {
  const advice = limits.largeModelBytes === null ? ' Export a lighter file, then upload.' : '';
  return `${formatLargeSize(bytes)}. ${tooLargeMessage(limits)}${advice}`;
}
```

- [ ] **Step 5: Run the tests to see them pass**

Run: `cd /Users/user/Desktop/STIKO-large-cad-admins && node --test scripts/tests/modelLimits.test.mjs scripts/tests/uploadMessages.test.mjs`
Expected: PASS, 0 failures. The existing test expecting `'150.0 MB. 3D files can be up to 100 MB. Export a lighter file, then upload.'` still passes.

- [ ] **Step 6: Run the whole suite and the type check**

Run: `cd /Users/user/Desktop/STIKO-large-cad-admins && npm test 2>&1 | tail -5 && npx tsc --noEmit -p . && echo TSC-CLEAN`
Expected: `# fail 0` and `TSC-CLEAN`.

- [ ] **Step 7: Commit**

```bash
cd /Users/user/Desktop/STIKO-large-cad-admins
git add lib/modelLimits.ts scripts/tests/modelLimits.test.mjs lib/uploadMessages.ts scripts/tests/uploadMessages.test.mjs
git commit -m "feat(uploads): per-person 3D limits, with 500 MB STEP, IGES and BREP for listed admins

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 2: The server applies the uploader's limits

**Files:**
- Modify: `lib/modelSizeGate.ts` (whole file)
- Modify: `app/api/files/upload/route.ts` (imports at lines 11–12, the size check at lines 40–49)
- Modify: `app/api/files/complete/route.ts` (imports at lines 13–14, the size check at lines 134–148)
- Create: `app/api/me/upload-limits/route.ts`
- Modify: `.env.local.example` (after `# COPY_MONTHLY_CAP=1000`, line 72)
- Create (outside the repo, never committed): `/Users/user/Desktop/stiko-large-samples/limits-harness/` with `package.json`, `register.mjs`, `hooks.mjs`, `setup.mjs`, `limits.test.mjs`, `stubs/{db,auth,access,s3,analytics,planGate,guard}.mjs`, and a `node_modules` symlink

**Interfaces:**
- Consumes (Task 1): `uploadLimitsFor`, `isModelTooLargeFor`, `modelLimitFor`, `tooLargeMessage`, `type UploadLimits` from `@/lib/modelLimits`.
- Produces:
  - `sessionUploadLimits(email: string | null | undefined): UploadLimits` in `lib/modelSizeGate.ts`. It reads `process.env.LARGE_MODEL_EMAILS` and `process.env.SERVER_COPY_FORMATS` at call time.
  - `modelTooLargeResponse(filename: string, limits: UploadLimits): NextResponse` (413 `{ error, code: 'file_too_large', maxBytes }`).
  - `GET /api/me/upload-limits` → 200 `UploadLimits` JSON with `Cache-Control: no-store`, or 401 `{ error: 'Unauthorized' }`.

- [ ] **Step 1: Build the route harness**

The harness runs the real route files from the worktree on an in-memory Postgres (PGlite), with stubs for the session, access, storage, analytics, plan limits and the walkthrough guard. It copies the pattern of `~/Desktop/stiko-large-samples/copy-harness` (2a's).

```bash
H=/Users/user/Desktop/stiko-large-samples/limits-harness
mkdir -p $H/stubs
ln -s ../copy-harness/node_modules $H/node_modules
ls $H/node_modules/@electric-sql/pglite/package.json
```

Expected: the `ls` prints the path (PGlite is there). If `copy-harness/node_modules` is missing, run `cd /Users/user/Desktop/stiko-large-samples/copy-harness && npm install` first.

`$H/package.json`:

```json
{ "name": "limits-harness", "private": true }
```

`$H/register.mjs`:

```js
import { register } from 'node:module';
register('./hooks.mjs', import.meta.url);
```

`$H/hooks.mjs`:

```js
// Resolves the app's '@/…' imports to the worktree and swaps in stubs for the database, the session,
// access, storage, analytics, plan limits and the walkthrough guard. Everything else (the routes,
// lib/modelLimits.ts, lib/modelSizeGate.ts, …) runs for real.
import { existsSync, statSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const REPO = '/Users/user/Desktop/STIKO-large-cad-admins';
const STUBS = {
  '@/lib/db': 'db.mjs',
  '@/lib/auth': 'auth.mjs',
  '@/lib/access': 'access.mjs',
  '@/lib/s3': 's3.mjs',
  '@/lib/analytics/server': 'analytics.mjs',
  '@/lib/planGate': 'planGate.mjs',
  '@/lib/walkthrough/guard': 'guard.mjs',
};
const isFile = (p) => existsSync(p) && statSync(p).isFile();

export async function resolve(specifier, context, next) {
  if (STUBS[specifier]) return { url: new URL(`./stubs/${STUBS[specifier]}`, import.meta.url).href, shortCircuit: true };
  if (specifier.startsWith('@/')) {
    const base = path.join(REPO, specifier.slice(2));
    for (const candidate of [base, `${base}.ts`, `${base}.tsx`, path.join(base, 'index.ts')]) {
      if (isFile(candidate)) return { url: pathToFileURL(candidate).href, shortCircuit: true };
    }
  }
  try {
    return await next(specifier, context);
  } catch (err) {
    // 'next/server' has no exports map: retry bare specifiers with '.js'.
    if (/^[a-z]/i.test(specifier) && !specifier.endsWith('.js')) return next(`${specifier}.js`, context);
    throw err;
  }
}
```

`$H/stubs/db.mjs`:

```js
export async function sql(strings, ...values) {
  let text = strings[0];
  for (let i = 0; i < values.length; i++) text += `$${i + 1}${strings[i + 1]}`;
  return (await globalThis.__pg.query(text, values)).rows;
}
```

`$H/stubs/auth.mjs`:

```js
export async function auth() {
  return globalThis.__session ?? null;
}
```

`$H/stubs/access.mjs`:

```js
export async function getPackageAccess() {
  return globalThis.__access ?? { canUpload: true, role: 'editor' };
}
```

`$H/stubs/s3.mjs`:

```js
const calls = () => (globalThis.__s3Calls ??= []);
const R2 = 'https://acct.r2.cloudflarestorage.com';
export async function getUploadPresignedUrl(key, contentType, ttl, size) {
  calls().push(['put', key, size]);
  return `${R2}/${key}?put`;
}
export async function createMultipartUpload(key, contentType, size, plan) {
  calls().push(['multipart', key, size]);
  return { uploadId: 'up-1', plan };
}
export function getPublicUrl(key) {
  return `${R2}/${key}`;
}
export async function completeMultipartUpload() {
  return 'unknown';
}
export async function headObjectSize(key) {
  calls().push(['head', key]);
  return (globalThis.__objects ?? {})[key] ?? null;
}
export async function deleteObjects(keys) {
  calls().push(['delete', keys]);
}
```

`$H/stubs/analytics.mjs`:

```js
export async function track(name, payload) {
  (globalThis.__events ??= []).push([name, payload]);
}
```

`$H/stubs/planGate.mjs`:

```js
export async function storageLimitRefusal() {
  return null;
}
export function planLimitResponse(payload) {
  return Response.json(payload, { status: 402 });
}
```

`$H/stubs/guard.mjs`:

```js
export function walkthroughProjectResponse() {
  return Response.json({ error: 'walkthrough' }, { status: 403 });
}
```

`$H/setup.mjs`:

```js
import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';

export const REPO = '/Users/user/Desktop/STIKO-large-cad-admins';
export const MIB = 1024 * 1024;
export const ADMIN = { id: 'u-admin', email: 'admin@example.com' };
export const OTHER = { id: 'u-other', email: 'other@example.com' };

/**
 * Two projects: p1 (version v1) owned by OTHER, p2 (version v2) owned by ADMIN, so a test can show the
 * limit follows the uploader and not the owner.
 */
export async function freshDb() {
  const pg = new PGlite();
  await pg.exec(readFileSync(`${REPO}/lib/schema.sql`, 'utf8'));
  await pg.query('INSERT INTO users (id, email) VALUES ($1, $2), ($3, $4)', [ADMIN.id, ADMIN.email, OTHER.id, OTHER.email]);
  await pg.exec(`
    INSERT INTO projects (id, owner_id, name) VALUES ('p1', 'u-other', 'Bench'), ('p2', 'u-admin', 'Bench 2');
    INSERT INTO portals (id, project_id, name) VALUES ('po1', 'p1', 'Package'), ('po2', 'p2', 'Package 2');
    INSERT INTO versions (id, portal_id, version_number) VALUES ('v1', 'po1', 1), ('v2', 'po2', 1);
  `);
  globalThis.__pg = pg;
  globalThis.__events = [];
  globalThis.__s3Calls = [];
  globalThis.__objects = {};
  globalThis.__access = undefined;
  return pg;
}

/** The two settings, with the list in mixed case and padding on purpose. undefined deletes a setting. */
export function setEnv(over = {}) {
  const env = {
    LARGE_MODEL_EMAILS: ' Admin@Example.com ; someone@example.com',
    SERVER_COPY_FORMATS: 'step,iges,brep',
    ...over,
  };
  for (const [key, value] of Object.entries(env)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
}

export function signIn(user) {
  globalThis.__session = user ? { user: { id: user.id, name: null, email: user.email } } : null;
}

export const VERSIONS = { v1: ['p1', 'po1'], v2: ['p2', 'po2'] };
```

- [ ] **Step 2: Write the failing route tests**

`$H/limits.test.mjs`:

```js
import { test, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { ADMIN, MIB, OTHER, REPO, VERSIONS, freshDb, setEnv, signIn } from './setup.mjs';

const ADMIN_MESSAGE = 'STEP, IGES and BREP files can be up to 500 MB. Other 3D files can be up to 100 MB.';
const OTHER_MESSAGE = '3D files can be up to 100 MB.';
const LARGE = 545_259_520;
const NORMAL = 104_857_600;

let presign, complete, limits;
before(async () => {
  ({ POST: presign } = await import(`${REPO}/app/api/files/upload/route.ts`));
  ({ POST: complete } = await import(`${REPO}/app/api/files/complete/route.ts`));
  ({ GET: limits } = await import(`${REPO}/app/api/me/upload-limits/route.ts`));
});
beforeEach(async () => {
  await freshDb();
  setEnv();
  signIn(ADMIN);
});

async function call(handler, body) {
  const res = await handler(new Request('https://app.stiko.design/api/files/x', { method: 'POST', body: JSON.stringify(body) }));
  return { status: res.status, body: await res.json() };
}

const askPresign = (filename, fileSize, versionId = 'v1') =>
  call(presign, { versionId, filename, contentType: 'application/octet-stream', fileSize, protocol: 2 });

let n = 0;
async function askComplete(filename, size, versionId = 'v1') {
  const [projectId, portalId] = VERSIONS[versionId];
  const fileId = `f-${(n += 1)}`;
  const storageKey = `uploads/${projectId}/${portalId}/${versionId}/${fileId}${filename.slice(filename.lastIndexOf('.'))}`;
  globalThis.__objects[storageKey] = size;
  const r = await call(complete, { fileId, versionId, filename, storageKey, fileSize: size, fileType: 'model' });
  return { ...r, fileId, storageKey };
}

const refused = (r, error, maxBytes) => {
  assert.equal(r.status, 413);
  assert.deepEqual(r.body, { error, code: 'file_too_large', maxBytes });
};
const tooLargeEvents = () => globalThis.__events.filter(([name, p]) => name === 'file_upload_failed' && p.properties.reason_code === 'too_large');
const rowCount = async (id) => (await globalThis.__pg.query('SELECT 1 FROM files WHERE id = $1', [id])).rows.length;
const deleted = () => globalThis.__s3Calls.filter(([kind]) => kind === 'delete').map(([, keys]) => keys[0]);

// ---- presign ----

test('presign: an admin may upload a 300 MB STEP, and exactly 520 MiB', async () => {
  for (const size of [300 * MIB, LARGE]) {
    const r = await askPresign('big.step', size);
    assert.equal(r.status, 200, String(size));
    assert.equal(typeof r.body.fileId, 'string');
  }
});

test('presign: an admin is refused a STEP over 520 MiB, with the admin message', async () => {
  refused(await askPresign('big.step', LARGE + 1), ADMIN_MESSAGE, LARGE);
  refused(await askPresign('huge.stp', 600 * MIB), ADMIN_MESSAGE, LARGE);
  assert.equal(tooLargeEvents().length, 2);
});

test('presign: an admin is refused a 150 MB GLB: other formats stay at 100 MB', async () => {
  refused(await askPresign('big.glb', 150 * MIB), ADMIN_MESSAGE, NORMAL);
});

test("presign: someone off the list is refused a 150 MB STEP even in an admin's project", async () => {
  signIn(OTHER);
  refused(await askPresign('big.step', 150 * MIB, 'v2'), OTHER_MESSAGE, NORMAL);
});

test('presign: with no list, or copies switched off, an admin has the 100 MB rule', async () => {
  setEnv({ LARGE_MODEL_EMAILS: undefined });
  refused(await askPresign('big.step', 300 * MIB), OTHER_MESSAGE, NORMAL);
  setEnv({ SERVER_COPY_FORMATS: undefined });
  refused(await askPresign('big.step', 300 * MIB), OTHER_MESSAGE, NORMAL);
});

test('presign: only the formats switched on get the large limit, and the message says which', async () => {
  setEnv({ SERVER_COPY_FORMATS: 'step' });
  assert.equal((await askPresign('big.stp', 300 * MIB)).status, 200);
  refused(await askPresign('big.igs', 300 * MIB), 'STEP files can be up to 500 MB. Other 3D files can be up to 100 MB.', NORMAL);
});

test('presign: files of 100 MB or less and non-3D files are unchanged for everyone', async () => {
  signIn(OTHER);
  assert.equal((await askPresign('small.step', NORMAL)).status, 200);
  assert.equal((await askPresign('big.pdf', 600 * MIB)).status, 200);
});

// ---- complete ----

test('complete: an admin registers a 300 MB STEP', async () => {
  const r = await askComplete('big.step', 300 * MIB);
  assert.equal(r.status, 201);
  assert.equal(r.body.fileSize, 300 * MIB);
  assert.equal(await rowCount(r.fileId), 1);
});

test("complete: an admin's 600 MB STEP is refused and its object deleted", async () => {
  const r = await askComplete('huge.step', 600 * MIB);
  refused(r, ADMIN_MESSAGE, LARGE);
  assert.deepEqual(deleted(), [r.storageKey]);
  assert.equal(await rowCount(r.fileId), 0);
});

test("complete: an admin's 150 MB GLB is refused and its object deleted", async () => {
  const r = await askComplete('big.glb', 150 * MIB);
  refused(r, ADMIN_MESSAGE, NORMAL);
  assert.deepEqual(deleted(), [r.storageKey]);
});

test("complete: someone off the list is refused a 150 MB STEP in an admin's project", async () => {
  signIn(OTHER);
  const r = await askComplete('big.step', 150 * MIB, 'v2');
  refused(r, OTHER_MESSAGE, NORMAL);
  assert.deepEqual(deleted(), [r.storageKey]);
  assert.equal(await rowCount(r.fileId), 0);
});

// ---- the limits route ----

test('limits: an admin gets the large limit, never the list', async () => {
  const res = await limits();
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('cache-control'), 'no-store');
  assert.deepEqual(await res.json(), { maxModelBytes: NORMAL, largeModelBytes: LARGE, largeModelFormats: ['step', 'iges', 'brep'] });
});

test('limits: someone off the list gets the 100 MB rule', async () => {
  signIn(OTHER);
  assert.deepEqual(await (await limits()).json(), { maxModelBytes: NORMAL, largeModelBytes: null, largeModelFormats: [] });
});

test('limits: no session is a 401', async () => {
  signIn(null);
  const res = await limits();
  assert.equal(res.status, 401);
  assert.deepEqual(await res.json(), { error: 'Unauthorized' });
});
```

- [ ] **Step 3: Run the harness to see it fail**

Run: `cd /Users/user/Desktop/stiko-large-samples/limits-harness && node --import ./register.mjs --test limits.test.mjs 2>&1 | tail -15`
Expected: FAIL. The `before` hook cannot import `app/api/me/upload-limits/route.ts` (ERR_MODULE_NOT_FOUND), so every test fails.

- [ ] **Step 4: Rewrite `lib/modelSizeGate.ts`**

```ts
import { NextResponse } from 'next/server';
import { modelLimitFor, tooLargeMessage, uploadLimitsFor, type UploadLimits } from '@/lib/modelLimits';

/**
 * The signed-in person's 3D limits (lib/modelLimits.ts). Both settings are server-only and read on
 * every request, so changing LARGE_MODEL_EMAILS takes effect on the next deploy. The limit is the
 * uploader's, never the project owner's.
 */
export function sessionUploadLimits(email: string | null | undefined): UploadLimits {
  return uploadLimitsFor(email, process.env.LARGE_MODEL_EMAILS, process.env.SERVER_COPY_FORMATS);
}

/**
 * 413 for a 3D file over the uploader's limit, from the presign and the complete route alike. Not
 * planLimitResponse's 402: the limit is what the viewer opens well, not a plan limit, so it must
 * never open the upgrade dialog. `maxBytes` is the limit that applied to this file.
 */
export function modelTooLargeResponse(filename: string, limits: UploadLimits): NextResponse {
  return NextResponse.json(
    {
      error: tooLargeMessage(limits),
      code: 'file_too_large',
      maxBytes: modelLimitFor(filename, limits),
    },
    { status: 413 }
  );
}
```

- [ ] **Step 5: Use it in the presign route**

In `app/api/files/upload/route.ts`, replace lines 11–12:

```ts
import { isModelTooLarge } from '@/lib/fileFormats';
import { modelTooLargeResponse } from '@/lib/modelSizeGate';
```

with:

```ts
import { isModelTooLargeFor } from '@/lib/modelLimits';
import { modelTooLargeResponse, sessionUploadLimits } from '@/lib/modelSizeGate';
```

Replace the size check (the comment and `if` block at lines 40–49):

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

with:

```ts
  // 3D files over the uploader's limit are refused before anything is signed, on every plan: 100 MB,
  // or 500 MB for STEP / IGES / BREP when they are on LARGE_MODEL_EMAILS (lib/modelLimits.ts). It is
  // what the viewer opens well, not a plan limit, so this is a 413 and never the upgrade dialog's
  // 402. It needs only the body and the session, so it runs before the version lookup. The dropzone
  // refuses these first; this is for old tabs, and for scripts.
  const limits = sessionUploadLimits(session.user.email);
  if (isModelTooLargeFor(filename, fileSize, limits)) {
    await track('file_upload_failed', {
      userId: session.user.id,
      properties: { extension: extensionOf(filename), reason_code: 'too_large' },
    });
    return modelTooLargeResponse(filename, limits);
  }
```

- [ ] **Step 6: Use it in the complete route**

In `app/api/files/complete/route.ts`, replace lines 13–14:

```ts
import { isModelTooLarge } from '@/lib/fileFormats';
import { modelTooLargeResponse } from '@/lib/modelSizeGate';
```

with:

```ts
import { isModelTooLargeFor } from '@/lib/modelLimits';
import { modelTooLargeResponse, sessionUploadLimits } from '@/lib/modelSizeGate';
```

Replace the size check (lines 134–148):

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

with:

```ts
  // The uploader's 3D size limit again, on the bytes R2 actually holds. The presign signed the
  // declared length, but R2 has never been shown to enforce a signed ContentLength, so without this
  // a script could presign 1 byte, PUT 500 MB and register it. Before the plan check: this is not a
  // plan limit and must not answer 402. Same steps as the storage refusal below.
  const limits = sessionUploadLimits(session.user.email);
  if (isModelTooLargeFor(filename, storedSize, limits)) {
    if (await isRegistered(fileId, storageKey)) {
      return NextResponse.json({ error: 'This file is already registered' }, { status: 409 });
    }
    await deleteUpload(storageKey, filename);
    await track('file_upload_failed', {
      userId: session.user.id,
      properties: { extension: extensionOf(filename), reason_code: 'too_large' },
    });
    return modelTooLargeResponse(filename, limits);
  }
```

- [ ] **Step 7: Add the limits route**

Create `app/api/me/upload-limits/route.ts`:

```ts
import { NextResponse } from 'next/server';
import { auth } from '@/lib/auth';
import { sessionUploadLimits } from '@/lib/modelSizeGate';

/**
 * The signed-in person's 3D upload limits (lib/modelLimits.ts), for the upload box. Only their own
 * numbers: LARGE_MODEL_EMAILS never leaves the server. The presign and complete routes enforce the
 * same limits whatever the upload box believed.
 */
export async function GET() {
  const session = await auth();
  if (!session?.user?.id) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }
  return NextResponse.json(sessionUploadLimits(session.user.email), {
    headers: { 'Cache-Control': 'no-store' },
  });
}
```

- [ ] **Step 8: Document the setting**

In `.env.local.example`, after the line `# COPY_MONTHLY_CAP=1000` (line 72), add:

```
# Who may upload STEP, IGES and BREP files up to 500 MB (520 MiB) instead of 100 MB: emails,
# comma-separated, server-only. Applies only to the formats in SERVER_COPY_FORMATS. Temporary, until
# the Premium plan. Unset means nobody. Redeploy after changing it.
# LARGE_MODEL_EMAILS=
```

- [ ] **Step 9: Run the harness to see it pass**

Run: `cd /Users/user/Desktop/stiko-large-samples/limits-harness && node --import ./register.mjs --test limits.test.mjs 2>&1 | tail -15`
Expected: `# pass 14`, `# fail 0`. (Warnings about MODULE_TYPELESS_PACKAGE_JSON and route log lines are expected noise.)

- [ ] **Step 10: Run the whole suite and the type check**

Run: `cd /Users/user/Desktop/STIKO-large-cad-admins && npm test 2>&1 | tail -5 && npx tsc --noEmit -p . && echo TSC-CLEAN`
Expected: `# fail 0` and `TSC-CLEAN`.

- [ ] **Step 11: Commit (the harness stays outside the repo)**

```bash
cd /Users/user/Desktop/STIKO-large-cad-admins
git add lib/modelSizeGate.ts app/api/files/upload/route.ts app/api/files/complete/route.ts app/api/me/upload-limits/route.ts .env.local.example
git commit -m "feat(uploads): the presign and complete routes apply the uploader's 3D limits; GET /api/me/upload-limits

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 3: The upload box judges files by the person's limits

**Files:**
- Modify: `components/ui/FileDropzone.tsx` (imports lines 3–18, props line 27, the notice state and `addFiles` at lines 102–159, every `addFiles(` call, the size row at line 345)

**Interfaces:**
- Consumes (Task 1): `createUploadLimitsLoader`, `DEFAULT_UPLOAD_LIMITS`, `isModelTooLargeFor`, `type UploadLimits` from `@/lib/modelLimits`; `sizeRefusalText(bytes, limits)` from `@/lib/uploadMessages`. (Task 2): `GET /api/me/upload-limits`.
- Produces: `FileDropzoneProps.onFilesChange` becomes `Dispatch<SetStateAction<FileWithPath[]>>`. Both callers already pass a `useState` setter (`app/new/page.tsx:430` and `components/portal/NewVersionDrawer.tsx:275`), so neither changes.

No unit test: this is a component, and its rules are Task 1's (already tested). The type check guards the prop change, and Task 6 checks it in a browser.

- [ ] **Step 1: Imports and the shared loader**

Replace lines 3–18:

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

with:

```tsx
import React, { useRef, useState, useCallback, useEffect, type Dispatch, type SetStateAction } from 'react';
import { FileChip } from './Primitives';
import {
  ACCEPT_ATTRIBUTE,
  adviceFor,
  extensionOf,
  partitionBySupport,
} from '@/lib/fileFormats';
import {
  createUploadLimitsLoader,
  DEFAULT_UPLOAD_LIMITS,
  isModelTooLargeFor,
  type UploadLimits,
} from '@/lib/modelLimits';
import {
  refusalSentence,
  sizeRefusalText,
  unsupportedFormatText,
  type Refusal,
} from '@/lib/uploadMessages';
import { captureClient } from '@/lib/analytics/client';

/**
 * This person's 3D limits (lib/modelLimits.ts), asked once per tab and shared by every dropzone (the
 * new-package page and the add-submission drawer). A failed ask uses the 100 MB rule and is asked
 * again next time; the server enforces the real limit either way.
 */
const loadUploadLimits = createUploadLimitsLoader(() => fetch('/api/me/upload-limits'));
```

- [ ] **Step 2: The prop type**

Replace line 27:

```tsx
  onFilesChange: (files: FileWithPath[]) => void;
```

with:

```tsx
  /** A useState setter: files judged after the limits arrive are appended with the updater form. */
  onFilesChange: Dispatch<SetStateAction<FileWithPath[]>>;
```

- [ ] **Step 3: The notice remembers the limits it judged by, and `addFiles` waits for them**

Replace the notice state (the `useState` call and the destructuring line right after it):

```tsx
  const [notice, setNotice] = useState<{ refusals: Refusal[]; added: number }>({
    refusals: [],
    added: 0,
  });
  const { refusals, added } = notice;
```

with:

```tsx
  const [notice, setNotice] = useState<{ refusals: Refusal[]; added: number; limits: UploadLimits }>({
    refusals: [],
    added: 0,
    limits: DEFAULT_UPLOAD_LIMITS,
  });
  const { refusals, added, limits } = notice;

  // Ask early, so the answer is usually in before the first file is dropped.
  useEffect(() => {
    void loadUploadLimits();
  }, []);
```

In the comment above that state, replace `or a 3D file over MAX_MODEL_BYTES` with `or a 3D file over this person's limit (lib/modelLimits.ts)`.

Replace the whole `addFiles` `useCallback` (from `const addFiles = useCallback(` through its closing `);`) with:

```tsx
  const addFiles = useCallback(
    async (newFiles: FileWithPath[]) => {
      // Awaited, so a file dropped before the answer arrives is still judged by this person's limit.
      const limits = await loadUploadLimits();
      const { accepted: supported, rejected: unsupported } = partitionBySupport(
        newFiles,
        (f) => f.file.name
      );
      // The format check runs first, so a file both unsupported and huge is a format refusal.
      const accepted: FileWithPath[] = [];
      const tooLarge: FileWithPath[] = [];
      for (const f of supported) {
        (isModelTooLargeFor(f.file.name, f.file.size, limits) ? tooLarge : accepted).push(f);
      }
      // Oversized files first: the notice shows 5 rows, and a folder drop with many unsupported
      // files must not push the one model that needs re-exporting under "+N more".
      setNotice({
        refusals: [
          ...tooLarge.map((f) => ({ name: f.file.name, reason: 'size' as const, bytes: f.file.size })),
          ...unsupported.map((f) => ({ name: f.file.name, reason: 'format' as const, bytes: f.file.size })),
        ],
        added: accepted.length,
        limits,
      });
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
        // Never the name. The extension is always a 3D format Stiko knows (isModelTooLargeFor
        // only matches MODEL_FORMATS), so it can't be a fragment of a file name.
        captureClient('file_upload_failed', {
          extension: extensionOf(f.file.name),
          reason_code: 'too_large',
          size_mb: Math.round(f.file.size / (1024 * 1024)),
        });
      }
      // The updater form: after the await, this render's `files` may be out of date.
      if (accepted.length > 0) onFilesChange((current) => [...current, ...accepted]);
    },
    [onFilesChange]
  );
```

- [ ] **Step 4: Every caller of `addFiles` marks the promise as handled**

Run: `cd /Users/user/Desktop/STIKO-large-cad-admins && grep -n "addFiles(" components/ui/FileDropzone.tsx`

Change every call (each line that is not the `const addFiles = useCallback(` definition) from `addFiles(…);` to `void addFiles(…);`. There are three: in `handleFileInput`, `handleFolderInput` and the drop handler.

- [ ] **Step 5: The size row uses the limits the notice was judged by**

Replace (line 345):

```tsx
                        <span className="ml-1 font-normal">— {sizeRefusalText(r.bytes)}</span>
```

with:

```tsx
                        <span className="ml-1 font-normal">— {sizeRefusalText(r.bytes, limits)}</span>
```

- [ ] **Step 6: Type check, lint and the suite**

Run: `cd /Users/user/Desktop/STIKO-large-cad-admins && npx tsc --noEmit -p . && echo TSC-CLEAN && npx next lint --file components/ui/FileDropzone.tsx && npm test 2>&1 | tail -3`
Expected: `TSC-CLEAN`, `✔ No ESLint warnings or errors`, and `# fail 0` (Next 14.2: `next lint --file` lints only the files named). If `tsc` reports the two callers, they are not passing a `useState<FileWithPath[]>` setter: stop and report it rather than changing them.

- [ ] **Step 7: Commit**

```bash
cd /Users/user/Desktop/STIKO-large-cad-admins
git add components/ui/FileDropzone.tsx
git commit -m "feat(uploads): the upload box judges 3D files by the person's own limits

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 4: The viewer never loads the original of a large STEP, IGES or BREP file

**Files:**
- Modify: `lib/serverCopy.ts` (imports at the top; the viewer section at the end, lines 107–157)
- Modify: `scripts/tests/serverCopy.test.mjs` (the import at lines 3–8; two new tests)
- Modify: `components/viewers/useServerCopy.ts` (whole file below)
- Modify: `components/viewers/ServerCopyWaiter.tsx` (whole file below)
- Modify: `components/viewers/ViewerContainer.tsx` (import line 21 area, the URL effect at lines 180–205, the `useServerCopy` call at lines 237–244, the onReady effect at lines 260–262, the render after the `pendingCad` block)

**Interfaces:**
- Consumes: `MAX_MODEL_BYTES` from `lib/fileFormats.ts`.
- Produces (from `lib/serverCopy.ts`):
  - `LARGE_COPY_WAIT_LIMIT_MS = 15 * 60_000`
  - `skipsBrowser(filename: string, fileSize: number, convertedStorageKey: string | null): boolean`
  - `copyPollStep(status, key, modelShown, failedAt, now, waitLimitMs = COPY_WAIT_LIMIT_MS)`: the new last parameter is optional, so 2a's callers are unchanged.
- `useServerCopy` gains `skipBrowser?: boolean`. `ServerCopyWaiter` gains `large?: boolean`.

- [ ] **Step 1: Write the failing tests**

In `scripts/tests/serverCopy.test.mjs`, replace the import (lines 3–8):

```js
import {
  COPY_CLAIM_STALE_MS, COPY_MAX_ATTEMPTS, COPY_POLL_INTERVAL_MS, COPY_WAIT_LIMIT_MS,
  copyCapLikePattern, copyClaimDecision, copyClaimId, copyExpected, copyMonthlyCap, copyPollStep,
  isCopyClaimId, isServerCopyFilename, parseServerCopyFormats, serverCopyEnabled, serverCopyFormatOf,
  serverCopyKey,
} from '../../lib/serverCopy.ts';
```

with:

```js
import {
  COPY_CLAIM_STALE_MS, COPY_MAX_ATTEMPTS, COPY_POLL_INTERVAL_MS, COPY_WAIT_LIMIT_MS, LARGE_COPY_WAIT_LIMIT_MS,
  copyCapLikePattern, copyClaimDecision, copyClaimId, copyExpected, copyMonthlyCap, copyPollStep,
  isCopyClaimId, isServerCopyFilename, parseServerCopyFormats, serverCopyEnabled, serverCopyFormatOf,
  serverCopyKey, skipsBrowser,
} from '../../lib/serverCopy.ts';
```

and add at the end of the file:

```js
test('a STEP, IGES or BREP file over 100 MB with no copy skips the browser, whether or not copies are on', () => {
  const MIB = 1024 * 1024;
  const saved = process.env.SERVER_COPY_FORMATS;
  delete process.env.SERVER_COPY_FORMATS;
  try {
    for (const name of ['a.step', 'a.STP', 'b.igs', 'b.iges', 'c.brep']) {
      assert.equal(skipsBrowser(name, 100 * MIB + 1, null), true, name);
      assert.equal(skipsBrowser(name, 100 * MIB, null), false, name);
      assert.equal(skipsBrowser(name, 300 * MIB, 'k.glb'), false, name);
    }
    for (const name of ['d.glb', 'e.obj', 'f.pdf', 'g.sldprt']) {
      assert.equal(skipsBrowser(name, 300 * MIB, null), false, name);
    }
  } finally {
    if (saved === undefined) delete process.env.SERVER_COPY_FORMATS;
    else process.env.SERVER_COPY_FORMATS = saved;
  }
});

test('a file that skipped the browser waits 15 minutes before "still preparing"', () => {
  const t = NOW.getTime();
  const L = LARGE_COPY_WAIT_LIMIT_MS;
  assert.equal(L, 900_000);
  assert.equal(copyPollStep('processing', null, false, t, t + COPY_WAIT_LIMIT_MS, L), 'wait');
  assert.equal(copyPollStep('processing', null, false, t, t + L - 1, L), 'wait');
  assert.equal(copyPollStep('processing', null, false, t, t + L, L), 'show-slow');
  assert.equal(copyPollStep('completed', 'k.glb', false, t, t + 1, L), 'swap');
  assert.equal(copyPollStep('failed', null, false, t, t + 1, L), 'show-failed');
  assert.equal(copyPollStep(null, null, false, t, t + 1, L), 'show-failed');
});
```

- [ ] **Step 2: Run them to see them fail**

Run: `cd /Users/user/Desktop/STIKO-large-cad-admins && node --test scripts/tests/serverCopy.test.mjs 2>&1 | tail -8`
Expected: FAIL. `skipsBrowser` is not a function, and `LARGE_COPY_WAIT_LIMIT_MS` is undefined.

- [ ] **Step 3: The rules in `lib/serverCopy.ts`**

At the top, after the `./cadConversion.ts` import block, add:

```ts
import { MAX_MODEL_BYTES } from './fileFormats.ts';
```

After `export const COPY_WAIT_LIMIT_MS = 5 * 60_000;` add:

```ts
/** How long the viewer waits for the copy of a file the browser never tries (skipsBrowser). */
export const LARGE_COPY_WAIT_LIMIT_MS = 15 * 60_000;

/**
 * A STEP / IGES / BREP file over MAX_MODEL_BYTES with no copy yet: the browser never tries it (only
 * the admins can upload one; spec 2026-12-15-large-cad-uploads-for-admins-design.md), and the viewer
 * waits for the server copy instead. By format alone, whether or not copies are switched on: the
 * browser cannot read SERVER_COPY_FORMATS, and the start route says when no copy is coming.
 */
export function skipsBrowser(filename: string, fileSize: number, convertedStorageKey: string | null): boolean {
  return isServerCopyFilename(filename) && !convertedStorageKey && fileSize > MAX_MODEL_BYTES;
}
```

Replace the end of `copyPollStep`'s doc comment and its signature and body:

```ts
 *   show-slow    the browser failed and the copy has taken COPY_WAIT_LIMIT_MS since
 *   wait         check again
 * failedAt is when the browser's own conversion failed, or null while it has not.
 */
export function copyPollStep(
  status: ConversionStatus,
  key: string | null,
  modelShown: boolean,
  failedAt: number | null,
  now: number
): CopyPollStep {
  if (failedAt === null && modelShown) return 'stop';
  if (status === 'completed' && key) return 'swap';
  if (status !== 'processing') return failedAt === null ? 'stop' : 'show-failed';
  if (failedAt !== null && now - failedAt >= COPY_WAIT_LIMIT_MS) return 'show-slow';
  return 'wait';
}
```

with:

```ts
 *   show-slow    the browser failed and the copy has taken waitLimitMs since
 *   wait         check again
 * failedAt is when the browser's own conversion failed, or null while it has not. A file the browser
 * never tries counts as failed from the start, with LARGE_COPY_WAIT_LIMIT_MS as its waitLimitMs.
 */
export function copyPollStep(
  status: ConversionStatus,
  key: string | null,
  modelShown: boolean,
  failedAt: number | null,
  now: number,
  waitLimitMs: number = COPY_WAIT_LIMIT_MS
): CopyPollStep {
  if (failedAt === null && modelShown) return 'stop';
  if (status === 'completed' && key) return 'swap';
  if (status !== 'processing') return failedAt === null ? 'stop' : 'show-failed';
  if (failedAt !== null && now - failedAt >= waitLimitMs) return 'show-slow';
  return 'wait';
}
```

- [ ] **Step 4: Run the tests to see them pass**

Run: `cd /Users/user/Desktop/STIKO-large-cad-admins && node --test scripts/tests/serverCopy.test.mjs 2>&1 | tail -4`
Expected: `# fail 0`.

- [ ] **Step 5: `useServerCopy` waits from the start for a skipped file**

Replace `components/viewers/useServerCopy.ts` with:

```ts
'use client';

import { useEffect, useRef, useState } from 'react';
import {
  COPY_POLL_INTERVAL_MS,
  COPY_WAIT_LIMIT_MS,
  LARGE_COPY_WAIT_LIMIT_MS,
  copyExpected,
  copyPollStep,
  isServerCopyFilename,
  type CopyStatusBody,
} from '@/lib/serverCopy';

export type ServerCopyView = 'idle' | 'waiting' | 'failed' | 'slow';

/**
 * Per tab: whether the start route said this file's copy exists or is coming. The route is asked once
 * per file per tab; later opens check the status instead. Only definite answers are kept, so a 503 or
 * a network failure is asked again next time.
 */
const expectedByFile = new Map<string, boolean>();

interface Options {
  fileId: string;
  filename: string;
  convertedStorageKey: string | null;
  /** The browser's own conversion of this file is on screen. */
  modelShown: boolean;
  /** The browser's own conversion of this file failed. */
  browserFailed: boolean;
  /**
   * The browser never tries this file (skipsBrowser in lib/serverCopy.ts). It counts as failed from
   * the start: a coming copy is waited for (LARGE_COPY_WAIT_LIMIT_MS before "still preparing"), and
   * no copy coming shows the failure at once, since nothing else will open it.
   */
  skipBrowser?: boolean;
  /** The copy exists: the parent records it on the file, and the viewer reopens on it. */
  onCopy: (convertedStorageKey: string) => void;
}

/**
 * The viewer's side of server copies (spec: docs/superpowers/specs/2026-12-13-step-server-copies-design.md,
 * "Viewer"). For a STEP / IGES / BREP file with no copy: start one, then watch it while the browser
 * converts. A copy that lands before the model is on screen, or after the browser failed, goes to
 * onCopy. A model already on screen is never swapped. The decisions are copyExpected and copyPollStep
 * in lib/serverCopy.ts; this is only the fetching and the timers.
 */
export function useServerCopy({
  fileId,
  filename,
  convertedStorageKey,
  modelShown,
  browserFailed,
  skipBrowser = false,
  onCopy,
}: Options): ServerCopyView {
  const [state, setState] = useState<{ fileId: string; view: ServerCopyView }>({ fileId, view: 'idle' });
  // Read by the timers, so they always see the latest render's values.
  const shown = useRef(modelShown);
  const failed = useRef(browserFailed || skipBrowser);
  const skip = useRef(skipBrowser);
  const copied = useRef(onCopy);
  useEffect(() => {
    shown.current = modelShown;
    failed.current = browserFailed || skipBrowser;
    skip.current = skipBrowser;
    copied.current = onCopy;
  });

  const candidate = isServerCopyFilename(filename) && !convertedStorageKey;

  useEffect(() => {
    if (!candidate) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let failedAt: number | null = null;
    const show = (view: ServerCopyView) => setState({ fileId, view });

    /** True when watching is over. */
    const settle = (body: CopyStatusBody | null): boolean => {
      if (failed.current && failedAt === null) failedAt = Date.now();
      // An unanswered check is not a verdict: it counts as still processing, under the same time limit.
      const status = body ? body.conversionStatus : 'processing';
      const key = body?.convertedStorageKey ?? null;
      const limit = skip.current ? LARGE_COPY_WAIT_LIMIT_MS : COPY_WAIT_LIMIT_MS;
      const step = copyPollStep(status, key, shown.current, failedAt, Date.now(), limit);
      if (step === 'wait') {
        show('waiting');
        return false;
      }
      if (step === 'swap' && key) copied.current(key);
      else show(step === 'show-failed' ? 'failed' : step === 'show-slow' ? 'slow' : 'idle');
      return true;
    };

    const poll = async () => {
      if (cancelled) return;
      let body: CopyStatusBody | null = null;
      try {
        const res = await fetch(`/api/files/${fileId}/conversion-status`);
        body = res.ok ? ((await res.json()) as CopyStatusBody) : null;
      } catch {
        // Not a verdict: settle() treats it as still processing.
      }
      if (cancelled || settle(body)) return;
      timer = setTimeout(poll, COPY_POLL_INTERVAL_MS);
    };

    const start = async () => {
      let expected = expectedByFile.get(fileId);
      let first: CopyStatusBody | null = null;
      if (expected === undefined) {
        try {
          const res = await fetch(`/api/files/${fileId}/server-copy`, { method: 'POST' });
          first = (await res.json().catch(() => null)) as CopyStatusBody | null;
          expected = copyExpected(res.ok, first);
          if (res.ok) expectedByFile.set(fileId, expected);
        } catch {
          expected = false;
        }
      }
      if (cancelled) return;
      if (!expected) {
        // No copy is coming. The browser may still be trying; for a file it skips, nothing is.
        if (skip.current) show('failed');
        return;
      }
      if (first && settle(first)) return;
      timer = setTimeout(poll, first ? COPY_POLL_INTERVAL_MS : 0);
    };

    void start();
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [fileId, candidate]);

  return candidate && state.fileId === fileId ? state.view : 'idle';
}
```

- [ ] **Step 6: `ServerCopyWaiter` gets the large-file lines**

Replace `components/viewers/ServerCopyWaiter.tsx` with:

```tsx
'use client';

import type { ServerCopyView } from './useServerCopy';

type Shown = Exclude<ServerCopyView, 'idle'>;

const LINES: Record<Shown, [string, string]> = {
  waiting: ['Preparing model…', 'Large or complex files can take a few minutes.'],
  failed: [
    'This 3D file could not be displayed.',
    'It may be too complex to prepare, or the file may not have uploaded correctly.',
  ],
  slow: ['Still preparing this model.', 'Check back in a few minutes.'],
};

/** For a file the browser never tries (skipsBrowser in lib/serverCopy.ts). "slow" is shared. */
const LARGE_LINES: Record<Exclude<Shown, 'slow'>, [string, string]> = {
  waiting: ['Preparing model…', 'Large files take a few minutes.'],
  failed: [
    "This model is too large to open in the browser, and Stiko couldn't prepare a viewing copy.",
    'Try opening it again later, or download it.',
  ],
};

/**
 * Shown instead of "This 3D file could not be displayed." when the browser could not open a STEP,
 * IGES or BREP file but the server is making its copy (lib/serverCopy.ts), and for every file too
 * large for the browser to try (`large`). ViewerContainer opens the copy the moment it exists; this
 * covers the wait and its two other endings.
 */
export default function ServerCopyWaiter({ view, large = false }: { view: Shown; large?: boolean }) {
  const [title, detail] = large && view !== 'slow' ? LARGE_LINES[view] : LINES[view];
  return (
    <div role="status" aria-live="polite" className="flex h-full w-full items-center justify-center p-8">
      <div className="max-w-sm text-center">
        <p className={view === 'waiting' ? 'text-sm text-gray-500' : 'text-sm font-medium text-gray-700'}>
          {view === 'waiting' && (
            <span
              aria-hidden="true"
              className="mr-2 inline-block h-3.5 w-3.5 animate-spin rounded-full border-2 border-gray-300 border-t-gray-500 align-[-2px]"
            />
          )}
          {title}
        </p>
        <p className="mt-1 text-sm text-gray-500">{detail}</p>
      </div>
    </div>
  );
}
```

- [ ] **Step 7: `ViewerContainer` never fetches the original of a skipped file**

In `components/viewers/ViewerContainer.tsx`:

(a) After line 21 (`import { useServerCopy } from './useServerCopy';`) add:

```tsx
import { skipsBrowser } from '@/lib/serverCopy';
```

(b) After the `isModel` line (`const isModel = opensAsModel(file.filename, file.convertedStorageKey);`, line 178) add:

```tsx
  // A STEP / IGES / BREP file over 100 MB with no copy yet: never fetched or converted in this tab.
  // The viewer waits for the server copy instead (lib/serverCopy.ts, skipsBrowser).
  const skipBrowser = skipsBrowser(file.filename, file.fileSize, file.convertedStorageKey);
```

(c) In the URL effect, replace:

```tsx
    if (kind === 'drawing' || pendingCad) return;
```

with:

```tsx
    if (kind === 'drawing' || pendingCad || skipBrowser) return;
```

and its dependency list:

```tsx
  }, [viewerKey, kind, pendingCad, isModel]);
```

with:

```tsx
  }, [viewerKey, kind, pendingCad, isModel, skipBrowser]);
```

(With no URL, the browser-kept-copy effect below it returns at `if (!url …)`, so nothing is registered.)

(d) In the `useServerCopy({ … })` call, after `browserFailed: failedKey === viewerKey,` add:

```tsx
    skipBrowser,
```

(e) Replace the onReady effect:

```tsx
  useEffect(() => {
    if (error || !isViewable) onReady?.();
  }, [error, isViewable, onReady]);
```

with:

```tsx
  useEffect(() => {
    if (error || !isViewable || skipBrowser) onReady?.();
  }, [error, isViewable, skipBrowser, onReady]);
```

(A skipped file's waiting message is a finished state for the page's loading indicator, like the two dead ends above.)

(f) Right after the `if (pendingCad) { … }` block, before `if (error) {`, add:

```tsx
  // Too large for the browser to try: wait for the server's copy. When it lands, onCopy records it on
  // the file, skipBrowser turns false, and the model opens from the copy like any other.
  if (skipBrowser) {
    return <ServerCopyWaiter view={copyView === 'idle' ? 'waiting' : copyView} large />;
  }
```

- [ ] **Step 8: Type check, lint and the suite**

Run: `cd /Users/user/Desktop/STIKO-large-cad-admins && npx tsc --noEmit -p . && echo TSC-CLEAN && npx next lint --file lib/serverCopy.ts --file components/viewers/useServerCopy.ts --file components/viewers/ServerCopyWaiter.tsx --file components/viewers/ViewerContainer.tsx && npm test 2>&1 | tail -3`
Expected: `TSC-CLEAN`, `✔ No ESLint warnings or errors`, `# fail 0`.

- [ ] **Step 9: Commit**

```bash
cd /Users/user/Desktop/STIKO-large-cad-admins
git add lib/serverCopy.ts scripts/tests/serverCopy.test.mjs components/viewers/useServerCopy.ts components/viewers/ServerCopyWaiter.tsx components/viewers/ViewerContainer.tsx
git commit -m "feat(viewer): STEP, IGES and BREP files over 100 MB open only from their server copy

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 5: The copy worker skips the browser's converter over 100 MiB

**Files:**
- Modify: `copy-worker/copy_core.py` (constants after line 50; `convert` at lines 125–143)
- Modify: `copy-worker/tests/test_copy_core.py` (a fixture after `name_of`; `test_the_caps_are_the_specs`; two tests at the end)
- Modify: `copy-worker/README.md` ("How a copy is made" steps 2–3, the 25-minute bullet, and the gate section)

**Interfaces:**
- Produces: `copy_core.BROWSER_MAX_BYTES = 104_857_600` and `copy_core.browser_can_open(src) -> bool`. `convert`'s signature is unchanged.

- [ ] **Step 1: Write the failing tests**

In `copy-worker/tests/test_copy_core.py`, after the `name_of` function, add:

```python
@pytest.fixture(autouse=True)
def inputs(tmp_path):
    """convert() sizes its input before choosing a route, so the inputs the tests name exist (empty)."""
    for suffix in ('.step', '.iges', '.brep'):
        (tmp_path / ('input' + suffix)).touch()


def sized(path, size):
    """A sparse file of exactly `size` bytes: no disk used, and only its size is read."""
    with open(path, 'wb') as f:
        f.truncate(size)
    return path
```

In `test_the_caps_are_the_specs`, add a line:

```python
    assert copy_core.BROWSER_MAX_BYTES == 104_857_600
```

At the end of the file, add:

```python
def test_a_file_a_browser_could_be_given_tries_the_browser_converter_first(tmp_path):
    src = sized(tmp_path / 'input.step', copy_core.BROWSER_MAX_BYTES)
    calls = []
    made = copy_core.convert(src, tmp_path, tmp_path / 'copy.glb', run=runner(browser_rc=0, calls=calls))
    assert made == 'browser'
    assert [c[2] for c in calls] == ['browser']


@pytest.mark.parametrize('suffix', ['.step', '.iges', '.brep'])
def test_a_file_over_the_browser_limit_goes_straight_to_the_ocp_reader(tmp_path, suffix):
    src = sized(tmp_path / ('input' + suffix), copy_core.BROWSER_MAX_BYTES + 1)
    calls = []
    made = copy_core.convert(src, tmp_path, tmp_path / 'copy.glb', run=runner(browser_rc=0, calls=calls))
    assert made == 'ocp'
    assert [name_of(c) for c in calls] == ['cad_read.py', 'build_glb.mjs']
    assert calls[1][2] == 'mesh'
```

- [ ] **Step 2: Run them to see them fail**

Run: `cd /Users/user/Desktop/STIKO-large-cad-admins/copy-worker && /private/tmp/claude-501/s/420706267724/scratchpad/copyw-venv/bin/python -m pytest tests/test_copy_core.py -q 2>&1 | tail -8`
Expected: FAIL. `test_the_caps_are_the_specs` has no `BROWSER_MAX_BYTES`, and the three over-the-limit cases return `'browser'`. Every other test passes (the fixture only creates empty files).

(The system `python3` has no pytest: always use the worker venv above, as 2a did.)

- [ ] **Step 3: The route rule in `copy_core.py`**

After `BROWSER_TIMEOUT_S = 180` (line 50) and its comment, add:

```python
# The browser's converter only gets what a browser can be given: MAX_MODEL_BYTES (lib/fileFormats.ts).
# Larger files go straight to the OCP reader. On Modal, 2026-12-15, the browser's converter spent its
# full 3 minutes on a 281 MB STEP, and left every part empty in 286 and 485 MB BREPs and a 284 MB IGES.
BROWSER_MAX_BYTES = 100 * 1024 * 1024


def browser_can_open(src):
    return Path(src).stat().st_size <= BROWSER_MAX_BYTES
```

Replace the start of `convert` (its docstring and first `if`):

```python
def convert(src, workdir, glb, run=subprocess.run, use_browser=True):
    """src → glb. First the browser's own converter (run_browser). When it cannot, the OCP reader, the way the
    browser's STEPLoader would (stepToGlb in lib/model/stepToGlb.ts): the surfaces if there are any; for a STEP
    file without them, its curves; otherwise a verdict. Returns which route made the copy: 'browser' or 'ocp'.
    use_browser=False forces the OCP route, for the fidelity gate only."""
    if use_browser and run_browser(src, glb, run=run):
```

with:

```python
def convert(src, workdir, glb, run=subprocess.run, use_browser=True):
    """src → glb. First the browser's own converter (run_browser), for a file a browser could be given
    (BROWSER_MAX_BYTES). When it cannot, or the file is larger, the OCP reader, the way the browser's
    STEPLoader would (stepToGlb in lib/model/stepToGlb.ts): the surfaces if there are any; for a STEP file
    without them, its curves; otherwise a verdict. Returns which route made the copy: 'browser' or 'ocp'.
    use_browser=False forces the OCP route, for the fidelity gate only."""
    if use_browser and browser_can_open(src) and run_browser(src, glb, run=run):
```

- [ ] **Step 4: Run the worker tests to see them pass**

Run: `cd /Users/user/Desktop/STIKO-large-cad-admins/copy-worker && /private/tmp/claude-501/s/420706267724/scratchpad/copyw-venv/bin/python -m pytest tests -q 2>&1 | tail -3`
Expected: `65 passed` (61 before this task: four new cases, plus one line inside an existing test).

- [ ] **Step 5: README**

In `copy-worker/README.md`, replace step 2 and the first sentence of step 3:

```
2. `copy_job` downloads the file (at most 520 MiB) and runs `build_glb.mjs browser`: the browser's own
   converter (`stepToGlb`, occt-import-js 0.0.23 in Node), with its curve-only fallback. So the copy of
   any file a browser can open is exactly what that browser would have made.
3. Only when that fails (too big for its 2 GiB WASM memory, over 3 minutes, any error, or any part left
   with no points) does the job run `cad_read.py`, which reads the file with Python OCP the way
   occt-import-js does, using the browser's tessellation settings.
```

with:

```
2. `copy_job` downloads the file (at most 520 MiB). A file of at most 100 MiB (`BROWSER_MAX_BYTES`, the
   most a browser is ever given) goes to `build_glb.mjs browser`: the browser's own converter
   (`stepToGlb`, occt-import-js 0.0.23 in Node), with its curve-only fallback. So the copy of any file a
   browser can open is exactly what that browser would have made.
3. A larger file goes straight to `cad_read.py`, and so does a file whose step 2 fails (too big for its
   2 GiB WASM memory, over 3 minutes, any error, or any part left with no points). `cad_read.py` reads
   the file with Python OCP the way occt-import-js does, using the browser's tessellation settings.
```

At the end of step 3 (after "the OCP reader makes the whole model."), add:

```
   On Modal on 2026-12-15, with synthetic grids of real parts, the browser's converter spent its full
   3 minutes on a 281 MB STEP and left every part empty in 286 and 485 MB BREPs and a 284 MB IGES; the
   OCP route read a 465 MB STEP in 170 s and built a 478 MB IGES in about 2 minutes. Hence the 100 MiB
   rule.
```

Replace the 25-minute bullet:

```
- **The 25-minute job limit** is shorter than the phase limits added up (browser 3 min, OCP read 12, build
  4, PUT 10), so a file that needs every phase's full limit is killed by Modal at 25 minutes and handled
  like a crash above (nothing reported, the next open retries, given up after 3 attempts) until the
  whole-job deadline planned for 2b.
```

with:

```
- **The 25-minute job limit** is shorter than the phase limits added up (browser 3 min, OCP read 12, build
  4, PUT 10), so a file that needs every phase's full limit is killed by Modal at 25 minutes and handled
  like a crash above (nothing reported, the next open retries, given up after 3 attempts). Each conversion
  phase ends in a final `timeout` verdict first, so only a save still running near the end can get
  there; copies are at most about 50 MB, so that is a network fault, rightly retried. A whole-job
  deadline was considered and dropped (spec `2026-12-15-large-cad-uploads-for-admins-design.md`).
```

In the "Fidelity gate" section, after step 1 ("Put sample STEP, IGES and BREP files flat in one folder. …"), add to that step:

```
   Keep them at most 100 MiB: larger files take the OCP route by design.
```

- [ ] **Step 6: Commit**

```bash
cd /Users/user/Desktop/STIKO-large-cad-admins
git add copy-worker/copy_core.py copy-worker/tests/test_copy_core.py copy-worker/README.md
git commit -m "feat(copy-worker): files over 100 MiB skip the browser's converter and go straight to OCP

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

- [ ] **Step 7: The fidelity gate on Modal (a few cents, on the workspace shared with the CAD worker)**

The 26 gate files are all small, so the copies must be byte-identical to the last gate run.

```bash
cd /Users/user/Desktop/STIKO-large-cad-admins
S=/private/tmp/claude-501/s/420706267724/scratchpad
~/Desktop/stiko-large-samples/.venv-modal/bin/modal run copy-worker/app.py::fidelity --samples $S/fidelity/originals --out $S/fidelity/gate-2bA 2>&1 | tail -5
node copy-worker/fidelity.mjs $S/fidelity/originals $S/fidelity/gate-2bA | grep -c '"ok":true'
cd $S/fidelity && n=0; for f in modal/*.glb; do b=$(basename "$f"); if cmp -s "$f" "gate-2bA/$b"; then n=$((n+1)); else echo "DIFFERS: $b"; fi; done; echo "identical: $n of $(ls modal/*.glb | wc -l)"
```

Expected: `26` from the `grep -c`, no `DIFFERS` line, and `identical: 26 of 26`. Any difference blocks the release: stop and report it.

---

### Task 6: Browser checks and the final verification

Run on a production build with every `/api/*` call stubbed. Nothing here is committed.

**Files:**
- Create, then delete before finishing: `app/portal/harness-dropzone/page.tsx` (under `/portal/`, which the middleware lets through; no leading underscore in the folder name)
- Scratch: `/private/tmp/claude-501/s/420706267724/scratchpad/large-check/`

- [ ] **Step 1: The harness page for the upload box**

Create `app/portal/harness-dropzone/page.tsx`:

```tsx
'use client';

import { useState } from 'react';
import FileDropzone, { type FileWithPath } from '@/components/ui/FileDropzone';

export default function HarnessDropzone() {
  const [files, setFiles] = useState<FileWithPath[]>([]);
  return (
    <div className="p-8">
      <FileDropzone files={files} onFilesChange={setFiles} />
      <p id="harness-count">{files.map((f) => f.file.name).join(',') || 'none'}</p>
    </div>
  );
}
```

- [ ] **Step 2: Build and start**

```bash
cd /Users/user/Desktop/STIKO-large-cad-admins
mkdir -p public/rhino3dm && cp node_modules/occt-import-js/dist/occt-import-js.wasm public/ && cp node_modules/three/examples/jsm/libs/rhino3dm/rhino3dm.{js,wasm} public/rhino3dm/
AUTH_SECRET=dev-only-local-harness DATABASE_URL='postgresql://u:p@127.0.0.1:5432/db' R2_ACCESS_KEY_ID=dev R2_SECRET_ACCESS_KEY=dev R2_ENDPOINT_URL='https://example.invalid' R2_BUCKET_NAME=dev npm run build 2>&1 | tail -5
```

Expected: the build finishes and lists `/portal/harness-dropzone` and `/api/me/upload-limits`. Then start it in the background (note its task id, to stop it later):

```bash
cd /Users/user/Desktop/STIKO-large-cad-admins && AUTH_SECRET=dev-only-local-harness DATABASE_URL='postgresql://u:p@127.0.0.1:5432/db' R2_ACCESS_KEY_ID=dev R2_SECRET_ACCESS_KEY=dev R2_ENDPOINT_URL='https://example.invalid' R2_BUCKET_NAME=dev npx next start -p 3300
```

- [ ] **Step 3: Sparse test files and the scratch folder**

```bash
S=/private/tmp/claude-501/s/420706267724/scratchpad
mkdir -p $S/large-check/up
cp $S/copy-check/{stub.js,static.mjs,bracket.stp,bracket.stp.glb} $S/large-check/
python3 - <<'EOF'
MIB = 1024 * 1024
for name, size in [('big300.step', 300), ('big600.step', 600), ('big150.glb', 150), ('big150.step', 150)]:
    with open(f'/private/tmp/claude-501/s/420706267724/scratchpad/large-check/up/{name}', 'wb') as f:
        f.truncate(size * MIB)
EOF
ls -l $S/large-check/up
```

Expected: four files of 314572800, 629145600, 157286400 and 157286400 bytes (sparse: no real disk used).

In `$S/large-check/stub.js`, change the `fileSize: 235156,` in the `file` object to `fileSize: s.fileSize ?? 235156,` so a scenario can set it.

Start the static server (serves the copy GLB as R2 would) in the background: `node /private/tmp/claude-501/s/420706267724/scratchpad/large-check/static.mjs` (port 3400).

- [ ] **Step 4: The upload box, four cases**

For each case, open `http://127.0.0.1:3300/portal/harness-dropzone` in the chrome-devtools MCP browser with this init script (`navigate_page` / `new_page` with `initScript`), changing only the first line:

```js
window.__limits = 'admin'; // 'admin' | 'person' | 'fail' | 'slow-admin'
document.cookie = 'stiko_consent=denied; Path=/';
(() => {
  const MIB = 1024 * 1024;
  const mode = window.__limits;
  const admin = { maxModelBytes: 100 * MIB, largeModelBytes: 520 * MIB, largeModelFormats: ['step', 'iges', 'brep'] };
  const person = { maxModelBytes: 100 * MIB, largeModelBytes: null, largeModelFormats: [] };
  const json = (body, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
  const realFetch = window.fetch;
  window.__stubLog = [];
  window.fetch = async function (input, init) {
    const url = new URL(typeof input === 'string' ? input : input.url, location.origin);
    if (url.origin !== location.origin || !url.pathname.startsWith('/api/')) return realFetch.apply(this, arguments);
    window.__stubLog.push(url.pathname);
    if (url.pathname === '/api/auth/session') {
      return json({ user: { id: 'u1', name: 'Bench', email: 'bench@example.invalid' }, expires: '2099-01-01T00:00:00.000Z' });
    }
    if (url.pathname === '/api/me/upload-limits') {
      if (mode === 'fail') return json({ error: 'boom' }, 500);
      if (mode === 'slow-admin') await new Promise((r) => setTimeout(r, 3000));
      return json(mode === 'person' ? person : admin);
    }
    return json({});
  };
})();
```

Add files with the MCP `upload_file` tool, using the dropzone's file input (find it with `take_snapshot`; if the hidden input is not listed, target the control that opens the file picker). Read results with `evaluate_script`: `document.getElementById('harness-count').textContent` and `document.body.innerText`.

| Case | Mode | Files added | Expected |
|---|---|---|---|
| U1 | admin | `big300.step` | count `big300.step`; no "can't be added" notice |
| U2 | admin | `big600.step`, then `big150.glb` | count still `none` after each; the notice contains `600.0 MB. STEP, IGES and BREP files can be up to 500 MB. Other 3D files can be up to 100 MB.` after `big600.step`, then `150.0 MB. STEP, IGES and BREP files can be up to 500 MB. Other 3D files can be up to 100 MB.` after `big150.glb`, and never `Export a lighter file` |
| U3 | person | `big150.step` | count `none`; the notice contains `150.0 MB. 3D files can be up to 100 MB. Export a lighter file, then upload.` |
| U4 | fail | `big150.step`, then `big300.step` | both refused with U3's sentence (the 100 MB rule); `window.__stubLog` lists `/api/me/upload-limits` more than once (a failed ask is asked again) |
| U5 | slow-admin | `big300.step` within a second of loading | after about 3 s, count `big300.step`; no notice |

Take one screenshot of U2's notice into `$S/large-check/U2-admin-refusal.png`.

- [ ] **Step 5: The viewer, five cases**

Open `http://127.0.0.1:3300/portal/p1` with this init script (the `__scenario` line changes per case; append the full contents of `$S/large-check/stub.js` after it in the same script):

```js
window.__scenario = { file: 'bracket.stp', fileSize: 300 * 1024 * 1024, start: 'processing', copyAfter: 3, final: 'completed' };
document.cookie = 'stiko_consent=denied; Path=/';
window.__seen = [];
new MutationObserver(() => {
  const t = document.body ? document.body.innerText : '';
  for (const m of ['Large files take a few minutes.', "Stiko couldn't prepare a viewing copy.", 'Still preparing this model.', 'This 3D file could not be displayed.']) {
    if (t.includes(m) && !window.__seen.includes(m)) window.__seen.push(m);
  }
  if (document.querySelectorAll('canvas').length && !window.__seen.includes('canvas')) window.__seen.push('canvas');
}).observe(document, { childList: true, subtree: true, characterData: true });
// ...then the whole of stub.js
```

The original's URL request is `GET /api/files/url?key=bench%2Fbracket.stp`; the copy's is `…bracket.stp.glb`. Read `window.__stubLog` and `window.__seen` with `evaluate_script` after about 20 s (case L4: 15 s).

| Case | `__scenario` | Expected |
|---|---|---|
| L1 copy lands | as above | `__seen` has `Large files take a few minutes.`, then `canvas`; `__stubLog` has the `.glb` URL request and NO request for the original's URL |
| L2 no copy coming | `{ …, start: 'disabled' }` | `"Stiko couldn't prepare a viewing copy."` and `Try opening it again later, or download it.` at once; no `/api/files/url` request at all; no `conversion-status` polls |
| L3 copy fails | `{ …, final: 'failed' }` | the same failure lines after the third check; no request for the original's URL |
| L4 slow | `{ …, copyAfter: 100000 }`, with `(() => { const real = Date.now.bind(Date); const t0 = real(); Date.now = () => t0 + (real() - t0) * 120; })();` added at the very top of the init script | `Still preparing this model.` within about 10 s (15 minutes at 120×); before that, the waiting lines |
| L5 small file unchanged | `{ file: 'bracket.stp', fileSize: 235156 }` | `canvas`; `__stubLog` HAS the original's URL request (the browser converts it, as before this change) |

Take screenshots of L1's waiting view, L2's failure view and L4's slow view into `$S/large-check/`.

- [ ] **Step 6: Clean up the harness**

Stop the two servers you started (by their task ids). Then:

```bash
cd /Users/user/Desktop/STIKO-large-cad-admins
rm -rf app/portal/harness-dropzone .next/types/app/portal/harness-dropzone
git status --short
```

Expected: `git status --short` prints nothing (the copied `public/` wasm files are gitignored).

- [ ] **Step 7: Final verification**

```bash
cd /Users/user/Desktop/STIKO-large-cad-admins
npm test 2>&1 | tail -5
npx tsc --noEmit -p . && echo TSC-CLEAN
npx next lint --file lib/modelLimits.ts --file lib/uploadMessages.ts --file lib/modelSizeGate.ts --file lib/serverCopy.ts --file app/api/files/upload/route.ts --file app/api/files/complete/route.ts --file app/api/me/upload-limits/route.ts --file components/ui/FileDropzone.tsx --file components/viewers/useServerCopy.ts --file components/viewers/ServerCopyWaiter.tsx --file components/viewers/ViewerContainer.tsx
(cd copy-worker && /private/tmp/claude-501/s/420706267724/scratchpad/copyw-venv/bin/python -m pytest tests -q 2>&1 | tail -2)
(cd /Users/user/Desktop/stiko-large-samples/limits-harness && node --import ./register.mjs --test limits.test.mjs 2>&1 | grep -E '^# (pass|fail)')
AUTH_SECRET=dev-only-local-harness DATABASE_URL='postgresql://u:p@127.0.0.1:5432/db' R2_ACCESS_KEY_ID=dev R2_SECRET_ACCESS_KEY=dev R2_ENDPOINT_URL='https://example.invalid' R2_BUCKET_NAME=dev npm run build 2>&1 | tail -3
git log --oneline origin/main..HEAD
```

Expected: `# fail 0`; `TSC-CLEAN`; `✔ No ESLint warnings or errors`; `65 passed`; harness `# pass 14` / `# fail 0`; the build succeeds; seven commits on the branch (the spec, the plan, and Tasks 1–5).

---

## After the plan (each step needs the user's go)

1. Merge `feature/large-cad-admins` into main and push (main auto-deploys).
2. Redeploy the worker from main: `~/Desktop/stiko-large-samples/.venv-modal/bin/modal deploy copy-worker/app.py`, then check the start URL still answers 401 with no secret.
3. Set `LARGE_MODEL_EMAILS` on Vercel (Production, Sensitive) to the four admins' emails, and redeploy production.
4. Production check: an admin uploads `~/Desktop/stiko-large-samples/gen/cad_300.step` (281 MB); it opens from its copy within a few minutes, and clicking and orbiting stay smooth. `cad_600.step` (609 MB) is refused in the upload box with the admin message.

Rollback: unset `LARGE_MODEL_EMAILS` and redeploy (limits return to 100 MB for everyone). Full rollback: `git revert -m 1 <merge>`, push, and redeploy the worker from main.
