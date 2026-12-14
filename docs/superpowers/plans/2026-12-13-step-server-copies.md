# Server copies of STEP, IGES and BREP files — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Every STEP / IGES / BREP file gets a viewing copy (GLB) made once by a new CPU worker on Modal, so it opens fast and reliably for everyone; until the copy exists files open as today, and a browser failure waits for the copy instead of erroring.

**Architecture:** Pure rules in `lib/serverCopy.ts` (built on generalised claim helpers in `lib/cadConversion.ts`). A start route claims the row and calls the worker. The Modal worker (`copy-worker/`) first converts the file with the browser's own converter (`stepToGlb`, occt-import-js 0.0.23, run by `build_glb.mjs browser`); only when that fails does it read the file with Python OCP the way occt-import-js does (`cad_read.py`) and build the GLB with the app's own `buildGlbDocument` (`build_glb.mjs`). It reports to a callback route that attaches the copy as `converted_storage_key`. The uploader and the viewer start copies; the viewer watches for one while the browser converts.

**Tech Stack:** Next.js 14 route handlers, TypeScript run by `node --test` (relative `.ts` imports), Python 3.12 + cadquery-ocp 8.0.1.1.0 on Modal, Node 24 type stripping in the worker, @gltf-transform/core 4.4.2, three 0.169.0, pytest 8.4.2.

**Spec:** `docs/superpowers/specs/2026-12-13-step-server-copies-design.md` (commit 8ada06a).

## Global Constraints

- Formats: `.step`, `.stp`, `.iges`, `.igs`, `.brep` only. `.stp` → `step`, `.igs` → `iges` (the mapping of `occtFormatOf` in `lib/storageKeys.ts`).
- Switch: `SERVER_COPY_FORMATS`, a comma list of `step,iges,brep`, server-only (never `NEXT_PUBLIC_`). Unset or empty = off. Only the canonical names `step`, `iges`, `brep` count.
- Worker env on Vercel: `COPY_WORKER_URL`, `COPY_WORKER_SECRET` (separate from `CAD_WORKER_SECRET`), optional `COPY_MONTHLY_CAP` (default 1000).
- Claims in `files.conversion_job_id`: `copy:<attempt>:<ISO time>`. Stale after 30 minutes (`1_800_000` ms; amended 2026-12-14 from 20, see Task 4b). At most 3 attempts. Anything that is not a `copy:` claim counts as "no copy attempted yet", whatever `conversion_status` says.
- Monthly cap counts this UTC month's `copy:` claims: LIKE `copy:%:YYYY-MM-%`.
- Copy key: `<storage_key>.glb`.
- Start route: `POST /api/files/[id]/server-copy`. Every 200/503 reply is `{ conversionStatus, convertedStorageKey, reason? }` (401, 404 and 400 answer `{ error }`; amended 2026-12-14), reason one of `disabled` (503), `not-configured` (503), `capped` (200), `retry` (503).
- Callback route: `POST /api/conversions/copy-callback`, public by EXACT match in `lib/routeAccess.ts`, HMAC token with `COPY_WORKER_SECRET` (`cadCallbackToken` / `verifyCadCallbackToken` reused as they are), claim id must be a `copy:` claim.
- Attaching a copy NEVER deletes `part_colors` or `file_calibrations` rows.
- Analytics: success `trackFileEvent('file_processed', id, { conversion: 'server-copy' })`; failure `trackFileEvent('file_upload_failed', id, { reason_code: 'conversion_failed', converter: 'copy' })`.
- Worker: Modal app `stiko-copy-worker`; `copy_job` has `cpu=2.0`, `memory=32768`, `timeout=1500`, `retries=0`, `max_containers=4` and NO secrets. Input cap 545,259,520 bytes (520 MiB). Output cap 419,430,400 bytes (400 MiB). The browser's converter (`build_glb.mjs browser`) gets 180 s first; then `cad_read.py` 720 s and `build_glb.mjs` 240 s; the copy's PUT 600 s. Presigned URLs 3600 s. The live app `stiko-cad-worker` is never redeployed by this work.
- Worker pins: `cadquery-ocp==8.0.1.1.0`, `numpy==2.5.5`, Node `v24.24.0`, `@gltf-transform/core@4.4.2`, `three@0.169.0`, `occt-import-js@0.0.23` (the same version as package.json: the worker runs the browser's converter).
- Fidelity: same part tree as the browser's conversion (names, nesting, order, meshes per node, colours), same coordinates (mm, no rotation baked in), the browser's tessellation settings (`STEP_TESSELLATION`), the app's own `buildGlbDocument` / `extractWireframe` / `buildWireframeDocument`. Gate: identical trees, bounding boxes within 3% of the average side, triangle counts within 5%.
- Viewer: poll every 3 s (`COPY_POLL_INTERVAL_MS = 3000`); after the browser fails, wait at most 5 minutes (`COPY_WAIT_LIMIT_MS = 300_000`); never swap a model already on screen.
- No database migration. Downloads stay the original file.
- Repo rules: tested `lib/` modules use relative `.ts` imports, never `@/`; `lib/queries` only as `import type`. No Set spread (`[...set]` fails TS2802; use `Array.from`). Add files by name: NEVER `git add -A` or `git add .`. Every commit message ends with the line `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`. Never read, copy or source `.env.local`; builds use the fake env below.

## Environment (already set up)

- Worktree: `/Users/user/Desktop/STIKO-step-copies`, branch `feature/step-server-copies` (no upstream). Run every command from there unless a step says otherwise. `node_modules` is a symlink to `/Users/user/Desktop/STIKO-main/node_modules` (2a adds no JavaScript packages).
- Scratch folder: `S=/private/tmp/claude-501/s/420706267724/scratchpad`.
- Python test venv: `V=$S/copyw-venv` (Python 3.14, pytest 8.4.2, numpy, cadquery-ocp 8.0.1.1.0 — already installed). Python tests run as `$V/bin/python -m pytest -q …`.
- Modal CLI: `/Users/user/Desktop/stiko-large-samples/.venv-modal/bin/modal` (credentials in `~/.modal.toml`, workspace `hello-63953`).
- Fake env for `next build` (never `.env.local`):
  `AUTH_SECRET=dev-only-local-harness DATABASE_URL='postgresql://u:p@127.0.0.1:5432/db' R2_ACCESS_KEY_ID=dev R2_SECRET_ACCESS_KEY=dev R2_ENDPOINT_URL='https://example.invalid' R2_BUCKET_NAME=dev`
- `npx tsc --noEmit` only works after a `next build` has generated `next-env.d.ts` (otherwise TS2307 on `.jpg` imports in `components/walkthrough/demoThumbs.ts`).
- The worktree has no `public/occt-import-js.wasm` or `public/rhino3dm/`. The postinstall script makes them, and it never ran here because `node_modules` is a symlink. Without them, STEP and Rhino files fail to open in a local browser. Task 9 creates them; both paths are gitignored.

## File structure

| File | Responsibility |
|---|---|
| `lib/cadConversion.ts` (modify) | Claim helpers generalised by prefix; CAD behaviour unchanged |
| `lib/serverCopy.ts` (create) | Every server-copy rule: formats, switch, claims, cap, key, viewer decisions |
| `cad-worker/worker_core.py` (modify) | `download(max_bytes=)` and `validate_job(accepts=, refusal=)`, defaults = today |
| `copy-worker/copy_core.py` (create) | Copy job: download → the browser's converter, else read → build → check → PUT → callback |
| `copy-worker/cad_read.py` (create) | OCP reader mirroring occt-import-js, writes `<prefix>.json` + `.bin` |
| `copy-worker/build_glb.mjs` (create) | The browser's own `stepToGlb`, and the app's `buildGlbDocument` / wireframe fallback, as a CLI |
| `copy-worker/fidelity.mjs` (create) | Fidelity gate: copy vs browser conversion |
| `copy-worker/app.py` (create) | Modal app: `start`, `copy_job`, `copy_bytes`, `fidelity` entrypoint |
| `copy-worker/README.md`, `copy-worker/requirements-dev.txt` (create) | Runbook |
| `copy-worker/tests/*` (create) | pytest for `copy_core` and `cad_read`; `fixtures/wire.stp` |
| `app/api/files/[id]/server-copy/route.ts` (create) | Start route |
| `app/api/conversions/copy-callback/route.ts` (create) | Callback route |
| `lib/routeAccess.ts` (modify) | Exact public match for the callback |
| `app/api/files/route.ts`, `app/api/files/[id]/variant/route.ts` (modify) | Browser-kept copies stop while server copies are on |
| `lib/useUpload.ts` (modify) | Start a copy after upload |
| `components/viewers/useServerCopy.ts`, `ServerCopyWaiter.tsx` (create); `ViewerContainer.tsx` (modify) | Viewer side |
| `lib/schema.sql`, `.env.local.example`, `lib/model/stepToGlb.ts` (comments only) | Notes |

---

### Task 1: Claim rules for server copies

**Files:**
- Modify: `lib/cadConversion.ts` (claim helpers, `capLikePattern`, `monthlyCap`)
- Create: `lib/serverCopy.ts`
- Modify: `scripts/tests/cadConversion.test.mjs` (append)
- Create: `scripts/tests/serverCopy.test.mjs`

**Interfaces:**
- Consumes: `occtFormatOf(filename): OcctFormat | null` and `type OcctFormat = 'step' | 'iges' | 'brep'` from `lib/storageKeys.ts`.
- Produces (`lib/cadConversion.ts`): `interface ClaimRules { prefix: string; staleMs: number; maxAttempts: number }`, `CAD_CLAIMS: ClaimRules`, `claimIdFor(prefix, attempt, now): string`, `parseClaim(jobId: string | null, prefix: string)`, `claimDecision(status, jobId, now, rules = CAD_CLAIMS)`, `capLikePattern(now, prefix = CAD_CLAIM_PREFIX)`, `monthlyCap(value, fallback = DEFAULT_MONTHLY_CAP)`. Existing exports keep their names and behaviour.
- Produces (`lib/serverCopy.ts`): `type ServerCopyFormat`, `serverCopyFormatOf(filename)`, `isServerCopyFilename(filename)`, `parseServerCopyFormats(value)`, `serverCopyEnabled(filename, value = process.env.SERVER_COPY_FORMATS)`, `COPY_CLAIM_PREFIX = 'copy:'`, `COPY_CLAIM_STALE_MS`, `COPY_MAX_ATTEMPTS`, `COPY_CLAIMS`, `copyClaimId(attempt, now)`, `isCopyClaimId(id)`, `copyClaimDecision(status, jobId, now): ClaimDecision`, `DEFAULT_COPY_MONTHLY_CAP`, `copyMonthlyCap(value)`, `copyCapLikePattern(now)`, `serverCopyKey(storageKey)`, `COPY_POLL_INTERVAL_MS`, `COPY_WAIT_LIMIT_MS`, `interface CopyStatusBody { conversionStatus: ConversionStatus; convertedStorageKey: string | null; reason?: string }`, `copyExpected(ok, body): boolean`, `type CopyPollStep = 'swap' | 'stop' | 'show-failed' | 'show-slow' | 'wait'`, `copyPollStep(status, key, modelShown, failedAt, now): CopyPollStep`.

- [ ] **Step 1: Write the failing tests**

Append to `scripts/tests/cadConversion.test.mjs` (add `parseClaim`, `claimIdFor`, `CAD_CLAIMS` to its import list from `'../../lib/cadConversion.ts'` first):

```js
test('claims are read by prefix, and a claim of another kind is not one', () => {
  assert.deepEqual(parseClaim('copy:2:2026-12-13T10:00:00.000Z', 'copy:'), { attempt: 2, claimedAt: Date.parse('2026-12-13T10:00:00.000Z') });
  assert.equal(parseClaim('cad:2:2026-12-13T10:00:00.000Z', 'copy:'), null);
  assert.equal(parseClaim('copy:0:2026-12-13T10:00:00.000Z', 'copy:'), null);
  assert.equal(parseClaim('copy:1:not-a-date', 'copy:'), null);
  assert.equal(parseClaim(null, 'copy:'), null);
  assert.equal(claimIdFor('copy:', 3, NOW), `copy:3:${NOW.toISOString()}`);
  assert.equal(cadClaimId(3, NOW), claimIdFor('cad:', 3, NOW));
});

test('claimDecision takes other rules, and the CAD rules stay the default', () => {
  const rules = { prefix: 'copy:', staleMs: 1000, maxAttempts: 2 };
  assert.deepEqual(CAD_CLAIMS, { prefix: 'cad:', staleMs: CAD_CLAIM_STALE_MS, maxAttempts: CAD_MAX_ATTEMPTS });
  assert.deepEqual(claimDecision('processing', claimIdFor('copy:', 1, ago(500)), NOW, rules), { kind: 'wait' });
  assert.deepEqual(claimDecision('processing', claimIdFor('copy:', 1, ago(1001)), NOW, rules), { kind: 'claim', attempt: 2 });
  assert.deepEqual(claimDecision('processing', claimIdFor('copy:', 2, ago(1001)), NOW, rules), { kind: 'give-up' });
  // A CAD claim is not a copy claim under the copy rules: claim afresh.
  assert.deepEqual(claimDecision('processing', cadClaimId(1, ago(500)), NOW, rules), { kind: 'claim', attempt: 1 });
});

test('the cap pattern and the cap take a prefix and a fallback', () => {
  assert.equal(capLikePattern(NOW, 'copy:'), 'copy:%:2026-10-%');
  assert.equal(monthlyCap(undefined, 1000), 1000);
  assert.equal(monthlyCap('abc', 1000), 1000);
  assert.equal(monthlyCap(' 7 ', 1000), 7);
});
```

(`NOW`, `ago`, `CAD_CLAIM_STALE_MS`, `CAD_MAX_ATTEMPTS` already exist in that file; `NOW` is in October 2026, hence `2026-10`.)

Create `scripts/tests/serverCopy.test.mjs`:

```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  COPY_CLAIM_STALE_MS, COPY_MAX_ATTEMPTS, COPY_POLL_INTERVAL_MS, COPY_WAIT_LIMIT_MS,
  copyCapLikePattern, copyClaimDecision, copyClaimId, copyExpected, copyMonthlyCap, copyPollStep,
  isCopyClaimId, isServerCopyFilename, parseServerCopyFormats, serverCopyEnabled, serverCopyFormatOf,
  serverCopyKey,
} from '../../lib/serverCopy.ts';

const NOW = new Date('2026-12-13T10:00:00.000Z');
const ago = (ms) => new Date(NOW.getTime() - ms);

test('the formats are STEP, IGES and BREP, by extension', () => {
  for (const [name, format] of [
    ['a.STEP', 'step'], ['a.stp', 'step'], ['b.igs', 'iges'], ['b.IGES', 'iges'], ['c.brep', 'brep'],
    ['d.glb', null], ['e.sldprt', null], ['x.constructor', null], ['noext', null],
  ]) {
    assert.equal(serverCopyFormatOf(name), format, name);
    assert.equal(isServerCopyFilename(name), format !== null, name);
  }
});

test('the switch is a lenient list of the canonical names; unset or empty is off', () => {
  assert.deepEqual(parseServerCopyFormats(undefined), []);
  assert.deepEqual(parseServerCopyFormats(''), []);
  assert.deepEqual(parseServerCopyFormats('step,iges,brep'), ['step', 'iges', 'brep']);
  assert.deepEqual(parseServerCopyFormats(' STEP ; brep | step '), ['step', 'brep']);
  assert.deepEqual(parseServerCopyFormats('stp,igs,catpart'), []);
  assert.equal(serverCopyEnabled('x.stp', 'step'), true);
  assert.equal(serverCopyEnabled('x.igs', 'step'), false);
  assert.equal(serverCopyEnabled('x.step', undefined), false);
  assert.equal(serverCopyEnabled('x.glb', 'step,iges,brep'), false);
});

test('copy claims', () => {
  assert.equal(COPY_CLAIM_STALE_MS, 1_200_000);
  assert.equal(COPY_MAX_ATTEMPTS, 3);
  assert.equal(copyClaimId(2, NOW), 'copy:2:2026-12-13T10:00:00.000Z');
  assert.equal(isCopyClaimId(copyClaimId(1, NOW)), true);
  assert.equal(isCopyClaimId('cad:1:2026-12-13T10:00:00.000Z'), false);
  assert.equal(isCopyClaimId(null), false);
});

test('a row that never had a copy claim is claimed, whatever its old status', () => {
  for (const [status, jobId] of [
    [null, null], ['pending', null], ['failed', 'cloudconvert-job-1'], ['completed', 'abc'], ['processing', 'abc'],
  ]) {
    assert.deepEqual(copyClaimDecision(status, jobId, NOW), { kind: 'claim', attempt: 1 }, `${status} ${jobId}`);
  }
});

test('copy claims wait, go stale, give up and stay final', () => {
  assert.deepEqual(copyClaimDecision('processing', copyClaimId(1, ago(60_000)), NOW), { kind: 'wait' });
  assert.deepEqual(copyClaimDecision('processing', copyClaimId(1, ago(COPY_CLAIM_STALE_MS + 1)), NOW), { kind: 'claim', attempt: 2 });
  assert.deepEqual(copyClaimDecision('processing', copyClaimId(3, ago(COPY_CLAIM_STALE_MS + 1)), NOW), { kind: 'give-up' });
  assert.deepEqual(copyClaimDecision('failed', copyClaimId(1, ago(60_000)), NOW), { kind: 'final' });
});

test('the cap, its pattern and the key', () => {
  assert.equal(copyMonthlyCap(undefined), 1000);
  assert.equal(copyMonthlyCap('25'), 25);
  assert.equal(copyMonthlyCap('x'), 1000);
  assert.equal(copyCapLikePattern(NOW), 'copy:%:2026-12-%');
  assert.equal(serverCopyKey('a/b/part.step'), 'a/b/part.step.glb');
});

test('a start answer expects a copy only when one exists or is being made', () => {
  assert.equal(copyExpected(true, { conversionStatus: 'processing', convertedStorageKey: null }), true);
  assert.equal(copyExpected(true, { conversionStatus: null, convertedStorageKey: 'k.glb' }), true);
  assert.equal(copyExpected(true, { conversionStatus: null, convertedStorageKey: null, reason: 'capped' }), false);
  assert.equal(copyExpected(false, { conversionStatus: 'processing', convertedStorageKey: null }), false);
  assert.equal(copyExpected(true, null), false);
  assert.equal(copyExpected(true, { conversionStatus: 'failed', convertedStorageKey: null }), false);
});

test('while a copy is expected: swap before the model shows or after the browser failed, never over a shown model', () => {
  const t = NOW.getTime();
  assert.equal(COPY_POLL_INTERVAL_MS, 3000);
  assert.equal(COPY_WAIT_LIMIT_MS, 300_000);
  assert.equal(copyPollStep('completed', 'k.glb', true, null, t), 'stop');
  assert.equal(copyPollStep('processing', null, true, null, t), 'stop');
  assert.equal(copyPollStep('completed', 'k.glb', false, null, t), 'swap');
  assert.equal(copyPollStep('completed', 'k.glb', false, t, t + 1), 'swap');
  assert.equal(copyPollStep('failed', null, false, null, t), 'stop');
  assert.equal(copyPollStep('failed', null, false, t, t + 1), 'show-failed');
  assert.equal(copyPollStep(null, null, false, null, t), 'stop');
  assert.equal(copyPollStep(null, null, false, t, t + 1), 'show-failed');
  assert.equal(copyPollStep('processing', null, false, null, t + 10 * COPY_WAIT_LIMIT_MS), 'wait');
  assert.equal(copyPollStep('processing', null, false, t, t + COPY_WAIT_LIMIT_MS - 1), 'wait');
  assert.equal(copyPollStep('processing', null, false, t, t + COPY_WAIT_LIMIT_MS), 'show-slow');
});
```

- [ ] **Step 2: Run the tests to see them fail**

Run: `node --test scripts/tests/cadConversion.test.mjs scripts/tests/serverCopy.test.mjs`
Expected: FAIL — `parseClaim` / `claimIdFor` / `CAD_CLAIMS` are not exported, and `lib/serverCopy.ts` does not exist (ERR_MODULE_NOT_FOUND).

- [ ] **Step 3: Generalise the claim helpers in `lib/cadConversion.ts`**

Replace the block from `export function cadClaimId(` through the end of `claimDecision` with:

```ts
/**
 * The claim columns' rules, shared by native CAD parts ('cad:') and server viewing copies
 * ('copy:', lib/serverCopy.ts). A claim is '<prefix><attempt>:<ISO time>'.
 */
export interface ClaimRules {
  prefix: string;
  staleMs: number;
  maxAttempts: number;
}

export const CAD_CLAIMS: ClaimRules = {
  prefix: CAD_CLAIM_PREFIX,
  staleMs: CAD_CLAIM_STALE_MS,
  maxAttempts: CAD_MAX_ATTEMPTS,
};

export function claimIdFor(prefix: string, attempt: number, now: Date): string {
  return `${prefix}${attempt}:${now.toISOString()}`;
}

export function cadClaimId(attempt: number, now: Date): string {
  return claimIdFor(CAD_CLAIM_PREFIX, attempt, now);
}

/** A claim of this prefix, or null for anything else (another prefix, a CloudConvert job id, junk). */
export function parseClaim(jobId: string | null, prefix: string): { attempt: number; claimedAt: number } | null {
  const id = jobId ?? '';
  if (!id.startsWith(prefix)) return null;
  const match = /^([1-9]\d*):(.+)$/.exec(id.slice(prefix.length));
  if (!match) return null;
  const claimedAt = Date.parse(match[2]);
  if (Number.isNaN(claimedAt)) return null;
  return { attempt: Number(match[1]), claimedAt };
}

export function parseCadClaim(jobId: string | null): { attempt: number; claimedAt: number } | null {
  return parseClaim(jobId, CAD_CLAIM_PREFIX);
}

export type ConversionStatus = 'pending' | 'processing' | 'completed' | 'failed' | null;

export type ClaimDecision =
  | { kind: 'claim'; attempt: number }
  | { kind: 'wait' }
  | { kind: 'give-up' }
  | { kind: 'final' };

/** What the start route does with a row: claim it, wait for a live claim, give up, or leave it. */
export function claimDecision(
  status: ConversionStatus,
  jobId: string | null,
  now: Date,
  rules: ClaimRules = CAD_CLAIMS
): ClaimDecision {
  if (status === 'completed' || status === 'failed') return { kind: 'final' };
  if (status !== 'processing') return { kind: 'claim', attempt: 1 };
  const claim = parseClaim(jobId, rules.prefix);
  if (!claim) return { kind: 'claim', attempt: 1 };
  if (now.getTime() - claim.claimedAt <= rules.staleMs) return { kind: 'wait' };
  if (claim.attempt >= rules.maxAttempts) return { kind: 'give-up' };
  return { kind: 'claim', attempt: claim.attempt + 1 };
}
```

(The old file declared `ConversionStatus` and `ClaimDecision` between `parseCadClaim` and `claimDecision`; they move into this block unchanged. Make sure each is declared exactly once.)

Replace `capLikePattern` and `monthlyCap` with:

```ts
/** LIKE pattern for this UTC month's claims of a prefix. A reclaim overwrites the earlier one, so it can undercount slightly. */
export function capLikePattern(now: Date, prefix: string = CAD_CLAIM_PREFIX): string {
  return `${prefix}%:${now.toISOString().slice(0, 7)}-%`;
}
```

```ts
/** A monthly cap from the environment as a whole number of conversions; anything unreadable means the fallback. SLDPRT_MONTHLY_CAP (every converted CAD format, despite its name) uses DEFAULT_MONTHLY_CAP. */
export function monthlyCap(value: string | undefined, fallback: number = DEFAULT_MONTHLY_CAP): number {
  const trimmed = (value ?? '').trim();
  if (!/^\d+$/.test(trimmed)) return fallback;
  return Number(trimmed);
}
```

- [ ] **Step 4: Create `lib/serverCopy.ts`**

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

/**
 * Server viewing copies: a STEP, IGES or BREP file gets a GLB made once by the copy worker
 * (copy-worker/, on Modal), stored as its converted_storage_key, so no browser has to convert it
 * on every open. Spec: docs/superpowers/specs/2026-12-13-step-server-copies-design.md.
 *
 * Every rule lives here, pure, so the start and callback routes, the uploader and the viewer share
 * one definition and `node --test` covers it. Relative imports only (tested by node --test).
 */

export type ServerCopyFormat = OcctFormat;

const FORMATS: readonly ServerCopyFormat[] = ['step', 'iges', 'brep'];

/** 'a.stp' → 'step', 'b.igs' → 'iges', 'c.brep' → 'brep'; null for anything else. */
export function serverCopyFormatOf(filename: string): ServerCopyFormat | null {
  return occtFormatOf(filename);
}

export function isServerCopyFilename(filename: string): boolean {
  return serverCopyFormatOf(filename) !== null;
}

/**
 * SERVER_COPY_FORMATS, e.g. 'step,iges,brep': lenient about separators and case. Only the
 * canonical names count; anything else is dropped. Unset or empty is off.
 */
export function parseServerCopyFormats(value: string | undefined): ServerCopyFormat[] {
  const formats: ServerCopyFormat[] = [];
  for (const part of (value ?? '').toLowerCase().split(/[\s,;|]+/)) {
    const format = FORMATS.find((f) => f === part);
    if (format && !formats.includes(format)) formats.push(format);
  }
  return formats;
}

/** Whether this deployment makes server copies of this file's format. Server-only: the browser never reads SERVER_COPY_FORMATS. */
export function serverCopyEnabled(
  filename: string,
  value: string | undefined = process.env.SERVER_COPY_FORMATS
): boolean {
  const format = serverCopyFormatOf(filename);
  return format !== null && parseServerCopyFormats(value).includes(format);
}

export const COPY_CLAIM_PREFIX = 'copy:';
/** The worker gives up at 15 minutes (copy-worker/app.py, timeout=900): a claim older than 20 belongs to a job that died. */
export const COPY_CLAIM_STALE_MS = 20 * 60_000;
/** Stale claims are retried, but a file whose claim goes stale three times is marked failed. */
export const COPY_MAX_ATTEMPTS = 3;

export const COPY_CLAIMS: ClaimRules = {
  prefix: COPY_CLAIM_PREFIX,
  staleMs: COPY_CLAIM_STALE_MS,
  maxAttempts: COPY_MAX_ATTEMPTS,
};

export function copyClaimId(attempt: number, now: Date): string {
  return claimIdFor(COPY_CLAIM_PREFIX, attempt, now);
}

export function isCopyClaimId(id: string | null): boolean {
  return parseClaim(id, COPY_CLAIM_PREFIX) !== null;
}

/**
 * What the start route does with a STEP / IGES / BREP row that has no copy. A row whose job id is
 * not a copy claim has never had a copy attempted: a CloudConvert-era status or job id from before
 * 2026-09-03 means nothing here.
 */
export function copyClaimDecision(status: ConversionStatus, jobId: string | null, now: Date): ClaimDecision {
  if (!isCopyClaimId(jobId)) return { kind: 'claim', attempt: 1 };
  return claimDecision(status, jobId, now, COPY_CLAIMS);
}

export const DEFAULT_COPY_MONTHLY_CAP = 1000;

/** COPY_MONTHLY_CAP as a whole number of copies a month; anything unreadable means 1000. */
export function copyMonthlyCap(value: string | undefined): number {
  return monthlyCap(value, DEFAULT_COPY_MONTHLY_CAP);
}

export function copyCapLikePattern(now: Date): string {
  return capLikePattern(now, COPY_CLAIM_PREFIX);
}

/** Where a file's copy is stored: beside the original. */
export function serverCopyKey(storageKey: string): string {
  return `${storageKey}.glb`;
}

// ---- The viewer's side (components/viewers/useServerCopy.ts) ----

export const COPY_POLL_INTERVAL_MS = 3000;
/** How long the viewer waits for a copy once the browser's own conversion has failed. */
export const COPY_WAIT_LIMIT_MS = 5 * 60_000;

/** What the start route and /api/files/[id]/conversion-status answer. */
export interface CopyStatusBody {
  conversionStatus: ConversionStatus;
  convertedStorageKey: string | null;
  reason?: string;
}

/**
 * Whether a start-route answer means a copy exists or is being made. Capped, switched off, not
 * configured or not started (any reason, or not ok) means no copy is coming.
 */
export function copyExpected(ok: boolean, body: CopyStatusBody | null): boolean {
  if (!ok || !body || body.reason) return false;
  return !!body.convertedStorageKey || body.conversionStatus === 'processing';
}

export type CopyPollStep = 'swap' | 'stop' | 'show-failed' | 'show-slow' | 'wait';

/**
 * One status check while a copy is expected.
 *   swap         open the copy: the model is not on screen yet, or the browser failed
 *   stop         stop watching: the model is on screen, or no copy is coming while the browser still tries
 *   show-failed  the browser failed and no copy is coming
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

- [ ] **Step 5: Run the tests to see them pass**

Run: `node --test scripts/tests/cadConversion.test.mjs scripts/tests/serverCopy.test.mjs`
Expected: PASS, 0 failures (the existing CAD tests unchanged and green).

- [ ] **Step 6: Run the full suite**

Run: `npm test 2>&1 | grep -E "^ℹ (tests|pass|fail)"`
Expected: `fail 0`.

- [ ] **Step 7: Commit**

```bash
git add lib/cadConversion.ts lib/serverCopy.ts scripts/tests/cadConversion.test.mjs scripts/tests/serverCopy.test.mjs
git commit -m "feat(copies): rules for server copies of STEP, IGES and BREP files

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 2: The copy job (download, convert, upload, report)

**Files:**
- Modify: `cad-worker/worker_core.py` (`validate_job`, `download`)
- Modify: `cad-worker/tests/test_worker_core.py` (append two tests)
- Create: `copy-worker/copy_core.py`
- Create: `copy-worker/tests/test_copy_core.py`
- Create: `copy-worker/requirements-dev.txt`

**Interfaces:**
- Consumes: `worker_core.download`, `put_file`, `post_callback`, `parse_hosts`, `Refused`, `JobFailed` (cad-worker/worker_core.py).
- Produces (`copy_core`): `MAX_INPUT_BYTES = 545_259_520`, `MAX_OUTPUT_BYTES = 419_430_400`, `READ_TIMEOUT_S = 720`, `BUILD_TIMEOUT_S = 240`, `READ_OK, READ_UNREADABLE, READ_EMPTY = 0, 2, 3`, `BUILD_EMPTY = 3`, `input_suffix(filename) -> '.step'|'.iges'|'.brep'|None`, `validate_job(body, storage_hosts, callback_hosts, allow_local_http=False)`, `run_read(src, prefix, run=subprocess.run, python=sys.executable) -> int`, `run_build(args, run=subprocess.run, node=NODE) -> int`, `check_glb(glb)`, `convert(src, workdir, glb, run=subprocess.run)`, `process_job(job, workdir, *, convert=convert, sleep=time.sleep)`. Tasks 3 and 4 must honour the exit codes: `cad_read.py` exits 0 / 2 (unreadable) / 3 (nothing to mesh); `build_glb.mjs` exits 0 / 3 (wireframe mode, no curves).

- [ ] **Step 1: Write the failing CAD-worker tests**

Append to `cad-worker/tests/test_worker_core.py`:

```python
def test_validate_job_can_take_another_format_rule():
    body = {**valid(), 'filename': 'a.step'}
    accepts = lambda name: name.endswith('.step')  # noqa: E731
    assert worker_core.validate_job(body, STORAGE, CALLBACK, accepts=accepts, refusal='nope')['filename'] == 'a.step'
    with pytest.raises(Refused) as e:
        worker_core.validate_job(valid(), STORAGE, CALLBACK, accepts=accepts, refusal='nope')
    assert e.value.status == 422 and e.value.reason == 'nope'


def test_download_honours_a_cap_given_by_the_caller(server, tmp_path):
    with pytest.raises(JobFailed, match='too_large'):
        worker_core.download(f'{server}/source', tmp_path / 'a', max_bytes=4)
    assert worker_core.download(f'{server}/source', tmp_path / 'b', max_bytes=100) == len(Fake.source)
```

- [ ] **Step 2: Run them to see them fail**

Run: `$V/bin/python -m pytest -q cad-worker/tests/test_worker_core.py`
Expected: 2 failed (`unexpected keyword argument 'accepts'` / `'max_bytes'`), the rest pass.

- [ ] **Step 3: Generalise `cad-worker/worker_core.py`**

Replace `validate_job` with:

```python
def validate_job(body, storage_hosts, callback_hosts, allow_local_http=False, accepts=None,
                 refusal='not a convertible CAD file'):
    """accepts(filename) decides which files this worker takes; the default is the CAD formats.
    The copy worker (copy-worker/copy_core.py) passes its own rule and refusal."""
    if not isinstance(body, dict):
        raise Refused(400, 'body must be a JSON object')
    for field in JOB_FIELDS:
        if not isinstance(body.get(field), str) or not body[field]:
            raise Refused(400, f'{field} is required')
    _check_url('sourceUrl', body['sourceUrl'], storage_hosts, allow_local_http)
    _check_url('targetUrl', body['targetUrl'], storage_hosts, allow_local_http)
    _check_url('callbackUrl', body['callbackUrl'], callback_hosts, allow_local_http)
    taken = accepts(body['filename']) if accepts else input_suffix(body['filename']) is not None
    if not taken:
        raise Refused(422, refusal)
    return {field: body[field] for field in JOB_FIELDS}
```

In `download`, change the signature and the two cap checks:

```python
def download(url, dest, timeout=60, max_bytes=None):
    """Stream to dest. Over the cap (max_bytes, else MAX_INPUT_BYTES) is a verdict; any other problem is transient."""
    limit = MAX_INPUT_BYTES if max_bytes is None else max_bytes
```

and replace both `MAX_INPUT_BYTES` comparisons inside it with `limit` (`if declared and int(declared) > limit:` and `if total > limit:`). Nothing else in the file changes.

- [ ] **Step 4: Run the CAD tests to see them pass**

Run: `$V/bin/python -m pytest -q cad-worker/tests/test_worker_core.py`
Expected: all passed.

- [ ] **Step 5: Write the failing copy-job tests**

Create `copy-worker/tests/test_copy_core.py`:

```python
"""copy_core against fake runners and a fake storage + callback server. No Modal, no OCP."""
import json
import subprocess
import sys
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

import pytest

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent))
sys.path.insert(0, str(HERE.parents[1] / 'cad-worker'))
import copy_core  # noqa: E402
from worker_core import JobFailed, Refused  # noqa: E402

GLB = b'glTF' + b'\x02\x00\x00\x00' + b'\x0c\x00\x00\x00'
CLAIM = 'copy:1:2026-12-13T10:00:00.000Z'


class Fake(BaseHTTPRequestHandler):
    source = b'ISO-10303-21;'
    puts, callbacks = [], []

    def log_message(self, *a):
        pass

    def do_GET(self):
        self.send_response(200)
        self.send_header('Content-Length', str(len(Fake.source)))
        self.end_headers()
        self.wfile.write(Fake.source)

    def do_PUT(self):
        body = self.rfile.read(int(self.headers['Content-Length']))
        Fake.puts.append((self.path, self.headers['Content-Type'], body))
        self.send_response(200)
        self.end_headers()

    def do_POST(self):
        Fake.callbacks.append(json.loads(self.rfile.read(int(self.headers['Content-Length']))))
        self.send_response(200)
        self.end_headers()


@pytest.fixture
def server():
    Fake.source, Fake.puts, Fake.callbacks = b'ISO-10303-21;', [], []
    srv = ThreadingHTTPServer(('127.0.0.1', 0), Fake)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    yield f'http://127.0.0.1:{srv.server_address[1]}'
    srv.shutdown()
    srv.server_close()


def job(base, **over):
    j = {'sourceUrl': f'{base}/source', 'targetUrl': f'{base}/target', 'callbackUrl': f'{base}/callback',
         'fileId': 'f1', 'claimId': CLAIM, 'token': 'tok', 'filename': 'Bracket.STP'}
    j.update(over)
    return j


class R:
    def __init__(self, returncode, stderr=''):
        self.returncode, self.stdout, self.stderr = returncode, '', stderr


def runner(read_rc=0, build_rc=0, write_glb=GLB, calls=None):
    """A fake subprocess.run: cad_read.py answers read_rc; build_glb.mjs answers build_rc and, on 0, writes the GLB."""
    def run(cmd, **kw):
        if calls is not None:
            calls.append(cmd)
        if cmd[1].endswith('cad_read.py'):
            return R(read_rc)
        if build_rc == 0 and write_glb is not None:
            Path(cmd[-1]).write_bytes(write_glb)
        return R(build_rc)
    return run


def name_of(cmd):
    return cmd[1].rsplit('/', 1)[-1]


# --- names and jobs ---------------------------------------------------------------------------

@pytest.mark.parametrize('name,suffix', [
    ('Part.STEP', '.step'), ('a.stp', '.step'), ('b.IGS', '.iges'), ('c.iges', '.iges'), ('d.brep', '.brep'),
    ('dir/x.stp', '.step'), ('e.sldprt', None), ('f.glb', None), ('.step', None), ('noext', None), ('', None),
])
def test_input_suffix(name, suffix):
    assert copy_core.input_suffix(name) == suffix


def test_validate_job_takes_step_and_refuses_the_rest():
    body = {'sourceUrl': 'https://a.r2.cloudflarestorage.com/s', 'targetUrl': 'https://a.r2.cloudflarestorage.com/t',
            'callbackUrl': 'https://app.stiko.design/api/conversions/copy-callback', 'fileId': 'f',
            'claimId': CLAIM, 'token': 't', 'filename': 'x.stp'}
    storage, callback = ['.r2.cloudflarestorage.com'], ['app.stiko.design']
    assert copy_core.validate_job(body, storage, callback)['filename'] == 'x.stp'
    with pytest.raises(Refused) as e:
        copy_core.validate_job({**body, 'filename': 'x.sldprt'}, storage, callback)
    assert e.value.status == 422 and e.value.reason == 'not a STEP, IGES or BREP file'


def test_the_caps_are_the_specs():
    assert copy_core.MAX_INPUT_BYTES == 545_259_520
    assert copy_core.MAX_OUTPUT_BYTES == 419_430_400
    assert copy_core.READ_TIMEOUT_S == 720


# --- the two subprocesses ---------------------------------------------------------------------

@pytest.mark.parametrize('rc', [0, 2, 3])
def test_run_read_returns_its_exit_code(tmp_path, rc):
    calls = []
    assert copy_core.run_read(tmp_path / 'input.step', tmp_path / 'dump', run=runner(read_rc=rc, calls=calls)) == rc
    assert name_of(calls[0]) == 'cad_read.py'
    assert calls[0][2:] == [str(tmp_path / 'input.step'), str(tmp_path / 'dump')]


@pytest.mark.parametrize('rc', [1, -9, 64])
def test_a_read_that_crashes_is_transient(tmp_path, rc):
    with pytest.raises(RuntimeError) as e:
        copy_core.run_read(tmp_path / 'input.step', tmp_path / 'dump', run=runner(read_rc=rc))
    assert not isinstance(e.value, JobFailed)


def test_a_read_that_times_out_is_a_verdict(tmp_path):
    def run(*a, **k):
        raise subprocess.TimeoutExpired(cmd='cad_read.py', timeout=1)
    with pytest.raises(JobFailed, match='timeout'):
        copy_core.run_read(tmp_path / 'input.step', tmp_path / 'dump', run=run)


@pytest.mark.parametrize('rc', [0, 3])
def test_run_build_returns_its_exit_code(tmp_path, rc):
    calls = []
    assert copy_core.run_build(['wireframe', tmp_path / 'a.step', tmp_path / 'a.glb'], run=runner(build_rc=rc, calls=calls)) == rc
    assert name_of(calls[0]) == 'build_glb.mjs'


@pytest.mark.parametrize('rc', [1, -9, 64])
def test_a_build_that_crashes_is_transient(tmp_path, rc):
    with pytest.raises(RuntimeError) as e:
        copy_core.run_build(['mesh', tmp_path / 'dump', tmp_path / 'a.glb'], run=runner(build_rc=rc))
    assert not isinstance(e.value, JobFailed)


def test_a_build_that_times_out_is_a_verdict(tmp_path):
    def run(*a, **k):
        raise subprocess.TimeoutExpired(cmd='build_glb.mjs', timeout=1)
    with pytest.raises(JobFailed, match='timeout'):
        copy_core.run_build(['mesh', tmp_path / 'dump', tmp_path / 'a.glb'], run=run)


# --- convert ----------------------------------------------------------------------------------

def test_surfaces_are_built_into_the_copy(tmp_path):
    calls = []
    copy_core.convert(tmp_path / 'input.step', tmp_path, tmp_path / 'copy.glb', run=runner(calls=calls))
    assert [name_of(c) for c in calls] == ['cad_read.py', 'build_glb.mjs']
    assert calls[1][2:] == ['mesh', str(tmp_path / 'dump'), str(tmp_path / 'copy.glb')]


@pytest.mark.parametrize('read_rc', [2, 3])
def test_a_step_file_without_surfaces_falls_back_to_its_curves(tmp_path, read_rc):
    calls = []
    copy_core.convert(tmp_path / 'input.step', tmp_path, tmp_path / 'copy.glb', run=runner(read_rc=read_rc, calls=calls))
    assert calls[1][2:] == ['wireframe', str(tmp_path / 'input.step'), str(tmp_path / 'copy.glb')]


@pytest.mark.parametrize('read_rc,reason', [(2, 'unreadable'), (3, 'no displayable geometry')])
def test_a_step_file_with_no_curves_either_is_a_verdict(tmp_path, read_rc, reason):
    with pytest.raises(JobFailed, match=reason):
        copy_core.convert(tmp_path / 'input.step', tmp_path, tmp_path / 'copy.glb', run=runner(read_rc=read_rc, build_rc=3))


@pytest.mark.parametrize('suffix', ['.iges', '.brep'])
@pytest.mark.parametrize('read_rc,reason', [(2, 'unreadable'), (3, 'no displayable geometry')])
def test_iges_and_brep_have_no_curve_fallback(tmp_path, suffix, read_rc, reason):
    calls = []
    with pytest.raises(JobFailed, match=reason):
        copy_core.convert(tmp_path / ('input' + suffix), tmp_path, tmp_path / 'copy.glb', run=runner(read_rc=read_rc, calls=calls))
    assert len(calls) == 1


def test_a_mesh_build_that_finds_nothing_is_transient(tmp_path):
    with pytest.raises(RuntimeError) as e:
        copy_core.convert(tmp_path / 'input.step', tmp_path, tmp_path / 'copy.glb', run=runner(build_rc=3))
    assert not isinstance(e.value, JobFailed)


def test_output_that_is_not_a_glb_is_a_verdict(tmp_path):
    with pytest.raises(JobFailed, match='bad_glb'):
        copy_core.convert(tmp_path / 'input.step', tmp_path, tmp_path / 'copy.glb', run=runner(write_glb=b'nope'))


def test_output_over_the_cap_is_a_verdict(tmp_path, monkeypatch):
    monkeypatch.setattr(copy_core, 'MAX_OUTPUT_BYTES', 8)
    with pytest.raises(JobFailed, match='too_large_output'):
        copy_core.convert(tmp_path / 'input.step', tmp_path, tmp_path / 'copy.glb', run=runner())


# --- process_job ------------------------------------------------------------------------------

def fake_convert(src, workdir, glb):
    assert src.read_bytes() == Fake.source
    glb.write_bytes(GLB)


def test_success_uploads_the_copy_and_reports_it(server, tmp_path):
    payload = copy_core.process_job(job(server), tmp_path, convert=fake_convert, sleep=lambda s: None)
    assert payload == {'fileId': 'f1', 'claimId': CLAIM, 'token': 'tok', 'ok': True, 'glbBytes': len(GLB)}
    assert Fake.puts == [('/target', 'model/gltf-binary', GLB)]
    assert Fake.callbacks == [payload]


def test_the_input_is_saved_under_its_reader_suffix(server, tmp_path):
    seen = []

    def convert(src, workdir, glb):
        seen.append(src.name)
        glb.write_bytes(GLB)

    copy_core.process_job(job(server, filename='Bracket.STP'), tmp_path, convert=convert, sleep=lambda s: None)
    copy_core.process_job(job(server, filename='frame.igs'), tmp_path, convert=convert, sleep=lambda s: None)
    assert seen == ['input.step', 'input.iges']


def test_over_the_input_cap_is_a_verdict_and_nothing_is_uploaded(server, tmp_path, monkeypatch):
    monkeypatch.setattr(copy_core, 'MAX_INPUT_BYTES', 4)
    payload = copy_core.process_job(job(server), tmp_path, convert=fake_convert, sleep=lambda s: None)
    assert payload['ok'] is False and payload['reason'] == 'too_large'
    assert Fake.puts == [] and Fake.callbacks == [payload]


def test_a_verdict_is_reported(server, tmp_path):
    def unreadable(src, workdir, glb):
        raise JobFailed('unreadable')
    payload = copy_core.process_job(job(server), tmp_path, convert=unreadable, sleep=lambda s: None)
    assert payload == {'fileId': 'f1', 'claimId': CLAIM, 'token': 'tok', 'ok': False, 'reason': 'unreadable'}
    assert Fake.puts == [] and Fake.callbacks == [payload]


def test_a_transient_failure_reports_nothing(server, tmp_path):
    def crash(src, workdir, glb):
        raise RuntimeError('killed')
    assert copy_core.process_job(job(server), tmp_path, convert=crash, sleep=lambda s: None) is None
    assert Fake.puts == [] and Fake.callbacks == []
```

- [ ] **Step 6: Run them to see them fail**

Run: `$V/bin/python -m pytest -q copy-worker/tests/test_copy_core.py`
Expected: collection error, `ModuleNotFoundError: No module named 'copy_core'`.

- [ ] **Step 7: Create `copy-worker/copy_core.py`**

```python
"""Job logic for the Stiko copy worker, kept free of Modal so it can be tested on a laptop.

A job: download a STEP / IGES / BREP file from a presigned GET URL, read it with Python OCP the way
occt-import-js does in the browser (cad_read.py), build the GLB with the app's own builder
(build_glb.mjs), PUT it to a presigned URL and POST the result to Stiko's callback
(/api/conversions/copy-callback). Spec: docs/superpowers/specs/2026-12-13-step-server-copies-design.md.

Download, upload, callback and URL checks are the CAD worker's (cad-worker/worker_core.py, copied
beside this file in the image). Failures are kept apart the same way:
- JobFailed: a verdict on the FILE (too large, unreadable, no geometry, too slow, output too large).
  Reported with ok=false; Stiko marks the file 'failed' for good.
- anything else: transient (a crash, an out-of-memory kill, the network). Nothing is reported; the
  claim goes stale after 20 minutes and Stiko retries, at most three attempts in all.
"""
import subprocess
import sys
import time
from pathlib import Path

import worker_core
from worker_core import JobFailed

# The largest upload any tier accepts (520 MiB, counted like MAX_MODEL_BYTES in lib/fileFormats.ts),
# so bigger uploads (piece 2b) need no worker change for size.
MAX_INPUT_BYTES = 520 * 1024 * 1024
# The 1.4 GB customer STEP made a 381 MB copy; a bigger one would not open well in a browser anyway.
MAX_OUTPUT_BYTES = 400 * 1024 * 1024
READ_TIMEOUT_S = 720
BUILD_TIMEOUT_S = 240
HERE = Path(__file__).resolve().parent
NODE = 'node'
READ_SCRIPT = HERE / 'cad_read.py'
BUILD_SCRIPT = HERE / 'build_glb.mjs'

# Which reader a file goes to. Keep in step with occtFormatOf in lib/storageKeys.ts, which
# lib/serverCopy.ts uses for SERVER_COPY_FORMATS.
SUFFIX_BY_EXTENSION = {'step': '.step', 'stp': '.step', 'iges': '.iges', 'igs': '.iges', 'brep': '.brep'}

# cad_read.py exit codes
READ_OK, READ_UNREADABLE, READ_EMPTY = 0, 2, 3
# build_glb.mjs exit code: a STEP file with no curves either (wireframe mode)
BUILD_EMPTY = 3


def input_suffix(filename):
    """The suffix the downloaded file is saved with ('.step', '.iges', '.brep'), or None if this worker does not take it."""
    name = (filename or '').rsplit('/', 1)[-1].lower()
    dot = name.rfind('.')
    if dot <= 0:
        return None
    return SUFFIX_BY_EXTENSION.get(name[dot + 1:])


def validate_job(body, storage_hosts, callback_hosts, allow_local_http=False):
    return worker_core.validate_job(
        body, storage_hosts, callback_hosts, allow_local_http,
        accepts=lambda name: input_suffix(name) is not None,
        refusal='not a STEP, IGES or BREP file',
    )


def run_read(src, prefix, run=subprocess.run, python=sys.executable):
    """cad_read.py: READ_OK, READ_UNREADABLE or READ_EMPTY. A timeout is a verdict; a crash is transient."""
    cmd = [python, str(READ_SCRIPT), str(src), str(prefix)]
    try:
        p = run(cmd, capture_output=True, text=True, timeout=READ_TIMEOUT_S)
    except subprocess.TimeoutExpired:
        raise JobFailed('timeout') from None
    if p.returncode in (READ_OK, READ_UNREADABLE, READ_EMPTY):
        return p.returncode
    # A signal (out of memory, SIGSEGV) or a traceback is not a verdict on the file.
    raise RuntimeError(f'cad_read.py exited {p.returncode}: ' + (p.stderr or '').strip()[-300:])


def run_build(args, run=subprocess.run, node=NODE):
    """build_glb.mjs <args>: 0 or BUILD_EMPTY. A timeout is a verdict; anything else is transient."""
    cmd = [node, str(BUILD_SCRIPT), *[str(a) for a in args]]
    try:
        p = run(cmd, capture_output=True, text=True, timeout=BUILD_TIMEOUT_S)
    except subprocess.TimeoutExpired:
        raise JobFailed('timeout') from None
    if p.returncode in (0, BUILD_EMPTY):
        return p.returncode
    raise RuntimeError(f'build_glb.mjs exited {p.returncode}: ' + (p.stderr or '').strip()[-300:])


def check_glb(glb):
    glb = Path(glb)
    if not glb.exists() or glb.stat().st_size < 12:
        raise JobFailed('bad_glb')
    with open(glb, 'rb') as f:
        if f.read(4) != b'glTF':
            raise JobFailed('bad_glb')
    if glb.stat().st_size > MAX_OUTPUT_BYTES:
        raise JobFailed('too_large_output')


def convert(src, workdir, glb, run=subprocess.run):
    """src → glb the way the browser's STEPLoader does it (stepToGlb in lib/model/stepToGlb.ts):
    the surfaces if there are any; for a STEP file without them, its curves; otherwise a verdict."""
    prefix = Path(workdir) / 'dump'
    read = run_read(src, prefix, run=run)
    if read == READ_OK:
        if run_build(['mesh', prefix, glb], run=run) != 0:
            raise RuntimeError('build_glb.mjs found nothing in a dump that has meshes')
    else:
        reason = 'unreadable' if read == READ_UNREADABLE else 'no displayable geometry'
        if Path(src).suffix != '.step' or run_build(['wireframe', src, glb], run=run) == BUILD_EMPTY:
            raise JobFailed(reason)
    check_glb(glb)


def process_job(job, workdir, *, convert=convert, sleep=time.sleep):
    """Run one job end to end and report it. Returns the payload it attempted to send (the callback
    may still have failed), or None when nothing was sent because the failure was transient."""
    workdir = Path(workdir)
    base = {'fileId': job['fileId'], 'claimId': job['claimId'], 'token': job['token']}
    src, glb = workdir / ('input' + input_suffix(job['filename'])), workdir / 'copy.glb'
    try:
        worker_core.download(job['sourceUrl'], src, max_bytes=MAX_INPUT_BYTES)
        convert(src, workdir, glb)
        worker_core.put_file(job['targetUrl'], glb)
        payload = {**base, 'ok': True, 'glbBytes': glb.stat().st_size}
    except JobFailed as e:
        payload = {**base, 'ok': False, 'reason': str(e)[:500]}
    except Exception as e:  # noqa: BLE001 - transient by definition; the claim goes stale and Stiko retries
        print(f'copy-worker: transient failure for {job["fileId"]}, not reported: {e!r}', file=sys.stderr)
        return None
    worker_core.post_callback(job['callbackUrl'], payload, sleep=sleep)
    return payload
```

Create `copy-worker/requirements-dev.txt`:

```
pytest==8.4.2
numpy==2.5.5
cadquery-ocp==8.0.1.1.0
```

- [ ] **Step 8: Run both suites to see them pass**

Run: `$V/bin/python -m pytest -q cad-worker/tests/test_worker_core.py copy-worker/tests/test_copy_core.py`
Expected: all passed, 0 failed.

- [ ] **Step 9: Commit**

```bash
git add cad-worker/worker_core.py cad-worker/tests/test_worker_core.py copy-worker/copy_core.py copy-worker/tests/test_copy_core.py copy-worker/requirements-dev.txt
git commit -m "feat(copy-worker): the copy job, on the CAD worker's transfer code

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 3: The OCP reader (`cad_read.py`)

**Files:**
- Create: `copy-worker/cad_read.py`
- Create: `copy-worker/tests/fixtures/wire.stp`
- Create: `copy-worker/tests/test_cad_read.py`

**Interfaces:**
- Consumes: nothing from earlier tasks.
- Produces: `python cad_read.py <in> <out-prefix>` writing `<prefix>.json` = `{"root": {name, meshes: [int], children: [...]}, "meshes": [{name, color: [r,g,b]|null, nv, ni, pos, nrm, idx}]}` (byte offsets into `<prefix>.bin`: float32 positions, float32 normals, uint32 indices) and exiting 0 / 2 (unreadable) / 3 (nothing to mesh) / 64 (usage) — the codes `copy_core.run_read` expects. Reader chosen by suffix: `.step`/`.stp` STEP, `.iges`/`.igs` IGES, `.brep` BREP.

- [ ] **Step 1: Create the curve-only fixture `copy-worker/tests/fixtures/wire.stp`**

The same structure as `POLYLINE_STEP` in `scripts/tests/stepWireframe.test.mjs` (OCCT reads it with success and no meshes; the browser then draws its curves):

```
ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('wire.stp','2026-01-01T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('CONFIG_CONTROL_DESIGN'));
ENDSEC;
DATA;
#1=(LENGTH_UNIT()NAMED_UNIT(*)SI_UNIT(.MILLI.,.METRE.));
#2=(NAMED_UNIT(*)PLANE_ANGLE_UNIT()SI_UNIT($,.RADIAN.));
#3=(NAMED_UNIT(*)SI_UNIT($,.STERADIAN.)SOLID_ANGLE_UNIT());
#4=UNCERTAINTY_MEASURE_WITH_UNIT(LENGTH_MEASURE(0.001),#1,'','');
#5=(GEOMETRIC_REPRESENTATION_CONTEXT(3)GLOBAL_UNCERTAINTY_ASSIGNED_CONTEXT((#4))
GLOBAL_UNIT_ASSIGNED_CONTEXT((#1,#2,#3))REPRESENTATION_CONTEXT('ID1','3D'));
#6=APPLICATION_CONTEXT('configuration controlled 3d designs');
#7=APPLICATION_PROTOCOL_DEFINITION('international standard','config_control_design',1994,#6);
#8=PRODUCT_CONTEXT('',#6,'mechanical');
#9=PRODUCT('Document','Document','',(#8));
#10=PRODUCT_DEFINITION_FORMATION_WITH_SPECIFIED_SOURCE('','',#9,.NOT_KNOWN.);
#11=PRODUCT_DEFINITION_CONTEXT('part definition',#6,'design');
#12=PRODUCT_DEFINITION('','',#10,#11);
#13=PRODUCT_DEFINITION_SHAPE('','',#12);
#200=CARTESIAN_POINT('',(0.,0.,0.));
#201=CARTESIAN_POINT('',(10.,0.,0.));
#202=CARTESIAN_POINT('',(10.,10.,0.));
#203=POLYLINE('',(#200,#201,#202));
#900=GEOMETRIC_CURVE_SET('curve_set_0',(#203));
#901=GEOMETRICALLY_BOUNDED_WIREFRAME_SHAPE_REPRESENTATION('wireframe_rep_0',(#900),#5);
#902=SHAPE_DEFINITION_REPRESENTATION(#13,#901);
ENDSEC;
END-ISO-10303-21;
```

- [ ] **Step 2: Write the failing tests**

Create `copy-worker/tests/test_cad_read.py`:

```python
"""cad_read.py on real files: occt-import-js's own test files (installed with the app) and a curve-only STEP."""
import json
import subprocess
import sys
from pathlib import Path

import pytest

pytest.importorskip('OCP')

HERE = Path(__file__).resolve().parent
SCRIPT = HERE.parent / 'cad_read.py'
FILES = HERE.parents[1] / 'node_modules' / 'occt-import-js' / 'test' / 'testfiles'


def read(src, tmp_path):
    p = subprocess.run([sys.executable, str(SCRIPT), str(src), str(tmp_path / 'dump')],
                       capture_output=True, text=True, timeout=300)
    meta = json.loads((tmp_path / 'dump.json').read_text()) if p.returncode == 0 else None
    return p, meta


def test_a_step_part_has_the_tree_occt_import_js_gives(tmp_path):
    p, meta = read(FILES / 'simple-basic-cube' / 'cube.stp', tmp_path)
    assert p.returncode == 0, p.stderr
    # occt-import-js returns this tree for the same file (see scripts/tests/stepToGlb.test.mjs).
    assert meta['root'] == {'name': '', 'meshes': [], 'children': [{'name': 'cube', 'meshes': [0], 'children': []}]}
    mesh = meta['meshes'][0]
    assert mesh['nv'] > 0 and mesh['ni'] > 0 and mesh['ni'] % 3 == 0
    stats = json.loads(p.stdout.strip().splitlines()[-1])
    assert stats['meshes'] == 1 and stats['triangles'] == mesh['ni'] // 3


def test_the_binary_holds_exactly_the_table(tmp_path):
    p, meta = read(FILES / 'simple-basic-cube' / 'cube.stp', tmp_path)
    assert p.returncode == 0, p.stderr
    expected = sum(m['nv'] * 3 * 4 * 2 + m['ni'] * 4 for m in meta['meshes'])
    assert (tmp_path / 'dump.bin').stat().st_size == expected


def test_iges_reads(tmp_path):
    p, meta = read(FILES / 'cube-10x10mm' / 'Cube 10x10.igs', tmp_path)
    assert p.returncode == 0, p.stderr
    assert len(meta['meshes']) >= 1


def test_brep_reads(tmp_path):
    p, meta = read(FILES / 'cax-if-brep' / 'as1_pe_203.brep', tmp_path)
    assert p.returncode == 0, p.stderr
    assert len(meta['meshes']) >= 2


def test_a_curve_only_step_has_nothing_to_mesh(tmp_path):
    p, _ = read(HERE / 'fixtures' / 'wire.stp', tmp_path)
    assert p.returncode == 3, p.stderr


def test_junk_is_unreadable(tmp_path):
    junk = tmp_path / 'junk.step'
    junk.write_bytes(b'not a step file at all')
    p, _ = read(junk, tmp_path)
    assert p.returncode == 2


def test_usage(tmp_path):
    p = subprocess.run([sys.executable, str(SCRIPT)], capture_output=True, text=True)
    assert p.returncode == 64
```

- [ ] **Step 3: Run them to see them fail**

Run: `$V/bin/python -m pytest -q copy-worker/tests/test_cad_read.py`
Expected: 7 failed (the script does not exist: exit code 2 from Python, `can't open file`, so the asserts on 0 / 3 / 64 fail; `test_junk_is_unreadable` may pass by accident — that is fine).

- [ ] **Step 4: Create `copy-worker/cad_read.py`**

This is the spike's `~/Desktop/stiko-large-samples/tools/cad_dump.py` (verified against the browser on 2026-12-13), browser mode only, with exit codes. Do not change how it walks the document: the fidelity gate (Tasks 4 and 5) is what may ask for changes.

```python
"""Reads a STEP, IGES or BREP file the way Stiko's browser does, for the copy worker.

A port of occt-import-js 0.0.23's reading (importer-xcaf.cpp, importer-utils.cpp and
js-interface.cpp in node_modules/occt-import-js/occt-import-js/src) to Python OCP, without the
browser's 2 GiB WASM heap. The part tree, part names, colours, millimetre coordinates and normals
come out as the browser's do, and build_glb.mjs hands them to the app's own buildGlbDocument.
Tessellation is the browser's (STEP_TESSELLATION in lib/model/stepToGlb.ts): 3% of the average
bounding-box side of each top-level shape, angular deflection 0.5. Spec:
docs/superpowers/specs/2026-12-13-step-server-copies-design.md. Made from the 2026-12-13 spike's
tools/cad_dump.py, browser mode only.

usage: cad_read.py <in.step|in.stp|in.iges|in.igs|in.brep> <out-prefix>
writes <out-prefix>.json (tree + mesh table) and <out-prefix>.bin (float32 positions, float32
normals, uint32 indices). Exit codes: 0 written; 2 unreadable; 3 read, but nothing to mesh; 64 usage.
"""
import json
import os
import resource
import sys
import time

import numpy as np
from OCP.BRep import BRep_Builder, BRep_Tool
from OCP.BRepBndLib import BRepBndLib
from OCP.BRepMesh import BRepMesh_IncrementalMesh
from OCP.BRepTools import BRepTools
from OCP.Bnd import Bnd_Box
from OCP.IFSelect import IFSelect_RetDone
from OCP.IGESCAFControl import IGESCAFControl_Reader
from OCP.Precision import Precision
from OCP.Quantity import Quantity_Color
from OCP.STEPCAFControl import STEPCAFControl_Reader
from OCP.TCollection import TCollection_ExtendedString
from OCP.TDF import TDF_AttributeIterator, TDF_ChildIterator, TDF_Label
from OCP.TDataStd import TDataStd_Name
from OCP.TDocStd import TDocStd_Document
from OCP.TopAbs import TopAbs_FACE, TopAbs_REVERSED, TopAbs_SHELL, TopAbs_SOLID
from OCP.TopExp import TopExp_Explorer
from OCP.TopLoc import TopLoc_Location
from OCP.TopoDS import TopoDS, TopoDS_Shape
from OCP.XCAFDoc import (XCAFDoc_ColorCurv, XCAFDoc_ColorGen, XCAFDoc_ColorSurf, XCAFDoc_ColorTool,
                         XCAFDoc_DocumentTool, XCAFDoc_ShapeTool)

LINEAR_RATIO = 0.03   # STEP_TESSELLATION.linearDeflection in lib/model/stepToGlb.ts
ANGULAR = 0.5         # STEP_TESSELLATION.angularDeflection
EXIT_OK, EXIT_UNREADABLE, EXIT_EMPTY, EXIT_USAGE = 0, 2, 3, 64


def avg_side(shape):
    b = Bnd_Box()
    BRepBndLib.Add_s(shape, b, False)
    if b.IsVoid():
        return None
    c0, c1 = b.CornerMin(), b.CornerMax()
    return ((c1.X() - c0.X()) + (c1.Y() - c0.Y()) + (c1.Z() - c0.Z())) / 3


def triangulate(shape):
    """TriangulateShape in importer-utils.cpp: False (skip the shape) when its box is void."""
    d = avg_side(shape)
    if d is None:
        return False
    lin = d * LINEAR_RATIO
    if lin < Precision.Confusion_s():
        lin = 1.0
    BRepMesh_IncrementalMesh(shape, lin, False, ANGULAR, True)
    return True


class Doc:
    def __init__(self, path):
        self.doc = TDocStd_Document(TCollection_ExtendedString('XmlXCAF'))
        ext = path.lower().rsplit('.', 1)[-1]
        if ext in ('step', 'stp', 'iges', 'igs'):
            r = STEPCAFControl_Reader() if ext in ('step', 'stp') else IGESCAFControl_Reader()
            r.SetNameMode(True)
            r.SetColorMode(True)
            if r.ReadFile(path) != IFSelect_RetDone:
                raise RuntimeError('read failed')
            if not r.Transfer(self.doc):
                raise RuntimeError('transfer failed')
        elif ext == 'brep':
            shape = TopoDS_Shape()
            if not BRepTools.Read_s(shape, path, BRep_Builder()):
                raise RuntimeError('BREP read failed')
            XCAFDoc_DocumentTool.ShapeTool_s(self.doc.Main()).AddShape(shape, False)
        else:
            raise RuntimeError(f'not a STEP, IGES or BREP file: .{ext}')
        self.st = XCAFDoc_DocumentTool.ShapeTool_s(self.doc.Main())
        self.ct = XCAFDoc_DocumentTool.ColorTool_s(self.doc.Main())

    # ---- names and colours, as GetLabelName / GetLabelColor / GetShapeName / GetShapeColor ----
    def label_name(self, lab):
        if XCAFDoc_ShapeTool.IsReference_s(lab):
            ref = TDF_Label()
            XCAFDoc_ShapeTool.GetReferredShape_s(lab, ref)
            return self.label_name(ref)
        # TDF_Label.FindAttribute segfaults in this OCP build on a label without the
        # attribute, so walk the label's attributes instead.
        if lab.IsNull():
            return ''
        it = TDF_AttributeIterator(lab)
        while it.More():
            a = it.Value()
            if isinstance(a, TDataStd_Name):
                return a.Get().ToExtString()
            it.Next()
        return ''

    def label_color(self, lab):
        q = Quantity_Color()
        for t in (XCAFDoc_ColorSurf, XCAFDoc_ColorCurv, XCAFDoc_ColorGen):
            if XCAFDoc_ColorTool.GetColor_s(lab, t, q):
                return [q.Red(), q.Green(), q.Blue()]
        if XCAFDoc_ShapeTool.IsReference_s(lab):
            ref = TDF_Label()
            XCAFDoc_ShapeTool.GetReferredShape_s(lab, ref)
            return self.label_color(ref)
        return None

    def shape_label(self, shape):
        lab = TDF_Label()
        return lab if self.st.Search(shape, lab) and not lab.IsNull() else None

    def is_free(self, lab):
        s = TopoDS_Shape()
        return XCAFDoc_ShapeTool.GetShape_s(lab, s) and XCAFDoc_ShapeTool.IsFree_s(lab)

    def children(self, lab):
        out, it = [], TDF_ChildIterator(lab)
        while it.More():
            out.append(it.Value())
            it.Next()
        return out

    def is_mesh_node(self, lab):
        if not lab.HasChild():
            return True
        kids = self.children(lab)
        # IsSubShape needs the static IsSubShape_s(label) in this OCP build.
        if any(XCAFDoc_ShapeTool.IsSubShape_s(k) for k in kids):
            return True
        return not any(self.is_free(k) for k in kids)


class Writer:
    def __init__(self, doc, prefix):
        self.d = doc
        self.bin = open(prefix + '.bin', 'wb')
        self.offset = 0
        self.meshes = []
        self.max_defl = 0.0

    def close(self):
        self.bin.close()

    def put(self, arr):
        off = self.offset
        b = arr.tobytes()
        self.bin.write(b)
        self.offset += len(b)
        return off

    def faces_mesh(self, faces, name, color):
        pos, nrm, idx, nv = [], [], [], 0
        for face in faces:
            loc = TopLoc_Location()
            tri = BRep_Tool.Triangulation_s(face, loc)
            if tri is None or tri.NbNodes() == 0 or tri.NbTriangles() == 0:
                continue
            self.max_defl = max(self.max_defl, tri.Deflection())
            tri.ComputeNormals()
            n = tri.NbNodes()
            p = np.array([tri.Node(i).Coord() for i in range(1, n + 1)], dtype=np.float64)
            q = np.array([tri.Normal(i).Coord() for i in range(1, n + 1)], dtype=np.float64)
            t = np.array([tri.Triangle(i).Get() for i in range(1, tri.NbTriangles() + 1)], dtype=np.int64) - 1
            tr = loc.Transformation()
            m = np.array([[tr.Value(r, c) for c in range(1, 5)] for r in range(1, 4)])
            p = p @ m[:, :3].T + m[:, 3]
            # gp_Dir::Transform: rotation part only, renormalised
            q = q @ m[:, :3].T
            q /= np.maximum(np.linalg.norm(q, axis=1, keepdims=True), 1e-30)
            if face.Orientation() == TopAbs_REVERSED:
                q = -q
                t = t[:, [0, 2, 1]]
            pos.append(p.astype(np.float32))
            nrm.append(q.astype(np.float32))
            idx.append((t + nv).astype(np.uint32))
            nv += n
        P = np.concatenate(pos) if pos else np.zeros((0, 3), np.float32)
        N = np.concatenate(nrm) if nrm else np.zeros((0, 3), np.float32)
        I = np.concatenate(idx) if idx else np.zeros((0, 3), np.uint32)
        rec = {'name': name, 'color': color, 'nv': int(len(P)), 'ni': int(I.size),
               'pos': self.put(P), 'nrm': self.put(N), 'idx': self.put(I)}
        self.meshes.append(rec)
        return len(self.meshes) - 1

    def shape_meshes(self, shape):
        """EnumerateShapeMeshes: solids, then shells outside solids, then loose faces as one mesh."""
        out = []
        for kind, avoid in ((TopAbs_SOLID, None), (TopAbs_SHELL, TopAbs_SOLID)):
            ex = TopExp_Explorer(shape, kind) if avoid is None else TopExp_Explorer(shape, kind, avoid)
            while ex.More():
                s = ex.Current()
                lab = self.d.shape_label(s)
                name = self.d.label_name(lab) if lab is not None else ''
                color = self.d.label_color(lab) if lab is not None else None
                out.append(self.faces_mesh(list_faces(s), name, color))
                ex.Next()
        loose = list_faces(shape, TopAbs_SHELL)
        if loose:
            out.append(self.faces_mesh(loose, '', None))
        return out

    def node(self, lab):
        rec = {'name': self.d.label_name(lab), 'meshes': [], 'children': []}
        if self.d.is_mesh_node(lab):
            rec['meshes'] = self.shape_meshes(XCAFDoc_ShapeTool.GetShape_s(lab))
        else:
            rec['children'] = [self.node(k) for k in self.d.children(lab) if self.d.is_free(k)]
        return rec


def list_faces(shape, avoid=None):
    out = []
    ex = TopExp_Explorer(shape, TopAbs_FACE) if avoid is None else TopExp_Explorer(shape, TopAbs_FACE, avoid)
    while ex.More():
        out.append(TopoDS.Face(ex.Current()))
        ex.Next()
    return out


def main(argv):
    if len(argv) != 3:
        print('usage: cad_read.py <in.step|in.iges|in.brep> <out-prefix>', file=sys.stderr)
        return EXIT_USAGE
    src, prefix = argv[1], argv[2]
    t0 = time.time()
    try:
        d = Doc(src)
    except Exception as e:  # noqa: BLE001 - any failure to read is a verdict on the file, as in the browser
        print(f'cad_read: unreadable: {e}', file=sys.stderr)
        return EXIT_UNREADABLE
    t1 = time.time()
    w = Writer(d, prefix)
    root = {'name': '', 'meshes': [], 'children': []}
    for lab in d.children(d.st.Label()):
        if not d.is_free(lab):
            continue
        if not triangulate(XCAFDoc_ShapeTool.GetShape_s(lab)):
            continue
        root['children'].append(w.node(lab))
    w.close()
    if not w.meshes:
        return EXIT_EMPTY
    with open(prefix + '.json', 'w') as f:
        json.dump({'root': root, 'meshes': w.meshes}, f)
    print(json.dumps({
        'file': os.path.basename(src), 'readS': round(t1 - t0, 1), 'totalS': round(time.time() - t0, 1),
        'meshes': len(w.meshes), 'triangles': sum(m['ni'] for m in w.meshes) // 3,
        'maxDeflectionMm': round(w.max_defl, 4), 'binMiB': round(w.offset / 2**20, 1),
        'peakRss': resource.getrusage(resource.RUSAGE_SELF).ru_maxrss,
    }))
    return EXIT_OK


if __name__ == '__main__':
    sys.exit(main(sys.argv))
```

- [ ] **Step 5: Run the tests to see them pass**

Run: `$V/bin/python -m pytest -q copy-worker/tests/test_cad_read.py`
Expected: 7 passed. If `test_a_step_part_has_the_tree_occt_import_js_gives` fails on the tree shape, print `meta['root']` and compare with what `stepToGlb`'s occt-import-js returns for the same file (`node -e` with `occt-import-js`, as in `scripts/tests/stepToGlb.test.mjs`); fix `cad_read.py` to match occt-import-js's `importer-xcaf.cpp`, never the test.

- [ ] **Step 6: Commit**

```bash
git add copy-worker/cad_read.py copy-worker/tests/test_cad_read.py copy-worker/tests/fixtures/wire.stp
git commit -m "feat(copy-worker): read STEP, IGES and BREP the way the browser does

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 4: The GLB step, the fidelity tool and the local fidelity check

**Files:**
- Create: `copy-worker/build_glb.mjs`
- Create: `copy-worker/fidelity.mjs`
- Create: `scripts/tests/copyWorker.test.mjs`
- Modify: `lib/model/stepToGlb.ts` (one comment line in the module comment)
- Modify (only if the fidelity check demands it): `copy-worker/cad_read.py`

**Interfaces:**
- Consumes: `buildGlbDocument(result: OcctResult)`, `buildWireframeDocument(wireframe)`, `stepToGlb(bytes, { locateFile, format })`, `STEP_TESSELLATION` from `lib/model/stepToGlb.ts`; `extractWireframe(text)` from `lib/model/stepWireframe.ts`; `PART_MARKER` from `lib/model/partTree.ts`; `occtFormatOf` from `lib/storageKeys.ts`; `cad_read.py` output (Task 3); `copy_core.convert` (Task 2).
- Produces: `build_glb.mjs` CLI `mesh <prefix> <out.glb>` (exit 0) and `wireframe <in.step> <out.glb>` (exit 0, or 3 = no curves), exports `EXIT_EMPTY`, `dumpToResult(meta, bin)`, `readDump(prefix)`, `buildMesh(prefix, out)`, `buildWireframe(stepPath, out): Promise<boolean>`. `fidelity.mjs` CLI `<originals-dir> <copies-dir>` (run from the repo root; exit 0 all ok, 1 any failure), exports `TRIANGLE_TOLERANCE = 0.05`, `treeOf(node)`, `sceneTree(doc)`, `measure(doc)`, `firstDifference(a, b)`, `compareOne(originalPath, copyPath)`.

- [ ] **Step 1: Write the failing tests**

Create `scripts/tests/copyWorker.test.mjs`:

```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { WebIO, Primitive } from '@gltf-transform/core';
import { buildGlbDocument, stepToGlb } from '../../lib/model/stepToGlb.ts';
import { EXIT_EMPTY, buildMesh, buildWireframe, dumpToResult } from '../../copy-worker/build_glb.mjs';
import { compareOne, firstDifference } from '../../copy-worker/fidelity.mjs';

const BUILD = path.join(process.cwd(), 'copy-worker/build_glb.mjs');
const WIRE = path.join(process.cwd(), 'copy-worker/tests/fixtures/wire.stp');
const CUBE = path.join(process.cwd(), 'node_modules/occt-import-js/test/testfiles/simple-basic-cube/cube.stp');
const locateFile = (p) => path.join(process.cwd(), 'node_modules/occt-import-js/dist/', p);
const tmp = () => mkdtempSync(path.join(tmpdir(), 'copyw-'));

/** A dump as cad_read.py writes it: one named, coloured triangle under an unnamed root. */
function writeDump(dir) {
  const pos = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]);
  const nrm = new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]);
  const idx = new Uint32Array([0, 1, 2]);
  const bin = Buffer.concat([Buffer.from(pos.buffer), Buffer.from(nrm.buffer), Buffer.from(idx.buffer)]);
  const meta = {
    root: { name: '', meshes: [], children: [{ name: 'tri', meshes: [0], children: [] }] },
    meshes: [{ name: 'tri', color: [0.5, 0.25, 1], nv: 3, ni: 3, pos: 0, nrm: 36, idx: 72 }],
  };
  writeFileSync(path.join(dir, 'dump.json'), JSON.stringify(meta));
  writeFileSync(path.join(dir, 'dump.bin'), bin);
  return { meta, bin, pos, nrm, idx };
}

test('a dump becomes exactly the GLB buildGlbDocument makes from the same result', async () => {
  const dir = tmp();
  const { meta, pos, nrm, idx } = writeDump(dir);
  await buildMesh(path.join(dir, 'dump'), path.join(dir, 'out.glb'));
  const direct = await buildGlbDocument({
    success: true,
    root: meta.root,
    meshes: [{ name: 'tri', color: [0.5, 0.25, 1], attributes: { position: { array: pos }, normal: { array: nrm } }, index: { array: idx }, brep_faces: [] }],
  });
  assert.deepEqual(new Uint8Array(readFileSync(path.join(dir, 'out.glb'))), direct);
});

test('dumpToResult reads views of the one buffer', () => {
  const dir = tmp();
  const { meta, bin } = writeDump(dir);
  const result = dumpToResult(meta, new Uint8Array(bin));
  assert.deepEqual(Array.from(result.meshes[0].attributes.position.array), [0, 0, 0, 1, 0, 0, 0, 1, 0]);
  assert.deepEqual(Array.from(result.meshes[0].index.array), [0, 1, 2]);
  assert.deepEqual(result.meshes[0].color, [0.5, 0.25, 1]);
});

test('a curve-only STEP becomes the browser fallback; a STEP without curves builds nothing', async () => {
  const dir = tmp();
  assert.equal(await buildWireframe(WIRE, path.join(dir, 'wire.glb')), true);
  const doc = await new WebIO().readBinary(new Uint8Array(readFileSync(path.join(dir, 'wire.glb'))));
  assert.equal(doc.getRoot().listMeshes()[0].listPrimitives()[0].getMode(), Primitive.Mode.LINE_STRIP);
  const empty = path.join(dir, 'empty.step');
  writeFileSync(empty, 'ISO-10303-21;\nHEADER;\nENDSEC;\nDATA;\nENDSEC;\nEND-ISO-10303-21;\n');
  assert.equal(await buildWireframe(empty, path.join(dir, 'none.glb')), false);
  assert.equal(existsSync(path.join(dir, 'none.glb')), false);
});

test('the CLI answers 3 for no curves and 64 for bad usage', () => {
  const dir = tmp();
  const empty = path.join(dir, 'empty.step');
  writeFileSync(empty, 'ISO-10303-21;\nHEADER;\nENDSEC;\nDATA;\nENDSEC;\nEND-ISO-10303-21;\n');
  assert.equal(spawnSync(process.execPath, [BUILD, 'wireframe', empty, path.join(dir, 'x.glb')]).status, EXIT_EMPTY);
  assert.equal(spawnSync(process.execPath, [BUILD, 'nonsense']).status, 64);
  assert.equal(spawnSync(process.execPath, [BUILD, 'wireframe', WIRE, path.join(dir, 'w.glb')]).status, 0);
});

test('the fidelity check passes the browser conversion against itself, and names the first tree difference', async () => {
  const dir = tmp();
  const glb = await stepToGlb(new Uint8Array(readFileSync(CUBE)), { locateFile });
  writeFileSync(path.join(dir, 'cube.stp.glb'), glb);
  const same = await compareOne(CUBE, path.join(dir, 'cube.stp.glb'));
  assert.equal(same.ok, true);
  assert.equal(same.tree, 'same');

  const doc = await new WebIO().readBinary(glb);
  doc.getRoot().listNodes()[0].setName('renamed');
  writeFileSync(path.join(dir, 'renamed.glb'), await new WebIO().writeBinary(doc));
  const different = await compareOne(CUBE, path.join(dir, 'renamed.glb'));
  assert.equal(different.ok, false);
  assert.match(different.tree, /renamed/);
  assert.equal(firstDifference([1, [2, 3]], [1, [2, 3]]), null);
  assert.match(firstDifference([1, [2, 3]], [1, [2, 4]]), /\/1\/1/);
});
```

- [ ] **Step 2: Run them to see them fail**

Run: `node --test scripts/tests/copyWorker.test.mjs`
Expected: FAIL — `Cannot find module '…/copy-worker/build_glb.mjs'`.

- [ ] **Step 3: Create `copy-worker/build_glb.mjs`**

```js
/**
 * The copy worker's GLB step (spec: docs/superpowers/specs/2026-12-13-step-server-copies-design.md).
 * Builds the copy with the app's OWN code, never a re-implementation: the same buildGlbDocument the
 * browser's STEPLoader runs, and for a curve-only STEP file the same wireframe fallback.
 *
 *   node build_glb.mjs mesh <prefix> <out.glb>         cad_read.py's <prefix>.json + .bin → GLB
 *   node build_glb.mjs wireframe <in.step> <out.glb>   the file's curves → GLB; exit 3 if it has none
 *
 * Runs under Node's own type stripping (Node 24 in the worker image; the app's Node locally), so it
 * imports the app's .ts files as they are. The worker image puts it and lib/model/ at the same
 * relative paths as here (copy-worker/app.py).
 */
import { closeSync, fstatSync, openSync, readFileSync, readSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { buildGlbDocument, buildWireframeDocument } from '../lib/model/stepToGlb.ts';
import { extractWireframe } from '../lib/model/stepWireframe.ts';

export const EXIT_EMPTY = 3;
const EXIT_USAGE = 64;

/** cad_read.py's table → the OcctResult shape buildGlbDocument takes. The arrays are views of one buffer. */
export function dumpToResult(meta, bin) {
  const { buffer, byteOffset } = bin;
  const f32 = (offset, count) => new Float32Array(buffer, byteOffset + offset, count);
  return {
    success: true,
    root: meta.root,
    meshes: meta.meshes.map((m) => ({
      name: m.name,
      ...(m.color ? { color: m.color } : {}),
      attributes: {
        position: { array: f32(m.pos, m.nv * 3) },
        ...(m.nv ? { normal: { array: f32(m.nrm, m.nv * 3) } } : {}),
      },
      index: { array: new Uint32Array(buffer, byteOffset + m.idx, m.ni) },
      brep_faces: [],
    })),
  };
}

/** <prefix>.json and <prefix>.bin. The binary is read in 1 GiB steps into a fresh, aligned buffer. */
export function readDump(prefix) {
  const meta = JSON.parse(readFileSync(`${prefix}.json`, 'utf8'));
  const fd = openSync(`${prefix}.bin`, 'r');
  try {
    const size = fstatSync(fd).size;
    const bin = new Uint8Array(size);
    for (let offset = 0; offset < size; ) {
      const read = readSync(fd, bin, offset, Math.min(1 << 30, size - offset), offset);
      if (read === 0) throw new Error(`${prefix}.bin ended early`);
      offset += read;
    }
    return { meta, bin };
  } finally {
    closeSync(fd);
  }
}

export async function buildMesh(prefix, out) {
  const { meta, bin } = readDump(prefix);
  writeFileSync(out, await buildGlbDocument(dumpToResult(meta, bin)));
}

/** The browser's curve-only fallback (stepToGlb): latin1, so any byte decodes. False, and no file, when there are no curves. */
export async function buildWireframe(stepPath, out) {
  const wireframe = extractWireframe(new TextDecoder('latin1').decode(readFileSync(stepPath)));
  if (!wireframe.polylines.length) return false;
  writeFileSync(out, await buildWireframeDocument(wireframe));
  return true;
}

async function main([mode, input, out]) {
  if (mode === 'mesh' && input && out) {
    await buildMesh(input, out);
    return 0;
  }
  if (mode === 'wireframe' && input && out) return (await buildWireframe(input, out)) ? 0 : EXIT_EMPTY;
  console.error('usage: build_glb.mjs mesh <prefix> <out.glb> | wireframe <in.step> <out.glb>');
  return EXIT_USAGE;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).then(
    (code) => {
      process.exitCode = code;
    },
    (err) => {
      console.error(err?.stack ?? err);
      process.exitCode = 1;
    }
  );
}
```

- [ ] **Step 4: Create `copy-worker/fidelity.mjs`**

```js
/**
 * The copy worker's fidelity gate (spec: "Fidelity gate"). For every STEP / IGES / BREP original in
 * <originals>, the browser's own conversion (stepToGlb with occt-import-js) is compared with the
 * worker's copy <copies>/<original name>.glb:
 *   - part tree: node names, nesting, order, part markers, primitives per node and their colours: IDENTICAL
 *   - bounding box: within the linear deflection, 3% of the average side
 *   - triangle count: within 5%
 * One JSON line per file, then a summary; exit 1 if any file fails. Run from the repo root:
 *   node copy-worker/fidelity.mjs <originals-dir> <copies-dir>
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { WebIO } from '@gltf-transform/core';
import { STEP_TESSELLATION, stepToGlb } from '../lib/model/stepToGlb.ts';
import { PART_MARKER } from '../lib/model/partTree.ts';
import { occtFormatOf } from '../lib/storageKeys.ts';

export const TRIANGLE_TOLERANCE = 0.05;
const TRIANGLES = 4;
const io = new WebIO();
const locateFile = (p) => path.join(process.cwd(), 'node_modules/occt-import-js/dist/', p);
const round = (v) => Math.round(v * 1000) / 1000;

/** Everything part keys and part colours depend on, in order. */
export function treeOf(node) {
  const mesh = node.getMesh();
  return {
    name: node.getName(),
    part: node.getExtras()?.[PART_MARKER] === true,
    primitives: mesh
      ? mesh.listPrimitives().map((p) => ({ mode: p.getMode(), color: p.getMaterial()?.getBaseColorFactor().map(round) ?? null }))
      : [],
    children: node.listChildren().map(treeOf),
  };
}

export function sceneTree(doc) {
  return doc.getRoot().listScenes()[0].listChildren().map(treeOf);
}

/** Triangles, and the box around every position. These GLBs carry no node transforms. */
export function measure(doc) {
  let triangles = 0;
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (const mesh of doc.getRoot().listMeshes()) {
    for (const p of mesh.listPrimitives()) {
      const position = p.getAttribute('POSITION');
      if (p.getMode() === TRIANGLES) triangles += (p.getIndices()?.getCount() ?? position?.getCount() ?? 0) / 3;
      const a = position?.getArray();
      if (!a) continue;
      for (let i = 0; i < a.length; i += 3) {
        for (let k = 0; k < 3; k++) {
          if (a[i + k] < min[k]) min[k] = a[i + k];
          if (a[i + k] > max[k]) max[k] = a[i + k];
        }
      }
    }
  }
  return { triangles, min, max };
}

/** Where two trees first differ, as a path and both values; null when they are the same. */
export function firstDifference(a, b, where = '') {
  if (JSON.stringify(a) === JSON.stringify(b)) return null;
  if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length !== b.length) return `${where || '/'}: ${a.length} vs ${b.length} entries`;
    for (let i = 0; i < a.length; i++) {
      const d = firstDifference(a[i], b[i], `${where}/${i}`);
      if (d) return d;
    }
  } else if (a && b && typeof a === 'object' && typeof b === 'object') {
    for (const k of Object.keys(a)) {
      const d = firstDifference(a[k], b[k], `${where}.${k}`);
      if (d) return d;
    }
  }
  return `${where || '/'}: ${JSON.stringify(a)?.slice(0, 120)} vs ${JSON.stringify(b)?.slice(0, 120)}`;
}

export async function compareOne(originalPath, copyPath) {
  const name = path.basename(originalPath);
  const format = occtFormatOf(name) ?? 'step';
  const browser = await io.readBinary(await stepToGlb(new Uint8Array(readFileSync(originalPath)), { locateFile, format }));
  const copy = await io.readBinary(new Uint8Array(readFileSync(copyPath)));
  const treeDifference = firstDifference(sceneTree(browser), sceneTree(copy));
  const b = measure(browser);
  const c = measure(copy);
  const side = (b.max[0] - b.min[0] + (b.max[1] - b.min[1]) + (b.max[2] - b.min[2])) / 3;
  const tolerance = side * STEP_TESSELLATION.linearDeflection;
  const bboxDelta = Math.max(...[0, 1, 2].flatMap((k) => [Math.abs(b.min[k] - c.min[k]), Math.abs(b.max[k] - c.max[k])]));
  const triangleChange = b.triangles ? Math.abs(c.triangles - b.triangles) / b.triangles : c.triangles ? 1 : 0;
  return {
    file: name,
    ok: treeDifference === null && bboxDelta <= tolerance && triangleChange <= TRIANGLE_TOLERANCE,
    tree: treeDifference ?? 'same',
    browserTriangles: b.triangles,
    copyTriangles: c.triangles,
    triangleChangePct: Number((triangleChange * 100).toFixed(2)),
    bboxDelta: Number(bboxDelta.toPrecision(4)),
    tolerance: Number(tolerance.toPrecision(4)),
  };
}

async function main([originals, copies]) {
  if (!originals || !copies) {
    console.error('usage (from the repo root): node copy-worker/fidelity.mjs <originals-dir> <copies-dir>');
    return 64;
  }
  let failed = 0;
  for (const name of readdirSync(originals).sort()) {
    if (!occtFormatOf(name)) continue;
    const copy = path.join(copies, `${name}.glb`);
    let result;
    if (!existsSync(copy)) {
      result = { file: name, ok: false, tree: 'no copy' };
    } else {
      try {
        result = await compareOne(path.join(originals, name), copy);
      } catch (err) {
        result = { file: name, ok: false, error: String(err?.message ?? err) };
      }
    }
    if (!result.ok) failed++;
    console.log(JSON.stringify(result));
  }
  console.log(JSON.stringify({ summary: true, failed }));
  return failed ? 1 : 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).then((code) => {
    process.exitCode = code;
  });
}
```

- [ ] **Step 5: Add the redeploy note to `lib/model/stepToGlb.ts`**

In the module comment at the top of the file (the block starting `STEP, IGES and BREP → GLB, and the only module in the codebase that knows OpenCascade exists.`), add one paragraph at its end:

```ts
 *
 * The copy worker (copy-worker/, on Modal) runs buildGlbDocument and the wireframe fallback too, from
 * a copy of this file taken when the worker is deployed: redeploy the worker after changing this
 * file, lib/model/stepWireframe.ts or lib/model/partTree.ts, or its copies will drift from the browser's.
```

- [ ] **Step 6: Run the tests to see them pass**

Run: `node --test scripts/tests/copyWorker.test.mjs`
Expected: PASS, 5 tests.

- [ ] **Step 7: Assemble the fidelity samples**

```bash
S=/private/tmp/claude-501/s/420706267724/scratchpad
O=$S/fidelity/originals
mkdir -p "$O" "$S/fidelity/local"
T=node_modules/occt-import-js/test/testfiles
cp "$T/simple-basic-cube/cube.stp" "$O/simple-cube.stp"
cp "$T/cube-fcstd/cube.step" "$O/fcstd-cube.step"
cp "$T/rounded-cube/rounded-cube.step" "$T/conical-surface/conical-surface.step" "$O/"
cp "$T/cube-units/cube-m.step" "$T/cube-units/cube-in.step" "$T/cube-units/cube-mm.step" "$O/"
cp "$T/cax-if/as1_pe_203.stp" "$T/cax-if/dm1-id-214.stp" "$T/cax-if/as1-oc-214.stp" "$T/cax-if/io1-cm-214.stp" "$T/cax-if/sg1-c5-214.stp" "$O/"
cp "$T/cube-10x10mm/Cube 10x10.igs" "$O/cube-10x10.igs"
cp "$T/cax-if-brep/as1_pe_203.brep" "$O/as1_pe_203.brep"
cp copy-worker/tests/fixtures/wire.stp "$O/wire.stp"
cp /Users/user/Desktop/stiko-cad-samples/step-reference/*.stp "$O/"
ls "$O" | wc -l
```

Expected: `26` (14 occt-import-js test files, the curve-only fixture, 11 NIST files).

- [ ] **Step 8: Make the copies locally and run the fidelity check**

```bash
S=/private/tmp/claude-501/s/420706267724/scratchpad
$S/copyw-venv/bin/python - <<'EOF'
import shutil, sys, tempfile
from pathlib import Path
sys.path[:0] = ['copy-worker', 'cad-worker']
import copy_core
S = Path('/private/tmp/claude-501/s/420706267724/scratchpad/fidelity')
for src in sorted((S / 'originals').iterdir()):
    with tempfile.TemporaryDirectory() as d:
        inp = Path(d) / ('input' + copy_core.input_suffix(src.name))
        shutil.copy(src, inp)
        glb = Path(d) / 'copy.glb'
        try:
            copy_core.convert(inp, Path(d), glb)
            shutil.copy(glb, S / 'local' / (src.name + '.glb'))
            print('ok', src.name)
        except Exception as e:
            print('FAILED', src.name, repr(e))
EOF
node copy-worker/fidelity.mjs $S/fidelity/originals $S/fidelity/local
```

Expected: 26 `ok` lines from Python, then 26 JSON lines with `"ok":true` and `{"summary":true,"failed":0}`; exit 0.

**If any file fails:** this is the judgment part of the task. A `tree` difference means `cad_read.py` does not walk the document the way occt-import-js does: read the matching code in `node_modules/occt-import-js/occt-import-js/src/` (`importer-xcaf.cpp`, `importer-utils.cpp`, `importer-brep.cpp` for BREP), change `cad_read.py` to match it, re-run Task 3's tests and this step. A bounding-box or triangle failure with an identical tree means the OCCT build meshes differently: record the numbers and report DONE_WITH_CONCERNS with them rather than loosening the tolerances. Never edit `fidelity.mjs` tolerances or the app's `lib/model/` code to make a file pass.

- [ ] **Step 9: Run the full suite**

Run: `npm test 2>&1 | grep -E "^ℹ (tests|pass|fail)"`
Expected: `fail 0`.

- [ ] **Step 10: Commit**

```bash
git add copy-worker/build_glb.mjs copy-worker/fidelity.mjs scripts/tests/copyWorker.test.mjs lib/model/stepToGlb.ts
git commit -m "feat(copy-worker): build copies with the app's own GLB builder, and check them against the browser's

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

(Add `copy-worker/cad_read.py` to the `git add` too if Step 8 changed it.)

---

### Task 4b: The browser's own converter first (decided 2026-12-14)

The local fidelity check in Task 4 found that OpenCascade 7.8, 7.9 and 8.0 fail to mesh one face of `conical-surface.step` (286 browser triangles, 208 server). That covers every cadquery-ocp build for Python 3.12. The browser's occt-import-js 0.0.23 is built on OpenCascade 7.6.1, and it meshes that face.

The user decided the worker first runs **the browser's own converter**: `stepToGlb` from `lib/model/stepToGlb.ts`, which is occt-import-js 0.0.23 in WASM, the exact code the browser runs. The OCP reader (Tasks 3-4) is used only when that fails. A failure of the browser's converter is never a verdict: the OCP route decides. See the spec's "Amendment, 2026-12-14".

New limits: the browser's converter gets 180 s, the Modal job limit becomes 1500 s (Task 5), and a claim goes stale after 30 minutes.

**Files:**
- Modify: `lib/serverCopy.ts` (`COPY_CLAIM_STALE_MS`), `scripts/tests/serverCopy.test.mjs`
- Modify: `copy-worker/build_glb.mjs` (new `browser` mode), `scripts/tests/copyWorker.test.mjs`
- Modify: `copy-worker/copy_core.py` (`run_browser`; `convert` tries it first and returns which route made the copy), `copy-worker/tests/test_copy_core.py`
- Modify: `lib/model/stepToGlb.ts` (one comment sentence)

**Interfaces:**
- Consumes: `stepToGlb(bytes, { locateFile, format })` (`lib/model/stepToGlb.ts`). It handles a curve-only STEP file itself, and throws when it cannot convert.
- Produces:
  - `build_glb.mjs browser <input.step|input.iges|input.brep> <out.glb>`: exit 0 when written; exit 4 (`EXIT_BROWSER_FAILED`) when the browser's converter failed for any reason, writing no file. Exports `EXIT_BROWSER_FAILED` and `buildBrowser(input, out): Promise<boolean>`.
  - `copy_core.BROWSER_TIMEOUT_S = 180` and `copy_core.BROWSER_FAILED = 4`.
  - `copy_core.run_browser(src, glb, run=subprocess.run, node=NODE) -> bool`.
  - `copy_core.convert(src, workdir, glb, run=subprocess.run, use_browser=True) -> 'browser' | 'ocp'`. `use_browser=False` is for the fidelity gate only.
  - `COPY_CLAIM_STALE_MS = 30 * 60_000`.

- [ ] **Step 1: The claim's new staleness (test first)**

In `scripts/tests/serverCopy.test.mjs`, change `assert.equal(COPY_CLAIM_STALE_MS, 1_200_000);` to `assert.equal(COPY_CLAIM_STALE_MS, 1_800_000);` and run `node --test scripts/tests/serverCopy.test.mjs` (expected: 1 failure). Then in `lib/serverCopy.ts` replace the constant and its comment with:

```ts
/** The worker gives up at 25 minutes (copy-worker/app.py, timeout=1500): a claim older than 30 belongs to a job that died. */
export const COPY_CLAIM_STALE_MS = 30 * 60_000;
```

Run it again (expected: pass). The other copy-claim tests use `COPY_CLAIM_STALE_MS` itself and need no change.

- [ ] **Step 2: Write the failing build tests**

In `scripts/tests/copyWorker.test.mjs`:
- add `EXIT_BROWSER_FAILED` and `buildBrowser` to the import from `'../../copy-worker/build_glb.mjs'`;
- add `const IGES = path.join(process.cwd(), 'node_modules/occt-import-js/test/testfiles/cube-10x10mm/Cube 10x10.igs');` beside `CUBE`;
- append these tests. The last two make the gate's bounding-box and triangle checks fail on purpose: until now only the tree check was ever shown to fail.

```js
test("browser mode is the browser's own conversion, byte for byte", async () => {
  const dir = tmp();
  const input = path.join(dir, 'input.step');
  writeFileSync(input, readFileSync(CUBE));
  assert.equal(await buildBrowser(input, path.join(dir, 'out.glb')), true);
  const direct = await stepToGlb(new Uint8Array(readFileSync(CUBE)), { locateFile });
  assert.deepEqual(new Uint8Array(readFileSync(path.join(dir, 'out.glb'))), direct);
});

test("browser mode keeps the browser's curve-only fallback, and fails without writing a file", async () => {
  const dir = tmp();
  const wire = path.join(dir, 'input.step');
  writeFileSync(wire, readFileSync(WIRE));
  assert.equal(await buildBrowser(wire, path.join(dir, 'wire.glb')), true);
  const doc = await new WebIO().readBinary(new Uint8Array(readFileSync(path.join(dir, 'wire.glb'))));
  assert.equal(doc.getRoot().listMeshes()[0].listPrimitives()[0].getMode(), Primitive.Mode.LINE_STRIP);
  const junk = path.join(dir, 'junk.step');
  writeFileSync(junk, 'not a step file');
  assert.equal(await buildBrowser(junk, path.join(dir, 'junk.glb')), false);
  assert.equal(existsSync(path.join(dir, 'junk.glb')), false);
});

test('the browser-mode CLI answers 0, or 4 when the browser converter fails', () => {
  const dir = tmp();
  const iges = path.join(dir, 'input.iges');
  writeFileSync(iges, readFileSync(IGES));
  assert.equal(spawnSync(process.execPath, [BUILD, 'browser', iges, path.join(dir, 'i.glb')]).status, 0);
  const junk = path.join(dir, 'input.brep');
  writeFileSync(junk, 'not a brep file');
  assert.equal(spawnSync(process.execPath, [BUILD, 'browser', junk, path.join(dir, 'j.glb')]).status, EXIT_BROWSER_FAILED);
});

test('the fidelity check fails a copy that moved, and one that lost triangles', async () => {
  const dir = tmp();
  const glb = await stepToGlb(new Uint8Array(readFileSync(CUBE)), { locateFile });

  const moved = await new WebIO().readBinary(glb);
  for (const mesh of moved.getRoot().listMeshes()) {
    for (const p of mesh.listPrimitives()) {
      const a = p.getAttribute('POSITION').getArray().slice();
      for (let i = 0; i < a.length; i += 3) a[i] += 1000;
      p.getAttribute('POSITION').setArray(a);
    }
  }
  writeFileSync(path.join(dir, 'moved.glb'), await new WebIO().writeBinary(moved));
  const m = await compareOne(CUBE, path.join(dir, 'moved.glb'));
  assert.equal(m.tree, 'same');
  assert.equal(m.ok, false);
  assert.ok(m.bboxDelta > m.tolerance);

  const thinned = await new WebIO().readBinary(glb);
  const indices = thinned.getRoot().listMeshes()[0].listPrimitives()[0].getIndices();
  indices.setArray(indices.getArray().slice(0, indices.getCount() - 6));
  writeFileSync(path.join(dir, 'thinned.glb'), await new WebIO().writeBinary(thinned));
  const t = await compareOne(CUBE, path.join(dir, 'thinned.glb'));
  assert.equal(t.tree, 'same');
  assert.equal(t.ok, false);
  assert.ok(t.triangleChangePct > 5);
});
```

(The cube has 12 triangles, so dropping 2 is a 16.7% change. All its positions shift by 1000 mm on x, far beyond 3% of its side.)

Run: `node --test scripts/tests/copyWorker.test.mjs`
Expected: the three browser-mode tests fail (`buildBrowser` / `EXIT_BROWSER_FAILED` are not exported). The fidelity test passes already; it pins existing behaviour.

- [ ] **Step 3: Add the browser mode to `copy-worker/build_glb.mjs`**

Imports become:

```js
import { closeSync, fstatSync, openSync, readFileSync, readSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { buildGlbDocument, buildWireframeDocument, stepToGlb } from '../lib/model/stepToGlb.ts';
import { extractWireframe } from '../lib/model/stepWireframe.ts';
```

After `const EXIT_USAGE = 64;` add:

```js
/** browser mode: the browser's own converter could not make the copy (copy_core then uses the OCP reader). */
export const EXIT_BROWSER_FAILED = 4;
const FORMAT_BY_SUFFIX = { '.step': 'step', '.iges': 'iges', '.brep': 'brep' };
// occt-import-js.wasm sits beside its JS, wherever node_modules is: the repo locally, /root/app in the worker image.
const OCCT_DIST = path.dirname(createRequire(import.meta.url).resolve('occt-import-js'));
```

Before `async function main`, add:

```js
/**
 * The browser's own conversion: stepToGlb, i.e. occt-import-js 0.0.23 in WASM (OpenCascade 7.6.1, 2 GiB
 * memory), its tessellation and its curve-only fallback. So a copy of any file the browser can open is
 * exactly what the browser makes. copy_core saves the input as input.step / .iges / .brep, so the suffix
 * names the reader. False, and no file, when the converter fails for any reason: never a verdict.
 */
export async function buildBrowser(input, out) {
  const format = FORMAT_BY_SUFFIX[path.extname(input).toLowerCase()];
  if (!format) throw new Error(`not an input.step, .iges or .brep file: ${input}`);
  let glb;
  try {
    glb = await stepToGlb(new Uint8Array(readFileSync(input)), { locateFile: (p) => path.join(OCCT_DIST, p), format });
  } catch (err) {
    console.error(`the browser converter failed: ${err?.message ?? err}`);
    return false;
  }
  writeFileSync(out, glb);
  return true;
}
```

In `main`, before the usage line, add:

```js
  if (mode === 'browser' && input && out) return (await buildBrowser(input, out)) ? 0 : EXIT_BROWSER_FAILED;
```

Add `| browser <input.step|.iges|.brep> <out.glb>` to the usage string. Add a line to the module comment's command list:

```
 *   node build_glb.mjs browser <input> <out.glb>        the browser's own converter; exit 4 if it fails
```

Run: `node --test scripts/tests/copyWorker.test.mjs`
Expected: PASS, 9 tests.

- [ ] **Step 4: Write the failing copy-job tests**

In `copy-worker/tests/test_copy_core.py`, replace `runner` with:

```python
def runner(read_rc=0, build_rc=0, write_glb=GLB, calls=None, browser_rc=4):
    """A fake subprocess.run. build_glb.mjs browser answers browser_rc ('timeout' raises; 0 writes the GLB);
    cad_read.py answers read_rc; build_glb.mjs mesh / wireframe answers build_rc and, on 0, writes the GLB.
    browser_rc defaults to 4 (the browser converter failed), so the OCP route runs."""
    def run(cmd, **kw):
        if calls is not None:
            calls.append(cmd)
        if cmd[1].endswith('cad_read.py'):
            return R(read_rc)
        rc = browser_rc if cmd[2] == 'browser' else build_rc
        if rc == 'timeout':
            raise subprocess.TimeoutExpired(cmd=cmd, timeout=kw.get('timeout'))
        if rc == 0 and write_glb is not None:
            Path(cmd[-1]).write_bytes(write_glb)
        return R(rc)
    return run
```

Update the existing `convert` tests for the browser attempt that now comes first:
- `test_surfaces_are_built_into_the_copy`:
  - names `['build_glb.mjs', 'cad_read.py', 'build_glb.mjs']`;
  - `calls[0][2:] == ['browser', str(tmp_path / 'input.step'), str(tmp_path / 'copy.glb')]`;
  - `calls[2][2:] == ['mesh', …]` (was `calls[1]`);
  - assert `convert(...)` returns `'ocp'`.
- `test_a_step_file_without_surfaces_falls_back_to_its_curves`: `calls[2][2:]` (was `calls[1]`).
- `test_iges_and_brep_have_no_curve_fallback`: `len(calls) == 2` (was 1).

In `test_the_caps_are_the_specs` add `assert copy_core.BROWSER_TIMEOUT_S == 180`. Then append:

```python
def test_the_browser_converter_makes_the_copy_when_it_can(tmp_path):
    calls = []
    made = copy_core.convert(tmp_path / 'input.step', tmp_path, tmp_path / 'copy.glb', run=runner(browser_rc=0, calls=calls))
    assert made == 'browser'
    assert [c[2:] for c in calls] == [['browser', str(tmp_path / 'input.step'), str(tmp_path / 'copy.glb')]]


@pytest.mark.parametrize('browser_rc', [4, 1, -9, 'timeout'])
def test_any_browser_failure_hands_over_to_the_ocp_reader(tmp_path, browser_rc):
    calls = []
    made = copy_core.convert(tmp_path / 'input.iges', tmp_path, tmp_path / 'copy.glb', run=runner(browser_rc=browser_rc, calls=calls))
    assert made == 'ocp'
    assert [name_of(c) for c in calls] == ['build_glb.mjs', 'cad_read.py', 'build_glb.mjs']


def test_a_failed_browser_attempt_leaves_no_file_behind(tmp_path):
    glb = tmp_path / 'copy.glb'
    glb.write_bytes(b'half a file')
    assert copy_core.run_browser(tmp_path / 'input.step', glb, run=runner(browser_rc=1)) is False
    assert not glb.exists()


def test_the_browser_attempt_has_its_time_limit(tmp_path):
    seen = []

    def run(cmd, **kw):
        seen.append(kw.get('timeout'))
        return R(4)
    copy_core.run_browser(tmp_path / 'input.step', tmp_path / 'copy.glb', run=run)
    assert seen == [180]


def test_a_browser_copy_that_is_not_a_glb_is_a_verdict(tmp_path):
    with pytest.raises(JobFailed, match='bad_glb'):
        copy_core.convert(tmp_path / 'input.step', tmp_path, tmp_path / 'copy.glb', run=runner(browser_rc=0, write_glb=b'nope'))


def test_the_ocp_route_can_be_forced_for_the_fidelity_gate(tmp_path):
    calls = []
    made = copy_core.convert(tmp_path / 'input.step', tmp_path, tmp_path / 'copy.glb', run=runner(browser_rc=0, calls=calls), use_browser=False)
    assert made == 'ocp'
    assert name_of(calls[0]) == 'cad_read.py'
```

Run: `$V/bin/python -m pytest -q copy-worker/tests/test_copy_core.py`
Expected: failures (`BROWSER_TIMEOUT_S`, `run_browser` and the `use_browser` keyword don't exist; the updated call lists no longer match).

- [ ] **Step 5: Run the browser's converter first in `copy-worker/copy_core.py`**

In the module docstring:
- replace "read it with Python OCP the way occt-import-js does in the browser (cad_read.py), build the GLB with the app's own builder (build_glb.mjs)" with "convert it with the browser's own converter (build_glb.mjs browser: occt-import-js in Node), or, when that cannot, read it with Python OCP the way occt-import-js does (cad_read.py) and build the GLB with the app's own builder (build_glb.mjs)";
- change "the claim goes stale after 20 minutes" to "the claim goes stale after 30 minutes".

After `BUILD_EMPTY = 3` add:

```python
# build_glb.mjs browser exit code: the browser's own converter could not make the copy
BROWSER_FAILED = 4
# The viewer gives up on its own conversion after 120 s; here the same converter gets 3 minutes before the
# OCP reader takes over. Spec amendment 2026-12-14.
BROWSER_TIMEOUT_S = 180
```

Before `def convert` add:

```python
def run_browser(src, glb, run=subprocess.run, node=NODE):
    """build_glb.mjs browser: the browser's own converter (occt-import-js 0.0.23, OpenCascade 7.6.1), so a
    copy of any file the browser can open is exactly the browser's. True when it made the copy. Never a
    verdict: whatever stops it (too big for its 2 GiB WASM memory, too slow, unreadable, a crash), the OCP
    reader decides."""
    cmd = [node, str(BUILD_SCRIPT), 'browser', str(src), str(glb)]
    try:
        p = run(cmd, capture_output=True, text=True, timeout=BROWSER_TIMEOUT_S)
    except subprocess.TimeoutExpired:
        reason = f'over {BROWSER_TIMEOUT_S} s'
    else:
        if p.returncode == 0:
            return True
        reason = f'exit {p.returncode}: ' + (p.stderr or '').strip()[-300:]
    Path(glb).unlink(missing_ok=True)
    print(f'copy-worker: the browser converter did not make the copy ({reason}); using the OCP reader', file=sys.stderr)
    return False
```

Replace `convert` with:

```python
def convert(src, workdir, glb, run=subprocess.run, use_browser=True):
    """src → glb. First the browser's own converter (run_browser). When it cannot, the OCP reader, the way the
    browser's STEPLoader would (stepToGlb in lib/model/stepToGlb.ts): the surfaces if there are any; for a STEP
    file without them, its curves; otherwise a verdict. Returns which route made the copy: 'browser' or 'ocp'.
    use_browser=False forces the OCP route, for the fidelity gate only."""
    if use_browser and run_browser(src, glb, run=run):
        check_glb(glb)
        return 'browser'
    prefix = Path(workdir) / 'dump'
    read = run_read(src, prefix, run=run)
    if read == READ_OK:
        if run_build(['mesh', prefix, glb], run=run) != 0:
            raise RuntimeError('build_glb.mjs found nothing in a dump that has meshes')
    else:
        reason = 'unreadable' if read == READ_UNREADABLE else 'no displayable geometry'
        if Path(src).suffix != '.step' or run_build(['wireframe', src, glb], run=run) == BUILD_EMPTY:
            raise JobFailed(reason)
    check_glb(glb)
    return 'ocp'
```

`process_job` is unchanged: it ignores the return value.

Run: `$V/bin/python -m pytest -q cad-worker/tests/test_worker_core.py copy-worker/tests`
Expected: all pass.

- [ ] **Step 6: The redeploy note names occt-import-js too**

In `lib/model/stepToGlb.ts`, the paragraph Task 4 added ends "…or its copies will drift from the browser's." After that sentence, add: "The worker also runs this file's stepToGlb itself, with the occt-import-js version pinned in copy-worker/app.py: change that pin whenever package.json's occt-import-js changes."

- [ ] **Step 7: Run everything and re-run the local fidelity check**

```bash
npm test 2>&1 | grep -E "^ℹ (tests|pass|fail)"
$V/bin/python -m pytest -q cad-worker/tests/test_worker_core.py copy-worker/tests
S=/private/tmp/claude-501/s/420706267724/scratchpad
rm -rf $S/fidelity/local && mkdir -p $S/fidelity/local
$S/copyw-venv/bin/python - <<'PY'
import shutil, sys, tempfile
from pathlib import Path
sys.path[:0] = ['copy-worker', 'cad-worker']
import copy_core
S = Path('/private/tmp/claude-501/s/420706267724/scratchpad/fidelity')
for src in sorted((S / 'originals').iterdir()):
    with tempfile.TemporaryDirectory() as d:
        inp = Path(d) / ('input' + copy_core.input_suffix(src.name))
        shutil.copy(src, inp)
        glb = Path(d) / 'copy.glb'
        try:
            made = copy_core.convert(inp, Path(d), glb)
            shutil.copy(glb, S / 'local' / (src.name + '.glb'))
            print('ok', made, src.name)
        except Exception as e:
            print('FAILED', src.name, repr(e))
PY
node copy-worker/fidelity.mjs $S/fidelity/originals $S/fidelity/local | tail -3
```

Expected:
- `fail 0` for both suites;
- 26 `ok browser …` lines;
- `{"summary":true,"failed":0}`, so `conical-surface.step` now passes because the browser's converter made its copy.

- [ ] **Step 8: Commit**

```bash
git add lib/serverCopy.ts scripts/tests/serverCopy.test.mjs copy-worker/build_glb.mjs scripts/tests/copyWorker.test.mjs copy-worker/copy_core.py copy-worker/tests/test_copy_core.py lib/model/stepToGlb.ts
git commit -m "feat(copy-worker): make copies with the browser's own converter first

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 5: The Modal app, its runbook, and the fidelity gate on Modal

**Files:**
- Create: `copy-worker/app.py`
- Create: `copy-worker/README.md`

**Interfaces:**
- Consumes: `copy_core.process_job`, `copy_core.validate_job`, `copy_core.convert`, `copy_core.input_suffix`, `copy_core.JobFailed` (Task 2); `cad_read.py`, `build_glb.mjs`, `fidelity.mjs` (Tasks 3, 4); `worker_core.parse_hosts`, `worker_core.Refused`.
- Produces: Modal app `stiko-copy-worker` with web endpoint `start` (POST, `X-Worker-Secret`, body = the 7 job fields, answers `{ callId }`), `copy_job`, `copy_bytes`, local entrypoint `fidelity`. After a deploy the start URL is `https://hello-63953--stiko-copy-worker-start.us-east.modal.run` (Modal's naming for workspace `hello-63953`; the deploy output is authoritative).

- [ ] **Step 1: Create `copy-worker/app.py`**

```python
"""Stiko copy worker on Modal: STEP / IGES / BREP files -> their viewing copy (GLB), on CPUs.

Spec: docs/superpowers/specs/2026-12-13-step-server-copies-design.md. The NVIDIA CAD worker
(cad-worker/, app stiko-cad-worker) is a separate app; nothing here touches it.

Deploy (from the repo root):    modal deploy copy-worker/app.py
Fidelity gate (ephemeral app):  modal run copy-worker/app.py::fidelity --samples DIR --out DIR [--ocp-only]
See README.md for the secret, the runbook and the gate.
"""
import os
import sys
import tempfile
import time
from pathlib import Path

import modal

try:
    import fastapi
except ImportError:  # the copy image has no fastapi; only the web image serves requests
    fastapi = None

HERE = Path(__file__).resolve().parent
REPO = HERE.parent
APP_DIR = '/root/app'
WORK = f'{APP_DIR}/copy-worker'
NODE = 'v24.24.0'
NODE_DIR = f'/opt/node-{NODE}-linux-x64'

secret = modal.Secret.from_name('stiko-copy-worker')

# The copy image: Node for the browser's own converter (occt-import-js, the version in package.json) and
# the app's GLB builder; Python OCP for files that converter cannot open. build_glb.mjs and the app's
# lib/model/ files sit at the same relative paths as in the repo, so its imports resolve the same way
# here as on a laptop. The lib/ files are copied at deploy time: redeploy after changing them, and change
# the occt-import-js pin below whenever package.json's changes.
copy_image = (
    modal.Image.debian_slim(python_version='3.12')
    .apt_install('curl', 'xz-utils', 'libgl1', 'libglu1-mesa', 'libxrender1', 'libxext6', 'libx11-6', 'libxi6',
                 'libxcursor1', 'libxft2', 'libxinerama1')
    .run_commands(
        f'curl -fsSL https://nodejs.org/dist/{NODE}/node-{NODE}-linux-x64.tar.xz | tar -xJ -C /opt',
        f'ln -s {NODE_DIR}/bin/node /usr/local/bin/node',
        f'mkdir -p {APP_DIR} && echo \'{{"type":"module","private":true}}\' > {APP_DIR}/package.json',
        f'cd {APP_DIR} && {NODE_DIR}/bin/npm install --no-audit --no-fund @gltf-transform/core@4.4.2 three@0.169.0 occt-import-js@0.0.23',
    )
    .uv_pip_install('cadquery-ocp==8.0.1.1.0', 'numpy==2.5.5')
    .add_local_file(REPO / 'lib' / 'model' / 'stepToGlb.ts', f'{APP_DIR}/lib/model/stepToGlb.ts')
    .add_local_file(REPO / 'lib' / 'model' / 'stepWireframe.ts', f'{APP_DIR}/lib/model/stepWireframe.ts')
    .add_local_file(REPO / 'lib' / 'model' / 'partTree.ts', f'{APP_DIR}/lib/model/partTree.ts')
    .add_local_file(HERE / 'build_glb.mjs', f'{WORK}/build_glb.mjs')
    .add_local_file(HERE / 'cad_read.py', f'{WORK}/cad_read.py')
    .add_local_file(HERE / 'copy_core.py', f'{WORK}/copy_core.py')
    .add_local_file(REPO / 'cad-worker' / 'worker_core.py', f'{WORK}/worker_core.py')
)
web_image = (
    modal.Image.debian_slim(python_version='3.12')
    .uv_pip_install('fastapi[standard]==0.146.0')
    .add_local_file(HERE / 'copy_core.py', f'{WORK}/copy_core.py')
    .add_local_file(REPO / 'cad-worker' / 'worker_core.py', f'{WORK}/worker_core.py')
)

app = modal.App('stiko-copy-worker')


def _core():
    if WORK not in sys.path:
        sys.path.insert(0, WORK)
    import copy_core
    return copy_core


# No secrets here: this container parses untrusted files and process_job never reads the environment.
# max_containers bounds a burst of spend; at 2 cores / 32 GiB a container costs about $0.35 an hour.
# 1500 s covers the browser attempt (180), the OCP read (720), the build (240) and the PUT (600) of a
# file that needs them all; a claim goes stale at 30 minutes (lib/serverCopy.ts).
@app.function(image=copy_image, cpu=2.0, memory=32768, timeout=1500, retries=0, max_containers=4)
def copy_job(job: dict):
    copy_core = _core()
    with tempfile.TemporaryDirectory() as d:
        return copy_core.process_job(job, Path(d))


@app.function(image=web_image, secrets=[secret])
@modal.fastapi_endpoint(method='POST')
async def start(request: 'fastapi.Request'):
    import hmac

    from fastapi.responses import JSONResponse

    copy_core = _core()
    worker_core = copy_core.worker_core
    expected = os.environ.get('COPY_WORKER_SECRET', '')
    given = request.headers.get('x-worker-secret', '')
    if not expected or not hmac.compare_digest(given.encode(), expected.encode()):
        return JSONResponse({'error': 'unauthorized'}, status_code=401)
    try:
        body = await request.json()
    except Exception:  # noqa: BLE001
        return JSONResponse({'error': 'body must be JSON'}, status_code=400)
    try:
        job = copy_core.validate_job(
            body,
            worker_core.parse_hosts(os.environ.get('WORKER_STORAGE_HOSTS', '.r2.cloudflarestorage.com')),
            worker_core.parse_hosts(os.environ.get('WORKER_CALLBACK_HOSTS', '')),
        )
    except worker_core.Refused as e:
        return JSONResponse({'error': e.reason}, status_code=e.status)
    try:
        call = await copy_job.spawn.aio(job)
    except Exception as e:  # noqa: BLE001
        print(f'copy-worker: spawn failed: {e!r}')
        return JSONResponse({'error': 'spawn failed'}, status_code=503)
    return {'callId': call.object_id}


@app.function(image=copy_image, cpu=2.0, memory=32768, timeout=1500)
def copy_bytes(name: str, data: bytes, use_browser: bool = True) -> dict:
    """The fidelity gate only: the same conversion as copy_job, on bytes, with no storage or callback.
    use_browser=False forces the OCP route, so the gate can check it too. 'path' says which route made the copy."""
    copy_core = _core()
    suffix = copy_core.input_suffix(name)
    if suffix is None:
        return {'name': name, 'error': 'not a STEP, IGES or BREP file'}
    with tempfile.TemporaryDirectory() as d:
        src, glb = Path(d) / ('input' + suffix), Path(d) / 'copy.glb'
        src.write_bytes(data)
        t = time.time()
        try:
            path = copy_core.convert(src, Path(d), glb, use_browser=use_browser)
        except copy_core.JobFailed as e:
            return {'name': name, 'error': str(e)}
        return {'name': name, 'path': path, 'seconds': round(time.time() - t, 2), 'glb': glb.read_bytes()}


@app.local_entrypoint()
def fidelity(samples: str, out: str, ocp_only: bool = False):
    """Copies every STEP / IGES / BREP file directly in `samples` to out/<name>.glb, for copy-worker/fidelity.mjs.
    --ocp-only skips the browser's converter, to check the OCP route on the same files."""
    sys.path[:0] = [str(HERE), str(REPO / 'cad-worker')]
    import copy_core

    out_dir = Path(out)
    out_dir.mkdir(parents=True, exist_ok=True)
    files = sorted(p for p in Path(samples).iterdir() if p.is_file() and copy_core.input_suffix(p.name))
    for r in copy_bytes.starmap([(p.name, p.read_bytes(), not ocp_only) for p in files]):
        glb = r.pop('glb', None)
        if glb:
            (out_dir / (r['name'] + '.glb')).write_bytes(glb)
        print(r)
```

- [ ] **Step 2: Check it parses**

Run: `$V/bin/python -c "import ast; ast.parse(open('copy-worker/app.py').read()); print('ok')"`
Expected: `ok`.

- [ ] **Step 3: Create `copy-worker/README.md`**

````markdown
# Copy worker

Makes the viewing copy (a GLB) of every STEP, IGES and BREP file, on CPUs, so no browser has to
convert those files on every open. Spec: `docs/superpowers/specs/2026-12-13-step-server-copies-design.md`.

The NVIDIA CAD worker (`cad-worker/`, Modal app `stiko-cad-worker`) is a different app. Deploying this
one never touches it.

## How a copy is made

1. Stiko's start route (`app/api/files/[id]/server-copy/route.ts`) claims the file and calls `start` with
   presigned URLs and an HMAC token.
2. `copy_job` downloads the file (at most 520 MiB) and runs `build_glb.mjs browser`: the browser's own
   converter (`stepToGlb`, occt-import-js 0.0.23 in Node), with its curve-only fallback. So the copy of
   any file a browser can open is exactly what that browser would have made.
3. Only when that fails (too big for its 2 GiB WASM memory, over 3 minutes, or any error) does the job
   run `cad_read.py`, which reads the file with Python OCP the way occt-import-js does, using the
   browser's tessellation settings. `build_glb.mjs` then builds the GLB with the app's own
   `buildGlbDocument`; a STEP file with no surfaces gets the browser's curve-only fallback instead.
   OCP is a newer OpenCascade (8.0, the browser's is 7.6.1): on rare surfaces it meshes differently.
4. The GLB (at most 400 MiB) is PUT to storage, and the result is POSTed to
   `/api/conversions/copy-callback`. That route attaches the GLB as `converted_storage_key`.

How failures are handled:
- **Verdicts on the file** (too large, unreadable, no geometry, timeout, output too large) are reported
  and final.
- **Crashes and network errors** are not reported. The claim goes stale after 30 minutes, the next open
  or upload retries, and a file is marked failed after 3 attempts.

## Files

| File | What |
|---|---|
| `app.py` | Modal app: `start` (web), `copy_job` (2 CPU, 32 GiB, 25 min, no secrets), `copy_bytes` + `fidelity` (the gate) |
| `copy_core.py` | The job, free of Modal. Download, PUT and callback come from `cad-worker/worker_core.py` |
| `cad_read.py` | OCP reader mirroring occt-import-js 0.0.23 |
| `build_glb.mjs` | The browser's converter and the app's GLB builder as a command (Node type stripping imports the app's `.ts`) |
| `fidelity.mjs` | Compares copies with the browser's own conversion |

The image copies `lib/model/stepToGlb.ts`, `stepWireframe.ts` and `partTree.ts` when the worker is
deployed, and installs `occt-import-js@0.0.23`. **After changing any of them, or upgrading
occt-import-js in package.json (change the pin in `app.py` to match), redeploy the worker**, or the
copies will drift from what browsers make.

## Tests (no Modal)

```bash
python3 -m venv /tmp/copyw-venv && /tmp/copyw-venv/bin/pip install -r copy-worker/requirements-dev.txt
/tmp/copyw-venv/bin/python -m pytest -q cad-worker/tests/test_worker_core.py copy-worker/tests
node --test scripts/tests/copyWorker.test.mjs
```

## Fidelity gate

Run it before the first release, and again after changing the occt-import-js or OCP pin, `cad_read.py`
or the app's builder.

1. Put sample STEP, IGES and BREP files flat in one folder. The occt-import-js test files plus the NIST
   reference STEPs were used on 2026-12-13.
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

## Secret and deploy

- **Modal secret `stiko-copy-worker`.**
  - `COPY_WORKER_SECRET`: the shared secret.
  - `WORKER_STORAGE_HOSTS=.r2.cloudflarestorage.com`
  - `WORKER_CALLBACK_HOSTS=app.stiko.design`
- **Deploy** from the repo root: `modal deploy copy-worker/app.py`. The `start` URL is printed.
- **Vercel** (Production, server-only, redeploy after changing):
  - `COPY_WORKER_URL`: the `start` URL.
  - `COPY_WORKER_SECRET`: the same value as in the Modal secret.
  - `SERVER_COPY_FORMATS=step,iges,brep`
  - optional `COPY_MONTHLY_CAP` (default 1000).
- Set a spending limit on the Modal workspace.

## Rollback

Remove formats from `SERVER_COPY_FORMATS` (or unset it) and redeploy on Vercel. Copies stop being
started, and the browser goes back to keeping its own. Copies already attached keep opening: they are
ordinary GLBs at `converted_storage_key`.

## Cost

Measured on Modal on 2026-12-13 (2 cores / 16 GiB): about $0.018 for the 600 MB synthetic STEP. At
32 GiB a container costs about $0.35 an hour:
- a typical STEP of a few MB is about $0.003;
- a 100 MB STEP is about $0.01;
- 1,000 copies a month is $5–10 at most.
````

- [ ] **Step 4 (controller only — do not run as a subagent): create the Modal secret**

The controller runs this once and keeps the value for the Vercel step at release:

```bash
S=/private/tmp/claude-501/s/420706267724/scratchpad
( umask 077; openssl rand -hex 32 > $S/copy-worker-secret.txt )
/Users/user/Desktop/stiko-large-samples/.venv-modal/bin/modal secret create stiko-copy-worker \
  COPY_WORKER_SECRET="$(cat $S/copy-worker-secret.txt)" \
  WORKER_STORAGE_HOSTS=.r2.cloudflarestorage.com WORKER_CALLBACK_HOSTS=app.stiko.design
```

Expected: `Created a new secret 'stiko-copy-worker'`. (The secret is needed even for the ephemeral run below, because `modal run` creates every function of the app.)

- [ ] **Step 5: Run the fidelity gate on Modal**

```bash
S=/private/tmp/claude-501/s/420706267724/scratchpad
M=/Users/user/Desktop/stiko-large-samples/.venv-modal/bin
$M/python -c "import fastapi" 2>/dev/null || $M/pip install -q "fastapi[standard]==0.146.0"
$M/modal run copy-worker/app.py::fidelity --samples $S/fidelity/originals --out $S/fidelity/modal 2>&1 | tee $S/fidelity/modal-run.log | tail -30
node copy-worker/fidelity.mjs $S/fidelity/originals $S/fidelity/modal | tee $S/fidelity/modal-check.jsonl | tail -3
$M/modal run copy-worker/app.py::fidelity --samples $S/fidelity/originals --out $S/fidelity/modal-ocp --ocp-only 2>&1 | tee $S/fidelity/modal-ocp-run.log | tail -30
node copy-worker/fidelity.mjs $S/fidelity/originals $S/fidelity/modal-ocp | tee $S/fidelity/modal-ocp-check.jsonl | tail -3
```

Expected:
- First run: one dict per file with `'path': 'browser'`, `seconds` and no `error`; `fidelity.mjs` ends `{"summary":true,"failed":0}`.
- Second run (`--ocp-only`): one dict per file with `'path': 'ocp'` and no `error`; every line has `"tree":"same"`; `fidelity.mjs` ends `{"summary":true,"failed":1}`, the one failure being `conical-surface.step` on triangles (208 against 286), as in Task 4's local run. Any other failure on this run is a concern to report. This uses public sample files only (occt-import-js test files, NIST), never customer files. Report each file's `seconds` on both runs, and the image build and first-container start times from the log, in the task report. If a file fails on Modal but passed locally, report DONE_WITH_CONCERNS with its JSON line; do not loosen tolerances.

- [ ] **Step 6: Commit**

```bash
git add copy-worker/app.py copy-worker/README.md
git commit -m "feat(copy-worker): the Modal app, its runbook and the fidelity gate

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 6: The start route

**Files:**
- Create: `app/api/files/[id]/server-copy/route.ts`
- Scratch (not committed): `$S/copy-harness/` (PGlite harness)

**Interfaces:**
- Consumes: from `lib/serverCopy.ts` `copyCapLikePattern`, `copyClaimDecision`, `copyClaimId`, `copyMonthlyCap`, `isServerCopyFilename`, `serverCopyEnabled`, `serverCopyKey`; from `lib/cadConversion.ts` `workerStartOutcome`, `type ConversionStatus`; `cadCallbackToken` (`lib/cadWorkerToken.ts`); `converterEndpoint` (`lib/drawingConversion.ts`); `appBaseUrlOrNull` (`lib/appUrl.ts`); `getDownloadPresignedUrl(key, ttl)`, `getUploadPresignedUrl(key, contentType, ttl)` (`lib/s3.ts`); `trackFileEvent` (`lib/analytics/server.ts`); `auth`, `getFileAccess`, `sql`.
- Produces: `POST /api/files/[id]/server-copy` → `{ conversionStatus, convertedStorageKey, reason? }` (statuses in Global Constraints). The harness files `$S/copy-harness/{package.json,register.mjs,hooks.mjs,setup.mjs,stubs/*.mjs}` reused by Tasks 7 and 8.

- [ ] **Step 1: Build the PGlite harness**

```bash
S=/private/tmp/claude-501/s/420706267724/scratchpad
mkdir -p $S/copy-harness/stubs && cd $S/copy-harness && npm init -y >/dev/null && npm install --no-audit --no-fund @electric-sql/pglite >/dev/null && echo installed
```

`$S/copy-harness/register.mjs`:

```js
import { register } from 'node:module';
register('./hooks.mjs', import.meta.url);
```

`$S/copy-harness/hooks.mjs`:

```js
// Resolves the app's '@/…' imports to the worktree and swaps in stubs for the database, the session,
// access, storage and analytics. Everything else (the routes, lib/serverCopy.ts, …) runs for real.
import { existsSync, statSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const REPO = '/Users/user/Desktop/STIKO-step-copies';
const STUBS = {
  '@/lib/db': 'db.mjs',
  '@/lib/auth': 'auth.mjs',
  '@/lib/access': 'access.mjs',
  '@/lib/s3': 's3.mjs',
  '@/lib/analytics/server': 'analytics.mjs',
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

`$S/copy-harness/stubs/db.mjs`:

```js
export async function sql(strings, ...values) {
  let text = strings[0];
  for (let i = 0; i < values.length; i++) text += `$${i + 1}${strings[i + 1]}`;
  if (globalThis.__failOn && text.includes(globalThis.__failOn)) throw new Error('injected failure');
  return (await globalThis.__pg.query(text, values)).rows;
}
```

`$S/copy-harness/stubs/auth.mjs`:

```js
export async function auth() {
  return globalThis.__session ?? null;
}
```

`$S/copy-harness/stubs/access.mjs`:

```js
export async function getFileAccess() {
  return globalThis.__access ?? null;
}
```

`$S/copy-harness/stubs/s3.mjs`:

```js
export const s3Calls = (globalThis.__s3Calls ??= []);
const R2 = 'https://acct.r2.cloudflarestorage.com';
export async function getDownloadPresignedUrl(key, ttl) {
  s3Calls.push(['get', key, ttl]);
  return `${R2}/${key}?get`;
}
export async function getUploadPresignedUrl(key, contentType, ttl) {
  s3Calls.push(['put', key, contentType, ttl]);
  return `${R2}/${key}?put`;
}
export async function headObjectSize(key) {
  s3Calls.push(['head', key]);
  return (globalThis.__objects ?? {})[key] ?? null;
}
export async function deleteObject(key) {
  s3Calls.push(['delete', key]);
}
```

`$S/copy-harness/stubs/analytics.mjs`:

```js
export async function trackFileEvent(...args) {
  (globalThis.__events ??= []).push(args);
}
```

`$S/copy-harness/setup.mjs`:

```js
import { readFileSync } from 'node:fs';
import { createHmac } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';

export const REPO = '/Users/user/Desktop/STIKO-step-copies';
export const SECRET = 'test-secret';

export async function freshDb() {
  const pg = new PGlite();
  await pg.exec(readFileSync(`${REPO}/lib/schema.sql`, 'utf8'));
  // Only the files table (and its colour / calibration rows) is under test: no portal, version or user graph behind it.
  await pg.exec('ALTER TABLE files DROP CONSTRAINT IF EXISTS files_version_id_fkey; ALTER TABLE files DROP CONSTRAINT IF EXISTS files_uploaded_by_fkey;');
  globalThis.__pg = pg;
  globalThis.__events = [];
  globalThis.__s3Calls.length = 0;
  globalThis.__objects = {};
  return pg;
}

export function baseEnv() {
  Object.assign(process.env, {
    COPY_WORKER_SECRET: SECRET,
    COPY_WORKER_URL: 'https://worker.example.invalid/start',
    NEXTAUTH_URL: 'https://app.stiko.design',
    SERVER_COPY_FORMATS: 'step,iges,brep',
  });
  delete process.env.COPY_MONTHLY_CAP;
}

export function signIn(userId = 'u1', access = { canUpload: true, role: 'editor' }) {
  globalThis.__session = { user: { id: userId } };
  globalThis.__access = access;
}

globalThis.__s3Calls ??= [];
export const workerCalls = [];
let workerReply = () => new Response(JSON.stringify({ callId: 'fc-1' }), { status: 200 });
export function setWorkerReply(fn) {
  workerReply = fn;
}
globalThis.fetch = async (url, init) => {
  workerCalls.push({ url: String(url), init, body: JSON.parse(init.body) });
  return workerReply();
};

export async function insertFile(id, over = {}) {
  const r = {
    filename: 'part.step', storage_key: `k/${id}/part.step`, conversion_status: null,
    conversion_job_id: null, converted_storage_key: null, uploaded_by: 'u1', ...over,
  };
  await globalThis.__pg.query(
    `INSERT INTO files (id, version_id, filename, storage_key, file_size, file_type, conversion_status,
       conversion_job_id, converted_storage_key, uploaded_by)
     VALUES ($1, 'v1', $2, $3, 1000, 'model', $4, $5, $6, $7)`,
    [id, r.filename, r.storage_key, r.conversion_status, r.conversion_job_id, r.converted_storage_key, r.uploaded_by]
  );
}

export async function row(id) {
  return (await globalThis.__pg.query('SELECT * FROM files WHERE id = $1', [id])).rows[0];
}

export function token(fileId, claimId, secret = SECRET) {
  return createHmac('sha256', secret).update(`${fileId}:${claimId}`).digest('hex');
}

export const minutesAgo = (n) => new Date(Date.now() - n * 60_000).toISOString();
```

- [ ] **Step 2: Write the failing scenarios**

`$S/copy-harness/start.test.mjs`:

```js
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { REPO, baseEnv, freshDb, insertFile, minutesAgo, row, setWorkerReply, signIn, token, workerCalls } from './setup.mjs';

let POST;
before(async () => {
  await freshDb();
  baseEnv();
  signIn();
  ({ POST } = await import(`${REPO}/app/api/files/[id]/server-copy/route.ts`));
});

async function start(id) {
  const res = await POST(new Request(`https://app.stiko.design/api/files/${id}/server-copy`, { method: 'POST' }), { params: { id } });
  return { status: res.status, body: await res.json() };
}
const callsFor = (id) => workerCalls.filter((c) => c.body.fileId === id);

test('a new STEP file is claimed and sent to the worker with presigned URLs and a bound token', async () => {
  await insertFile('s1');
  const { status, body } = await start('s1');
  assert.equal(status, 200);
  assert.deepEqual(body, { conversionStatus: 'processing', convertedStorageKey: null });
  const r = await row('s1');
  assert.equal(r.conversion_status, 'processing');
  assert.match(r.conversion_job_id, /^copy:1:/);
  const [call] = callsFor('s1');
  assert.equal(call.url, 'https://worker.example.invalid/start');
  assert.equal(call.init.headers['X-Worker-Secret'], 'test-secret');
  assert.equal(call.init.redirect, 'manual');
  assert.deepEqual(call.body, {
    sourceUrl: 'https://acct.r2.cloudflarestorage.com/k/s1/part.step?get',
    targetUrl: 'https://acct.r2.cloudflarestorage.com/k/s1/part.step.glb?put',
    callbackUrl: 'https://app.stiko.design/api/conversions/copy-callback',
    filename: 'part.step',
    fileId: 's1',
    claimId: r.conversion_job_id,
    token: token('s1', r.conversion_job_id),
  });
  assert.ok(globalThis.__s3Calls.some((c) => c[0] === 'put' && c[1] === 'k/s1/part.step.glb' && c[2] === 'model/gltf-binary' && c[3] === 3600));
});

test('a live claim waits: no second job', async () => {
  const { body } = await start('s1');
  assert.deepEqual(body, { conversionStatus: 'processing', convertedStorageKey: null });
  assert.equal(callsFor('s1').length, 1);
});

test('a stale claim is claimed again as the next attempt', async () => {
  await insertFile('s3', { conversion_status: 'processing', conversion_job_id: `copy:1:${minutesAgo(31)}` });
  await start('s3');
  assert.match((await row('s3')).conversion_job_id, /^copy:2:/);
  assert.equal(callsFor('s3').length, 1);
});

test('a third stale claim gives up: failed, reported, no job', async () => {
  await insertFile('s4', { conversion_status: 'processing', conversion_job_id: `copy:3:${minutesAgo(31)}` });
  const { body } = await start('s4');
  assert.deepEqual(body, { conversionStatus: 'failed', convertedStorageKey: null });
  assert.equal((await row('s4')).conversion_status, 'failed');
  assert.equal(callsFor('s4').length, 0);
  assert.ok(globalThis.__events.some(([e, id, p]) => e === 'file_upload_failed' && id === 's4' && p.converter === 'copy'));
});

test('a CloudConvert-era row is claimed afresh', async () => {
  await insertFile('s5', { conversion_status: 'failed', conversion_job_id: 'cloudconvert-job-1' });
  const { body } = await start('s5');
  assert.equal(body.conversionStatus, 'processing');
  assert.match((await row('s5')).conversion_job_id, /^copy:1:/);
});

test('a failed copy claim is final', async () => {
  await insertFile('s5b', { conversion_status: 'failed', conversion_job_id: `copy:1:${minutesAgo(30)}` });
  const { body } = await start('s5b');
  assert.deepEqual(body, { conversionStatus: 'failed', convertedStorageKey: null });
  assert.equal(callsFor('s5b').length, 0);
});

test('a file that has a copy answers it and changes nothing', async () => {
  await insertFile('s6', { converted_storage_key: 'k/s6/part.step.opt.glb' });
  const { body } = await start('s6');
  assert.deepEqual(body, { conversionStatus: null, convertedStorageKey: 'k/s6/part.step.opt.glb' });
  assert.equal((await row('s6')).conversion_job_id, null);
  assert.equal(callsFor('s6').length, 0);
});

test('a format switched off answers 503 disabled and leaves the row', async () => {
  process.env.SERVER_COPY_FORMATS = 'iges';
  await insertFile('s7');
  const { status, body } = await start('s7');
  baseEnv();
  assert.equal(status, 503);
  assert.deepEqual(body, { conversionStatus: null, convertedStorageKey: null, reason: 'disabled' });
  assert.equal((await row('s7')).conversion_job_id, null);
});

test('an unconfigured worker answers 503 not-configured and leaves the row', async () => {
  delete process.env.COPY_WORKER_URL;
  await insertFile('s8');
  const { status, body } = await start('s8');
  baseEnv();
  assert.equal(status, 503);
  assert.equal(body.reason, 'not-configured');
  assert.equal((await row('s8')).conversion_job_id, null);
});

test('over the monthly cap: capped, no claim, no job', async () => {
  const { rows } = await globalThis.__pg.query(`SELECT count(*)::int AS n FROM files WHERE conversion_job_id LIKE $1`, [`copy:%:${new Date().toISOString().slice(0, 7)}-%`]);
  process.env.COPY_MONTHLY_CAP = String(rows[0].n);
  await insertFile('s9');
  const { status, body } = await start('s9');
  baseEnv();
  assert.equal(status, 200);
  assert.deepEqual(body, { conversionStatus: null, convertedStorageKey: null, reason: 'capped' });
  assert.equal((await row('s9')).conversion_job_id, null);
  assert.equal(callsFor('s9').length, 0);
});

test('a worker that refuses, or cannot be reached, releases the claim: 503 retry', async () => {
  for (const [id, reply] of [
    ['s10', () => new Response('boom', { status: 500 })],
    ['s11', () => { throw new TypeError('fetch failed'); }],
    ['s11b', () => new Response(JSON.stringify({}), { status: 200 })],
  ]) {
    setWorkerReply(reply);
    await insertFile(id);
    const { status, body } = await start(id);
    assert.equal(status, 503, id);
    assert.deepEqual(body, { conversionStatus: null, convertedStorageKey: null, reason: 'retry' }, id);
    const r = await row(id);
    assert.equal(r.conversion_status, null, id);
    assert.equal(r.conversion_job_id, null, id);
  }
  setWorkerReply(() => new Response(JSON.stringify({ callId: 'fc-1' }), { status: 200 }));
});

test('not a STEP, IGES or BREP file: 400', async () => {
  await insertFile('s12', { filename: 'model.glb', storage_key: 'k/s12/model.glb' });
  assert.equal((await start('s12')).status, 400);
});

test('IGES and BREP are taken too', async () => {
  await insertFile('s12i', { filename: 'frame.IGS', storage_key: 'k/s12i/frame.IGS' });
  await insertFile('s12b', { filename: 'body.brep', storage_key: 'k/s12b/body.brep' });
  assert.equal((await start('s12i')).body.conversionStatus, 'processing');
  assert.equal((await start('s12b')).body.conversionStatus, 'processing');
});

test('signed out: 401; no access: 404', async () => {
  await insertFile('s13');
  globalThis.__session = null;
  assert.equal((await start('s13')).status, 401);
  signIn();
  globalThis.__access = null;
  assert.equal((await start('s13')).status, 404);
  signIn();
});

test('two starts at once send one job', async () => {
  await insertFile('s14');
  const answers = await Promise.all([start('s14'), start('s14')]);
  assert.equal(callsFor('s14').length, 1);
  for (const a of answers) assert.equal(a.body.conversionStatus, 'processing');
});
```

- [ ] **Step 3: Run them to see them fail**

Run: `cd $S/copy-harness && node --import ./register.mjs --test start.test.mjs 2>&1 | tail -15`
Expected: FAIL — the route module is not found.

- [ ] **Step 4: Create `app/api/files/[id]/server-copy/route.ts`**

```ts
import { NextRequest, NextResponse } from 'next/server';
import { sql } from '@/lib/db';
import { auth } from '@/lib/auth';
import { getFileAccess } from '@/lib/access';
import { getDownloadPresignedUrl, getUploadPresignedUrl } from '@/lib/s3';
import { trackFileEvent } from '@/lib/analytics/server';
import { converterEndpoint } from '@/lib/drawingConversion';
import { appBaseUrlOrNull } from '@/lib/appUrl';
import { cadCallbackToken } from '@/lib/cadWorkerToken';
import { workerStartOutcome, type ConversionStatus } from '@/lib/cadConversion';
import {
  copyCapLikePattern,
  copyClaimDecision,
  copyClaimId,
  copyMonthlyCap,
  isServerCopyFilename,
  serverCopyEnabled,
  serverCopyKey,
} from '@/lib/serverCopy';

export const maxDuration = 30;
/** The start endpoint only spawns a job; it answers in well under a second once warm. */
const WORKER_TIMEOUT_MS = 15_000;
/** Covers a queued job plus the worker's 25-minute limit. */
const URL_TTL_S = 3600;

type Row = {
  filename: string;
  storageKey: string;
  conversionStatus: ConversionStatus;
  convertedStorageKey: string | null;
  conversionJobId: string | null;
};

type Reason = 'disabled' | 'not-configured' | 'capped' | 'retry';

function reply(
  conversionStatus: ConversionStatus,
  convertedStorageKey: string | null,
  reason?: Reason,
  status = 200
) {
  return NextResponse.json({ conversionStatus, convertedStorageKey, ...(reason ? { reason } : {}) }, { status });
}

/**
 * Start the server's viewing copy of a STEP, IGES or BREP file (lib/serverCopy.ts; spec
 * docs/superpowers/specs/2026-12-13-step-server-copies-design.md), at most once at a time per file.
 *
 * Called fire-and-forget by the uploader after an upload, and by the viewer whenever such a file with
 * no copy is opened, which is how older files get theirs. /api/files is a public middleware prefix, so
 * this checks the session and the caller's access itself. The worker (copy-worker/ on Modal) gets
 * presigned URLs and a callback token, never credentials, and reports to
 * /api/conversions/copy-callback, which attaches the copy.
 *
 * Statuses that are not about a copy (a CloudConvert job from before 2026-09-03) are never answered
 * back: they mean nothing to the viewer.
 */
export async function POST(_request: NextRequest, { params }: { params: { id: string } }) {
  const session = await auth();
  if (!session?.user?.id) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const access = await getFileAccess(session.user.id, params.id);
  if (!access) return NextResponse.json({ error: 'Not found' }, { status: 404 });

  const rows = (await sql`
    SELECT filename, storage_key AS "storageKey", conversion_status AS "conversionStatus",
           converted_storage_key AS "convertedStorageKey", conversion_job_id AS "conversionJobId"
    FROM files WHERE id = ${params.id}
  `) as Row[];
  const file = rows[0];
  if (!file) return NextResponse.json({ error: 'Not found' }, { status: 404 });
  if (!isServerCopyFilename(file.filename)) {
    return NextResponse.json({ error: 'Not a STEP, IGES or BREP file' }, { status: 400 });
  }
  if (file.convertedStorageKey) return reply(file.conversionStatus, file.convertedStorageKey);
  if (!serverCopyEnabled(file.filename)) return reply(null, null, 'disabled', 503);

  // Not configured is not the file's fault: refuse before claiming, so the row stays as it was.
  const secret = process.env.COPY_WORKER_SECRET;
  const workerUrl = converterEndpoint(process.env.COPY_WORKER_URL);
  const base = appBaseUrlOrNull();
  if (!secret || !workerUrl || !base) {
    const problems = [
      !secret && 'COPY_WORKER_SECRET is unset',
      !workerUrl && 'COPY_WORKER_URL is unset or not https',
      !base && 'NEXTAUTH_URL / APP_URL is unset',
    ].filter(Boolean);
    console.error(`Server copies are not configured: ${problems.join('; ')}`);
    return reply(null, null, 'not-configured', 503);
  }

  const now = new Date();
  const decision = copyClaimDecision(file.conversionStatus, file.conversionJobId, now);
  if (decision.kind === 'final') return reply(file.conversionStatus, null);
  if (decision.kind === 'wait') return reply('processing', null);
  if (decision.kind === 'give-up') {
    console.error(`Server copy gave up on file ${params.id} after repeated stale claims`);
    // Only a still-processing row with no copy may be marked failed: a late callback may have
    // recorded a verdict (or attached a copy) since this request read the row.
    const gaveUp = await sql`
      UPDATE files SET conversion_status = 'failed'
      WHERE id = ${params.id}
        AND conversion_job_id IS NOT DISTINCT FROM ${file.conversionJobId}
        AND conversion_status = 'processing'
        AND converted_storage_key IS NULL
      RETURNING id
    `;
    if (gaveUp.length === 0) {
      const fresh = (await sql`
        SELECT conversion_status AS "conversionStatus", converted_storage_key AS "convertedStorageKey"
        FROM files WHERE id = ${params.id}
      `) as Pick<Row, 'conversionStatus' | 'convertedStorageKey'>[];
      return reply(fresh[0]?.conversionStatus ?? null, fresh[0]?.convertedStorageKey ?? null);
    }
    await trackFileEvent('file_upload_failed', params.id, { reason_code: 'conversion_failed', converter: 'copy' });
    return reply('failed', null);
  }

  const counted = (await sql`
    SELECT count(*)::int AS n FROM files WHERE conversion_job_id LIKE ${copyCapLikePattern(now)}
  `) as { n: number }[];
  if ((counted[0]?.n ?? 0) >= copyMonthlyCap(process.env.COPY_MONTHLY_CAP)) {
    console.warn(`Server copy not started for file ${params.id}: this month's cap is reached`);
    return reply(null, null, 'capped');
  }

  // Compare-and-set on the values just read: if another request claimed first, no row updates and
  // this one stands down instead of starting a second job.
  const claimId = copyClaimId(decision.attempt, now);
  const claimed = await sql`
    UPDATE files SET conversion_status = 'processing', conversion_job_id = ${claimId}
    WHERE id = ${params.id}
      AND converted_storage_key IS NULL
      AND conversion_status IS NOT DISTINCT FROM ${file.conversionStatus}
      AND conversion_job_id IS NOT DISTINCT FROM ${file.conversionJobId}
    RETURNING id
  `;
  if (claimed.length === 0) return reply('processing', null);

  let status: number | null = null;
  let body: unknown = null;
  let reason = '';
  try {
    // redirect 'manual': a redirect would carry the secret elsewhere; it counts as a retry.
    const res = await fetch(workerUrl, {
      method: 'POST',
      redirect: 'manual',
      headers: { 'Content-Type': 'application/json', 'X-Worker-Secret': secret },
      signal: AbortSignal.timeout(WORKER_TIMEOUT_MS),
      body: JSON.stringify({
        sourceUrl: await getDownloadPresignedUrl(file.storageKey, URL_TTL_S),
        targetUrl: await getUploadPresignedUrl(serverCopyKey(file.storageKey), 'model/gltf-binary', URL_TTL_S),
        callbackUrl: `${base}/api/conversions/copy-callback`,
        filename: file.filename,
        fileId: params.id,
        claimId,
        token: cadCallbackToken(secret, params.id, claimId),
      }),
    });
    status = res.status;
    const text = await res.text().catch(() => '');
    try {
      body = JSON.parse(text);
    } catch {
      body = null;
    }
    reason = `worker answered ${res.status}: ${text.slice(0, 300)}`;
  } catch (err) {
    reason = err instanceof Error ? `${err.name}: ${err.message}` : String(err);
  }

  if (workerStartOutcome(status, body) === 'started') return reply('processing', null);

  console.error(`Server copy not started for file ${params.id}, will retry: ${reason}`);
  // Release only a claim that is still this one, still processing and still without a copy: the
  // worker may have started after all, and its callback may already have recorded the verdict.
  await sql`
    UPDATE files SET conversion_status = NULL, conversion_job_id = NULL
    WHERE id = ${params.id}
      AND conversion_job_id = ${claimId}
      AND conversion_status = 'processing'
      AND converted_storage_key IS NULL
  `;
  return reply(null, null, 'retry', 503);
}
```

(`cadCallbackToken` is generic HMAC over `fileId:claimId`; called with `COPY_WORKER_SECRET`, its token can never verify under the CAD secret, and the reverse.)

- [ ] **Step 5: Run the scenarios to see them pass**

Run: `cd $S/copy-harness && node --import ./register.mjs --test start.test.mjs 2>&1 | grep -E "^# (tests|pass|fail)"`
Expected: `# fail 0` (15 tests).

- [ ] **Step 6: Run the repo suite**

Run (worktree): `npm test 2>&1 | grep -E "^ℹ (tests|pass|fail)"`
Expected: `fail 0`.

- [ ] **Step 7: Commit**

```bash
git add "app/api/files/[id]/server-copy/route.ts"
git commit -m "feat(copies): start a server copy of a STEP, IGES or BREP file

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 7: The callback route

**Files:**
- Create: `app/api/conversions/copy-callback/route.ts`
- Modify: `lib/routeAccess.ts` (exact match), `scripts/tests/routeAccess.test.mjs` (append)
- Modify: `lib/schema.sql` (comments in the `part_colors` and `file_calibrations` notes)
- Scratch: `$S/copy-harness/callback.test.mjs`

**Interfaces:**
- Consumes: `parseCallbackBody`, `callbackOutcome` (`lib/cadConversion.ts`); `verifyCadCallbackToken` (`lib/cadWorkerToken.ts`); `isCopyClaimId`, `serverCopyKey` (`lib/serverCopy.ts`); `headObjectSize`, `deleteObject` (`lib/s3.ts`); `trackFileEvent`; the harness from Task 6.
- Produces: `POST /api/conversions/copy-callback`.

- [ ] **Step 1: Write the failing route-access test**

Append to `scripts/tests/routeAccess.test.mjs`:

```js
test('the copy worker callback is public by exact path; its handler checks the token itself', () => {
  assert.equal(routeDecision('/api/conversions/copy-callback', false), 'pass');
  assert.equal(routeDecision('/api/conversions/copy-callback-other', false), 'login');
  assert.equal(routeDecision('/api/conversions/copy-callback/x', false), 'login');
});
```

Run: `node --test scripts/tests/routeAccess.test.mjs`
Expected: FAIL (the first assert answers `login`).

- [ ] **Step 2: Make it public in `lib/routeAccess.ts`**

In `routeDecision`, directly after the `/api/billing/webhook` exact match, add:

```ts
  // The copy worker's result (copy-worker/ on Modal) comes with no session; the handler checks an
  // HMAC token bound to the file and its current claim. Exact match for the same prefix reason.
  if (pathname === '/api/conversions/copy-callback') return 'pass';
```

Run: `node --test scripts/tests/routeAccess.test.mjs`
Expected: PASS.

- [ ] **Step 3: Write the failing callback scenarios**

`$S/copy-harness/callback.test.mjs`:

```js
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { REPO, baseEnv, freshDb, insertFile, minutesAgo, row, token } from './setup.mjs';

let POST;
before(async () => {
  await freshDb();
  baseEnv();
  ({ POST } = await import(`${REPO}/app/api/conversions/copy-callback/route.ts`));
});

const claimOf = (n = 1) => `copy:${n}:${minutesAgo(2)}`;

async function callback(payload) {
  const res = await POST(new Request('https://app.stiko.design/api/conversions/copy-callback', {
    method: 'POST', body: JSON.stringify(payload), headers: { 'Content-Type': 'application/json' },
  }));
  return { status: res.status, body: await res.json() };
}

async function claimed(id, over = {}) {
  const claimId = claimOf();
  await insertFile(id, { conversion_status: 'processing', conversion_job_id: claimId, ...over });
  return { claimId, ok: (extra = {}) => ({ fileId: id, claimId, token: token(id, claimId), ok: true, glbBytes: 1234, ...extra }) };
}

test('a good result attaches the copy and keeps colours and calibrations', async () => {
  const { ok } = await claimed('c1');
  await globalThis.__pg.query(`INSERT INTO part_colors (id, file_id, part_key, color) VALUES ('pc1', 'c1', '0/1', '#C8A05A')`);
  await globalThis.__pg.query(`INSERT INTO file_calibrations (id, file_id, page_number, mm_per_unit) VALUES ('cal1', 'c1', 0, 2.5)`);
  globalThis.__objects['k/c1/part.step.glb'] = 1234;
  const { status, body } = await callback(ok());
  assert.equal(status, 200);
  assert.deepEqual(body, { ok: true });
  const r = await row('c1');
  assert.equal(r.conversion_status, 'completed');
  assert.equal(r.converted_storage_key, 'k/c1/part.step.glb');
  assert.equal((await globalThis.__pg.query(`SELECT count(*)::int AS n FROM part_colors WHERE file_id = 'c1'`)).rows[0].n, 1);
  assert.equal((await globalThis.__pg.query(`SELECT count(*)::int AS n FROM file_calibrations WHERE file_id = 'c1'`)).rows[0].n, 1);
  assert.ok(globalThis.__events.some(([e, id, p]) => e === 'file_processed' && id === 'c1' && p.conversion === 'server-copy'));
});

test('a replay changes nothing and deletes nothing', async () => {
  const r = await row('c1');
  const before = globalThis.__s3Calls.filter((c) => c[0] === 'delete').length;
  const { status } = await callback({ fileId: 'c1', claimId: r.conversion_job_id, token: token('c1', r.conversion_job_id), ok: true, glbBytes: 1234 });
  assert.equal(status, 200);
  assert.equal((await row('c1')).converted_storage_key, 'k/c1/part.step.glb');
  assert.equal(globalThis.__s3Calls.filter((c) => c[0] === 'delete').length, before);
});

test('a copy already attached by a browser stays, and the new object is deleted', async () => {
  const { ok } = await claimed('c3', { converted_storage_key: 'k/c3/part.step.opt.glb' });
  globalThis.__objects['k/c3/part.step.glb'] = 99;
  const { status } = await callback(ok());
  assert.equal(status, 200);
  assert.equal((await row('c3')).converted_storage_key, 'k/c3/part.step.opt.glb');
  assert.ok(globalThis.__s3Calls.some((c) => c[0] === 'delete' && c[1] === 'k/c3/part.step.glb'));
});

test('a result for a claim that is no longer current is ignored', async () => {
  await insertFile('c4', { conversion_status: 'processing', conversion_job_id: claimOf(2) });
  const old = claimOf(1);
  const { status, body } = await callback({ fileId: 'c4', claimId: old, token: token('c4', old), ok: true, glbBytes: 5 });
  assert.equal(status, 200);
  assert.deepEqual(body, { ok: true, ignored: true });
  assert.equal((await row('c4')).converted_storage_key, null);
});

test('bad token, CAD secret, CAD claim, missing secret', async () => {
  const { claimId, ok } = await claimed('c5');
  assert.equal((await callback(ok({ token: 'nope' }))).status, 401);
  assert.equal((await callback(ok({ token: token('c5', claimId, 'the-cad-secret') }))).status, 401);
  const cad = `cad:1:${minutesAgo(1)}`;
  assert.equal((await callback({ fileId: 'c5', claimId: cad, token: token('c5', cad), ok: true, glbBytes: 5 })).status, 400);
  delete process.env.COPY_WORKER_SECRET;
  assert.equal((await callback(ok())).status, 503);
  baseEnv();
  assert.equal((await row('c5')).conversion_status, 'processing');
});

test('a verdict marks the file failed and reports it', async () => {
  const { claimId } = await claimed('c6');
  const { status } = await callback({ fileId: 'c6', claimId, token: token('c6', claimId), ok: false, reason: 'unreadable' });
  assert.equal(status, 200);
  assert.equal((await row('c6')).conversion_status, 'failed');
  assert.ok(globalThis.__events.some(([e, id, p]) => e === 'file_upload_failed' && id === 'c6' && p.converter === 'copy'));
});

test('a reported copy that storage does not hold: 503, nothing attached', async () => {
  const { ok } = await claimed('c7');
  const { status } = await callback(ok());
  assert.equal(status, 503);
  const r = await row('c7');
  assert.equal(r.converted_storage_key, null);
  assert.equal(r.conversion_status, 'processing');
});

test('a malformed body: 400', async () => {
  assert.equal((await callback({ fileId: 'c1' })).status, 400);
});

// Spec, "What does not change": deleting a file (app/api/files/[id]/route.ts via getFileDeleteDecision),
// deleting a submission and purging the trash (lib/purge.ts, app/api/cron/purge-trash) all collect
// storage keys through storageKeysForFiles. The real module, imported by path past the access stub.
test('deleting or purging a file with a server copy removes the copy too', async () => {
  const { storageKeysForFiles } = await import(`${REPO}/lib/access.ts`);
  assert.deepEqual((await storageKeysForFiles(['c1'])).sort(), ['k/c1/part.step', 'k/c1/part.step.glb']);
});
```

Run: `cd $S/copy-harness && node --import ./register.mjs --test callback.test.mjs 2>&1 | tail -5`
Expected: FAIL — module not found.

- [ ] **Step 4: Create `app/api/conversions/copy-callback/route.ts`**

```ts
import { NextRequest, NextResponse } from 'next/server';
import { sql } from '@/lib/db';
import { deleteObject, headObjectSize } from '@/lib/s3';
import { verifyCadCallbackToken } from '@/lib/cadWorkerToken';
import { callbackOutcome, parseCallbackBody } from '@/lib/cadConversion';
import { isCopyClaimId, serverCopyKey } from '@/lib/serverCopy';
import { trackFileEvent } from '@/lib/analytics/server';

/**
 * The copy worker's result for one claim (copy-worker/ on Modal; lib/serverCopy.ts). Public in
 * middleware by exact path (lib/routeAccess.ts): the HMAC token under COPY_WORKER_SECRET, bound to the
 * file and the claim, is the only authentication. Every write is guarded by conversion_job_id =
 * claimId, so a callback for an earlier attempt changes nothing; it still answers 200, so the worker
 * does not retry it.
 *
 * Unlike every other place that sets converted_storage_key, this keeps the file's part colours and
 * calibrations: the copy has the same part tree and the same coordinates as the browser's conversion
 * they were made on (see lib/schema.sql and the spec's fidelity rules).
 */
export async function POST(request: NextRequest) {
  const body = parseCallbackBody(await request.json().catch(() => null));
  if (!body || !isCopyClaimId(body.claimId)) return NextResponse.json({ error: 'Bad request' }, { status: 400 });

  const secret = process.env.COPY_WORKER_SECRET;
  if (!secret) {
    console.error('Copy callback received but COPY_WORKER_SECRET is unset');
    return NextResponse.json({ error: 'Not configured' }, { status: 503 });
  }
  if (!verifyCadCallbackToken(secret, body.fileId, body.claimId, body.token)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const rows = (await sql`
    SELECT storage_key AS "storageKey" FROM files
    WHERE id = ${body.fileId} AND conversion_job_id = ${body.claimId}
  `) as { storageKey: string }[];
  if (!rows[0]) {
    console.warn(`Copy callback for a claim that is no longer current: file ${body.fileId}, ${body.claimId}`);
    return NextResponse.json({ ok: true, ignored: true });
  }

  if (callbackOutcome(body) === 'failed') {
    console.error(`Server copy failed for file ${body.fileId}: ${body.reason ?? 'no reason given'}`);
    await sql`
      UPDATE files SET conversion_status = 'failed'
      WHERE id = ${body.fileId} AND conversion_job_id = ${body.claimId}
    `;
    await trackFileEvent('file_upload_failed', body.fileId, { reason_code: 'conversion_failed', converter: 'copy' });
    return NextResponse.json({ ok: true });
  }

  const key = serverCopyKey(rows[0].storageKey);
  let stored: number | null;
  try {
    stored = await headObjectSize(key);
  } catch (err) {
    console.error(`Copy callback could not check storage for file ${body.fileId}:`, err);
    return NextResponse.json({ error: 'Could not check the copy' }, { status: 503 });
  }
  // A 5xx makes the worker retry the callback; if storage still lacks the copy, the claim goes stale
  // and the whole job runs again.
  if (!stored) {
    console.error(`Copy callback for file ${body.fileId} reported a copy that storage does not hold`);
    return NextResponse.json({ error: 'The copy was not found in storage' }, { status: 503 });
  }

  // One statement: attach the copy unless one is already attached (a tab from before the switch
  // kept its own), which then stays.
  const attached = (await sql`
    UPDATE files
    SET conversion_status = 'completed',
        converted_storage_key = COALESCE(converted_storage_key, ${key})
    WHERE id = ${body.fileId} AND conversion_job_id = ${body.claimId}
    RETURNING converted_storage_key AS "convertedStorageKey"
  `) as { convertedStorageKey: string }[];
  if (!attached[0]) {
    console.warn(`Copy callback lost its claim while attaching: file ${body.fileId}, ${body.claimId}`);
    return NextResponse.json({ ok: true, ignored: true });
  }
  if (attached[0].convertedStorageKey !== key) {
    try {
      await deleteObject(key);
    } catch (err) {
      console.error(`Could not delete the unused copy ${key}:`, err);
    }
  }
  await trackFileEvent('file_processed', body.fileId, { conversion: 'server-copy' });
  return NextResponse.json({ ok: true });
}
```

- [ ] **Step 5: Run the scenarios to see them pass**

Run: `cd $S/copy-harness && node --import ./register.mjs --test callback.test.mjs 2>&1 | grep -E "^# (tests|pass|fail)"` then the start scenarios again (`start.test.mjs`).
Expected: `# fail 0` for both.

- [ ] **Step 6: Note the exception in `lib/schema.sql`**

In the `part_colors` comment, after the sentence ending `UPDATE in app/api/conversions/webhook/route.ts.` add:

```sql
--
-- One exception: a STEP / IGES / BREP file's copy, whether kept by the uploader's browser
-- (app/api/files/[id]/variant/route.ts) or made by the copy worker
-- (app/api/conversions/copy-callback/route.ts), has the same part tree and the same coordinates as
-- the browser's conversion the rows were made on, so attaching it keeps them.
```

In the `file_calibrations` comment, after the sentence ending `on why it tolerates its own failure.` add:

```sql
-- The same STEP / IGES / BREP exception as part_colors applies: those copies keep the file's scale.
```

- [ ] **Step 7: Run the repo suite**

Run: `npm test 2>&1 | grep -E "^ℹ (tests|pass|fail)"`
Expected: `fail 0`.

- [ ] **Step 8: Commit**

```bash
git add app/api/conversions/copy-callback/route.ts lib/routeAccess.ts scripts/tests/routeAccess.test.mjs lib/schema.sql
git commit -m "feat(copies): attach the worker's copy, keeping part colours and calibrations

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 8: Browser-kept copies stop; the uploader starts copies

**Files:**
- Modify: `app/api/files/route.ts` (`canSaveViewerCopy`)
- Modify: `app/api/files/[id]/variant/route.ts` (`load`)
- Modify: `lib/useUpload.ts` (`afterRegistered`)
- Modify: `.env.local.example`
- Scratch: `$S/copy-harness/variant.test.mjs`

**Interfaces:**
- Consumes: `serverCopyEnabled`, `isServerCopyFilename` (`lib/serverCopy.ts`).
- Produces: nothing new for later tasks.

- [ ] **Step 1: Write the failing variant scenarios**

`$S/copy-harness/variant.test.mjs`:

```js
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { REPO, baseEnv, freshDb, insertFile, signIn } from './setup.mjs';

let POST;
before(async () => {
  await freshDb();
  baseEnv();
  signIn('u1', { canUpload: true, role: 'editor' });
  ({ POST } = await import(`${REPO}/app/api/files/[id]/variant/route.ts`));
});

async function sign(id, size = 500) {
  const res = await POST(new Request(`https://app.stiko.design/api/files/${id}/variant`, {
    method: 'POST', body: JSON.stringify({ size }), headers: { 'Content-Type': 'application/json' },
  }), { params: { id } });
  return { status: res.status, body: await res.json() };
}

test('while server copies are on for the format, the browser may not keep its own', async () => {
  await insertFile('v1');
  const { status, body } = await sign('v1');
  assert.equal(status, 403);
  assert.deepEqual(body, { error: 'The server makes this copy' });
});

test('switched off, the browser-kept copy works as before', async () => {
  process.env.SERVER_COPY_FORMATS = '';
  await insertFile('v2');
  assert.notEqual((await sign('v2')).status, 403);
  baseEnv();
});

test('another format still switched off: unaffected', async () => {
  process.env.SERVER_COPY_FORMATS = 'iges';
  await insertFile('v3');
  assert.notEqual((await sign('v3')).status, 403);
  baseEnv();
});

test('GLB copies made by the uploader are unaffected', async () => {
  await insertFile('v4', { filename: 'model.glb', storage_key: 'k/v4/model.glb' });
  assert.notEqual((await sign('v4')).status, 403);
});
```

Run: `cd $S/copy-harness && node --import ./register.mjs --test variant.test.mjs 2>&1 | grep -E "^# (pass|fail)"`
Expected: `# fail 1` (the first scenario answers 200, not 403).

- [ ] **Step 2: Refuse OCCT copies in the variant route**

In `app/api/files/[id]/variant/route.ts`, add the import:

```ts
import { serverCopyEnabled } from '@/lib/serverCopy';
```

and in `load()`, directly after the `producesViewerVariant` refusal, add:

```ts
  // While the server makes this format's copies (lib/serverCopy.ts), the browser no longer keeps its
  // own: a tab opened before that was switched on must not attach one either.
  if (serverCopyEnabled(file.filename)) {
    return { refusal: NextResponse.json({ error: 'The server makes this copy' }, { status: 403 }) };
  }
```

Run the variant scenarios again.
Expected: `# fail 0`.

- [ ] **Step 3: Stop offering the browser-kept copy in `app/api/files/route.ts`**

Add the import `import { serverCopyEnabled } from '@/lib/serverCopy';` and change the `canSaveViewerCopy` expression to:

```ts
      // Whether this viewer should keep its tessellation of a STEP / IGES / BREP file that has no
      // stored copy yet (lib/model/viewerCopy.ts). The same predicates the variant route enforces,
      // so the viewer only offers what the route will accept. Never while the server makes this
      // format's copies (lib/serverCopy.ts).
      canSaveViewerCopy:
        isTessellatableFilename(file.filename as string) &&
        !file.convertedStorageKey &&
        !serverCopyEnabled(file.filename as string) &&
        canSupplyViewerCopy({ canUpload: access.canUpload, isOwnUpload: file.uploadedBy === userId }),
```

- [ ] **Step 4: Start a copy after upload in `lib/useUpload.ts`**

Add the import `import { isServerCopyFilename } from '@/lib/serverCopy';` and append to `afterRegistered`:

```ts
  // STEP / IGES / BREP: start the server's viewing copy now (lib/serverCopy.ts), so it is usually
  // ready before anyone opens the file. Nothing waits on it; the viewer asks again if this is lost,
  // and the route answers 503 at once while the switch is off.
  if (isServerCopyFilename(filename)) {
    fetch(`/api/files/${fileId}/server-copy`, { method: 'POST', keepalive: true }).catch(() => {});
  }
```

- [ ] **Step 5: Document the variables in `.env.local.example`**

Append:

```
# Server viewing copies of STEP / IGES / BREP files (lib/serverCopy.ts, copy-worker/ on Modal; see
# copy-worker/README.md). Server-only: a change needs a redeploy, but no build-cache flush.
# Unset or empty = off, and the browser keeps its own copies as before.
# SERVER_COPY_FORMATS=step,iges,brep
# COPY_WORKER_URL=https://<workspace>--stiko-copy-worker-start.us-east.modal.run
# COPY_WORKER_SECRET=        # the same value as in the Modal secret stiko-copy-worker
# COPY_MONTHLY_CAP=1000
```

- [ ] **Step 6: Run everything**

Run: `npm test 2>&1 | grep -E "^ℹ (tests|pass|fail)"` and, in `$S/copy-harness`, all three scenario files: `node --import ./register.mjs --test start.test.mjs callback.test.mjs variant.test.mjs 2>&1 | grep -E "^# (tests|pass|fail)"`
Expected: `fail 0` both.

- [ ] **Step 7: Commit**

```bash
git add app/api/files/route.ts "app/api/files/[id]/variant/route.ts" lib/useUpload.ts .env.local.example
git commit -m "feat(copies): the uploader starts server copies, and the browser stops keeping its own

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 9: The viewer waits for a copy instead of failing

**Files:**
- Create: `components/viewers/useServerCopy.ts`
- Create: `components/viewers/ServerCopyWaiter.tsx`
- Modify: `components/viewers/ViewerContainer.tsx`

**Interfaces:**
- Consumes: `COPY_POLL_INTERVAL_MS`, `copyExpected`, `copyPollStep`, `isServerCopyFilename`, `type CopyStatusBody` (`lib/serverCopy.ts`); `POST /api/files/[id]/server-copy` (Task 6); `GET /api/files/[id]/conversion-status` (existing, answers `{ conversionStatus, convertedStorageKey }`); ViewerContainer's existing `onDrawingConverted(fileId, key)` prop (the page records the key and the viewer reopens on it).
- Produces: `useServerCopy(options): ServerCopyView`, `type ServerCopyView = 'idle' | 'waiting' | 'failed' | 'slow'`, `<ServerCopyWaiter view=… />`.

- [ ] **Step 1: Create `components/viewers/useServerCopy.ts`**

```ts
'use client';

import { useEffect, useRef, useState } from 'react';
import {
  COPY_POLL_INTERVAL_MS,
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
  onCopy,
}: Options): ServerCopyView {
  const [state, setState] = useState<{ fileId: string; view: ServerCopyView }>({ fileId, view: 'idle' });
  // Read by the timers, so they always see the latest render's values.
  const shown = useRef(modelShown);
  const failed = useRef(browserFailed);
  const copied = useRef(onCopy);
  useEffect(() => {
    shown.current = modelShown;
    failed.current = browserFailed;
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
      const step = copyPollStep(status, key, shown.current, failedAt, Date.now());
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
      if (cancelled || !expected) return;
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

- [ ] **Step 2: Create `components/viewers/ServerCopyWaiter.tsx`**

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

/**
 * Shown instead of "This 3D file could not be displayed." when the browser could not open a STEP,
 * IGES or BREP file but the server is making its copy (lib/serverCopy.ts). ViewerContainer opens the
 * copy the moment it exists; this covers the wait and its two other endings.
 */
export default function ServerCopyWaiter({ view }: { view: Shown }) {
  const [title, detail] = LINES[view];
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

- [ ] **Step 3: Wire it into `components/viewers/ViewerContainer.tsx`**

1. Imports: change `import { useState, useEffect } from 'react';` to `import { useState, useEffect, useCallback } from 'react';`, and after `import CadPreparer from './CadPreparer';` add:

```tsx
import ServerCopyWaiter from './ServerCopyWaiter';
import { useServerCopy } from './useServerCopy';
```

2. Directly after the effect that ends `}, [url, canSaveViewerCopy, copyFileId, copyFilename]);` add:

```tsx
  // A STEP / IGES / BREP file with no copy yet: ask the server to make one (lib/serverCopy.ts) and,
  // if the browser's own conversion fails while a copy is coming, wait for the copy instead of
  // showing the error. What reached the screen, or failed, is kept per viewerKey, so the copy's own
  // load starts clean in the very render its key appears.
  const [shownKey, setShownKey] = useState<string | null>(null);
  const [failedKey, setFailedKey] = useState<string | null>(null);
  const copyView = useServerCopy({
    fileId: file.id,
    filename: file.filename,
    convertedStorageKey: file.convertedStorageKey,
    modelShown: shownKey === viewerKey,
    browserFailed: failedKey === viewerKey,
    onCopy: (convertedKey) => onDrawingConverted(file.id, convertedKey),
  });
  const handleModelReady = useCallback(() => {
    setShownKey(viewerKey);
    onReady?.();
  }, [viewerKey, onReady]);
```

3. Directly before `if (opensAsModel(file.filename, file.convertedStorageKey)) {` (the model branch near the end) add:

```tsx
  if (failedKey === viewerKey && copyView !== 'idle') {
    return <ServerCopyWaiter view={copyView} />;
  }
```

4. In that model branch's `<ModelErrorBoundary … onFailed={() => {`, make the first line of the handler `setFailedKey(viewerKey);` (before the `void import('./ModelViewerInner')` line).

5. In the `<ModelViewer` props, replace the line `onReady={onReady}` that directly follows `onSelectPlane={onSelectPlane}` with `onReady={handleModelReady}`. (`ModelErrorBoundary`'s own `onReady={onReady}` stays as it is.)

- [ ] **Step 4: Type-check, lint, test, build**

The first line gives the worktree the assets its postinstall script would have made. They are gitignored, and the Step 5 browser check needs them in this build: `next start` serves only the `public/` files that existed at build time.

```bash
mkdir -p public/rhino3dm && cp node_modules/occt-import-js/dist/occt-import-js.wasm public/occt-import-js.wasm && cp node_modules/three/examples/jsm/libs/rhino3dm/rhino3dm.js node_modules/three/examples/jsm/libs/rhino3dm/rhino3dm.wasm public/rhino3dm/
npm test 2>&1 | grep -E "^ℹ (tests|pass|fail)"
npm run lint
AUTH_SECRET=dev-only-local-harness DATABASE_URL='postgresql://u:p@127.0.0.1:5432/db' R2_ACCESS_KEY_ID=dev R2_SECRET_ACCESS_KEY=dev R2_ENDPOINT_URL='https://example.invalid' R2_BUCKET_NAME=dev npm run build > $S/step-copies-build.log 2>&1; echo "build exit=$?"
npx tsc --noEmit && echo tsc-clean
git status --short
```

Expected: `fail 0`; lint `✔ No ESLint warnings or errors`; `build exit=0`; `tsc-clean`; `git status` shows only the three viewer files.

- [ ] **Step 5: Browser check (production build, stubbed API)**

The spec's browser check covers:
- a file that has a copy;
- a copy that lands before the browser's own model is on screen;
- a copy that lands after it (it must not be swapped);
- a browser failure followed by the copy;
- a browser failure followed by a failed copy, and a slow copy;
- pins and part colours sitting in the same place on the copy.

Use Step 4's build: it already contains `public/occt-import-js.wasm`. If you rebuild for any reason, keep that file in place first, or no STEP will open.

Serve a STEP original, a junk "STEP" the browser cannot read, and the worker's copy under both names:

```bash
S=/private/tmp/claude-501/s/420706267724/scratchpad
mkdir -p $S/copy-check
cp /Users/user/Desktop/stiko-cad-samples/step-reference/nist_ctc_01_asme1_rd.stp $S/copy-check/bracket.stp
cp $S/fidelity/modal/nist_ctc_01_asme1_rd.stp.glb $S/copy-check/bracket.stp.glb
printf 'this is not a STEP file\n' > $S/copy-check/broken.stp
cp $S/copy-check/bracket.stp.glb $S/copy-check/broken.stp.glb
cat > $S/copy-check/static.mjs <<'EOS'
// Serves this folder read-only on :3400 with CORS, as R2 serves files to the app.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
const ROOT = path.dirname(new URL(import.meta.url).pathname);
http.createServer((req, res) => {
  const file = path.resolve(ROOT, decodeURIComponent(new URL(req.url, 'http://x').pathname).replace(/^\/+/, ''));
  if (!file.startsWith(ROOT + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) { res.writeHead(404, { 'Access-Control-Allow-Origin': '*' }); return res.end(); }
  res.writeHead(200, { 'Access-Control-Allow-Origin': '*', 'Content-Length': fs.statSync(file).size, 'Content-Type': 'application/octet-stream' });
  fs.createReadStream(file).pipe(res);
}).listen(3400, '127.0.0.1', () => console.log('static on 3400'));
EOS
```

Start two servers in the background:
- `node $S/copy-check/static.mjs`
- in the worktree: `AUTH_SECRET=dev-only-local-harness DATABASE_URL='postgresql://u:p@127.0.0.1:5432/db' R2_ACCESS_KEY_ID=dev R2_SECRET_ACCESS_KEY=dev R2_ENDPOINT_URL='https://example.invalid' R2_BUCKET_NAME=dev npx next start -p 3300`

Record both task ids or PIDs. At the end, stop exactly those two, never with `pkill`.

Write `$S/copy-check/stub.js`, an init script. It uses synthetic data only, and its `window.__scenario` picks the case:

```js
// Stubs every /api/* call the portal makes, so /portal/p1 renders with no database. Synthetic data only.
// Prefix it, in the same init script, with `window.__scenario = { ... };` to pick a case:
//   file       'bracket.stp' (a real STEP) or 'broken.stp' (junk: the browser fails)
//   hasCopy    the file already has its copy when the portal loads
//   start      what the start route answers: 'processing' | 'completed' (the copy just landed) | 'disabled'
//   copyAfter  status checks that answer 'processing' before the final answer
//   final      'completed' | 'failed'
//   partColors, comments   what the file carries (see lib/types.ts and lib/model/partTree.ts for the shapes)
(() => {
  const s = Object.assign(
    { file: 'bracket.stp', hasCopy: false, start: 'processing', copyAfter: 3, final: 'completed', partColors: {}, comments: [] },
    window.__scenario || {}
  );
  const now = new Date().toISOString();
  const key = 'bench/' + s.file;
  const copyKey = key + '.glb';
  const file = {
    id: 'f-step', versionId: 'v1', filename: s.file, storageKey: key, fileSize: 235156,
    fileType: 'application/octet-stream', createdAt: now, conversionStatus: s.hasCopy ? 'completed' : null,
    convertedStorageKey: s.hasCopy ? copyKey : null, conversionJobId: null, folderPath: null,
    transform: { position: [0, 0, 0], rotation: [0, 0, 0] }, uploadedBy: 'u1', uploadedByName: 'Bench',
    canDelete: false, canDownload: false, canSaveViewerCopy: false, commentCount: s.comments.length,
    partColors: s.partColors, calibrations: {}, measureUnit: null,
  };
  const version = { id: 'v1', portalId: 'p1', versionNumber: 1, createdAt: now, publishedAt: now, changelog: null,
    createdByName: 'Bench', name: null, canRename: false, canDelete: false, fileCount: 1, commentCount: s.comments.length };
  const access = { package: { id: 'p1', name: 'Copy check', projectId: 'pr1', projectName: 'Bench' },
    access: { canUpload: false, canTransform: false, canComment: true, canManage: false, role: 'commenter' },
    people: [], notVisibleTo: [], linkAccess: false, canManage: false };
  const json = (body, status = 200) =>
    Promise.resolve(new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } }));
  let checks = 0;
  const realFetch = window.fetch;
  window.__stubLog = [];
  window.fetch = function (input, init) {
    const raw = typeof input === 'string' ? input : (input && input.url) || '';
    const url = new URL(raw, location.origin);
    if (url.origin !== location.origin || !url.pathname.startsWith('/api/')) return realFetch.apply(this, arguments);
    const method = ((init && init.method) || (input && input.method) || 'GET').toUpperCase();
    const p = url.pathname;
    window.__stubLog.push(method + ' ' + p + url.search);
    if (p === '/api/auth/session') return json({ user: { id: 'u1', name: 'Bench', email: 'bench@example.invalid' }, expires: '2099-01-01T00:00:00.000Z' });
    if (p === '/api/files/f-step/server-copy' && method === 'POST') {
      if (s.start === 'disabled') return json({ conversionStatus: null, convertedStorageKey: null, reason: 'disabled' }, 503);
      if (s.start === 'completed') return json({ conversionStatus: 'completed', convertedStorageKey: copyKey });
      return json({ conversionStatus: 'processing', convertedStorageKey: null });
    }
    if (p === '/api/files/f-step/conversion-status') {
      checks += 1;
      if (checks <= s.copyAfter) return json({ conversionStatus: 'processing', convertedStorageKey: null });
      return s.final === 'completed'
        ? json({ conversionStatus: 'completed', convertedStorageKey: copyKey })
        : json({ conversionStatus: 'failed', convertedStorageKey: null });
    }
    if (method !== 'GET') return json({});
    if (p === '/api/portals/p1') return json({ id: 'p1', projectId: 'pr1', name: 'Copy check', createdAt: now });
    if (p === '/api/portals/p1/access') return json(access);
    if (p === '/api/versions') return json([version]);
    if (p === '/api/files') return json([file]);
    if (p === '/api/files/url') return json({ url: 'http://127.0.0.1:3400/' + (url.searchParams.get('key') || '').replace(/^bench\//, '') });
    if (p === '/api/comments') return json(s.comments);
    if (p === '/api/participants' || p === '/api/notifications' || p === '/api/invites') return json([]);
    if (p.endsWith('/activity')) return json({ events: [], cursor: null });
    return json({ error: 'stub: not found' }, 404);
  };
})();
```

For each case, use the chrome-devtools MCP:
1. `new_page`, then `navigate_page` to `http://localhost:3300/portal/p1`, with the init script set to `window.__scenario = {…};` followed by the stub's text.
2. Resize to 1440×900 and decline the cookie banner.
3. Read `window.__stubLog` and the console.

"The copy opened" means `__stubLog` has `GET /api/files/url?key=bench%2F<file>.glb` and a model is on screen. Expected:

| Case | `__scenario` | Expected |
|---|---|---|
| A. has a copy | `{ hasCopy: true }` | The copy opens. No `POST …/server-copy`, no status checks. |
| B. copy lands first | `{ start: 'completed' }` | The copy opens, and no error shows at any point. |
| C. copy lands after the model shows | `{ copyAfter: 3 }` | The browser's model shows (no `.glb` URL request). Status checks stop once it is on screen, at most one more after it. Wait 15 s and confirm the URL request still never comes. |
| D. browser fails, then the copy | `{ file: 'broken.stp', copyAfter: 3 }` | "Preparing model…" with a spinner, then the copy within ~15 s. The text "This 3D file could not be displayed." never appears (at most a flash before the start answer, which you must report if you see it). |
| E. browser fails, copy fails | `{ file: 'broken.stp', copyAfter: 1, final: 'failed' }` | "This 3D file could not be displayed." plus the detail line, with no spinner. |
| F. browser fails, slow copy | `{ file: 'broken.stp', copyAfter: 100000 }` | "Preparing model…" is still shown after 30 s, with no error text. Do not wait the full 5 minutes. |
| G. pins and part colours | see below | The pin and the coloured part sit in the same place on screen in both openings. |

Case G opens the same file twice with the same part colour and one 3D comment pin. Build their exact shapes from the `Comment` type in `lib/types.ts` and the part-key format in `lib/model/partTree.ts`:
1. `{ start: 'disabled', partColors: {...}, comments: [...] }`: the browser's own conversion.
2. `{ hasCopy: true, partColors: {...}, comments: [...] }`: the copy.

Use the same window size and camera both times, and do not touch the view. Screenshot both. If they differ, report DONE_WITH_CONCERNS with both screenshots.

Take inline screenshots of A, D (both the waiting state and after), E and both openings of G. Then stop the two servers by their task ids or PIDs and close the MCP pages. Leave `public/occt-import-js.wasm` and `public/rhino3dm/` in place: they are gitignored and harmless.

- [ ] **Step 6: Commit**

```bash
git add components/viewers/useServerCopy.ts components/viewers/ServerCopyWaiter.tsx components/viewers/ViewerContainer.tsx
git commit -m "feat(viewer): wait for the server copy when the browser cannot open a STEP file

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

## Release (after the final review; not a subagent task)

The user merges and pushes. Nothing changes at merge, because `SERVER_COPY_FORMATS` is unset. Then:

1. `modal deploy copy-worker/app.py` (from the repo root, with the user's go-ahead). Record the `start` URL.
2. On Vercel (Production): set `COPY_WORKER_URL`, `COPY_WORKER_SECRET` (from `$S/copy-worker-secret.txt`) and `SERVER_COPY_FORMATS=step,iges,brep`, then redeploy.
3. Upload a small STEP on production. Watch `conversion_status` turn `completed`, then open the file from a second account.
4. Set a spending limit on the Modal workspace.

Rollback: unset `SERVER_COPY_FORMATS` and redeploy. A `git revert -m 1 <merge>` is also safe.
