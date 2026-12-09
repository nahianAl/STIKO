# Onboarding Walkthrough Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A nine-step interactive walkthrough on real data for new self-signup owners. It covers the dashboard, a demo package copied on the server, the viewer tools, Share, Home and Help. Alongside it: an empty dashboard whose New project glows, a Help menu, and a ← Home button.

**Architecture:** The walkthrough's state is saved on the `users` row (migration 023). Five small API routes move it along, under `app/api/walkthrough/`. One client provider, mounted in `app/providers.tsx`, does three things:
- reads that state;
- listens for window `CustomEvent` signals from the existing screens;
- draws a spotlight layer, made of four dim panels, a ring, a bubble and a bottom bar, above everything except toasts.

Everything the walkthrough decides is pure and lives in `lib/walkthrough/`, so `node --test` can check it: rules, the step machine, hint copy, bubble placement, video links and the demo file list.

**Tech Stack:**
- Next.js 14 App Router and TypeScript (Node 25 strips types for tests)
- Tailwind
- Neon Postgres via the `sql` tagged template
- Cloudflare R2 via `@aws-sdk/client-s3`; `CopyObjectCommand` is new here
- PostHog: `track` on the server, `captureClient` in the browser
- `node --test` for unit tests, and a throwaway PGlite harness for routes

Spec: `docs/superpowers/specs/2026-12-07-onboarding-walkthrough-design.md`. Read it before starting any task.

## Global Constraints

**Copy**
- UI copy says "package" (never portal), "submission" (never version) and "review" only as a verb. Never "participant". `scripts/tests/copyTerms.test.mjs` fails any string literal under `app/`, `components/` or `lib/` that says "version".

**Imports and analytics keys**
- Tested lib modules (`lib/walkthrough/rules.ts`, `signals.ts`, `machine.ts`, `steps.ts`, `placement.ts`, `video.ts`, `demoFiles.ts`) use relative imports with a `.ts` extension, no `@/` alias, and only `import type` from `lib/queries`.
- Analytics property keys must not end in `name`, `email`, `filename` or `token`, because `lib/analytics/events.ts` strips them. Use `step_key`, never `step_name`.

**Layering and flags**
- Walkthrough layers sit at z-70 (dim), z-71 (ring and bubble) and z-72 (bar and prompt). Drawer is at z-58/59, Modal at z-60/61 and Toast at z-80.
- Desktop only: the walkthrough shows at window widths of 1024 px and up (`MIN_WIDTH_PX`).
- Kill switch: `WALKTHROUGH=on` turns it on, and any other value means off. The video link comes from `HOWTO_VIDEO_URL`, and only `https` is accepted.
- The walkthrough project is named "Walkthrough project", its package "Walkthrough demo" and its submission note "First submission".

**Database**
- Migration `lib/migrations/023-walkthrough.sql` only adds nullable columns, a defaulted flag and an index. `lib/schema.sql` mirrors it.
- Migrations are applied by hand, before the merge deploys. `schema_migrations` is keyed by filename (column `name`).

**Git**
- Never `git add -A` or `git add .`. Always name the files; three long-lived untracked handoff folders sit in the repo root.
- Commit on `feature/onboarding-walkthrough`. Never push, and never merge to main; the user does that.
- Commit messages end with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.

**Secrets**
- Never `source` `.env.local`, and never print its values.

## File map

**Created**

| File | Responsibility |
|---|---|
| `lib/walkthrough/rules.ts` | Pure rules: eligibility, auto-start, step order, pages, healing, payload, analytics props |
| `lib/walkthrough/signals.ts` | Window events: screens → walkthrough (signals), walkthrough → screens (commands) |
| `lib/walkthrough/machine.ts` | Pure: how a signal moves the current step's sub-hint, and when the step completes |
| `lib/walkthrough/steps.ts` | Pure: hint copy and lit targets per step and sub-hint |
| `lib/walkthrough/placement.ts` | Pure: where the bubble goes, rect union and compare |
| `lib/walkthrough/video.ts` | Pure: `safeVideoUrl`, `embedUrlFor` (YouTube, Loom, Vimeo) |
| `lib/walkthrough/demoFiles.ts` | Pure: the four demo files and their R2 source keys |
| `lib/migrations/023-walkthrough.sql` | Columns on `users`, the `projects.is_walkthrough` flag and its index |
| `lib/purge.ts` | `purgeProjects(ids)` (rows, then storage), `abandonedWalkthroughProjectIds` |
| `lib/walkthrough/store.ts` | Server: read, heal, mark, start, retire, restart, advance, create project, end |
| `lib/walkthrough/demoPackage.ts` | Server: copy the demo files, write the rows and publish (idempotent) |
| `lib/walkthrough/respond.ts` | Server: kill switch, payload, JSON responses for the walkthrough routes |
| `lib/walkthrough/guard.ts` | Server: the 409 "walkthrough project" refusal and its lookups |
| `app/api/walkthrough/route.ts` | GET state |
| `app/api/walkthrough/start/route.ts` | POST first display or replay |
| `app/api/walkthrough/project/route.ts` | POST step 1 |
| `app/api/walkthrough/package/route.ts` | POST step 3 |
| `app/api/walkthrough/step/route.ts` | POST steps 2, 4, 5, 6, 7 |
| `app/api/walkthrough/end/route.ts` | POST finish or skip |
| `components/walkthrough/WalkthroughProvider.tsx` | Client state, signals, saving, `useWalkthrough()` |
| `components/walkthrough/WalkthroughLayer.tsx` | Dim, ring, bubble, bar, off-route prompt |
| `components/walkthrough/HomeButton.tsx` | ← Home beside the logo; ends the walkthrough at step 8 |
| `components/walkthrough/DemoUpload.tsx` | Drop box plus demo tray for step 3 |
| `components/walkthrough/WalkthroughUpload.tsx` | The `/new` screen in walkthrough mode |
| `components/home/EmptyDashboard.tsx` | Empty dashboard: header, placeholders, 5-second glow |
| `components/shell/HelpMenu.tsx` | Help button: how-to video, replay the walkthrough |
| `scripts/uploadDemoFiles.mjs` | Puts the demo files into R2 under `demo/walkthrough/` |
| `scripts/tests/walkthrough*.test.mjs` | Six unit test files |
| `docs/superpowers/runbooks/2026-12-07-onboarding-walkthrough-rollout.md` | Rollout and rollback steps for the user |

**Modified**
- `lib/s3.ts` (`copyObject`)
- `lib/schema.sql`
- `lib/queries.ts` (`getAccountUsage`)
- `app/api/cron/purge-trash/route.ts`
- `app/api/welcome/route.ts`
- `app/api/files/upload/route.ts`
- `app/api/portals/route.ts`
- `app/api/portals/[id]/route.ts`
- `app/api/versions/route.ts`
- `app/providers.tsx`
- `app/globals.css`
- `app/page.tsx`
- `app/new/page.tsx`
- `components/ui/Shell.tsx`
- `components/settings/SettingsShell.tsx`
- `components/portal/PortalTopBar.tsx`
- `components/portal/ShareModal.tsx`
- `components/home/PackagesPanel.tsx`
- `components/shell/CommandPalette.tsx`
- `app/portal/[id]/page.tsx`
- `components/markup/DrawingTools.tsx`
- `components/markup/AnnotationBanner.tsx`
- `components/portal/CommentComposer.tsx`
- `components/portal/FileTreeSidebar.tsx`
- `components/viewers/ModelErrorBoundary.tsx`

---

### Task 1: Walkthrough rules (pure)

**Files:**
- Create: `lib/walkthrough/rules.ts`
- Test: `scripts/tests/walkthroughRules.test.mjs`

**Interfaces:**
- Consumes: nothing.
- Produces (exact names used by later tasks):
  - types: `WalkthroughStatus = 'active'|'finished'|'skipped'`, `WalkthroughOutcome = 'finished'|'skipped'`, `StepPage`, `WalkthroughRow {status, step, startedAt, projectId, portalId}`, `WalkthroughPayload {enabled, status, step, started, projectId, portalId, videoUrl}`, `WalkthroughIds {projectId, portalId}`, `AutoStart`.
  - constants: `LAST_SAVED_STEP = 8`, `COUNTED_STEPS = 9`, `ABANDONED_AFTER_DAYS = 7`, `MIN_WIDTH_PX = 1024`, `WALKTHROUGH_PROJECT_NAME`, `WALKTHROUGH_PACKAGE_NAME`, `DEMO_CHANGELOG`, `PACKAGE_NAME_MAX = 120`, `STEP_KEYS`.
  - functions: `walkthroughEnabled(flag)`, `marksOnWelcome(kind)`, `autoStartDecision({status, started, ownedProjects})`, `nextStepAfter(current, completed)`, `pageForStep(step)`, `pathForStep(step, ids)`, `isOnStepPage(step, pathname, search, ids)`, `showsOffRouteBar(pathname)`, `healedStep(step, {projectLive, packageLive})`, `walkthroughPayload(enabled, row, videoUrl)`, `stepCompletedProperties(step, skipped, auto)`, `cleanPackageName(input)`.

- [ ] **Step 1: Write the failing test**

Create `scripts/tests/walkthroughRules.test.mjs`:

```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  autoStartDecision, cleanPackageName, healedStep, isOnStepPage, marksOnWelcome, nextStepAfter,
  pageForStep, pathForStep, showsOffRouteBar, stepCompletedProperties, walkthroughEnabled,
  walkthroughPayload, STEP_KEYS, WALKTHROUGH_PACKAGE_NAME,
} from '../../lib/walkthrough/rules.ts';
import { stripForbidden } from '../../lib/analytics/events.ts';

test('only the exact value "on" turns the walkthrough on', () => {
  assert.equal(walkthroughEnabled('on'), true);
  for (const v of [undefined, '', 'ON', 'true', '1', 'off']) assert.equal(walkthroughEnabled(v), false);
});

test('only the full /welcome variant is offered the walkthrough', () => {
  assert.equal(marksOnWelcome('full'), true);
  assert.equal(marksOnWelcome('role'), false);
  assert.equal(marksOnWelcome('company'), false);
});

test('auto-start: a new owner starts, an owner with projects is retired, the rest are left alone', () => {
  assert.equal(autoStartDecision({ status: 'active', started: false, ownedProjects: 0 }), 'start');
  assert.equal(autoStartDecision({ status: 'active', started: false, ownedProjects: 1 }), 'retire');
  assert.equal(autoStartDecision({ status: 'active', started: true, ownedProjects: 3 }), 'none');
  assert.equal(autoStartDecision({ status: null, started: false, ownedProjects: 0 }), 'none');
  assert.equal(autoStartDecision({ status: 'finished', started: true, ownedProjects: 0 }), 'none');
  assert.equal(autoStartDecision({ status: 'skipped', started: false, ownedProjects: 0 }), 'none');
});

test('a plain step completes only when it is the current one', () => {
  for (const s of [2, 4, 5, 6, 7]) assert.equal(nextStepAfter(s, s), s + 1);
  assert.equal(nextStepAfter(4, 2), null, 'a stale tab finishing step 2 again');
  assert.equal(nextStepAfter(4, 5), null, 'a step from the future');
  assert.equal(nextStepAfter(null, 2), null);
});

test('steps 1, 3 and 8 have routes of their own and are refused as plain steps', () => {
  for (const s of [1, 3, 8]) assert.equal(nextStepAfter(s, s), null);
});

test('each step lives on one page', () => {
  assert.deepEqual(
    [1, 2, 3, 4, 5, 6, 7, 8, 9].map(pageForStep),
    ['dashboard', 'dashboard', 'upload', 'viewer', 'viewer', 'viewer', 'viewer', 'viewer', 'dashboard'],
  );
});

test('the path for a step names the walkthrough project or package', () => {
  const ids = { projectId: 'p 1', portalId: 'po1' };
  assert.equal(pathForStep(1, ids), '/');
  assert.equal(pathForStep(3, ids), '/new?project=p%201');
  assert.equal(pathForStep(6, ids), '/portal/po1');
  assert.equal(pathForStep(6, { projectId: 'p', portalId: null }), '/', 'no package yet: the dashboard');
});

test('the upload step is only on /new for the walkthrough project', () => {
  const ids = { projectId: 'p1', portalId: null };
  assert.equal(isOnStepPage(3, '/new', '?project=p1', ids), true);
  assert.equal(isOnStepPage(3, '/new', '?project=other', ids), false);
  assert.equal(isOnStepPage(3, '/new', '', ids), false);
  assert.equal(isOnStepPage(3, '/', '', ids), false);
});

test('viewer steps are only on the walkthrough package itself, not its settings', () => {
  const ids = { projectId: 'p1', portalId: 'po1' };
  assert.equal(isOnStepPage(5, '/portal/po1', '?submission=v&file=f', ids), true);
  assert.equal(isOnStepPage(5, '/portal/po1/settings', '', ids), false);
  assert.equal(isOnStepPage(5, '/portal/other', '', ids), false);
  assert.equal(isOnStepPage(1, '/', '', ids), true);
  assert.equal(isOnStepPage(1, '/settings/account', '', ids), false);
});

test('the off-route bar never shows on sign-in, sign-up or /welcome', () => {
  for (const p of ['/', '/new', '/pricing', '/portal/x', '/portal/x/settings', '/settings/account']) {
    assert.equal(showsOffRouteBar(p), true, p);
  }
  for (const p of ['/login', '/signup', '/welcome', '/invite/abc', '/billing/success', '/verify-email']) {
    assert.equal(showsOffRouteBar(p), false, p);
  }
});

test('a step whose project or package has gone falls back to recreate it', () => {
  assert.equal(healedStep(5, { projectLive: true, packageLive: true }), 5);
  assert.equal(healedStep(5, { projectLive: true, packageLive: false }), 3);
  assert.equal(healedStep(5, { projectLive: false, packageLive: false }), 1);
  assert.equal(healedStep(3, { projectLive: true, packageLive: false }), 3);
  assert.equal(healedStep(2, { projectLive: false, packageLive: false }), 1);
  assert.equal(healedStep(1, { projectLive: false, packageLive: false }), 1);
  assert.equal(healedStep(null, { projectLive: false, packageLive: false }), null);
});

test('the payload hides everything but the video link when the switch is off', () => {
  const row = { status: 'active', step: 4, startedAt: '2026-12-07T00:00:00Z', projectId: 'p', portalId: 'po' };
  assert.deepEqual(walkthroughPayload(false, row, 'https://v.test'), {
    enabled: false, status: null, step: null, started: false, projectId: null, portalId: null, videoUrl: 'https://v.test',
  });
  assert.deepEqual(walkthroughPayload(true, row, null), {
    enabled: true, status: 'active', step: 4, started: true, projectId: 'p', portalId: 'po', videoUrl: null,
  });
  assert.equal(walkthroughPayload(true, null, null).status, null, 'no row (deleted account): nothing');
});

test('a finished walkthrough reports no step and no ids', () => {
  const row = { status: 'finished', step: 8, startedAt: new Date(), projectId: 'p', portalId: 'po' };
  const out = walkthroughPayload(true, row, null);
  assert.equal(out.status, 'finished');
  assert.equal(out.step, null);
  assert.equal(out.projectId, null);
  assert.equal(out.portalId, null);
});

test('step analytics use step_key, which the analytics scrubber keeps', () => {
  const props = stepCompletedProperties(5, true, false);
  assert.deepEqual(props, { step: 5, step_key: 'markup', skipped: true, auto_skipped: false });
  assert.deepEqual(stripForbidden(props), props);
  assert.deepEqual(stripForbidden({ step_name: 'markup' }), {}, 'why it is not called step_name');
  for (let s = 1; s <= 9; s += 1) assert.match(STEP_KEYS[s], /^[a-z_]+$/);
});

test('a typed package name is kept, trimmed and capped; a blank one falls back', () => {
  assert.equal(cleanPackageName('  Lobby  '), 'Lobby');
  assert.equal(cleanPackageName(''), WALKTHROUGH_PACKAGE_NAME);
  assert.equal(cleanPackageName(42), WALKTHROUGH_PACKAGE_NAME);
  assert.equal(cleanPackageName('x'.repeat(300)).length, 120);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test scripts/tests/walkthroughRules.test.mjs`
Expected: FAIL with `ERR_MODULE_NOT_FOUND` for `lib/walkthrough/rules.ts`.

- [ ] **Step 3: Write the implementation**

Create `lib/walkthrough/rules.ts`:

```ts
/**
 * Onboarding walkthrough: the rules, with no I/O.
 * Spec: docs/superpowers/specs/2026-12-07-onboarding-walkthrough-design.md
 *
 * Pure so `node --test` can load it: relative imports only, nothing from '@/'.
 */

export type WalkthroughStatus = 'active' | 'finished' | 'skipped';
export type WalkthroughOutcome = 'finished' | 'skipped';
export type StepPage = 'dashboard' | 'upload' | 'viewer';
export type AutoStart = 'start' | 'retire' | 'none';

/** Steps 1–8 are saved on the account; 9 (Help) and 10 (the glow) live only in the browser. */
export const LAST_SAVED_STEP = 8;
/** The bottom bar counts nine. */
export const COUNTED_STEPS = 9;
/** Walkthrough projects older than this are purged by the nightly job, whatever their state. */
export const ABANDONED_AFTER_DAYS = 7;
/** Tailwind `lg`. Narrower, the walkthrough waits. */
export const MIN_WIDTH_PX = 1024;
export const WALKTHROUGH_PROJECT_NAME = 'Walkthrough project';
export const WALKTHROUGH_PACKAGE_NAME = 'Walkthrough demo';
export const DEMO_CHANGELOG = 'First submission';
export const PACKAGE_NAME_MAX = 120;

/**
 * The analytics `step_key` for each step. Never `step_name`: lib/analytics/events.ts drops every
 * property whose key ends in `name`.
 */
export const STEP_KEYS: Readonly<Record<number, string>> = {
  1: 'new_project',
  2: 'add_package',
  3: 'demo_upload',
  4: 'pin_comment',
  5: 'markup',
  6: 'switch_file',
  7: 'share',
  8: 'home',
  9: 'help',
};

/** Steps completed through POST /api/walkthrough/step. 1, 3 and 8 have routes of their own. */
const PLAIN_STEPS: ReadonlySet<number> = new Set([2, 4, 5, 6, 7]);

export interface WalkthroughRow {
  status: WalkthroughStatus | null;
  step: number | null;
  startedAt: string | Date | null;
  projectId: string | null;
  /** The walkthrough project's package, once its submission is published. */
  portalId: string | null;
}

export interface WalkthroughPayload {
  enabled: boolean;
  status: WalkthroughStatus | null;
  step: number | null;
  started: boolean;
  projectId: string | null;
  portalId: string | null;
  videoUrl: string | null;
}

export interface WalkthroughIds {
  projectId: string | null;
  portalId: string | null;
}

export function walkthroughEnabled(flag: string | undefined): boolean {
  return flag === 'on';
}

/** Only the `full` /welcome variant, a self-signup owner, is offered the walkthrough. */
export function marksOnWelcome(kind: string): boolean {
  return kind === 'full';
}

/**
 * The first automatic display. An account that already owns a project (live or trashed, not
 * counting walkthrough projects) has its walkthrough retired quietly instead.
 */
export function autoStartDecision(input: {
  status: WalkthroughStatus | null;
  started: boolean;
  ownedProjects: number;
}): AutoStart {
  if (input.status !== 'active' || input.started) return 'none';
  return input.ownedProjects > 0 ? 'retire' : 'start';
}

/** The step after `completed`, or null unless `completed` is the current, plainly-completed step. */
export function nextStepAfter(current: number | null, completed: number): number | null {
  if (current === null || completed !== current || !PLAIN_STEPS.has(completed)) return null;
  return completed + 1;
}

export function pageForStep(step: number): StepPage {
  if (step === 3) return 'upload';
  if (step >= 4 && step <= LAST_SAVED_STEP) return 'viewer';
  return 'dashboard';
}

/** Where Continue walkthrough goes. */
export function pathForStep(step: number, ids: WalkthroughIds): string {
  const page = pageForStep(step);
  if (page === 'upload' && ids.projectId) return `/new?project=${encodeURIComponent(ids.projectId)}`;
  if (page === 'viewer' && ids.portalId) return `/portal/${ids.portalId}`;
  return '/';
}

export function isOnStepPage(step: number, pathname: string, search: string, ids: WalkthroughIds): boolean {
  const page = pageForStep(step);
  if (page === 'dashboard') return pathname === '/';
  if (page === 'upload') {
    return (
      pathname === '/new' &&
      ids.projectId !== null &&
      new URLSearchParams(search).get('project') === ids.projectId
    );
  }
  return ids.portalId !== null && pathname === `/portal/${ids.portalId}`;
}

/** Signed-in app pages, where the off-route bar may appear. Never sign-in, sign-up or /welcome. */
export function showsOffRouteBar(pathname: string): boolean {
  return (
    pathname === '/' ||
    pathname === '/new' ||
    pathname === '/pricing' ||
    pathname.startsWith('/portal/') ||
    pathname.startsWith('/settings')
  );
}

/** A saved step whose project or package has gone (trashed, purged) falls back to recreate it. */
export function healedStep(
  step: number | null,
  state: { projectLive: boolean; packageLive: boolean },
): number | null {
  if (step === null) return null;
  if (step >= 2 && !state.projectLive) return 1;
  if (step >= 4 && !state.packageLive) return 3;
  return step;
}

/** What GET /api/walkthrough and every walkthrough route answers with. */
export function walkthroughPayload(
  enabled: boolean,
  row: WalkthroughRow | null,
  videoUrl: string | null,
): WalkthroughPayload {
  if (!enabled || !row) {
    return { enabled, status: null, step: null, started: false, projectId: null, portalId: null, videoUrl };
  }
  const active = row.status === 'active';
  return {
    enabled,
    status: row.status,
    step: active ? row.step : null,
    started: row.startedAt !== null,
    projectId: active ? row.projectId : null,
    portalId: active ? row.portalId : null,
    videoUrl,
  };
}

/** Properties of `walkthrough_step_completed`. */
export function stepCompletedProperties(step: number, skipped: boolean, auto: boolean) {
  return { step, step_key: STEP_KEYS[step] ?? 'unknown', skipped, auto_skipped: auto };
}

/** The package name typed on the walkthrough upload screen, or the default. */
export function cleanPackageName(input: unknown): string {
  const name = typeof input === 'string' ? input.trim().slice(0, PACKAGE_NAME_MAX) : '';
  return name || WALKTHROUGH_PACKAGE_NAME;
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `node --test scripts/tests/walkthroughRules.test.mjs`
Expected: PASS, 15 tests, 0 failures.

- [ ] **Step 5: Commit**

```bash
git add lib/walkthrough/rules.ts scripts/tests/walkthroughRules.test.mjs
git commit -m "feat(walkthrough): pure rules for eligibility, step order and pages

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---
### Task 2: Signals, the step machine and hint copy (pure)

**Files:**
- Create: `lib/walkthrough/signals.ts`
- Create: `lib/walkthrough/machine.ts`
- Create: `lib/walkthrough/steps.ts`
- Test: `scripts/tests/walkthroughMachine.test.mjs`
- Test: `scripts/tests/walkthroughSteps.test.mjs`

`machine.ts` imports `DEMO_COUNT` from `lib/walkthrough/demoFiles.ts`, which Task 3 creates. Create `demoFiles.ts` first, exactly as Task 3 Step 3 shows it, and commit it with this task. Task 3 then only adds its test.

**Interfaces:**
- Consumes: `DEMO_COUNT` from `lib/walkthrough/demoFiles.ts`.
- Produces:
  - `signals.ts`: `SIGNAL_EVENT`, `COMMAND_EVENT`, the `WalkthroughSignal` union and `WalkthroughCommand = 'reset-tools' | 'select-pdf' | 'close-share'`.
    - Signal names: `add-package-clicked`, `demo-files-changed{count}`, `pin-mode{on}`, `pin-placed`, `pin-cleared`, `comment-sent{pinned, hasAttachment}`, `markup-session{open}`, `markup-object-added{type}`, `markup-applied`, `file-switched{fileId}`, `share-opened`, `share-closed`, `share-understood`, `viewer-load-failed`.
    - Functions: `walkthroughSignal(signal)`, `walkthroughCommand(command)`, and `onWalkthroughCommand(handler) => unsubscribe`.
  - `machine.ts`:
    - types: `Marks`, `Progress {sub, marks, stepStartFileId, currentFileId, fallbackPdf, demoCount}`, `Effect`;
    - constant: `DRAW_TYPES`;
    - functions: `initialProgress()`, `startStep(progress, step)`, `applySignal(progress, step|null, signal) => {progress, effects}`, `canAutoSkip(step)`, `commandsOnSkip(step)`.
  - `steps.ts`:
    - `TARGET_IDS` and `TargetId`;
    - `Hint {title, body, ring, hole?, extra?, skippable}` and `HintContext {fallbackPdf, hasProjects}`;
    - `SUB_HINTS` and `hintFor(step, sub, ctx) => Hint | null`.

- [ ] **Step 1: Write the failing tests**

Create `scripts/tests/walkthroughMachine.test.mjs`:

```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  applySignal, canAutoSkip, commandsOnSkip, initialProgress, startStep,
} from '../../lib/walkthrough/machine.ts';

/** Runs signals through one step, collecting every effect. */
function run(step, signals, from = startStep(initialProgress(), step)) {
  let progress = from;
  const effects = [];
  for (const signal of signals) {
    const out = applySignal(progress, step, signal);
    progress = out.progress;
    effects.push(...out.effects);
  }
  return { progress, effects, completed: effects.some((e) => e.type === 'complete') };
}

test('step 2 completes on Add a package', () => {
  assert.equal(run(2, [{ name: 'add-package-clicked' }]).completed, true);
  assert.equal(run(2, [{ name: 'share-opened' }]).completed, false);
});

test('step 3 moves to Send once all four demo files are in, and back if one is removed', () => {
  assert.equal(run(3, [{ name: 'demo-files-changed', count: 3 }]).progress.sub, 0);
  assert.equal(run(3, [{ name: 'demo-files-changed', count: 4 }]).progress.sub, 1);
  const back = run(3, [{ name: 'demo-files-changed', count: 4 }, { name: 'demo-files-changed', count: 3 }]);
  assert.equal(back.progress.sub, 0);
  assert.equal(back.completed, false, 'step 3 completes on the server, never here');
});

test('step 4: pin, place, send', () => {
  const r = run(4, [
    { name: 'pin-mode', on: true },
    { name: 'pin-placed' },
    { name: 'pin-mode', on: false }, // placing a pin switches pin mode off by itself
    { name: 'comment-sent', pinned: true, hasAttachment: false },
  ]);
  assert.equal(r.completed, true);
});

test('step 4: each signal moves the sub-hint', () => {
  assert.equal(run(4, [{ name: 'pin-mode', on: true }]).progress.sub, 1);
  assert.equal(run(4, [{ name: 'pin-mode', on: true }, { name: 'pin-placed' }]).progress.sub, 2);
  assert.equal(run(4, [{ name: 'pin-mode', on: true }, { name: 'pin-mode', on: false }]).progress.sub, 0, 'switched off before placing');
  assert.equal(run(4, [{ name: 'pin-placed' }, { name: 'pin-cleared' }]).progress.sub, 0, 'the placed pin was removed');
  assert.equal(run(4, [{ name: 'pin-placed' }, { name: 'pin-mode', on: true }]).progress.sub, 2, 'arming again keeps the pin');
});

test('step 4: an unpinned comment does not count', () => {
  assert.equal(run(4, [{ name: 'comment-sent', pinned: false, hasAttachment: false }]).completed, false);
});

test('step 5: mark, arrow, text, tick, send', () => {
  const steps = [
    [{ name: 'markup-session', open: true }, 0],
    [{ name: 'markup-object-added', type: 'freehand' }, 1],
    [{ name: 'markup-object-added', type: 'arrow' }, 2],
    [{ name: 'markup-object-added', type: 'text' }, 3],
    [{ name: 'markup-applied' }, 4],
    [{ name: 'markup-session', open: false }, 4], // the session closing after the tick undoes nothing
  ];
  let progress = startStep(initialProgress(), 5);
  for (const [signal, sub] of steps) {
    progress = applySignal(progress, 5, signal).progress;
    assert.equal(progress.sub, sub, signal.name);
  }
  const out = applySignal(progress, 5, { name: 'comment-sent', pinned: false, hasAttachment: true });
  assert.deepEqual(out.effects, [{ type: 'complete' }]);
});

test('step 5: the marks can come in any order, and every shape counts as the drawing', () => {
  for (const shape of ['line', 'rect', 'ellipse', 'cloud', 'highlight']) {
    const r = run(5, [
      { name: 'markup-object-added', type: 'text' },
      { name: 'markup-object-added', type: 'arrow' },
      { name: 'markup-object-added', type: shape },
    ]);
    assert.equal(r.progress.sub, 3, shape);
  }
});

test('step 5: an arrow is not the drawing mark', () => {
  assert.equal(run(5, [{ name: 'markup-object-added', type: 'arrow' }]).progress.sub, 0);
});

test('step 5: discarding the session starts the step again', () => {
  const r = run(5, [
    { name: 'markup-object-added', type: 'freehand' },
    { name: 'markup-object-added', type: 'arrow' },
    { name: 'markup-session', open: false },
  ]);
  assert.equal(r.progress.sub, 0);
  assert.deepEqual(r.progress.marks, { draw: false, arrow: false, text: false });
});

test('step 5: pressing the tick before all three marks starts again', () => {
  const r = run(5, [{ name: 'markup-object-added', type: 'freehand' }, { name: 'markup-applied' }]);
  assert.equal(r.progress.sub, 0);
});

test('step 5: a comment without the markup attached does not count, and starts again', () => {
  const r = run(5, [
    { name: 'markup-object-added', type: 'rect' },
    { name: 'markup-object-added', type: 'arrow' },
    { name: 'markup-object-added', type: 'text' },
    { name: 'markup-applied' },
    { name: 'comment-sent', pinned: false, hasAttachment: false },
  ]);
  assert.equal(r.completed, false);
  assert.equal(r.progress.sub, 0);
});

test('step 6: any other file completes it; the same file does not', () => {
  const opened = applySignal(initialProgress(), null, { name: 'file-switched', fileId: 'model' }).progress;
  const atSix = startStep(opened, 6);
  assert.equal(atSix.stepStartFileId, 'model');
  assert.equal(applySignal(atSix, 6, { name: 'file-switched', fileId: 'model' }).effects.length, 0);
  assert.deepEqual(applySignal(atSix, 6, { name: 'file-switched', fileId: 'pdf' }).effects, [{ type: 'complete' }]);
});

test('step 6 resumed before the first file is known takes the first one as its start', () => {
  const r = run(6, [{ name: 'file-switched', fileId: 'model' }]);
  assert.equal(r.completed, false);
  assert.equal(run(6, [{ name: 'file-switched', fileId: 'model' }, { name: 'file-switched', fileId: 'png' }]).completed, true);
});

test('step 7: open, close, open, understand', () => {
  assert.equal(run(7, [{ name: 'share-opened' }]).progress.sub, 1);
  assert.equal(run(7, [{ name: 'share-opened' }, { name: 'share-closed' }]).progress.sub, 0);
  assert.equal(run(7, [{ name: 'share-opened' }, { name: 'share-understood' }]).completed, true);
});

test('the 3D model failing at step 4 or 5 switches to the PDF once', () => {
  for (const step of [4, 5]) {
    const first = run(step, [{ name: 'viewer-load-failed' }]);
    assert.equal(first.progress.fallbackPdf, true);
    assert.deepEqual(first.effects, [{ type: 'command', command: 'select-pdf' }]);
    const again = run(step, [{ name: 'viewer-load-failed' }], first.progress);
    assert.deepEqual(again.effects, [], 'no second fallback');
  }
  assert.deepEqual(run(6, [{ name: 'viewer-load-failed' }]).effects, []);
});

test('page facts are tracked even when no step is on screen', () => {
  let p = applySignal(initialProgress(), null, { name: 'file-switched', fileId: 'f1' }).progress;
  p = applySignal(p, null, { name: 'demo-files-changed', count: 2 }).progress;
  assert.equal(p.currentFileId, 'f1');
  assert.equal(p.demoCount, 2);
  assert.deepEqual(applySignal(p, null, { name: 'add-package-clicked' }).effects, []);
});

test('a new step clears sub-hints and marks but keeps what is true of the page', () => {
  const mid = run(5, [{ name: 'markup-object-added', type: 'freehand' }, { name: 'file-switched', fileId: 'f9' }]).progress;
  const next = startStep(mid, 6);
  assert.equal(next.sub, 0);
  assert.deepEqual(next.marks, { draw: false, arrow: false, text: false });
  assert.equal(next.currentFileId, 'f9');
  assert.equal(next.stepStartFileId, 'f9');
  const withFiles = { ...initialProgress(), demoCount: 4 };
  assert.equal(startStep(withFiles, 3).sub, 1, 'step 3 resumed with all four already in');
});

test('steps 1, 3 and 9 are never auto-skipped; skips put tools down and close Share', () => {
  assert.deepEqual([1, 2, 3, 4, 5, 6, 7, 8, 9].filter(canAutoSkip), [2, 4, 5, 6, 7, 8]);
  assert.deepEqual(commandsOnSkip(4), ['reset-tools']);
  assert.deepEqual(commandsOnSkip(5), ['reset-tools']);
  assert.deepEqual(commandsOnSkip(7), ['close-share']);
  assert.deepEqual(commandsOnSkip(6), []);
});
```

Create `scripts/tests/walkthroughSteps.test.mjs`:

```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SUB_HINTS, TARGET_IDS, hintFor } from '../../lib/walkthrough/steps.ts';

const CONTEXTS = [
  { fallbackPdf: false, hasProjects: false },
  { fallbackPdf: true, hasProjects: false },
  { fallbackPdf: false, hasProjects: true },
];

function everyHint() {
  const out = [];
  for (const ctx of CONTEXTS) {
    for (const [step, count] of Object.entries(SUB_HINTS)) {
      for (let sub = 0; sub < count; sub += 1) out.push({ step: Number(step), sub, ctx, hint: hintFor(Number(step), sub, ctx) });
    }
  }
  return out;
}

test('every step and sub-hint has copy and something to light', () => {
  for (const { step, sub, hint } of everyHint()) {
    assert.ok(hint, `step ${step}.${sub}`);
    assert.ok(hint.title.length > 0);
    assert.ok(hint.ring.length > 0);
  }
  assert.equal(hintFor(10, 0, CONTEXTS[0]), null, 'step 10 is the glow, not a hint');
});

test('every target id is used, and nothing outside the list is', () => {
  const used = new Set(everyHint().flatMap(({ hint }) => [...hint.ring, ...(hint.hole ?? [])]));
  assert.deepEqual([...used].sort(), [...TARGET_IDS].sort());
});

test('step 3 cannot be skipped, and step 9 has Got it instead', () => {
  for (const { step, hint } of everyHint()) {
    assert.equal(hint.skippable, step !== 3 && step !== 9, `step ${step}`);
  }
});

test('on the PDF fallback the copy says the drawing, never the model', () => {
  for (const { step, ctx, hint } of everyHint()) {
    if (!ctx.fallbackPdf || (step !== 4 && step !== 5)) continue;
    const text = `${hint.title} ${hint.body ?? ''}`;
    assert.doesNotMatch(text, /the model/);
  }
  assert.match(hintFor(4, 0, CONTEXTS[1]).body, /the drawing/);
});

test('step 9 only says the space is all yours when the dashboard is empty', () => {
  assert.match(hintFor(9, 0, CONTEXTS[0]).body, /all yours/);
  assert.doesNotMatch(hintFor(9, 0, CONTEXTS[2]).body, /all yours/);
});

test('copy follows the vocabulary rules', () => {
  for (const { hint } of everyHint()) {
    assert.doesNotMatch(`${hint.title} ${hint.body ?? ''}`, /portal|version|participant/i);
  }
});
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `node --test scripts/tests/walkthroughMachine.test.mjs scripts/tests/walkthroughSteps.test.mjs`
Expected: FAIL with `ERR_MODULE_NOT_FOUND`.

- [ ] **Step 3: Write `lib/walkthrough/signals.ts`**

```ts
/**
 * How the existing screens tell the walkthrough what just happened (signals), and how it asks them
 * to act (commands). Window events, the same pattern as openUpgradeDialog. With no walkthrough
 * running nothing listens, so every call site is safe to leave in place.
 */

export const SIGNAL_EVENT = 'stiko:walkthrough';
export const COMMAND_EVENT = 'stiko:walkthrough-command';

export type WalkthroughSignal =
  | { name: 'add-package-clicked' }
  | { name: 'demo-files-changed'; count: number }
  | { name: 'pin-mode'; on: boolean }
  | { name: 'pin-placed' }
  | { name: 'pin-cleared' }
  | { name: 'comment-sent'; pinned: boolean; hasAttachment: boolean }
  | { name: 'markup-session'; open: boolean }
  | { name: 'markup-object-added'; type: string }
  | { name: 'markup-applied' }
  | { name: 'file-switched'; fileId: string }
  | { name: 'share-opened' }
  | { name: 'share-closed' }
  | { name: 'share-understood' }
  | { name: 'viewer-load-failed' };

/** reset-tools: end a markup session and pin mode. select-pdf: open the package's PDF. close-share. */
export type WalkthroughCommand = 'reset-tools' | 'select-pdf' | 'close-share';

export function walkthroughSignal(signal: WalkthroughSignal): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent<WalkthroughSignal>(SIGNAL_EVENT, { detail: signal }));
}

export function walkthroughCommand(command: WalkthroughCommand): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent<WalkthroughCommand>(COMMAND_EVENT, { detail: command }));
}

/** Subscribe to commands. Returns the unsubscribe, so it can be an effect's return value. */
export function onWalkthroughCommand(handler: (command: WalkthroughCommand) => void): () => void {
  const listener = (e: Event) => handler((e as CustomEvent<WalkthroughCommand>).detail);
  window.addEventListener(COMMAND_EVENT, listener);
  return () => window.removeEventListener(COMMAND_EVENT, listener);
}
```

- [ ] **Step 4: Write `lib/walkthrough/machine.ts`**

```ts
/**
 * Onboarding walkthrough: how signals move the current step along. Pure (node --test).
 *
 * The provider owns the step number, which is saved on the account. This owns what happens inside
 * a step: which sub-hint shows, and when the step is done. Sub-hints follow real state rather than a
 * script, so switching pin mode off mid-step 4 goes back to "Click the pin" (spec: The sequence).
 */
import type { WalkthroughCommand, WalkthroughSignal } from './signals.ts';
import { DEMO_COUNT } from './demoFiles.ts';

export interface Marks {
  draw: boolean;
  arrow: boolean;
  text: boolean;
}

export interface Progress {
  /** Which sub-hint of the current step is showing. */
  sub: number;
  /** Step 5: what has been drawn in this markup session. */
  marks: Marks;
  /** The file open when step 6 began; opening any other file completes it. */
  stepStartFileId: string | null;
  currentFileId: string | null;
  /** The 3D model failed, so steps 4 and 5 run on the PDF. Set once per run. */
  fallbackPdf: boolean;
  /** Demo files in the drop box at step 3. */
  demoCount: number;
}

export type Effect = { type: 'complete' } | { type: 'command'; command: WalkthroughCommand };

type Outcome = { progress: Progress; effects: Effect[] };

/** Freehand, highlighter or any shape is the "draw" in "Mark it up". Arrow and text are their own. */
export const DRAW_TYPES: ReadonlySet<string> = new Set(['freehand', 'highlight', 'line', 'rect', 'ellipse', 'cloud']);

const NO_MARKS: Marks = { draw: false, arrow: false, text: false };
/** Step 5's last sub-hint: the markup is attached, send the comment. */
const SEND = 4;
const AUTO_SKIPPABLE: ReadonlySet<number> = new Set([2, 4, 5, 6, 7, 8]);

const stay = (progress: Progress): Outcome => ({ progress, effects: [] });
const complete = (progress: Progress): Outcome => ({ progress, effects: [{ type: 'complete' }] });

export function initialProgress(): Progress {
  return { sub: 0, marks: NO_MARKS, stepStartFileId: null, currentFileId: null, fallbackPdf: false, demoCount: 0 };
}

/** A new step begins: its sub-hints reset, while what is true of the page carries over. */
export function startStep(p: Progress, step: number): Progress {
  return {
    ...p,
    sub: step === 3 && p.demoCount >= DEMO_COUNT ? 1 : 0,
    marks: NO_MARKS,
    stepStartFileId: step === 6 ? p.currentFileId : null,
  };
}

/**
 * Applies one signal. `step` is null when no step is on screen: page facts (the open file, the demo
 * count) are still recorded, so a step that starts later knows them, but nothing completes.
 */
export function applySignal(p: Progress, step: number | null, s: WalkthroughSignal): Outcome {
  let next = p;
  if (s.name === 'file-switched') next = { ...next, currentFileId: s.fileId };
  if (s.name === 'demo-files-changed') next = { ...next, demoCount: s.count };

  switch (step) {
    case 2:
      return s.name === 'add-package-clicked' ? complete(next) : stay(next);
    case 3:
      return s.name === 'demo-files-changed' ? stay({ ...next, sub: s.count >= DEMO_COUNT ? 1 : 0 }) : stay(next);
    case 4:
    case 5:
      if (s.name === 'viewer-load-failed') {
        if (next.fallbackPdf) return stay(next);
        return { progress: { ...next, fallbackPdf: true }, effects: [{ type: 'command', command: 'select-pdf' }] };
      }
      return step === 4 ? pinStep(next, s) : markupStep(next, s);
    case 6:
      if (s.name !== 'file-switched') return stay(next);
      if (next.stepStartFileId === null) return stay({ ...next, stepStartFileId: s.fileId });
      return s.fileId !== next.stepStartFileId ? complete(next) : stay(next);
    case 7:
      if (s.name === 'share-opened') return stay({ ...next, sub: 1 });
      if (s.name === 'share-closed') return stay({ ...next, sub: 0 });
      return s.name === 'share-understood' ? complete(next) : stay(next);
    default:
      return stay(next);
  }
}

/** Step 4: arm the pin (0), place it (1), write and send (2). */
function pinStep(p: Progress, s: WalkthroughSignal): Outcome {
  switch (s.name) {
    case 'pin-mode':
      // Placing a pin switches pin mode off by itself, so "off" only rewinds before a pin is down.
      if (s.on) return stay({ ...p, sub: p.sub === 2 ? 2 : 1 });
      return stay({ ...p, sub: p.sub === 1 ? 0 : p.sub });
    case 'pin-placed':
      return stay({ ...p, sub: 2 });
    case 'pin-cleared':
      return stay({ ...p, sub: p.sub === 2 ? 0 : p.sub });
    case 'comment-sent':
      return s.pinned ? complete(p) : stay(p);
    default:
      return stay(p);
  }
}

/** Step 5's sub-hint follows what has been drawn, in any order: drawing, arrow, text, then the tick. */
function markupSub(m: Marks): number {
  if (!m.draw) return 0;
  if (!m.arrow) return 1;
  if (!m.text) return 2;
  return 3;
}

function markupStep(p: Progress, s: WalkthroughSignal): Outcome {
  const restart: Progress = { ...p, sub: 0, marks: NO_MARKS };
  switch (s.name) {
    case 'markup-object-added': {
      if (p.sub >= SEND) return stay(p);
      const marks: Marks = {
        draw: p.marks.draw || DRAW_TYPES.has(s.type),
        arrow: p.marks.arrow || s.type === 'arrow',
        text: p.marks.text || s.type === 'text',
      };
      return stay({ ...p, marks, sub: markupSub(marks) });
    }
    case 'markup-applied':
      return stay(p.sub === 3 ? { ...p, sub: SEND } : restart);
    case 'markup-session':
      // Closed without the tick (Discard, or a reset): start the step again.
      return !s.open && p.sub < SEND ? stay(restart) : stay(p);
    case 'comment-sent':
      if (p.sub !== SEND) return stay(p);
      return s.hasAttachment ? complete(p) : stay(restart);
    default:
      return stay(p);
  }
}

/** Steps a missing target may skip on its own. Never 1 or 3 (later steps depend on them), never 9. */
export function canAutoSkip(step: number): boolean {
  return AUTO_SKIPPABLE.has(step);
}

/** What the screens must undo when a step is skipped, so the next step starts clean. */
export function commandsOnSkip(step: number): WalkthroughCommand[] {
  if (step === 4 || step === 5) return ['reset-tools'];
  if (step === 7) return ['close-share'];
  return [];
}
```

- [ ] **Step 5: Write `lib/walkthrough/steps.ts`**

```ts
/**
 * Onboarding walkthrough: what each step says and lights (spec: The sequence). Pure (node --test).
 * Copy rules: "package", "submission", "review" only as a verb; never portal, version or participant.
 */

/** Every `data-walkthrough` value a screen carries. */
export const TARGET_IDS = [
  'new-project',
  'add-package',
  'demo-drop',
  'package-name',
  'create-package',
  'comment-pin',
  'viewport',
  'composer',
  'draw-tools',
  'shapes-menu',
  'arrow-tool',
  'text-tool',
  'markup-apply',
  'file-list',
  'share',
  'share-modal',
  'home',
  'help',
] as const;

export type TargetId = (typeof TARGET_IDS)[number];
export type HintExtra = 'demo-counter' | 'help-items';

export interface Hint {
  title: string;
  body: string | null;
  /** Lit with the ring: the thing being taught. Every element carrying one of these ids counts. */
  ring: TargetId[];
  /** Also left clickable under the dim, besides the ring (for example the viewport to draw on). */
  hole?: TargetId[];
  extra?: HintExtra;
  skippable: boolean;
}

export interface HintContext {
  /** The 3D model failed and steps 4–5 run on the PDF. */
  fallbackPdf: boolean;
  /** Step 9: the account still has projects (a replay), so the dashboard is not empty. */
  hasProjects: boolean;
}

/** How many sub-hints each step has. */
export const SUB_HINTS: Readonly<Record<number, number>> = { 1: 1, 2: 1, 3: 2, 4: 3, 5: 5, 6: 1, 7: 2, 8: 1, 9: 1 };

export function hintFor(step: number, sub: number, ctx: HintContext): Hint | null {
  const subject = ctx.fallbackPdf ? 'the drawing' : 'the model';
  switch (step) {
    case 1:
      return {
        title: 'Start with a project',
        body: 'A project holds the files you send out for review. We’ll make a practice one together. It takes about two minutes.',
        ring: ['new-project'],
        skippable: true,
      };
    case 2:
      return {
        title: 'Add a package',
        body: 'A package is a set of files you send for review.',
        ring: ['add-package'],
        skippable: true,
      };
    case 3:
      return sub === 0
        ? {
            title: 'Drag the demo files in',
            body: 'These are practice files, so you can try everything safely. Drag them onto the box, or click one to add it.',
            ring: ['demo-drop'],
            extra: 'demo-counter',
            skippable: false,
          }
        : {
            title: 'Send it for review',
            body: 'This creates the package and opens it.',
            ring: ['create-package'],
            hole: ['package-name'],
            skippable: false,
          };
    case 4:
      if (sub === 0) {
        return { title: 'Pin a comment', body: `Click the pin, then click anywhere on ${subject}.`, ring: ['comment-pin'], skippable: true };
      }
      if (sub === 1) return { title: `Click anywhere on ${subject}`, body: null, ring: ['viewport'], skippable: true };
      return { title: 'Write a comment and send it', body: null, ring: ['composer'], skippable: true };
    case 5:
      if (sub === 0) {
        return {
          title: 'Mark it up',
          body: `Draw on ${subject}, freehand or with a shape.`,
          ring: ['draw-tools', 'shapes-menu'],
          hole: ['viewport'],
          skippable: true,
        };
      }
      if (sub === 1) {
        return { title: 'Add an arrow', body: 'Point it at the part you mean.', ring: ['arrow-tool'], hole: ['viewport'], skippable: true };
      }
      if (sub === 2) {
        return { title: 'Type a note', body: 'Pick Text, then click where the note goes.', ring: ['text-tool'], hole: ['viewport'], skippable: true };
      }
      if (sub === 3) {
        return { title: 'Press the green tick', body: 'It attaches your markup to a comment.', ring: ['markup-apply'], skippable: true };
      }
      return { title: 'Send it', body: null, ring: ['composer'], skippable: true };
    case 6:
      return {
        title: 'Switch files',
        body: 'Every file in the package is here. Open another one.',
        ring: ['file-list'],
        skippable: true,
      };
    case 7:
      return sub === 0
        ? { title: 'Share with your team', body: 'See how to invite people or share a link.', ring: ['share'], skippable: true }
        : { title: 'Share with your team', body: 'You don’t have to invite anyone now.', ring: ['share-modal'], skippable: true };
    case 8:
      return { title: 'Head back to your dashboard', body: 'This button is on every page.', ring: ['home'], skippable: true };
    case 9:
      return {
        title: 'Help is always here',
        body: ctx.hasProjects
          ? 'We’ve cleared away the practice project. Come back here whenever you want a refresher.'
          : 'We’ve cleared away the practice project, so this space is all yours. Come back here whenever you want a refresher.',
        ring: ['help'],
        extra: 'help-items',
        skippable: false,
      };
    default:
      return null;
  }
}
```

- [ ] **Step 6: Run the tests to verify they pass**

Run: `node --test scripts/tests/walkthroughMachine.test.mjs scripts/tests/walkthroughSteps.test.mjs`
Expected: PASS, 24 tests (18 + 6), 0 failures. (`demoFiles.ts` from Task 3 Step 3 must already exist.)

- [ ] **Step 7: Commit**

```bash
git add lib/walkthrough/signals.ts lib/walkthrough/machine.ts lib/walkthrough/steps.ts lib/walkthrough/demoFiles.ts scripts/tests/walkthroughMachine.test.mjs scripts/tests/walkthroughSteps.test.mjs
git commit -m "feat(walkthrough): signals, the step machine and hint copy

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

**Review follow-up (applied after Task 2 was built).** `Progress` also has `modelFailed: boolean`, a page fact that `viewer-load-failed` sets whatever the step. `Outcome` is exported. A new `enterStep(progress, step): Outcome` wraps `startStep` and returns the `select-pdf` command when step 4 or 5 starts after the model already failed. This covers a reload into the viewer, where the failure can land before the account's step has loaded. Task 8's provider calls `enterStep`, not `startStep`.

---

### Task 3: Bubble placement, video links and the demo file list (pure)

**Files:**
- Create: `lib/walkthrough/placement.ts`
- Create: `lib/walkthrough/video.ts`
- Create: `lib/walkthrough/demoFiles.ts` (already created during Task 2; this task adds its test)
- Test: `scripts/tests/walkthroughPlacement.test.mjs`
- Test: `scripts/tests/walkthroughVideo.test.mjs`
- Test: `scripts/tests/walkthroughDemoFiles.test.mjs`

**Interfaces:**
- Produces:
  - `placement.ts`:
    - types: `Rect {left, top, width, height}`, `Size`, `Side`, `Placement {left, top, side, arrow}`;
    - constants: `GAP = 16`, `MARGIN = 12`, `BAR_CLEARANCE = 76`;
    - functions: `placeBubble(target, bubble, view)`, `unionRect(rects)`, `sameRect(a, b)`.
  - `video.ts`: `safeVideoUrl(raw)` and `embedUrlFor(link)`.
  - `demoFiles.ts`: `DemoKind`, `DemoFile {id, name, label, contentType, sourceKey}`, `DEMO_PREFIX`, `DEMO_FILES`, `DEMO_COUNT`.

- [ ] **Step 1: Write the failing tests**

Create `scripts/tests/walkthroughPlacement.test.mjs`:

```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BAR_CLEARANCE, GAP, MARGIN, placeBubble, sameRect, unionRect } from '../../lib/walkthrough/placement.ts';

const view = { width: 1280, height: 800 };
const bubble = { width: 320, height: 150 };

test('below the target when there is room, kept inside the screen, arrow on the target', () => {
  const target = { left: 1100, top: 80, width: 120, height: 34 }; // New project, top right
  const p = placeBubble(target, bubble, view);
  assert.equal(p.side, 'below');
  assert.equal(p.top, 80 + 34 + GAP);
  assert.equal(p.left, 1280 - 320 - MARGIN);
  assert.equal(p.arrow, 1160 - p.left);
});

test('above when below would run into the bottom bar', () => {
  const target = { left: 500, top: 560, width: 200, height: 40 };
  const p = placeBubble(target, bubble, view);
  assert.equal(p.side, 'above');
  assert.equal(p.top, 560 - GAP - 150);
});

test('right of a tall target on the left, such as the file list', () => {
  const target = { left: 12, top: 76, width: 260, height: 700 };
  const p = placeBubble(target, bubble, view);
  assert.equal(p.side, 'right');
  assert.equal(p.left, 272 + GAP);
  assert.ok(p.top + 150 <= 800 - BAR_CLEARANCE);
});

test('left of a tall target on the right', () => {
  const target = { left: 1000, top: 76, width: 268, height: 700 };
  const p = placeBubble(target, bubble, view);
  assert.equal(p.side, 'left');
  assert.equal(p.left, 1000 - GAP - 320);
});

test('inside the top-right corner when the target fills the screen', () => {
  const target = { left: 290, top: 76, width: 700, height: 680 }; // the 3D viewport
  const p = placeBubble(target, bubble, view);
  assert.equal(p.side, 'inside');
  assert.equal(p.arrow, null);
  assert.equal(p.left, 990 - 320 - MARGIN - GAP);
  assert.equal(p.top, 76 + MARGIN + GAP);
});

test('the arrow stays clear of the rounded corners', () => {
  const p = placeBubble({ left: 0, top: 60, width: 20, height: 20 }, bubble, view);
  assert.equal(p.left, MARGIN);
  assert.equal(p.arrow, 18);
});

test('unionRect covers every rect with a size and ignores the rest', () => {
  assert.deepEqual(
    unionRect([{ left: 10, top: 10, width: 10, height: 10 }, { left: 40, top: 5, width: 5, height: 30 }, { left: 0, top: 0, width: 0, height: 0 }]),
    { left: 10, top: 5, width: 35, height: 30 },
  );
  assert.equal(unionRect([]), null);
  assert.equal(unionRect([{ left: 3, top: 3, width: 0, height: 9 }]), null);
});

test('sameRect ignores sub-pixel jitter', () => {
  assert.equal(sameRect({ left: 1, top: 1, width: 10, height: 10 }, { left: 1.2, top: 1, width: 10, height: 10.3 }), true);
  assert.equal(sameRect({ left: 1, top: 1, width: 10, height: 10 }, { left: 2, top: 1, width: 10, height: 10 }), false);
  assert.equal(sameRect(null, null), true);
  assert.equal(sameRect(null, { left: 0, top: 0, width: 1, height: 1 }), false);
});
```

Create `scripts/tests/walkthroughVideo.test.mjs`:

```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { embedUrlFor, safeVideoUrl } from '../../lib/walkthrough/video.ts';

test('the configured link must be https', () => {
  assert.equal(safeVideoUrl(' https://www.loom.com/share/abc '), 'https://www.loom.com/share/abc');
  assert.equal(safeVideoUrl('http://www.loom.com/share/abc'), null);
  assert.equal(safeVideoUrl('javascript:alert(1)'), null);
  assert.equal(safeVideoUrl('not a url'), null);
  assert.equal(safeVideoUrl(undefined), null);
  assert.equal(safeVideoUrl(''), null);
});

test('YouTube watch, short, embed and youtu.be links play without cookies', () => {
  const want = 'https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ';
  assert.equal(embedUrlFor('https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=10'), want);
  assert.equal(embedUrlFor('https://youtu.be/dQw4w9WgXcQ'), want);
  assert.equal(embedUrlFor('https://www.youtube.com/shorts/dQw4w9WgXcQ'), want);
  assert.equal(embedUrlFor('https://m.youtube.com/watch?v=dQw4w9WgXcQ'), want);
});

test('Loom share links embed', () => {
  assert.equal(embedUrlFor('https://www.loom.com/share/0a1b2c3d4e'), 'https://www.loom.com/embed/0a1b2c3d4e');
});

test('Vimeo links embed, keeping a private link’s hash', () => {
  assert.equal(embedUrlFor('https://vimeo.com/123456'), 'https://player.vimeo.com/video/123456');
  assert.equal(embedUrlFor('https://vimeo.com/123456/abcdef12'), 'https://player.vimeo.com/video/123456?h=abcdef12');
  assert.equal(embedUrlFor('https://player.vimeo.com/video/123456'), 'https://player.vimeo.com/video/123456');
});

test('anything else opens in a new tab instead', () => {
  assert.equal(embedUrlFor('https://example.com/how-to.mp4'), null);
  assert.equal(embedUrlFor('https://www.youtube.com/watch?v=%3Cscript%3E'), null);
  assert.equal(embedUrlFor('nonsense'), null);
});
```

Create `scripts/tests/walkthroughDemoFiles.test.mjs`:

```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEMO_COUNT, DEMO_FILES, DEMO_PREFIX } from '../../lib/walkthrough/demoFiles.ts';

test('four demo files, one of each kind, the model first', () => {
  assert.equal(DEMO_COUNT, 4);
  assert.deepEqual(DEMO_FILES.map((f) => f.id), ['model', 'pdf', 'image', 'video']);
});

test('every source key sits under the demo prefix and keeps its display name’s extension', () => {
  for (const f of DEMO_FILES) {
    assert.ok(f.sourceKey.startsWith(DEMO_PREFIX), f.sourceKey);
    const ext = (s) => s.slice(s.lastIndexOf('.')).toLowerCase();
    assert.equal(ext(f.sourceKey), ext(f.name), f.name);
  }
});

test('content types match the kinds', () => {
  const types = Object.fromEntries(DEMO_FILES.map((f) => [f.id, f.contentType]));
  assert.deepEqual(types, { model: 'model/gltf-binary', pdf: 'application/pdf', image: 'image/png', video: 'video/mp4' });
});
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `node --test scripts/tests/walkthroughPlacement.test.mjs scripts/tests/walkthroughVideo.test.mjs scripts/tests/walkthroughDemoFiles.test.mjs`
Expected: placement and video fail with `ERR_MODULE_NOT_FOUND`. If Task 2 already created `demoFiles.ts`, the demo files test passes.

- [ ] **Step 3: Write `lib/walkthrough/demoFiles.ts`** (skip if Task 2 already created it)

```ts
/**
 * The walkthrough's four demo files, in R2 under demo/walkthrough/ (spec §5). The model is first,
 * which makes it the first file of the package and the one the viewer opens.
 *
 * Swapping a file means uploading the new object (scripts/uploadDemoFiles.mjs) and updating its
 * entry here. Keep each file under about 3 MB: it is copied for every new owner.
 */

export type DemoKind = 'model' | 'pdf' | 'image' | 'video';

export interface DemoFile {
  id: DemoKind;
  /** The file name the package shows. */
  name: string;
  /** What the tray calls it. */
  label: string;
  contentType: string;
  sourceKey: string;
}

export const DEMO_PREFIX = 'demo/walkthrough/';

export const DEMO_FILES: readonly DemoFile[] = [
  { id: 'model', name: 'Desk lamp.glb', label: '3D model', contentType: 'model/gltf-binary', sourceKey: `${DEMO_PREFIX}desk-lamp.glb` },
  { id: 'pdf', name: 'Floor plan.pdf', label: 'PDF drawing', contentType: 'application/pdf', sourceKey: `${DEMO_PREFIX}floor-plan.pdf` },
  { id: 'image', name: 'Living room.png', label: 'Image', contentType: 'image/png', sourceKey: `${DEMO_PREFIX}living-room.png` },
  { id: 'video', name: 'Site walk.mp4', label: 'Video', contentType: 'video/mp4', sourceKey: `${DEMO_PREFIX}site-walk.mp4` },
];

export const DEMO_COUNT = DEMO_FILES.length;
```

- [ ] **Step 4: Write `lib/walkthrough/placement.ts`**

```ts
/**
 * Where the walkthrough's hint bubble goes. Pure (node --test).
 * Below the target, else above, else right, else left, else inside its top-right corner, always
 * on screen and clear of the bottom bar.
 */

export interface Rect {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface Size {
  width: number;
  height: number;
}

export type Side = 'below' | 'above' | 'right' | 'left' | 'inside';

export interface Placement {
  left: number;
  top: number;
  side: Side;
  /** Offset of the arrow along the side facing the target; null when there is no arrow. */
  arrow: number | null;
}

export const GAP = 16;
export const MARGIN = 12;
/** The floating bar owns the bottom of the screen. */
export const BAR_CLEARANCE = 76;
const ARROW_INSET = 18;

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

export function placeBubble(target: Rect, bubble: Size, view: Size): Placement {
  const right = target.left + target.width;
  const bottom = target.top + target.height;
  const cx = target.left + target.width / 2;
  const cy = target.top + target.height / 2;
  const floor = view.height - BAR_CLEARANCE;

  const hLeft = clamp(cx - bubble.width / 2, MARGIN, view.width - bubble.width - MARGIN);
  const vTop = clamp(cy - bubble.height / 2, MARGIN, floor - bubble.height);
  const hArrow = clamp(cx - hLeft, ARROW_INSET, bubble.width - ARROW_INSET);
  const vArrow = clamp(cy - vTop, ARROW_INSET, bubble.height - ARROW_INSET);

  if (bottom + GAP + bubble.height <= floor) {
    return { left: hLeft, top: bottom + GAP, side: 'below', arrow: hArrow };
  }
  if (target.top - GAP - bubble.height >= MARGIN) {
    return { left: hLeft, top: target.top - GAP - bubble.height, side: 'above', arrow: hArrow };
  }
  if (right + GAP + bubble.width <= view.width - MARGIN) {
    return { left: right + GAP, top: vTop, side: 'right', arrow: vArrow };
  }
  if (target.left - GAP - bubble.width >= MARGIN) {
    return { left: target.left - GAP - bubble.width, top: vTop, side: 'left', arrow: vArrow };
  }
  // Nothing outside fits (the target fills the screen, like the 3D viewport).
  return {
    left: clamp(Math.min(right, view.width) - bubble.width - MARGIN - GAP, MARGIN, view.width - bubble.width - MARGIN),
    top: clamp(Math.max(target.top, 0) + MARGIN + GAP, MARGIN, Math.max(MARGIN, floor - bubble.height)),
    side: 'inside',
    arrow: null,
  };
}

/** The smallest rect around every rect that has a size; null when none has. */
export function unionRect(rects: Rect[]): Rect | null {
  const live = rects.filter((r) => r.width > 0 && r.height > 0);
  if (live.length === 0) return null;
  const left = Math.min(...live.map((r) => r.left));
  const top = Math.min(...live.map((r) => r.top));
  const right = Math.max(...live.map((r) => r.left + r.width));
  const bottom = Math.max(...live.map((r) => r.top + r.height));
  return { left, top, width: right - left, height: bottom - top };
}

/** Equal to within half a pixel, so sub-pixel jitter does not re-render every frame. */
export function sameRect(a: Rect | null, b: Rect | null): boolean {
  if (a === null || b === null) return a === b;
  return (
    Math.abs(a.left - b.left) < 0.5 &&
    Math.abs(a.top - b.top) < 0.5 &&
    Math.abs(a.width - b.width) < 0.5 &&
    Math.abs(a.height - b.height) < 0.5
  );
}
```

- [ ] **Step 5: Write `lib/walkthrough/video.ts`**

```ts
/** The how-to video link (HOWTO_VIDEO_URL). Pure (node --test). */

/** The link when it is an https URL; anything else is a configuration mistake and hides the item. */
export function safeVideoUrl(raw: string | undefined): string | null {
  if (!raw) return null;
  try {
    const url = new URL(raw.trim());
    return url.protocol === 'https:' ? url.toString() : null;
  } catch {
    return null;
  }
}

const ID = /^[A-Za-z0-9_-]+$/;
const idOf = (s: string | null | undefined) => (s && ID.test(s) ? s : null);

/** A player URL for YouTube, Loom and Vimeo links; null means open the link in a new tab. */
export function embedUrlFor(link: string): string | null {
  let url: URL;
  try {
    url = new URL(link);
  } catch {
    return null;
  }
  const host = url.hostname.replace(/^www\./, '');

  if (host === 'youtube.com' || host === 'm.youtube.com') {
    const id = url.pathname === '/watch'
      ? idOf(url.searchParams.get('v'))
      : idOf(url.pathname.match(/^\/(?:shorts|embed)\/([^/]+)/)?.[1]);
    return id ? `https://www.youtube-nocookie.com/embed/${id}` : null;
  }
  if (host === 'youtu.be') {
    const id = idOf(url.pathname.slice(1).split('/')[0]);
    return id ? `https://www.youtube-nocookie.com/embed/${id}` : null;
  }
  if (host === 'loom.com') {
    const id = idOf(url.pathname.match(/^\/(?:share|embed)\/([^/]+)/)?.[1]);
    return id ? `https://www.loom.com/embed/${id}` : null;
  }
  if (host === 'vimeo.com') {
    const m = url.pathname.match(/^\/(\d+)(?:\/([A-Za-z0-9]+))?\/?$/);
    if (!m) return null;
    return `https://player.vimeo.com/video/${m[1]}${m[2] ? `?h=${m[2]}` : ''}`;
  }
  if (host === 'player.vimeo.com') {
    const id = url.pathname.match(/^\/video\/(\d+)/)?.[1];
    return id ? `https://player.vimeo.com/video/${id}` : null;
  }
  return null;
}
```

- [ ] **Step 6: Run the tests to verify they pass**

Run: `node --test scripts/tests/walkthroughPlacement.test.mjs scripts/tests/walkthroughVideo.test.mjs scripts/tests/walkthroughDemoFiles.test.mjs`
Expected: PASS, 16 tests (8 + 5 + 3), 0 failures.

- [ ] **Step 7: Run the whole suite**

Run: `npm test 2>&1 | tail -15`
Expected: `# fail 0`. The copy test must still pass, which proves no new string says "version".

- [ ] **Step 8: Commit**

```bash
git add lib/walkthrough/placement.ts lib/walkthrough/video.ts lib/walkthrough/demoFiles.ts scripts/tests/walkthroughPlacement.test.mjs scripts/tests/walkthroughVideo.test.mjs scripts/tests/walkthroughDemoFiles.test.mjs
git commit -m "feat(walkthrough): bubble placement, video links, demo file list

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---
### Task 4: Migration 023, the purge helper and the nightly sweep

**Files:**
- Create: `lib/migrations/023-walkthrough.sql`
- Modify: `lib/schema.sql` (append at the end)
- Create: `lib/purge.ts`
- Modify: `app/api/cron/purge-trash/route.ts`

**Interfaces:**
- Consumes: `ABANDONED_AFTER_DAYS` (Task 1), `storageKeysForFiles` (`lib/access.ts`), `deleteObjects` (`lib/s3.ts`).
- Produces:
  - columns `users.walkthrough_status|walkthrough_step|walkthrough_project_id|walkthrough_started_at|walkthrough_ended_at` and `projects.is_walkthrough`;
  - `purgeProjects(projectIds: string[]): Promise<{ projects: number; storageKeysAttempted: number }>`;
  - `abandonedWalkthroughProjectIds(olderThanDays: number, limit: number): Promise<string[]>`.

These run SQL, so there is no unit test. Task 13 runs every statement against real Postgres (PGlite).

- [ ] **Step 1: Confirm 023 is free**

Run: `ls lib/migrations | tail -3`
Expected: the last file is `022-client-reports.sql`.

The live `schema_migrations` table is checked by the user before the deploy (Task 15 runbook, step 1), because an unmerged branch can claim a number without leaving a file here.

- [ ] **Step 2: Write the migration**

Create `lib/migrations/023-walkthrough.sql`:

```sql
-- lib/migrations/023-walkthrough.sql
--
-- Onboarding walkthrough (2026-12-07, docs/superpowers/specs/2026-12-07-onboarding-walkthrough-design.md).
-- Mirrored in lib/schema.sql.
--
-- users.walkthrough_status: NULL = never offered; 'active' while it runs (or waits for a wide window);
--   'finished' or 'skipped' once it ends. Set to 'active' by the /welcome `full` submission only.
-- users.walkthrough_step: 1..8 while active. Steps 9 and 10 live only in the browser.
-- users.walkthrough_project_id: the practice project; SET NULL when it is purged.
-- projects.is_walkthrough: the practice project. Left out of the Free limits, closed to every upload
--   but the server's demo copy, and purged when the walkthrough ends or after 7 days.
--
-- Additive only. The deployed code reads these columns, so apply this BEFORE the merge deploys.
ALTER TABLE users ADD COLUMN IF NOT EXISTS walkthrough_status TEXT
  CHECK (walkthrough_status IN ('active', 'finished', 'skipped'));
ALTER TABLE users ADD COLUMN IF NOT EXISTS walkthrough_step SMALLINT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS walkthrough_project_id TEXT
  REFERENCES projects(id) ON DELETE SET NULL;
ALTER TABLE users ADD COLUMN IF NOT EXISTS walkthrough_started_at TIMESTAMPTZ;
ALTER TABLE users ADD COLUMN IF NOT EXISTS walkthrough_ended_at TIMESTAMPTZ;
ALTER TABLE projects ADD COLUMN IF NOT EXISTS is_walkthrough BOOLEAN NOT NULL DEFAULT FALSE;
CREATE INDEX IF NOT EXISTS projects_walkthrough_created_idx
  ON projects (created_at) WHERE is_walkthrough;
```

- [ ] **Step 3: Mirror it in the schema**

Append to the end of `lib/schema.sql`:

```sql

-- Onboarding walkthrough, mirrored in lib/migrations/023-walkthrough.sql (see it for why).
ALTER TABLE users ADD COLUMN IF NOT EXISTS walkthrough_status TEXT
  CHECK (walkthrough_status IN ('active', 'finished', 'skipped'));
ALTER TABLE users ADD COLUMN IF NOT EXISTS walkthrough_step SMALLINT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS walkthrough_project_id TEXT
  REFERENCES projects(id) ON DELETE SET NULL;
ALTER TABLE users ADD COLUMN IF NOT EXISTS walkthrough_started_at TIMESTAMPTZ;
ALTER TABLE users ADD COLUMN IF NOT EXISTS walkthrough_ended_at TIMESTAMPTZ;
ALTER TABLE projects ADD COLUMN IF NOT EXISTS is_walkthrough BOOLEAN NOT NULL DEFAULT FALSE;
CREATE INDEX IF NOT EXISTS projects_walkthrough_created_idx
  ON projects (created_at) WHERE is_walkthrough;
```

- [ ] **Step 4: Write `lib/purge.ts`**

```ts
import 'server-only';
import { sql } from '@/lib/db';
import { storageKeysForFiles } from '@/lib/access';
import { deleteObjects } from '@/lib/s3';

/** As in app/api/cron/purge-trash: at most this many DeleteObject requests in flight at once. */
const S3_DELETE_CHUNK_SIZE = 100;

/**
 * Hard-delete projects and free their files' storage, in the same order and with the same key
 * collection as the trash purge (app/api/cron/purge-trash/route.ts):
 *
 * 1. Collect keys before the rows that name them are gone.
 * 2. Delete the rows; portals, submissions, files and comments cascade.
 * 3. Delete the objects last. A row that survives is retried; an object deleted from under a
 *    surviving row would look like the user's file vanishing.
 *
 * Comment snapshots and attachments are orphaned in the bucket exactly as the trash purge orphans
 * them. See the note above storageKeysForFiles in lib/access.ts for why that is deliberate.
 */
export async function purgeProjects(
  projectIds: string[],
): Promise<{ projects: number; storageKeysAttempted: number }> {
  if (projectIds.length === 0) return { projects: 0, storageKeysAttempted: 0 };
  // ::text[] because the HTTP driver sends parameters as text (same as the trash purge).
  const files = await sql`
    SELECT f.id
    FROM files f
    JOIN versions v ON v.id = f.version_id
    JOIN portals po ON po.id = v.portal_id
    WHERE po.project_id = ANY(${projectIds}::text[])
  `;
  const keys = await storageKeysForFiles(files.map((f) => f.id as string));
  const deleted = await sql`
    DELETE FROM projects WHERE id = ANY(${projectIds}::text[]) RETURNING id
  `;
  for (let i = 0; i < keys.length; i += S3_DELETE_CHUNK_SIZE) {
    await deleteObjects(keys.slice(i, i + S3_DELETE_CHUNK_SIZE));
  }
  return { projects: deleted.length, storageKeysAttempted: keys.length };
}

/** Walkthrough projects older than `olderThanDays`, oldest first, whatever their account's state. */
export async function abandonedWalkthroughProjectIds(olderThanDays: number, limit: number): Promise<string[]> {
  const rows = await sql`
    SELECT id FROM projects
    WHERE is_walkthrough AND created_at < now() - make_interval(days => ${olderThanDays}::int)
    ORDER BY created_at ASC
    LIMIT ${limit}
  `;
  return rows.map((r) => r.id as string);
}
```

- [ ] **Step 5: Add the sweep to the nightly job**

In `app/api/cron/purge-trash/route.ts`, add these two imports after `import { pruneClientReports } from '@/lib/clientReportStore';`:

```ts
import { abandonedWalkthroughProjectIds, purgeProjects } from '@/lib/purge';
import { ABANDONED_AFTER_DAYS } from '@/lib/walkthrough/rules';
```

Then insert this block between the `for (const keyBatch of chunk(doomedKeys, S3_DELETE_CHUNK_SIZE)) { … }` loop and `const summary = {`:

```ts
  // Walkthrough projects past their week (onboarding walkthrough spec §6). A finished or skipped
  // run purges its own; this catches abandoned runs and any purge that failed. It has its own
  // try/catch and runs after everything above, so it can never stop the trash purge.
  let walkthroughPurged: number | string;
  try {
    const ids = await abandonedWalkthroughProjectIds(ABANDONED_AFTER_DAYS, PURGE_BATCH_SIZE);
    walkthroughPurged = (await purgeProjects(ids)).projects;
  } catch (err) {
    walkthroughPurged = err instanceof Error ? err.message : String(err);
  }
```

and add `walkthroughPurged,` to the `summary` object directly after `clientReportsPruned,`.

- [ ] **Step 6: Type-check**

Run: `npx tsc --noEmit -p . 2>&1 | head -20`
Expected: no output (exit 0).

- [ ] **Step 7: Commit**

```bash
git add lib/migrations/023-walkthrough.sql lib/schema.sql lib/purge.ts app/api/cron/purge-trash/route.ts
git commit -m "feat(walkthrough): migration 023, purgeProjects, nightly sweep of old practice projects

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 5: Server store, object copy and the demo package

**Files:**
- Modify: `lib/s3.ts` (import list and one new function)
- Create: `lib/walkthrough/store.ts`
- Create: `lib/walkthrough/demoPackage.ts`
- Create: `lib/walkthrough/respond.ts`

**Interfaces:**
- Consumes:
  - from Task 1: `healedStep`, `walkthroughEnabled`, `walkthroughPayload`, `WALKTHROUGH_PROJECT_NAME`, `DEMO_CHANGELOG`, the `WalkthroughRow`, `WalkthroughOutcome` and `WalkthroughPayload` types;
  - from Task 3: `DEMO_FILES`, `safeVideoUrl`;
  - from Task 4: `purgeProjects`;
  - from the repo: `uploadStorageKey` (`lib/storageKeys.ts`), `headObjectSize`, `deleteObjects` (`lib/s3.ts`), `storageKeysForFiles`.
- Produces:
  - `copyObject(sourceKey, destKey): Promise<void>`;
  - store functions:
    - `readWalkthrough(userId): Promise<WalkthroughRow | null>`
    - `markWalkthroughEligible(userId)`
    - `ownedProjectCount(userId, { includeTrashed })`
    - `stampStarted(userId): Promise<boolean>`
    - `retireWalkthrough(userId)`
    - `restartWalkthrough(userId)`
    - `advanceStep(userId, from, to): Promise<boolean>`
    - `ensureWalkthroughProject(userId): Promise<string>`
    - `endWalkthrough(userId, outcome): Promise<boolean>`
  - demo package: `DemoPackage {portalId, versionId, modelFileId}`, `findDemoPackage(projectId)` and `ensureDemoPackage(userId, projectId, name)`;
  - responses: `walkthroughOn()`, `payloadFor(userId)`, `respondWith(userId, status?, extra?)`, `walkthroughOff()`, `unauthorized()`.

**Review follow-up (applied after Tasks 5 and 6 were built).** This task's code, and Task 6's /project and /package routes, claimed a step first and wrote the row that proved the work had begun only afterwards. A heal-on-read in between could undo the claim. The as-built code claims a step only once that row exists:
- `ensureWalkthroughProject` became `claimWalkthroughProject(userId): Promise<boolean>`. It inserts the project, then one conditional UPDATE sets `walkthrough_step = 2` and `walkthrough_project_id` together. A request that loses deletes its own project.
- `ensureDemoPackage(userId, projectId, name, step: StepClaim): Promise<DemoPackage | null>` takes `StepClaim { claim(); release() }`. It inserts the portal and version, then claims. It cleans leftovers other than its own portal. On failure it releases the step before cleaning up. It returns null when another request holds the step.
- Both routes dropped their rollbacks (fix commit d5473ef). The code blocks below are the original plan text.

- [ ] **Step 1: Add `copyObject` to `lib/s3.ts`**

In the `@aws-sdk/client-s3` import list at the top, add `CopyObjectCommand,` after `HeadObjectCommand,`. Then add this function directly after `headObjectSize`:

```ts
/**
 * Server-side copy within the bucket; the bytes never pass through this server. Used for the
 * walkthrough's demo package (lib/walkthrough/demoPackage.ts). R2 supports CopyObject.
 * CopySource is "bucket/key", URL-encoded per segment, because the demo keys may hold spaces.
 */
export async function copyObject(sourceKey: string, destKey: string): Promise<void> {
  const source = `${BUCKET}/${sourceKey.split('/').map(encodeURIComponent).join('/')}`;
  await s3.send(new CopyObjectCommand({ Bucket: BUCKET, Key: destKey, CopySource: source }));
}
```

- [ ] **Step 2: Write `lib/walkthrough/store.ts`**

```ts
import 'server-only';
import { v4 as uuidv4 } from 'uuid';
import { sql } from '@/lib/db';
import { purgeProjects } from '@/lib/purge';
import {
  healedStep, WALKTHROUGH_PROJECT_NAME, type WalkthroughOutcome, type WalkthroughRow,
} from '@/lib/walkthrough/rules';

/**
 * The account's walkthrough. A saved step whose project or package has gone (trashed, or purged by
 * the nightly job) is healed back to the step that recreates it, and saved that way.
 * `portalId` is the walkthrough project's package once its submission is published.
 */
export async function readWalkthrough(userId: string): Promise<WalkthroughRow | null> {
  const rows = await sql`
    SELECT u.walkthrough_status AS status,
           u.walkthrough_step AS step,
           u.walkthrough_started_at AS "startedAt",
           u.walkthrough_project_id AS "projectId",
           (p.id IS NOT NULL AND p.deleted_at IS NULL) AS "projectLive",
           (SELECT po.id
              FROM portals po
              JOIN versions v ON v.portal_id = po.id AND v.published_at IS NOT NULL
             WHERE po.project_id = p.id AND po.deleted_at IS NULL
             ORDER BY po.created_at ASC
             LIMIT 1) AS "portalId"
    FROM users u
    LEFT JOIN projects p ON p.id = u.walkthrough_project_id
    WHERE u.id = ${userId}
  `;
  const r = rows[0];
  if (!r) return null;
  const projectLive = Boolean(r.projectLive);
  const step = r.step === null ? null : Number(r.step);
  const healed = r.status === 'active'
    ? healedStep(step, { projectLive, packageLive: r.portalId !== null })
    : step;
  if (healed !== step) {
    await sql`
      UPDATE users SET walkthrough_step = ${healed}
      WHERE id = ${userId} AND walkthrough_status = 'active' AND walkthrough_step = ${step}
    `;
  }
  return {
    status: r.status,
    step: healed,
    startedAt: r.startedAt,
    projectId: projectLive ? r.projectId : null,
    portalId: projectLive ? r.portalId : null,
  };
}

/** /welcome `full` submission: offer the walkthrough, once. Never resets an account that had it. */
export async function markWalkthroughEligible(userId: string): Promise<void> {
  await sql`
    UPDATE users SET walkthrough_status = 'active', walkthrough_step = 1
    WHERE id = ${userId} AND walkthrough_status IS NULL
  `;
}

/** Projects the account owns, not counting walkthrough projects. */
export async function ownedProjectCount(userId: string, opts: { includeTrashed: boolean }): Promise<number> {
  const rows = opts.includeTrashed
    ? await sql`
        SELECT COUNT(*)::int AS n FROM projects WHERE owner_id = ${userId} AND NOT is_walkthrough
      `
    : await sql`
        SELECT COUNT(*)::int AS n FROM projects
        WHERE owner_id = ${userId} AND NOT is_walkthrough AND deleted_at IS NULL
      `;
  return Number(rows[0]?.n ?? 0);
}

/** The first automatic display. True only for the call that stamped it (it fires the event). */
export async function stampStarted(userId: string): Promise<boolean> {
  const rows = await sql`
    UPDATE users SET walkthrough_started_at = now()
    WHERE id = ${userId} AND walkthrough_status = 'active' AND walkthrough_started_at IS NULL
    RETURNING id
  `;
  return rows.length > 0;
}

/** An eligible account that already owns a project: quietly never shown (no analytics event). */
export async function retireWalkthrough(userId: string): Promise<void> {
  await sql`
    UPDATE users
    SET walkthrough_status = 'skipped', walkthrough_step = NULL, walkthrough_ended_at = now()
    WHERE id = ${userId} AND walkthrough_status = 'active' AND walkthrough_started_at IS NULL
  `;
}

async function walkthroughProjectIds(userId: string): Promise<string[]> {
  const rows = await sql`SELECT id FROM projects WHERE owner_id = ${userId} AND is_walkthrough`;
  return rows.map((r) => r.id as string);
}

/** Help → Replay: clears any earlier practice project, then starts again at step 1. */
export async function restartWalkthrough(userId: string): Promise<void> {
  await purgeProjects(await walkthroughProjectIds(userId));
  await sql`
    UPDATE users
    SET walkthrough_status = 'active', walkthrough_step = 1, walkthrough_project_id = NULL,
        walkthrough_started_at = now(), walkthrough_ended_at = NULL
    WHERE id = ${userId}
  `;
}

/** Moves the account from `from` to `to`, only if it is still on `from`. Two tabs cannot both win. */
export async function advanceStep(userId: string, from: number, to: number): Promise<boolean> {
  const rows = await sql`
    UPDATE users SET walkthrough_step = ${to}
    WHERE id = ${userId} AND walkthrough_status = 'active' AND walkthrough_step = ${from}
    RETURNING id
  `;
  return rows.length > 0;
}

/**
 * The account's live walkthrough project, created if it has none. No plan check and no company
 * gate: the project is exempt from every limit because nothing but the demo can go into it.
 */
export async function ensureWalkthroughProject(userId: string): Promise<string> {
  const existing = await sql`
    SELECT p.id FROM users u JOIN projects p ON p.id = u.walkthrough_project_id
    WHERE u.id = ${userId} AND p.deleted_at IS NULL
  `;
  if (existing[0]) return existing[0].id as string;
  const id = uuidv4();
  await sql`
    INSERT INTO projects (id, owner_id, name, is_walkthrough)
    VALUES (${id}, ${userId}, ${WALKTHROUGH_PROJECT_NAME}, TRUE)
  `;
  await sql`UPDATE users SET walkthrough_project_id = ${id} WHERE id = ${userId}`;
  return id;
}

/**
 * Ends an active run and purges every walkthrough project the account owns. True only if this call
 * ended it (it fires the event). The purge is attempted on every call, so a retry still cleans up;
 * if it fails, the project keeps its flag and the nightly job removes it within 7 days.
 */
export async function endWalkthrough(userId: string, outcome: WalkthroughOutcome): Promise<boolean> {
  const rows = await sql`
    UPDATE users
    SET walkthrough_status = ${outcome}, walkthrough_step = NULL, walkthrough_project_id = NULL,
        walkthrough_ended_at = now()
    WHERE id = ${userId} AND walkthrough_status = 'active'
    RETURNING id
  `;
  try {
    await purgeProjects(await walkthroughProjectIds(userId));
  } catch (err) {
    console.error('[walkthrough] purge failed; the nightly job will retry', err);
  }
  return rows.length > 0;
}
```

- [ ] **Step 3: Write `lib/walkthrough/demoPackage.ts`**

```ts
import 'server-only';
import { v4 as uuidv4 } from 'uuid';
import { sql } from '@/lib/db';
import { storageKeysForFiles } from '@/lib/access';
import { copyObject, deleteObjects, headObjectSize } from '@/lib/s3';
import { uploadStorageKey } from '@/lib/storageKeys';
import { DEMO_FILES } from '@/lib/walkthrough/demoFiles';
import { DEMO_CHANGELOG } from '@/lib/walkthrough/rules';

export interface DemoPackage {
  portalId: string;
  versionId: string;
  /** The first file, the model: the viewer opens on it. */
  modelFileId: string;
}

/** The walkthrough project's published package, if it has one. */
export async function findDemoPackage(projectId: string): Promise<DemoPackage | null> {
  const rows = await sql`
    SELECT po.id AS "portalId", v.id AS "versionId",
           (SELECT f.id FROM files f WHERE f.version_id = v.id ORDER BY f.created_at ASC LIMIT 1) AS "modelFileId"
    FROM portals po
    JOIN versions v ON v.portal_id = po.id AND v.published_at IS NOT NULL
    WHERE po.project_id = ${projectId} AND po.deleted_at IS NULL
    ORDER BY po.created_at ASC
    LIMIT 1
  `;
  const r = rows[0];
  return r && r.modelFileId
    ? { portalId: r.portalId as string, versionId: r.versionId as string, modelFileId: r.modelFileId as string }
    : null;
}

/**
 * The walkthrough project's one package: the four demo files copied inside R2, rows written,
 * submission published (spec §5). Idempotent: a published package is returned as it is.
 *
 * It fires no analytics. project_created, sent_for_review and file_uploaded are marketing's
 * activation numbers, and a practice package is not activation.
 */
export async function ensureDemoPackage(userId: string, projectId: string, name: string): Promise<DemoPackage> {
  const existing = await findDemoPackage(projectId);
  if (existing) return existing;

  // An earlier attempt that died before publishing. Nothing else can be in this project (every
  // other way in is refused), so whatever is there goes: keys first, then rows, then objects.
  const leftovers = await sql`
    SELECT f.id FROM files f
    JOIN versions v ON v.id = f.version_id
    JOIN portals po ON po.id = v.portal_id
    WHERE po.project_id = ${projectId}
  `;
  const leftoverKeys = await storageKeysForFiles(leftovers.map((f) => f.id as string));
  await sql`DELETE FROM portals WHERE project_id = ${projectId}`;
  await deleteObjects(leftoverKeys);

  const portalId = uuidv4();
  const versionId = uuidv4();
  await sql`
    INSERT INTO portals (id, project_id, name, last_version_number)
    VALUES (${portalId}, ${projectId}, ${name}, 1)
  `;
  await sql`
    INSERT INTO versions (id, portal_id, version_number, created_by)
    VALUES (${versionId}, ${portalId}, 1, ${userId})
  `;

  // Keys from the same helper real uploads use, so purge and access treat these like any file.
  const planned = DEMO_FILES.map((demo) => {
    const fileId = uuidv4();
    return { demo, fileId, key: uploadStorageKey({ projectId, portalId, versionId, fileId, filename: demo.name }) };
  });
  const copied: string[] = [];
  try {
    const sizes = await Promise.all(
      planned.map(async ({ demo, key }) => {
        await copyObject(demo.sourceKey, key);
        copied.push(key);
        const size = await headObjectSize(key);
        if (size === null) throw new Error(`demo copy is missing after CopyObject: ${demo.sourceKey}`);
        return size;
      }),
    );
    // One at a time, model first: the viewer lists files by created_at and opens the first.
    for (const [i, { demo, fileId, key }] of planned.entries()) {
      await sql`
        INSERT INTO files (id, version_id, filename, storage_key, file_size, file_type, uploaded_by)
        VALUES (${fileId}, ${versionId}, ${demo.name}, ${key}, ${sizes[i]}, ${demo.contentType}, ${userId})
      `;
    }
    await sql`UPDATE versions SET published_at = NOW(), changelog = ${DEMO_CHANGELOG} WHERE id = ${versionId}`;
  } catch (err) {
    try {
      await sql`DELETE FROM portals WHERE id = ${portalId}`;
    } catch (cleanupErr) {
      console.error('[walkthrough] could not remove a failed demo package', cleanupErr);
    }
    await deleteObjects(copied);
    throw err;
  }
  return { portalId, versionId, modelFileId: planned[0].fileId };
}
```

- [ ] **Step 4: Write `lib/walkthrough/respond.ts`**

```ts
import 'server-only';
import { NextResponse } from 'next/server';
import { readWalkthrough } from '@/lib/walkthrough/store';
import { walkthroughEnabled, walkthroughPayload, type WalkthroughPayload } from '@/lib/walkthrough/rules';
import { safeVideoUrl } from '@/lib/walkthrough/video';

/** The kill switch: WALKTHROUGH=on, read per request so a redeploy is all a change needs. */
export function walkthroughOn(): boolean {
  return walkthroughEnabled(process.env.WALKTHROUGH);
}

export async function payloadFor(userId: string): Promise<WalkthroughPayload> {
  const enabled = walkthroughOn();
  return walkthroughPayload(
    enabled,
    enabled ? await readWalkthrough(userId) : null,
    safeVideoUrl(process.env.HOWTO_VIDEO_URL),
  );
}

/** Every walkthrough route answers with the account's current state, so the client can adopt it. */
export async function respondWith(
  userId: string,
  status = 200,
  extra: Record<string, unknown> = {},
): Promise<NextResponse> {
  return NextResponse.json({ ...(await payloadFor(userId)), ...extra }, { status });
}

export function walkthroughOff(): NextResponse {
  return NextResponse.json({ error: 'The walkthrough is off.' }, { status: 404 });
}

export function unauthorized(): NextResponse {
  return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
}
```

- [ ] **Step 5: Type-check**

Run: `npx tsc --noEmit -p . 2>&1 | head -20`
Expected: no output.

- [ ] **Step 6: Commit**

```bash
git add lib/s3.ts lib/walkthrough/store.ts lib/walkthrough/demoPackage.ts lib/walkthrough/respond.ts
git commit -m "feat(walkthrough): server store, R2 copyObject, idempotent demo package

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 6: Walkthrough API routes and the /welcome marking

**Files:**
- Create: `app/api/walkthrough/route.ts`
- Create: `app/api/walkthrough/start/route.ts`
- Create: `app/api/walkthrough/project/route.ts`
- Create: `app/api/walkthrough/package/route.ts`
- Create: `app/api/walkthrough/step/route.ts`
- Create: `app/api/walkthrough/end/route.ts`
- Modify: `app/api/welcome/route.ts`

**Interfaces:**
- Consumes: everything Task 5 produces; `autoStartDecision`, `nextStepAfter`, `stepCompletedProperties`, `cleanPackageName`, `marksOnWelcome` and `LAST_SAVED_STEP` from Task 1; `portalDeepLinkPath` from `lib/portalDeepLink.ts`; `track` from `lib/analytics/server.ts`.
- Produces (HTTP contract the client in Task 8 relies on). Every route answers with the `WalkthroughPayload` JSON (plus extras):
  - `GET /api/walkthrough` → 200 payload; 401 when signed out.
  - `POST /api/walkthrough/start {replay: boolean}` → 200 payload; 404 when off.
  - `POST /api/walkthrough/project {skipped: boolean}`:
    - 200 payload at step 2 or later, with a `projectId`;
    - 409 payload when stale;
    - 500 `{error}` when the project could not be created.
  - `POST /api/walkthrough/package {name}`:
    - 200 `payload + {link}`;
    - 409 payload;
    - 502 `{error}`.
  - `POST /api/walkthrough/step {step, skipped, auto}` → 200 or 409 payload.
  - `POST /api/walkthrough/end {outcome: 'finished'|'skipped', skippedStep?, auto?}`:
    - 200 `payload + {hasProjects}`;
    - 409 payload when it finishes before step 8;
    - 400 for a bad outcome.

There is no unit test, because these are thin route handlers. Task 13 runs every route against PGlite.

- [ ] **Step 1: Write `app/api/walkthrough/route.ts`**

```ts
import { auth } from '@/lib/auth';
import { respondWith, unauthorized } from '@/lib/walkthrough/respond';

export const dynamic = 'force-dynamic';

/** GET: the account's walkthrough, healed (spec §2). With the switch off: `enabled: false`. */
export async function GET() {
  const session = await auth();
  if (!session?.user?.id) return unauthorized();
  return respondWith(session.user.id);
}
```

- [ ] **Step 2: Write `app/api/walkthrough/start/route.ts`**

```ts
import { NextRequest } from 'next/server';
import { auth } from '@/lib/auth';
import { track } from '@/lib/analytics/server';
import { autoStartDecision } from '@/lib/walkthrough/rules';
import {
  ownedProjectCount, readWalkthrough, restartWalkthrough, retireWalkthrough, stampStarted,
} from '@/lib/walkthrough/store';
import { respondWith, unauthorized, walkthroughOff, walkthroughOn } from '@/lib/walkthrough/respond';

/**
 * POST { replay }.
 * replay false: the first automatic display. The server decides between starting (stamps
 *   started_at, fires walkthrough_started) and retiring an account that already owns a project.
 * replay true: Help → Replay. Clears any leftover practice project and starts at step 1.
 */
export async function POST(request: NextRequest) {
  const session = await auth();
  if (!session?.user?.id) return unauthorized();
  if (!walkthroughOn()) return walkthroughOff();
  const userId = session.user.id;
  const body = await request.json().catch(() => null);

  if (body?.replay === true) {
    await restartWalkthrough(userId);
    await track('walkthrough_started', { userId, properties: { replay: true } });
    return respondWith(userId);
  }

  const row = await readWalkthrough(userId);
  const waiting = row?.status === 'active' && row.startedAt === null;
  const decision = autoStartDecision({
    status: row?.status ?? null,
    started: row?.startedAt != null,
    ownedProjects: waiting ? await ownedProjectCount(userId, { includeTrashed: true }) : 0,
  });
  if (decision === 'retire') await retireWalkthrough(userId);
  if (decision === 'start' && (await stampStarted(userId))) {
    await track('walkthrough_started', { userId, properties: { replay: false } });
  }
  return respondWith(userId);
}
```

- [ ] **Step 3: Write `app/api/walkthrough/project/route.ts`**

```ts
import { NextRequest, NextResponse } from 'next/server';
import { auth } from '@/lib/auth';
import { track } from '@/lib/analytics/server';
import { stepCompletedProperties } from '@/lib/walkthrough/rules';
import { advanceStep, ensureWalkthroughProject, readWalkthrough } from '@/lib/walkthrough/store';
import { respondWith, unauthorized, walkthroughOff, walkthroughOn } from '@/lib/walkthrough/respond';

/**
 * POST { skipped }: step 1. Creates the practice project (or returns it) and moves to step 2.
 * Fires walkthrough_step_completed, never project_created.
 */
export async function POST(request: NextRequest) {
  const session = await auth();
  if (!session?.user?.id) return unauthorized();
  if (!walkthroughOn()) return walkthroughOff();
  const userId = session.user.id;
  const body = await request.json().catch(() => null);
  const skipped = body?.skipped === true;

  const row = await readWalkthrough(userId);
  if (row?.status !== 'active' || row.startedAt === null) return respondWith(userId, 409);
  // Already past step 1 (a double click, a second tab): fine if the project is there.
  if (row.step !== 1) return respondWith(userId, row.projectId ? 200 : 409);
  if (!(await advanceStep(userId, 1, 2))) return respondWith(userId, 409);

  try {
    await ensureWalkthroughProject(userId);
  } catch (err) {
    console.error('[walkthrough] could not create the practice project', err);
    await advanceStep(userId, 2, 1);
    return NextResponse.json({ error: 'Couldn’t create the practice project. Try again.' }, { status: 500 });
  }
  await track('walkthrough_step_completed', { userId, properties: stepCompletedProperties(1, skipped, false) });
  return respondWith(userId);
}
```

- [ ] **Step 4: Write `app/api/walkthrough/package/route.ts`**

```ts
import { NextRequest, NextResponse } from 'next/server';
import { auth } from '@/lib/auth';
import { track } from '@/lib/analytics/server';
import { portalDeepLinkPath } from '@/lib/portalDeepLink';
import { cleanPackageName, stepCompletedProperties } from '@/lib/walkthrough/rules';
import { advanceStep, readWalkthrough } from '@/lib/walkthrough/store';
import { ensureDemoPackage, findDemoPackage, type DemoPackage } from '@/lib/walkthrough/demoPackage';
import { respondWith, unauthorized, walkthroughOff, walkthroughOn } from '@/lib/walkthrough/respond';

// Four server-side copies of files under ~3 MB each; well inside this.
export const maxDuration = 30;

const linkTo = (pkg: DemoPackage) =>
  portalDeepLinkPath(pkg.portalId, { versionId: pkg.versionId, fileId: pkg.modelFileId, commentId: null });

/**
 * POST { name }: step 3. Copies the demo files into a published package in the practice project
 * and answers with `link`, the viewer opened on the 3D model. Idempotent.
 */
export async function POST(request: NextRequest) {
  const session = await auth();
  if (!session?.user?.id) return unauthorized();
  if (!walkthroughOn()) return walkthroughOff();
  const userId = session.user.id;
  const body = await request.json().catch(() => null);
  const name = cleanPackageName(body?.name);

  const row = await readWalkthrough(userId);
  if (row?.status !== 'active' || row.step === null || !row.projectId) return respondWith(userId, 409);

  // A retry after it worked (double click, slow network): the same package again.
  if (row.step > 3) {
    const done = await findDemoPackage(row.projectId);
    return done ? respondWith(userId, 200, { link: linkTo(done) }) : respondWith(userId, 409);
  }
  if (row.step !== 3 || !(await advanceStep(userId, 3, 4))) return respondWith(userId, 409);

  let pkg: DemoPackage;
  try {
    pkg = await ensureDemoPackage(userId, row.projectId, name);
  } catch (err) {
    console.error('[walkthrough] could not set up the demo package', err);
    await advanceStep(userId, 4, 3);
    return NextResponse.json({ error: 'Couldn’t set up the demo files. Try again.' }, { status: 502 });
  }
  await track('walkthrough_step_completed', { userId, properties: stepCompletedProperties(3, false, false) });
  return respondWith(userId, 200, { link: linkTo(pkg) });
}
```

- [ ] **Step 5: Write `app/api/walkthrough/step/route.ts`**

```ts
import { NextRequest } from 'next/server';
import { auth } from '@/lib/auth';
import { track } from '@/lib/analytics/server';
import { nextStepAfter, stepCompletedProperties } from '@/lib/walkthrough/rules';
import { advanceStep, readWalkthrough } from '@/lib/walkthrough/store';
import { respondWith, unauthorized, walkthroughOff, walkthroughOn } from '@/lib/walkthrough/respond';

/**
 * POST { step, skipped, auto }: steps 2, 4, 5, 6 and 7. Records `step` as done and moves to the
 * next. Anything but the current step gets 409 and the current state (a stale tab adopts it).
 */
export async function POST(request: NextRequest) {
  const session = await auth();
  if (!session?.user?.id) return unauthorized();
  if (!walkthroughOn()) return walkthroughOff();
  const userId = session.user.id;
  const body = await request.json().catch(() => null);
  const step = Number(body?.step);

  const row = await readWalkthrough(userId);
  const next = row?.status === 'active' ? nextStepAfter(row.step, step) : null;
  if (next === null || !(await advanceStep(userId, step, next))) return respondWith(userId, 409);

  await track('walkthrough_step_completed', {
    userId,
    properties: stepCompletedProperties(step, body?.skipped === true, body?.auto === true),
  });
  return respondWith(userId);
}
```

- [ ] **Step 6: Write `app/api/walkthrough/end/route.ts`**

```ts
import { NextRequest, NextResponse } from 'next/server';
import { auth } from '@/lib/auth';
import { track } from '@/lib/analytics/server';
import { LAST_SAVED_STEP, stepCompletedProperties, type WalkthroughOutcome } from '@/lib/walkthrough/rules';
import { endWalkthrough, ownedProjectCount, readWalkthrough } from '@/lib/walkthrough/store';
import { respondWith, unauthorized, walkthroughOff, walkthroughOn } from '@/lib/walkthrough/respond';

/**
 * POST { outcome, skippedStep?, auto? }: finished (step 8's Home click) or skipped (Skip
 * walkthrough). Purges the practice project. Idempotent. `hasProjects` tells step 9 whether the
 * dashboard it returns to is empty.
 */
export async function POST(request: NextRequest) {
  const session = await auth();
  if (!session?.user?.id) return unauthorized();
  if (!walkthroughOn()) return walkthroughOff();
  const userId = session.user.id;
  const body = await request.json().catch(() => null);
  const outcome: WalkthroughOutcome | null =
    body?.outcome === 'finished' || body?.outcome === 'skipped' ? body.outcome : null;
  if (!outcome) return NextResponse.json({ error: 'outcome must be finished or skipped' }, { status: 400 });

  const row = await readWalkthrough(userId);
  // Finishing is step 8's click; a stale tab asking from an earlier step is told where things are.
  if (row?.status === 'active' && outcome === 'finished' && row.step !== LAST_SAVED_STEP) {
    return respondWith(userId, 409);
  }

  const ended = await endWalkthrough(userId, outcome);
  if (ended && outcome === 'finished') {
    await track('walkthrough_step_completed', {
      userId,
      properties: stepCompletedProperties(LAST_SAVED_STEP, body?.skippedStep === true, body?.auto === true),
    });
    await track('walkthrough_finished', { userId });
  }
  if (ended && outcome === 'skipped') {
    await track('walkthrough_skipped', { userId, properties: { at_step: row?.step ?? null } });
  }
  const hasProjects = (await ownedProjectCount(userId, { includeTrashed: false })) > 0;
  return respondWith(userId, 200, { hasProjects });
}
```

- [ ] **Step 7: Mark eligible accounts on /welcome**

In `app/api/welcome/route.ts`, add two imports after `import { identifyWorkspace, track } from '@/lib/analytics/server';`:

```ts
import { marksOnWelcome } from '@/lib/walkthrough/rules';
import { markWalkthroughEligible } from '@/lib/walkthrough/store';
```

Then insert directly after the closing `});` of the `await saveOnboarding({ … });` call (before the `// Codes only: "Other" free text never leaves Postgres` comment):

```ts
  // The onboarding walkthrough is offered to self-signup owners only, once (walkthrough spec,
  // "Who gets it"). The SQL never resets an account that already had it. A failure here must not
  // fail the form the user just submitted.
  if (marksOnWelcome(kind)) {
    try {
      await markWalkthroughEligible(userId);
    } catch (err) {
      console.error('[welcome] could not offer the walkthrough', err);
    }
  }
```

- [ ] **Step 8: Type-check and lint**

Run: `npx tsc --noEmit -p . 2>&1 | head -20 && npm run lint 2>&1 | tail -5`
Expected: no tsc output; lint ends with `✔ No ESLint warnings or errors`.

- [ ] **Step 9: Commit**

```bash
git add app/api/walkthrough app/api/welcome/route.ts
git commit -m "feat(walkthrough): API routes, and /welcome offers it to full sign-ups

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 7: Plan exemption and the closed practice project

**Files:**
- Create: `lib/walkthrough/guard.ts`
- Modify: `lib/queries.ts` (`getAccountUsage`, about lines 429–488)
- Modify: `app/api/files/upload/route.ts` (the `versionRows` query, about lines 54–73)
- Modify: `app/api/portals/route.ts` (POST, after the membership check)
- Modify: `app/api/versions/route.ts` (POST, after the `canUpload` check)
- Modify: `app/api/portals/[id]/route.ts` (PATCH move, the `owners` query)

**Interfaces:**
- Produces:
  - `WALKTHROUGH_PROJECT_CODE = 'walkthrough_project'`;
  - `isWalkthroughProject(projectId): Promise<boolean>` and `isWalkthroughPackage(portalId): Promise<boolean>`;
  - `walkthroughProjectResponse(): NextResponse`, which answers 409 `{error, code: 'walkthrough_project'}`.

- [ ] **Step 1: Write `lib/walkthrough/guard.ts`**

```ts
import 'server-only';
import { NextResponse } from 'next/server';
import { sql } from '@/lib/db';

/**
 * The practice project holds the server's demo copy and nothing else (walkthrough spec, "The
 * walkthrough project"). That is what makes leaving it out of the Free limits safe: no upload, new
 * package, new submission or move can put uncounted bytes in it, or carry them out of it.
 * Comment attachments are allowed, because step 5 needs one.
 */
export const WALKTHROUGH_PROJECT_CODE = 'walkthrough_project';

export async function isWalkthroughProject(projectId: string): Promise<boolean> {
  const rows = await sql`SELECT is_walkthrough FROM projects WHERE id = ${projectId}`;
  return rows[0]?.is_walkthrough === true;
}

export async function isWalkthroughPackage(portalId: string): Promise<boolean> {
  const rows = await sql`
    SELECT pr.is_walkthrough FROM portals po JOIN projects pr ON pr.id = po.project_id
    WHERE po.id = ${portalId}
  `;
  return rows[0]?.is_walkthrough === true;
}

export function walkthroughProjectResponse(): NextResponse {
  return NextResponse.json(
    { error: 'The practice project only holds the demo files.', code: WALKTHROUGH_PROJECT_CODE },
    { status: 409 },
  );
}
```

- [ ] **Step 2: Leave walkthrough projects out of the account's usage**

In `lib/queries.ts`, inside `getAccountUsage`, change the `owned_files` CTE's filter from

```sql
      WHERE pr.owner_id = ${userId}
```

to

```sql
      -- The practice project is exempt (walkthrough spec): nothing but the demo can enter it.
      WHERE pr.owner_id = ${userId} AND NOT pr.is_walkthrough
```

and change the project count from

```sql
           (SELECT COUNT(*) FROM projects
             WHERE owner_id = ${userId} AND deleted_at IS NULL) AS "projectCount",
```

to

```sql
           (SELECT COUNT(*) FROM projects
             WHERE owner_id = ${userId} AND deleted_at IS NULL AND NOT is_walkthrough) AS "projectCount",
```

The attachment sums join `owned_files`, so they drop out with it.

- [ ] **Step 3: Refuse presigned uploads into it**

In `app/api/files/upload/route.ts`, add the import `import { walkthroughProjectResponse } from '@/lib/walkthrough/guard';` after `import { extensionOf } from '@/lib/analytics/events';`. Then change the `versionRows` query's select list from

```sql
    SELECT po.id AS "portalId", po.project_id AS "projectId", pr.owner_id AS "ownerId"
```

to

```sql
    SELECT po.id AS "portalId", po.project_id AS "projectId", pr.owner_id AS "ownerId",
           pr.is_walkthrough AS "isWalkthrough"
```

and insert directly before the comment `// The OWNER's storage, not the uploader's: collaborators are free, and the`:

```ts
  // The practice project takes the server's demo copy only (lib/walkthrough/guard.ts).
  if (versionRows[0].isWalkthrough) return walkthroughProjectResponse();
```

- [ ] **Step 4: Refuse new packages in it**

In `app/api/portals/route.ts`, add `import { isWalkthroughProject, walkthroughProjectResponse } from '@/lib/walkthrough/guard';` after the `planGate` import. Then insert directly before the comment `// Free: two live packages per project, charged to the project's owner.`:

```ts
  // The practice project holds its one demo package and nothing else (lib/walkthrough/guard.ts).
  if (await isWalkthroughProject(projectId)) return walkthroughProjectResponse();
```

- [ ] **Step 5: Refuse new submissions in it**

In `app/api/versions/route.ts`, add `import { isWalkthroughPackage, walkthroughProjectResponse } from '@/lib/walkthrough/guard';` after the `@/lib/access` import. Then change the POST handler's

```ts
  const access = await getPackageAccess(session.user.id, portalId);
  if (!access?.canUpload) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
  }
```

to

```ts
  const access = await getPackageAccess(session.user.id, portalId);
  if (!access?.canUpload) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
  }
  // The demo package keeps its one submission (lib/walkthrough/guard.ts).
  if (await isWalkthroughPackage(portalId)) return walkthroughProjectResponse();
```

Edit the copy inside `export async function POST`. If the same four lines also appear in GET, give the Edit tool enough of the surrounding POST code to make the match unique.

- [ ] **Step 6: Refuse moves into or out of it**

In `app/api/portals/[id]/route.ts`, add `import { walkthroughProjectResponse } from '@/lib/walkthrough/guard';` after the `planGate` import. Change the `owners` query's select list from

```sql
      SELECT po.project_id AS "srcProjectId",
             src.owner_id AS "srcOwnerId", dest.owner_id AS "destOwnerId"
```

to

```sql
      SELECT po.project_id AS "srcProjectId",
             src.owner_id AS "srcOwnerId", dest.owner_id AS "destOwnerId",
             src.is_walkthrough AS "srcWalkthrough", dest.is_walkthrough AS "destWalkthrough"
```

and insert directly after `if (!owners[0]) return NextResponse.json({ error: 'Not found' }, { status: 404 });`:

```ts
    // Moving the demo package out would break the walkthrough and carry uncounted bytes into a
    // real project; moving anything in would fill an exempt project (lib/walkthrough/guard.ts).
    if (owners[0].srcWalkthrough || owners[0].destWalkthrough) return walkthroughProjectResponse();
```

- [ ] **Step 7: Confirm comment routes were not touched**

Run: `grep -rln "walkthrough" app/api/comments app/api/files/url 2>/dev/null; echo "exit=$?"`
Expected: no file names printed. Comment attachments stay allowed.

- [ ] **Step 8: Type-check, lint, unit tests**

Run: `npx tsc --noEmit -p . 2>&1 | head -20 && npm run lint 2>&1 | tail -3 && npm test 2>&1 | grep -E "^# (pass|fail)"`
Expected: no tsc output, no lint errors, and `# fail 0`.

- [ ] **Step 9: Commit**

```bash
git add lib/walkthrough/guard.ts lib/queries.ts app/api/files/upload/route.ts app/api/portals/route.ts app/api/versions/route.ts "app/api/portals/[id]/route.ts"
git commit -m "feat(walkthrough): practice project is exempt from limits and closed to uploads

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---
### Task 8: The walkthrough provider and its layer

**Files:**
- Create: `components/walkthrough/WalkthroughProvider.tsx`
- Create: `components/walkthrough/WalkthroughLayer.tsx`
- Modify: `app/providers.tsx`
- Modify: `app/globals.css` (append)

**Interfaces:**
- Consumes:
  - the HTTP contract from Task 6;
  - from Task 1: `COUNTED_STEPS`, `LAST_SAVED_STEP`, `MIN_WIDTH_PX`, `isOnStepPage`, `pathForStep`, `showsOffRouteBar`, `stepCompletedProperties`, `WalkthroughPayload`;
  - from Task 2: `applySignal`, `canAutoSkip`, `commandsOnSkip`, `enterStep`, `initialProgress`, `Effect`, `Progress`, `hintFor`, `Hint`, `TargetId`, `SIGNAL_EVENT`, `walkthroughCommand`, `WalkthroughSignal`;
  - from Task 3: `placeBubble`, `sameRect`, `unionRect`, `Rect`, `Placement`, `DEMO_COUNT`;
  - from the repo: `useAuthSession` (`lib/authClient.tsx`, status `'loading'|'authenticated'|'unauthenticated'`) and `captureClient` (`lib/analytics/client.ts`).
- Produces `useWalkthrough(): WalkthroughApi`, which Tasks 9–12 use. Its fields:
  - state: `ready`, `enabled`, `videoUrl`, `wide`, `step` (1–8 saved, 9 during the Help pointer, else null), `hint`, `onScreen`, `offRoute`, `glowAllowed`, `projectId`, `portalId`, `busy`, `error`, `demoCount`;
  - actions: `createProject(skipped): Promise<boolean>`, `createDemoPackage(name): Promise<boolean>`, `skipStep()`, `autoSkip()`, `skipWalkthrough()`, `finish(skipped)`, `acknowledgeHelp()`, `replayWalkthrough(): Promise<void>`, `continueWalkthrough()`.

There is no unit test: the logic it calls is already tested (Tasks 1–3), and Task 14 drives it in a browser.

- [ ] **Step 1: Write `components/walkthrough/WalkthroughProvider.tsx`**

```tsx
'use client';

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { usePathname, useRouter } from 'next/navigation';
import { useAuthSession } from '@/lib/authClient';
import { captureClient } from '@/lib/analytics/client';
import {
  COUNTED_STEPS, LAST_SAVED_STEP, MIN_WIDTH_PX, isOnStepPage, pathForStep, showsOffRouteBar,
  stepCompletedProperties, type WalkthroughPayload,
} from '@/lib/walkthrough/rules';
import {
  applySignal, canAutoSkip, commandsOnSkip, enterStep, initialProgress, type Effect, type Progress,
} from '@/lib/walkthrough/machine';
import { hintFor, type Hint } from '@/lib/walkthrough/steps';
import { SIGNAL_EVENT, walkthroughCommand, type WalkthroughSignal } from '@/lib/walkthrough/signals';
import WalkthroughLayer from './WalkthroughLayer';

export interface WalkthroughApi {
  /** The first GET has answered (or there is no session). */
  ready: boolean;
  enabled: boolean;
  videoUrl: string | null;
  /** At least 1024 px wide. Narrower, the walkthrough waits. */
  wide: boolean;
  /** 1–8 from the account, 9 while the Help pointer shows; null when nothing runs. */
  step: number | null;
  hint: Hint | null;
  /** A step is showing on this page: dim, ring, bubble and bar. */
  onScreen: boolean;
  /** Running, but this is not the step's page: only the bar (or, on the dashboard, a prompt). */
  offRoute: boolean;
  /** The empty dashboard may glow New project: no walkthrough is on screen or about to be. */
  glowAllowed: boolean;
  projectId: string | null;
  portalId: string | null;
  busy: boolean;
  error: string | null;
  demoCount: number;
  createProject: (skipped: boolean) => Promise<boolean>;
  createDemoPackage: (name: string) => Promise<boolean>;
  skipStep: () => void;
  autoSkip: () => void;
  skipWalkthrough: () => void;
  finish: (skipped: boolean) => void;
  acknowledgeHelp: () => void;
  replayWalkthrough: () => Promise<void>;
  continueWalkthrough: () => void;
}

const IDLE: WalkthroughApi = {
  ready: false, enabled: false, videoUrl: null, wide: false, step: null, hint: null, onScreen: false,
  offRoute: false, glowAllowed: false, projectId: null, portalId: null, busy: false, error: null, demoCount: 0,
  createProject: async () => false,
  createDemoPackage: async () => false,
  skipStep: () => {},
  autoSkip: () => {},
  skipWalkthrough: () => {},
  finish: () => {},
  acknowledgeHelp: () => {},
  replayWalkthrough: async () => {},
  continueWalkthrough: () => {},
};

const WalkthroughContext = createContext<WalkthroughApi>(IDLE);

export function useWalkthrough(): WalkthroughApi {
  return useContext(WalkthroughContext);
}

interface PostResult {
  status: number;
  data: unknown;
}

async function post(path: string, body: unknown): Promise<PostResult | null> {
  try {
    const res = await fetch(path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    return { status: res.status, data: await res.json().catch(() => null) };
  } catch {
    return null;
  }
}

function isPayload(v: unknown): v is WalkthroughPayload {
  return typeof v === 'object' && v !== null && 'enabled' in v && 'status' in v && 'step' in v;
}

function field(r: PostResult | null, key: string): unknown {
  return r && typeof r.data === 'object' && r.data !== null ? (r.data as Record<string, unknown>)[key] : undefined;
}

function useWide(): boolean {
  const [wide, setWide] = useState(false);
  useEffect(() => {
    const mq = window.matchMedia(`(min-width: ${MIN_WIDTH_PX}px)`);
    const update = () => setWide(mq.matches);
    update();
    mq.addEventListener('change', update);
    return () => mq.removeEventListener('change', update);
  }, []);
  return wide;
}

/** Sends the screens every command among `effects` (the PDF fallback when a step is entered). */
function dispatchCommands(effects: Effect[]): void {
  for (const effect of effects) if (effect.type === 'command') walkthroughCommand(effect.command);
}

/** How long the off-route bar is held back while a walkthrough-driven navigation lands. */
const ARRIVAL_GRACE_MS = 4000;

/**
 * The onboarding walkthrough's state (spec §3). Mounted once in app/providers.tsx. It loads the
 * account's walkthrough, listens for signals from the screens, saves progress, and draws
 * WalkthroughLayer. Screens read it through useWalkthrough().
 */
export default function WalkthroughProvider({ children }: { children: React.ReactNode }) {
  const router = useRouter();
  const pathname = usePathname() ?? '/';
  const { status: authStatus } = useAuthSession();
  const wide = useWide();

  const [payload, setPayload] = useState<WalkthroughPayload | null>(null);
  const [ready, setReady] = useState(false);
  const [progress, setProgress] = useState<Progress>(initialProgress);
  const progressRef = useRef(progress);
  const [helpEpilogue, setHelpEpilogue] = useState(false);
  const [hasProjects, setHasProjects] = useState(false);
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [arriving, setArriving] = useState(false);

  const adopt = useCallback((data: unknown) => {
    if (isPayload(data)) setPayload(data);
  }, []);
  const setProgressNow = useCallback((p: Progress) => {
    progressRef.current = p;
    setProgress(p);
  }, []);
  const begin = () => {
    busyRef.current = true;
    setBusy(true);
    setError(null);
  };
  const done = () => {
    busyRef.current = false;
    setBusy(false);
  };

  // The query is only needed for /new?project=. useSearchParams here would need a Suspense
  // boundary around the whole app, so it is read after each navigation instead.
  useEffect(() => {
    setSearch(window.location.search);
    setArriving(false);
  }, [pathname]);
  useEffect(() => {
    if (!arriving) return;
    const t = setTimeout(() => setArriving(false), ARRIVAL_GRACE_MS);
    return () => clearTimeout(t);
  }, [arriving]);

  useEffect(() => {
    if (authStatus === 'loading') return;
    if (authStatus !== 'authenticated') {
      setReady(true);
      return;
    }
    let cancelled = false;
    fetch('/api/walkthrough')
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (!cancelled) adopt(data);
      })
      .catch(() => {})
      .finally(() => {
        if (!cancelled) setReady(true);
      });
    return () => {
      cancelled = true;
    };
  }, [authStatus, adopt]);

  const projectId = payload?.projectId ?? null;
  const portalId = payload?.portalId ?? null;
  const ids = useMemo(() => ({ projectId, portalId }), [projectId, portalId]);
  const running = Boolean(payload?.enabled && payload.status === 'active' && payload.started && payload.step !== null);
  const savedStep = running ? (payload?.step ?? null) : null;
  const step = helpEpilogue ? COUNTED_STEPS : savedStep;
  const onPage = helpEpilogue
    ? pathname === '/'
    : savedStep !== null && isOnStepPage(savedStep, pathname, search, ids);
  const onScreen = wide && step !== null && onPage;
  const offRoute = wide && running && !onPage && !arriving && showsOffRouteBar(pathname);
  const glowAllowed = ready && !helpEpilogue && !(wide && payload?.enabled === true && payload.status === 'active');

  // First automatic display, on the dashboard only. The server starts it, or retires an account
  // that already owns a project.
  const startAsked = useRef(false);
  useEffect(() => {
    if (!payload?.enabled || payload.status !== 'active' || payload.started) return;
    if (!wide || pathname !== '/' || startAsked.current) return;
    startAsked.current = true;
    void post('/api/walkthrough/start', { replay: false }).then((r) => adopt(r?.data));
  }, [payload, wide, pathname, adopt]);

  // A step that arrives from the server (load, 409, replay) starts with fresh sub-hints. Entering
  // step 4 or 5 after the model already failed (a reload into the viewer) switches to the PDF.
  const lastStep = useRef<number | null>(null);
  useEffect(() => {
    if (step === lastStep.current) return;
    lastStep.current = step;
    if (step !== null) {
      const entered = enterStep(progressRef.current, step);
      setProgressNow(entered.progress);
      dispatchCommands(entered.effects);
    }
    setError(null);
  }, [step, setProgressNow]);

  // Plain steps (2, 4–7) advance on screen at once and are saved in order. A save that fails is
  // kept and retried when the next step completes; a 409 means another tab moved on: adopt it.
  const queue = useRef<{ step: number; skipped: boolean; auto: boolean }[]>([]);
  const flushing = useRef(false);
  const flush = useCallback(async () => {
    if (flushing.current) return;
    flushing.current = true;
    try {
      while (queue.current.length > 0) {
        const r = await post('/api/walkthrough/step', queue.current[0]);
        if (!r || r.status >= 500) return;
        queue.current.shift();
        if (r.status === 409) {
          queue.current = [];
          adopt(r.data);
          return;
        }
        if (queue.current.length === 0) adopt(r.data);
      }
    } finally {
      flushing.current = false;
    }
  }, [adopt]);

  const completeStep = useCallback((completed: number, opts: { skipped: boolean; auto: boolean }) => {
    const next = completed + 1;
    lastStep.current = next;
    const entered = enterStep(progressRef.current, next);
    setProgressNow(entered.progress);
    dispatchCommands(entered.effects);
    setPayload((p) => (p && p.step === completed ? { ...p, step: next } : p));
    queue.current.push({ step: completed, ...opts });
    void flush();
  }, [flush, setProgressNow]);

  const endRun = useCallback(async (outcome: 'finished' | 'skipped', extra: Record<string, unknown> = {}) => {
    if (busyRef.current) return;
    begin();
    const r = await post('/api/walkthrough/end', { outcome, ...extra });
    done();
    if (r?.status === 409) {
      adopt(r.data);
      return;
    }
    queue.current = [];
    setHasProjects(field(r, 'hasProjects') === true);
    // It ends on screen even when the call failed (spec: Failure handling).
    if (r && isPayload(r.data)) adopt(r.data);
    else setPayload((p) => (p ? { ...p, status: outcome, step: null, projectId: null, portalId: null } : p));
    setHelpEpilogue(true);
    if (pathname !== '/') router.push('/');
  }, [adopt, pathname, router]);

  const finish = useCallback((skipped: boolean, auto = false) => {
    void endRun('finished', { skippedStep: skipped, auto });
  }, [endRun]);
  const skipWalkthrough = useCallback(() => {
    void endRun('skipped');
  }, [endRun]);

  const createProject = useCallback(async (skipped: boolean): Promise<boolean> => {
    if (busyRef.current) return false;
    begin();
    const r = await post('/api/walkthrough/project', { skipped });
    done();
    if (r && isPayload(r.data)) adopt(r.data);
    if (r?.status === 200) return true;
    if (r?.status !== 409) {
      const message = field(r, 'error');
      setError(typeof message === 'string' ? message : 'Couldn’t create the practice project. Try again.');
    }
    return false;
  }, [adopt]);

  const createDemoPackage = useCallback(async (name: string): Promise<boolean> => {
    if (busyRef.current) return false;
    begin();
    const r = await post('/api/walkthrough/package', { name });
    done();
    const link = field(r, 'link');
    if (r?.status === 200 && typeof link === 'string') {
      setArriving(true);
      router.push(link);
      adopt(r.data);
      return true;
    }
    if (r && isPayload(r.data)) adopt(r.data);
    const message = field(r, 'error');
    setError(typeof message === 'string' ? message : 'Couldn’t set up the demo files. Try again.');
    return false;
  }, [adopt, router]);

  const skip = useCallback((auto: boolean) => {
    const s = savedStep;
    if (s === null || (auto && !canAutoSkip(s))) return;
    if (s === 1) {
      void createProject(true);
      return;
    }
    if (s === 3) return; // the one step that cannot be skipped
    if (s === LAST_SAVED_STEP) {
      finish(true, auto);
      return;
    }
    commandsOnSkip(s).forEach(walkthroughCommand);
    if (s === 2) {
      setArriving(true);
      router.push(pathForStep(3, ids));
    }
    completeStep(s, { skipped: true, auto });
  }, [savedStep, createProject, finish, completeStep, router, ids]);

  // Signals: page facts are always recorded; only a step on screen can complete.
  const live = useRef({ step: savedStep, onScreen, completeStep });
  live.current = { step: savedStep, onScreen, completeStep };
  useEffect(() => {
    const onSignal = (e: Event) => {
      const signal = (e as CustomEvent<WalkthroughSignal>).detail;
      const { step: current, onScreen: shown } = live.current;
      const out = applySignal(progressRef.current, shown ? current : null, signal);
      setProgressNow(out.progress);
      for (const effect of out.effects) {
        if (effect.type === 'command') {
          walkthroughCommand(effect.command);
        } else if (current !== null) {
          // Step 2's own button is already navigating to /new: hold the off-route bar until it lands.
          if (current === 2) setArriving(true);
          live.current.completeStep(current, { skipped: false, auto: false });
        }
      }
    };
    window.addEventListener(SIGNAL_EVENT, onSignal);
    return () => window.removeEventListener(SIGNAL_EVENT, onSignal);
  }, [setProgressNow]);

  const acknowledgeHelp = useCallback(() => {
    captureClient('walkthrough_step_completed', stepCompletedProperties(COUNTED_STEPS, false, false));
    setHelpEpilogue(false);
  }, []);

  const replayWalkthrough = useCallback(async () => {
    if (busyRef.current) return;
    begin();
    const r = await post('/api/walkthrough/start', { replay: true });
    done();
    queue.current = [];
    setHelpEpilogue(false);
    lastStep.current = null;
    setProgressNow(initialProgress());
    if (r && isPayload(r.data)) adopt(r.data);
    if (pathname !== '/') router.push('/');
  }, [adopt, pathname, router, setProgressNow]);

  const continueWalkthrough = useCallback(() => {
    if (savedStep !== null) router.push(pathForStep(savedStep, ids));
  }, [savedStep, ids, router]);

  const hint = useMemo<Hint | null>(
    () => (step === null ? null : hintFor(step, progress.sub, { fallbackPdf: progress.fallbackPdf, hasProjects })),
    [step, progress.sub, progress.fallbackPdf, hasProjects],
  );

  const api = useMemo<WalkthroughApi>(() => ({
    ready,
    enabled: payload?.enabled === true,
    videoUrl: payload?.videoUrl ?? null,
    wide,
    step,
    hint,
    onScreen,
    offRoute,
    glowAllowed,
    projectId,
    portalId,
    busy,
    error,
    demoCount: progress.demoCount,
    createProject,
    createDemoPackage,
    skipStep: () => skip(false),
    autoSkip: () => skip(true),
    skipWalkthrough,
    finish: (skipped: boolean) => finish(skipped),
    acknowledgeHelp,
    replayWalkthrough,
    continueWalkthrough,
  }), [
    ready, payload, wide, step, hint, onScreen, offRoute, glowAllowed, projectId, portalId, busy, error,
    progress.demoCount, createProject, createDemoPackage, skip, skipWalkthrough, finish, acknowledgeHelp,
    replayWalkthrough, continueWalkthrough,
  ]);

  return (
    <WalkthroughContext.Provider value={api}>
      {children}
      <WalkthroughLayer tour={api} />
    </WalkthroughContext.Provider>
  );
}
```

`begin` and `done` are plain closures over refs and state setters, which are stable. If `react-hooks/exhaustive-deps` warns about them in a `useCallback`, wrap both in `useCallback(…, [])` instead of disabling the rule.

- [ ] **Step 2: Write `components/walkthrough/WalkthroughLayer.tsx`**

```tsx
'use client';

import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { usePathname } from 'next/navigation';
import { placeBubble, sameRect, unionRect, type Placement, type Rect } from '@/lib/walkthrough/placement';
import { COUNTED_STEPS } from '@/lib/walkthrough/rules';
import { DEMO_COUNT } from '@/lib/walkthrough/demoFiles';
import { canAutoSkip } from '@/lib/walkthrough/machine';
import type { Hint, TargetId } from '@/lib/walkthrough/steps';
import type { WalkthroughApi } from './WalkthroughProvider';

/** A step whose target never appears is skipped after this long; the 3D toolbar can be slow. */
const MISSING_AFTER_MS = 8000;
const DIM = 'rgba(22,25,40,0.55)';
const RING_SHADOW = '0 0 0 4px #FFFFFF, 0 0 0 7px rgba(128,148,245,0.75), 0 0 32px 10px rgba(91,96,255,0.35)';
const FLOAT_SHADOW = '0 16px 44px -12px rgba(28,32,48,0.35)';
const GRADIENT = 'linear-gradient(135deg, #8094F5, #5B60FF)';
const BUBBLE_WIDTH = 320;
/** Around something as big as the 3D viewport, the pulse would sweep across the whole screen. */
const PULSE_MAX_SIDE = 400;

/** Union of every element tagged with one of `ids`; null while none is on screen. */
function measure(ids: TargetId[]): Rect | null {
  const rects: Rect[] = [];
  for (const id of ids) {
    document.querySelectorAll<HTMLElement>(`[data-walkthrough="${id}"]`).forEach((el) => {
      const r = el.getBoundingClientRect();
      rects.push({ left: r.left, top: r.top, width: r.width, height: r.height });
    });
  }
  return unionRect(rects);
}

/**
 * Tracks the lit target and the clickable hole every frame. Cheap (a few getBoundingClientRect
 * calls), and it follows panels that slide in, toolbars that mount late and layout shifts, with no
 * observers to wire up.
 */
function useTargets(hint: Hint | null): { ring: Rect | null; hole: Rect | null } {
  const [rects, setRects] = useState<{ ring: Rect | null; hole: Rect | null }>({ ring: null, hole: null });
  useEffect(() => {
    setRects({ ring: null, hole: null });
    if (!hint) return;
    let frame = 0;
    let last: { ring: Rect | null; hole: Rect | null } = { ring: null, hole: null };
    const tick = () => {
      const ring = measure(hint.ring);
      const extra = ring && hint.hole ? measure(hint.hole) : null;
      const hole = ring && extra ? unionRect([ring, extra]) : ring;
      if (!sameRect(ring, last.ring) || !sameRect(hole, last.hole)) {
        last = { ring, hole };
        setRects(last);
      }
      frame = requestAnimationFrame(tick);
    };
    tick();
    return () => cancelAnimationFrame(frame);
  }, [hint]);
  return rects;
}

/**
 * The walkthrough's visible part (spec §3). Rendered into document.body so its z-index competes
 * with the Modal's. Four dim panels leave a real hole: clicks in it reach the button, the Konva
 * stage or the WebGL canvas underneath.
 */
export default function WalkthroughLayer({ tour }: { tour: WalkthroughApi }) {
  const pathname = usePathname();
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);

  const hint = tour.onScreen ? tour.hint : null;
  const { ring, hole } = useTargets(hint);

  // Missing target: skip the step after a wait. Steps that cannot be skipped (1, 3, 9) simply show
  // no dim, so the bar and Skip walkthrough stay reachable. Fired from the timer, not from state,
  // so one missing target can never skip two steps.
  const autoSkipRef = useRef(tour.autoSkip);
  autoSkipRef.current = tour.autoSkip;
  const hasRing = ring !== null;
  const { step } = tour;
  useEffect(() => {
    if (!hint || hasRing || step === null || !canAutoSkip(step)) return;
    const t = setTimeout(() => autoSkipRef.current(), MISSING_AFTER_MS);
    return () => clearTimeout(t);
  }, [hint, hasRing, step]);

  if (!mounted || tour.step === null) return null;
  if (tour.offRoute) {
    return createPortal(pathname === '/' ? <ResumePrompt tour={tour} /> : <Bar tour={tour} resume />, document.body);
  }
  if (!tour.onScreen) return null;
  return createPortal(
    <>
      {hint && ring && hole && (
        <>
          <Dim hole={hole} />
          <Ring rect={ring} />
          <Coachmark hint={hint} target={ring} tour={tour} />
        </>
      )}
      <Bar tour={tour} />
    </>,
    document.body,
  );
}

function Dim({ hole }: { hole: Rect }) {
  const top = Math.max(0, hole.top);
  const left = Math.max(0, hole.left);
  const right = hole.left + hole.width;
  const bottom = hole.top + hole.height;
  const middle = Math.max(0, bottom - top);
  return (
    <div aria-hidden>
      <div className="fixed z-[70]" style={{ background: DIM, left: 0, top: 0, right: 0, height: top }} />
      <div className="fixed z-[70]" style={{ background: DIM, left: 0, top: bottom, right: 0, bottom: 0 }} />
      <div className="fixed z-[70]" style={{ background: DIM, left: 0, top, width: left, height: middle }} />
      <div className="fixed z-[70]" style={{ background: DIM, left: right, top, right: 0, height: middle }} />
    </div>
  );
}

function Ring({ rect }: { rect: Rect }) {
  const pulse = rect.width <= PULSE_MAX_SIDE && rect.height <= PULSE_MAX_SIDE;
  return (
    <div
      aria-hidden
      className="pointer-events-none fixed z-[71] rounded-[10px]"
      style={{ left: rect.left, top: rect.top, width: rect.width, height: rect.height, boxShadow: RING_SHADOW }}
    >
      {pulse && <span className="stiko-tour-pulse absolute -inset-[9px] rounded-[17px] border-2 border-stiko-primary-light" />}
    </div>
  );
}

function arrowStyle(p: Placement): React.CSSProperties {
  const at = (p.arrow ?? 0) - 6;
  switch (p.side) {
    case 'below':
      return { top: -6, left: at };
    case 'above':
      return { bottom: -6, left: at };
    case 'right':
      return { left: -6, top: at };
    default:
      return { right: -6, top: at };
  }
}

function Coachmark({ hint, target, tour }: { hint: Hint; target: Rect; tour: WalkthroughApi }) {
  const ref = useRef<HTMLDivElement>(null);
  const [height, setHeight] = useState(150);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const update = () => setHeight(el.offsetHeight);
    update();
    const observer = new ResizeObserver(update);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  const place = placeBubble(
    target,
    { width: BUBBLE_WIDTH, height },
    { width: window.innerWidth, height: window.innerHeight },
  );
  const helpItems = hint.extra === 'help-items';
  return (
    <div
      ref={ref}
      role="dialog"
      aria-label={hint.title}
      className="fixed z-[71] rounded-panel bg-white px-4 pb-3 pt-4"
      style={{ left: place.left, top: place.top, width: BUBBLE_WIDTH, boxShadow: FLOAT_SHADOW }}
    >
      {place.arrow !== null && (
        <span aria-hidden className="absolute h-3 w-3 rotate-45 rounded-[2px] bg-white" style={arrowStyle(place)} />
      )}
      <h2 className="text-[16px] font-extrabold tracking-heading text-stiko-ink">{hint.title}</h2>
      {hint.body && <p className="mt-[6px] text-[13px] leading-[1.55] text-stiko-secondary">{hint.body}</p>}
      {hint.extra === 'demo-counter' && <DemoCounter count={tour.demoCount} />}
      {helpItems && <HelpPreview tour={tour} />}
      {tour.error && <p role="alert" className="mt-2 text-[12px] font-semibold text-[#B23A52]">{tour.error}</p>}
      {(hint.skippable || helpItems) && (
        <div className="mt-3 flex justify-end">
          {hint.skippable && (
            <button
              type="button"
              disabled={tour.busy}
              onClick={tour.skipStep}
              className="h-7 rounded-[8px] px-2 text-[12px] font-bold text-stiko-secondary transition hover:text-stiko-ink disabled:opacity-50"
            >
              Skip step
            </button>
          )}
          {helpItems && (
            <button
              type="button"
              onClick={tour.acknowledgeHelp}
              className="h-[34px] rounded-[10px] px-4 text-[12.5px] font-bold text-white shadow-stiko-primary"
              style={{ background: GRADIENT }}
            >
              Got it
            </button>
          )}
        </div>
      )}
    </div>
  );
}

function DemoCounter({ count }: { count: number }) {
  return (
    <div className="mt-3 flex items-center gap-2">
      <span className="flex gap-[3px]" aria-hidden>
        {Array.from({ length: DEMO_COUNT }, (_, i) => (
          <span key={i} className={`h-[6px] w-[6px] rounded-full ${i < count ? 'bg-stiko-primary' : 'bg-stiko-divider'}`} />
        ))}
      </span>
      <span className="text-[12px] font-bold text-stiko-secondary">
        {count} of {DEMO_COUNT} added
      </span>
    </div>
  );
}

function HelpPreview({ tour }: { tour: WalkthroughApi }) {
  const row = (label: string, icon: React.ReactNode, first: boolean) => (
    <div className={`flex h-10 items-center gap-[10px] rounded-[9px] px-[10px] ${first ? 'bg-white' : ''}`}>
      <span className="flex h-6 w-6 items-center justify-center rounded-[7px] bg-stiko-tint text-stiko-primary">{icon}</span>
      <span className="text-[12.5px] font-bold text-stiko-ink">{label}</span>
    </div>
  );
  return (
    <div aria-hidden className="mt-3 flex flex-col gap-[2px] rounded-[12px] bg-stiko-app p-[6px]">
      {tour.videoUrl &&
        row('Watch the how-to video', <svg width="10" height="10" viewBox="0 0 8 8" fill="currentColor"><path d="M1.5 0.8v6.4L7 4z" /></svg>, true)}
      {tour.enabled &&
        row(
          'Replay the walkthrough',
          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round"><path d="M3 12a9 9 0 1 0 3-6.7L3 8" /><path d="M3 3v5h5" /></svg>,
          !tour.videoUrl,
        )}
    </div>
  );
}

function Segments({ step }: { step: number }) {
  return (
    <span className="flex gap-[3px]" aria-hidden>
      {Array.from({ length: COUNTED_STEPS }, (_, i) => (
        <span key={i} className={`h-1 w-4 rounded-[2px] ${i < step ? 'bg-stiko-primary' : 'bg-stiko-divider'}`} />
      ))}
    </span>
  );
}

function Bar({ tour, resume = false }: { tour: WalkthroughApi; resume?: boolean }) {
  const step = tour.step ?? 1;
  const last = step >= COUNTED_STEPS;
  return (
    <div
      role="region"
      aria-label="Walkthrough"
      className="fixed bottom-5 left-1/2 z-[72] flex h-11 -translate-x-1/2 items-center gap-[14px] rounded-[22px] bg-white pl-4"
      style={{ boxShadow: FLOAT_SHADOW, paddingRight: last ? 18 : 7 }}
    >
      <span className="text-[12px] font-extrabold text-stiko-ink">Walkthrough</span>
      <Segments step={step} />
      <span className="text-[12px] font-bold text-stiko-secondary">
        {step} of {COUNTED_STEPS}
      </span>
      {!last && (
        <>
          <span aria-hidden className="h-5 w-px bg-stiko-divider" />
          {resume && (
            <button
              type="button"
              onClick={tour.continueWalkthrough}
              className="h-[30px] rounded-[15px] px-3 text-[12px] font-bold text-white"
              style={{ background: GRADIENT }}
            >
              Continue walkthrough
            </button>
          )}
          <button
            type="button"
            disabled={tour.busy}
            onClick={tour.skipWalkthrough}
            className="h-[30px] rounded-[15px] bg-stiko-tint px-3 text-[12px] font-bold text-stiko-primary-hover transition hover:brightness-95 disabled:opacity-50"
          >
            Skip walkthrough
          </button>
        </>
      )}
    </div>
  );
}

function ResumePrompt({ tour }: { tour: WalkthroughApi }) {
  return (
    <div className="pointer-events-none fixed inset-0 z-[72] flex items-center justify-center">
      <div
        role="dialog"
        aria-label="Pick up where you left off?"
        className="pointer-events-auto w-[340px] rounded-panel bg-white p-5"
        style={{ boxShadow: FLOAT_SHADOW }}
      >
        <h2 className="text-[16px] font-extrabold tracking-heading text-stiko-ink">Pick up where you left off?</h2>
        <p className="mt-[6px] text-[13px] leading-[1.55] text-stiko-secondary">
          You’re on step {tour.step} of {COUNTED_STEPS} of the walkthrough.
        </p>
        <div className="mt-4 flex justify-end gap-2">
          <button
            type="button"
            disabled={tour.busy}
            onClick={tour.skipWalkthrough}
            className="h-[34px] rounded-[10px] bg-stiko-tint px-3 text-[12.5px] font-bold text-stiko-primary-hover disabled:opacity-50"
          >
            Skip walkthrough
          </button>
          <button
            type="button"
            onClick={tour.continueWalkthrough}
            className="h-[34px] rounded-[10px] px-4 text-[12.5px] font-bold text-white shadow-stiko-primary"
            style={{ background: GRADIENT }}
          >
            Continue walkthrough
          </button>
        </div>
      </div>
    </div>
  );
}
```

- [ ] **Step 3: Add the pulse to `app/globals.css`**

Append:

```css

/* Onboarding walkthrough: the ring's soft pulse (components/walkthrough/WalkthroughLayer.tsx,
   components/home/EmptyDashboard.tsx). Still, not hidden, for reduced motion: the ring alone
   carries the meaning. */
@keyframes stiko-tour-pulse {
  0% { transform: scale(0.97); opacity: 0.9; }
  100% { transform: scale(1.12); opacity: 0; }
}
.stiko-tour-pulse {
  animation: stiko-tour-pulse 1.8s ease-out infinite;
}
@media (prefers-reduced-motion: reduce) {
  .stiko-tour-pulse { animation: none; opacity: 0; }
}
```

- [ ] **Step 4: Mount the provider**

Replace the body of `Providers` in `app/providers.tsx` so it reads:

```tsx
'use client';

import { AuthClientProvider } from '@/lib/authClient';
import type { AuthProviderName } from '@/lib/authProvider';
import AnalyticsProvider from '@/components/analytics/AnalyticsProvider';
import DeadTabReporter from '@/components/DeadTabReporter';
import WalkthroughProvider from '@/components/walkthrough/WalkthroughProvider';

export default function Providers({
  provider,
  children,
}: {
  provider: AuthProviderName;
  children: React.ReactNode;
}) {
  return (
    <AuthClientProvider provider={provider}>
      <AnalyticsProvider>
        <WalkthroughProvider>{children}</WalkthroughProvider>
      </AnalyticsProvider>
      <DeadTabReporter />
    </AuthClientProvider>
  );
}
```

- [ ] **Step 5: Type-check, lint, build**

Run: `npx tsc --noEmit -p . 2>&1 | head -20 && npm run lint 2>&1 | tail -3`
Expected: no tsc output, no lint errors.

- [ ] **Step 6: Commit**

```bash
git add components/walkthrough/WalkthroughProvider.tsx components/walkthrough/WalkthroughLayer.tsx app/providers.tsx app/globals.css
git commit -m "feat(walkthrough): provider, spotlight layer, bubble and bottom bar

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 9: Dashboard: empty state, glow, Help menu, steps 1, 2 and 9

**Files:**
- Create: `components/home/EmptyDashboard.tsx`
- Create: `components/shell/HelpMenu.tsx`
- Modify: `app/page.tsx`
- Modify: `components/home/PackagesPanel.tsx` (the Add a package button and `addPackage`, about lines 113–128 and 202–219)
- Modify: `components/shell/CommandPalette.tsx` (the ⌘K listener, about lines 40–51)

**Interfaces:**
- Consumes: `useWalkthrough()` (Task 8), `embedUrlFor` (Task 3), `walkthroughSignal` (Task 2), `captureClient`, `Popover`, `Modal`, `Button`.
- Produces:
  - `EmptyDashboard({ onNewProject, glowAllowed })`;
  - `HelpMenu({ hasProjects })`;
  - the tags `new-project`, `add-package` and `help`;
  - the signal `add-package-clicked`.

- [ ] **Step 1: Write `components/home/EmptyDashboard.tsx`**

```tsx
'use client';

import { useEffect, useState } from 'react';

/** How long New project glows on an empty dashboard (walkthrough spec, "After the walkthrough"). */
const GLOW_MS = 5000;
const RING_SHADOW = '0 0 0 4px #FFFFFF, 0 0 0 7px rgba(128,148,245,0.75), 0 0 32px 10px rgba(91,96,255,0.35)';

/**
 * The dashboard with nothing in it: no owned projects and nothing shared. It replaced the
 * three-card first-run screen, so a new owner lands on the real dashboard. Whenever it shows and no
 * walkthrough is on screen, New project glows for five seconds. Nothing is dimmed or blocked.
 */
export default function EmptyDashboard({
  onNewProject,
  glowAllowed,
}: {
  onNewProject: () => void;
  glowAllowed: boolean;
}) {
  const [glowing, setGlowing] = useState(false);
  useEffect(() => {
    if (!glowAllowed) return;
    setGlowing(true);
    const t = setTimeout(() => setGlowing(false), GLOW_MS);
    return () => {
      clearTimeout(t);
      setGlowing(false);
    };
  }, [glowAllowed]);

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto px-3">
      <div className="flex shrink-0 flex-wrap items-end justify-between gap-4 px-[2px] pb-4 pt-5">
        <div className="flex flex-wrap items-baseline gap-3">
          <h1 className="text-[20px] font-extrabold tracking-title text-stiko-ink">Your projects</h1>
          <p className="text-[12.5px] text-stiko-muted">No projects yet</p>
        </div>
        <div className="relative">
          {glowing && (
            <span aria-hidden className="pointer-events-none absolute inset-0 rounded-[10px]" style={{ boxShadow: RING_SHADOW }}>
              <span className="stiko-tour-pulse absolute -inset-[9px] rounded-[17px] border-2 border-stiko-primary-light" />
            </span>
          )}
          <button
            type="button"
            data-walkthrough="new-project"
            onClick={onNewProject}
            className="relative flex items-center gap-[6px] rounded-[10px] bg-gradient-to-br from-[#8094F5] to-[#5B60FF] px-[14px] py-2 text-[12.5px] font-bold text-white shadow-stiko-primary transition duration-150 hover:brightness-[1.04]"
          >
            <svg className="h-[13px] w-[13px]" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2.8} strokeLinecap="round" aria-hidden>
              <path d="M12 5v14M5 12h14" />
            </svg>
            New project
          </button>
          {glowing && (
            <div
              role="status"
              className="absolute right-[-8px] top-[calc(100%+20px)] z-[5] w-[260px] rounded-panel bg-white px-4 py-3 text-[13px] font-bold text-stiko-ink"
              style={{ boxShadow: '0 16px 44px -12px rgba(28,32,48,0.35)' }}
            >
              <span aria-hidden className="absolute -top-[6px] right-[40px] h-3 w-3 rotate-45 rounded-[2px] bg-white" />
              Now you can create your own project.
            </div>
          )}
        </div>
      </div>

      <div className="flex flex-wrap gap-3">
        <div className="flex h-[176px] w-[220px] items-center justify-center rounded-[18px] border-[1.5px] border-dashed border-stiko-dashed text-[12.5px] font-semibold text-stiko-muted">
          Your projects appear here
        </div>
        <div aria-hidden className="h-[176px] w-[220px] rounded-[18px] border-[1.5px] border-dashed border-[#DDE1F0]" />
        <div aria-hidden className="h-[176px] w-[220px] rounded-[18px] border-[1.5px] border-dashed border-[#E6E9F4]" />
      </div>

      <p className="mt-6 text-[12.5px] text-stiko-faint">
        Waiting on an invite instead? It&apos;ll arrive by email — nothing to set up here.
      </p>
    </div>
  );
}
```

- [ ] **Step 2: Write `components/shell/HelpMenu.tsx`**

```tsx
'use client';

import { useState } from 'react';
import Popover from '@/components/ui/Popover';
import Modal from '@/components/ui/Modal';
import Button from '@/components/ui/Button';
import { captureClient } from '@/lib/analytics/client';
import { embedUrlFor } from '@/lib/walkthrough/video';
import { useWalkthrough } from '@/components/walkthrough/WalkthroughProvider';

/**
 * Help, in the dashboard top bar (walkthrough spec §7): the how-to video, when HOWTO_VIDEO_URL is
 * set, and Replay the walkthrough, when it is on and the window is wide enough. With neither, the
 * button is not shown at all.
 */
export default function HelpMenu({ hasProjects }: { hasProjects: boolean }) {
  const tour = useWalkthrough();
  const [open, setOpen] = useState(false);
  const [player, setPlayer] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const canReplay = tour.enabled && tour.wide;
  if (!tour.videoUrl && !canReplay) return null;

  const toggle = () => {
    // Step 9 points here: opening the menu counts as Got it.
    if (tour.onScreen && tour.step === 9) tour.acknowledgeHelp();
    setOpen((v) => !v);
  };
  const watch = () => {
    setOpen(false);
    captureClient('walkthrough_help_opened', { item: 'video' });
    if (!tour.videoUrl) return;
    const embed = embedUrlFor(tour.videoUrl);
    if (embed) setPlayer(embed);
    else window.open(tour.videoUrl, '_blank', 'noopener,noreferrer');
  };
  const replay = () => {
    setConfirming(false);
    setOpen(false);
    captureClient('walkthrough_help_opened', { item: 'replay' });
    void tour.replayWalkthrough();
  };
  const askReplay = () => {
    if (!hasProjects) return replay();
    setOpen(false);
    setConfirming(true);
  };

  const item = 'flex w-full items-center gap-[10px] rounded-[10px] px-3 py-[9px] text-left text-[13px] font-semibold text-stiko-secondary transition hover:bg-stiko-app hover:text-stiko-ink';
  const badge = 'flex h-6 w-6 shrink-0 items-center justify-center rounded-[7px] bg-stiko-tint text-stiko-primary';

  return (
    <div className="relative">
      <button
        type="button"
        data-walkthrough="help"
        onClick={toggle}
        aria-expanded={open}
        className="flex h-8 items-center gap-[6px] rounded-[10px] border border-stiko-sheet bg-white px-3 text-[12.5px] font-bold text-stiko-secondary transition hover:text-stiko-ink"
      >
        <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
          <circle cx="12" cy="12" r="9.5" />
          <path d="M9.6 9.3a2.5 2.5 0 0 1 4.8.9c0 1.7-2.4 2.2-2.4 3.6" />
          <path d="M12 17.2h.01" />
        </svg>
        Help
      </button>

      <Popover isOpen={open} onClose={() => setOpen(false)} width={260}>
        <div className="p-2">
          {tour.videoUrl && (
            <button type="button" onClick={watch} className={item}>
              <span className={badge}>
                <svg width="10" height="10" viewBox="0 0 8 8" fill="currentColor" aria-hidden><path d="M1.5 0.8v6.4L7 4z" /></svg>
              </span>
              Watch the how-to video
            </button>
          )}
          {canReplay && (
            <button type="button" onClick={askReplay} className={item}>
              <span className={badge}>
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                  <path d="M3 12a9 9 0 1 0 3-6.7L3 8" />
                  <path d="M3 3v5h5" />
                </svg>
              </span>
              Replay the walkthrough
            </button>
          )}
        </div>
      </Popover>

      <Modal isOpen={player !== null} onClose={() => setPlayer(null)} title="How to use stiko" width={760}>
        {player && (
          <div className="relative aspect-video w-full overflow-hidden rounded-[10px] bg-black">
            <iframe
              src={player}
              title="How to use stiko"
              className="absolute inset-0 h-full w-full border-0"
              allow="autoplay; fullscreen; picture-in-picture"
              allowFullScreen
            />
          </div>
        )}
      </Modal>

      <Modal
        isOpen={confirming}
        onClose={() => setConfirming(false)}
        title="Replay the walkthrough?"
        footer={
          <>
            <Button variant="ghost" onClick={() => setConfirming(false)}>Cancel</Button>
            <Button onClick={replay}>Replay</Button>
          </>
        }
      >
        <p className="text-[13px] leading-[1.55] text-stiko-secondary">
          This adds a practice project for a few minutes. It’s removed when you finish.
        </p>
      </Modal>
    </div>
  );
}
```

- [ ] **Step 3: Tag Add a package and signal it**

In `components/home/PackagesPanel.tsx`, add `import { walkthroughSignal } from '@/lib/walkthrough/signals';` after the `planLimitClient` import. In `addPackage`, change the last line from

```ts
    router.push(`/new?project=${project.id}`);
```

to

```ts
    walkthroughSignal({ name: 'add-package-clicked' });
    router.push(`/new?project=${project.id}`);
```

Then add `data-walkthrough="add-package"` to the Add a package `<button>`, directly after `type="button"`.

- [ ] **Step 4: Keep ⌘K closed while a step is on screen**

In `components/shell/CommandPalette.tsx`, add `import { useWalkthrough } from '@/components/walkthrough/WalkthroughProvider';` to the imports. Inside the component, directly after `const inputRef = useRef<HTMLInputElement>(null);`, add:

```tsx
  // The walkthrough owns the screen while a step shows (walkthrough spec, "While it runs").
  const tour = useWalkthrough();
  const suppressed = useRef(false);
  suppressed.current = tour.onScreen;
```

and make the first line inside `const onKey = (e: KeyboardEvent) => {` be:

```tsx
      if (suppressed.current) return;
```

- [ ] **Step 5: Wire the dashboard**

In `app/page.tsx`:

1. **Imports.**
   - Delete `import EmptyState from '@/components/ui/EmptyState';` and `import { useAuthSession } from '@/lib/authClient';`.
   - Add:

   ```tsx
   import EmptyDashboard from '@/components/home/EmptyDashboard';
   import HelpMenu from '@/components/shell/HelpMenu';
   import { useWalkthrough } from '@/components/walkthrough/WalkthroughProvider';
   ```

2. **The session line.** Delete `const { data: session } = useAuthSession();`. Its only reader was the first-run greeting, which is being removed.

3. **New hooks.** Directly after `const newPackage = () => router.push('/new');` (before `if (loading) return <HomeSkeleton />;`), add:

   ```tsx
   const tour = useWalkthrough();

   // Step 1: New project makes the practice project instead of opening the dialog.
   const startNewProject = () => {
     if (tour.onScreen && tour.step === 1) {
       void tour.createProject(false);
       return;
     }
     setNewProjectOpen(true);
   };

   // The walkthrough made or removed its project (step 1, Skip step, Skip walkthrough): show it.
   const seenTourProject = useRef<string | null | undefined>(undefined);
   useEffect(() => {
     if (!tour.ready) return;
     if (seenTourProject.current === undefined) {
       seenTourProject.current = tour.projectId;
       return;
     }
     if (seenTourProject.current === tour.projectId) return;
     seenTourProject.current = tour.projectId;
     void load();
   }, [tour.ready, tour.projectId, load]);

   // Step 2: open the practice project's Packages panel, where Add a package lives.
   useEffect(() => {
     if (!tour.onScreen || tour.step !== 2 || !tour.projectId) return;
     if (!groups.some((g) => g.project.id === tour.projectId)) return;
     setSelected(tour.projectId);
     setLastId(tour.projectId);
     setRailOpen(true);
   }, [tour.onScreen, tour.step, tour.projectId, groups]);
   ```

4. **`topBarRight`.** Insert `<HelpMenu hasProjects />` directly before `<AvatarMenu />`.

5. **The first-run branch.** Replace the whole `if (packages.length === 0 && projects.length === 0) { … }` block with:

   ```tsx
   // First run, and the aftermath of deleting everything: the real dashboard, empty.
   if (packages.length === 0 && projects.length === 0) {
     return (
       <Shell>
         <TopBar
           right={
             <>
               <HelpMenu hasProjects={false} />
               <AvatarMenu />
             </>
           }
         />
         <PlanBanner />
         <EmptyDashboard onNewProject={startNewProject} glowAllowed={tour.glowAllowed} />

         {/* Absent for a real first run — see the dashboardIsEmpty effect
             above. It reappears only if this screen is the aftermath of
             deleting everything, which is the one case where the trash has
             something in it and no other door. */}
         {hasTrash && <TrashButton onClick={() => setTrashOpen(true)} />}
         <TrashPanel
           isOpen={trashOpen}
           onClose={() => setTrashOpen(false)}
           onRestored={load}
         />
         <NewProjectModal
           isOpen={newProjectOpen}
           onClose={() => setNewProjectOpen(false)}
           onCreated={load}
         />
         <CommandPalette packages={packages} onNewPackage={newPackage} />
       </Shell>
     );
   }
   ```

6. **The populated branch's New project button.**
   - Change `onClick={() => setNewProjectOpen(true)}` to `onClick={startNewProject}`.
   - Add `data-walkthrough="new-project"` directly before that `onClick`.

`useRef` and `useEffect` are already imported in `app/page.tsx`. Check that `EmptyState` and `useAuthSession` have no other use in the file before deleting them:

Run: `grep -n "EmptyState\|useAuthSession\|session" app/page.tsx`
Expected: only the `'Your session has expired.'` string remains.

- [ ] **Step 6: Type-check and lint**

Run: `npx tsc --noEmit -p . 2>&1 | head -20 && npm run lint 2>&1 | tail -3`
Expected: no tsc output, no lint errors.

- [ ] **Step 7: Commit**

```bash
git add components/home/EmptyDashboard.tsx components/shell/HelpMenu.tsx app/page.tsx components/home/PackagesPanel.tsx components/shell/CommandPalette.tsx
git commit -m "feat(dashboard): empty dashboard with New project glow, Help menu, walkthrough steps 1, 2, 9

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 10: ← Home, and Share for step 7

**Files:**
- Create: `components/walkthrough/HomeButton.tsx`
- Modify: `components/ui/Shell.tsx` (`TopBar`, lines 89–116)
- Modify: `components/settings/SettingsShell.tsx` (line 30)
- Modify: `components/portal/PortalTopBar.tsx`
- Modify: `components/portal/ShareModal.tsx` (lines 156–324)

**Interfaces:**
- Consumes: `useWalkthrough()` (Task 8); `walkthroughSignal` and `onWalkthroughCommand` (Task 2); `useAuthSession`.
- Produces:
  - `HomeButton()`;
  - `TopBar` accepts `home?: boolean`;
  - the tags `home`, `share` and `share-modal`;
  - the signals `share-opened`, `share-closed` and `share-understood`;
  - handling for the `close-share` command.

- [ ] **Step 1: Write `components/walkthrough/HomeButton.tsx`**

```tsx
'use client';

import Link from 'next/link';
import { useWalkthrough } from './WalkthroughProvider';

/**
 * ← Home, beside the logo on every signed-in page except the dashboard (walkthrough spec §7).
 * At walkthrough step 8 it ends the walkthrough instead of only navigating: the provider purges
 * the practice project, then takes the user home itself.
 */
export default function HomeButton() {
  const tour = useWalkthrough();
  const ending = tour.onScreen && tour.step === 8;
  return (
    <>
      <span aria-hidden className="h-5 w-px shrink-0 bg-stiko-divider" />
      <Link
        href="/"
        data-walkthrough="home"
        onClick={(e) => {
          if (!ending) return;
          e.preventDefault();
          tour.finish(false);
        }}
        className="flex h-8 shrink-0 items-center gap-[6px] rounded-[10px] px-[10px] text-[12.5px] font-bold text-stiko-secondary transition hover:bg-stiko-app hover:text-stiko-ink"
      >
        <svg className="h-[13px] w-[13px]" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2.4} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
          <path d="M19 12H5M11 18l-6-6 6-6" />
        </svg>
        Home
      </Link>
    </>
  );
}
```

- [ ] **Step 2: Give `TopBar` a `home` prop**

In `components/ui/Shell.tsx`:
- Add `import HomeButton from '@/components/walkthrough/HomeButton';` to the imports.
- Change the `TopBar` signature to:

  ```tsx
  export function TopBar({
    crumbs,
    left,
    right,
    home = false,
  }: {
    crumbs?: Crumb[];
    left?: React.ReactNode;
    right?: React.ReactNode;
    /** ← Home after the logo, on every signed-in page but the dashboard. */
    home?: boolean;
  }) {
  ```

- Directly after the logo's closing `</Link>`, add `{home && <HomeButton />}`.

- [ ] **Step 3: Pass it from `/new` and Settings**

- `components/settings/SettingsShell.tsx`: change `<TopBar crumbs={crumbs} right={<AvatarMenu />} />` to `<TopBar home crumbs={crumbs} right={<AvatarMenu />} />`.
- `app/new/page.tsx`: change `<TopBar` (inside `NewPackage`'s return) to `<TopBar home`. Leave the `right={…Cancel…}` prop as it is.

- [ ] **Step 4: Home and Share in the viewer's top bar**

In `components/portal/PortalTopBar.tsx`:

1. Add these imports:

   ```tsx
   import { useAuthSession } from '@/lib/authClient';
   import HomeButton from '@/components/walkthrough/HomeButton';
   import { onWalkthroughCommand, walkthroughSignal } from '@/lib/walkthrough/signals';
   ```

2. Directly after `const [showShare, setShowShare] = useState(false);`, add:

   ```tsx
     // A public-link viewer has no dashboard to go home to.
     const { status } = useAuthSession();

     // Walkthrough step 7 (lib/walkthrough/signals.ts): report opening and closing, and close when
     // the step is skipped, so the window's scrim cannot cover Home at step 8.
     useEffect(
       () => onWalkthroughCommand((command) => {
         if (command === 'close-share') setShowShare(false);
       }),
       [],
     );
     const openShare = () => {
       setShowShare(true);
       walkthroughSignal({ name: 'share-opened' });
     };
     const closeShare = () => {
       setShowShare(false);
       walkthroughSignal({ name: 'share-closed' });
     };
   ```

3. Directly after the logo's closing `</Link>`, add `{status === 'authenticated' && <HomeButton />}`.

4. Wrap the Share `<Button variant="secondary" onClick={() => setShowShare(true)}> … </Button>` in `<span data-walkthrough="share" className="flex"> … </span>`, and change its `onClick` to `onClick={openShare}`.

5. Change the `ShareModal`'s `onClose={() => setShowShare(false)}` to `onClose={closeShare}`.

- [ ] **Step 5: The Share window during step 7**

In `components/portal/ShareModal.tsx`:

1. Add these imports:

   ```tsx
   import Button from '@/components/ui/Button';
   import { useWalkthrough } from '@/components/walkthrough/WalkthroughProvider';
   import { walkthroughSignal } from '@/lib/walkthrough/signals';
   ```

2. Directly after the last `useState` line of the component (`const [versions, setVersions] = …`), add:

   ```tsx
     // Walkthrough step 7: show what Share offers without inviting anyone to a package that is
     // about to be deleted. The controls are disabled; I understand moves on.
     const tour = useWalkthrough();
     const practice = tour.onScreen && tour.step === 7;
   ```

3. Change the body wrapper `<div className="flex flex-col gap-5">` (directly inside `<Modal …>`) to:

   ```tsx
         <div data-walkthrough="share-modal" className="flex flex-col gap-5">
           <fieldset disabled={practice} className="m-0 flex min-w-0 flex-col gap-5 border-0 p-0">
   ```

4. Change the end of the body, which is currently

   ```tsx
           {error && <p className="text-[12px] font-semibold text-[#B23A52]">{error}</p>}
         </div>
       </Modal>
   ```

   to

   ```tsx
           {error && <p className="text-[12px] font-semibold text-[#B23A52]">{error}</p>}
           </fieldset>
           {practice && (
             <div className="flex justify-end">
               <Button
                 onClick={() => {
                   walkthroughSignal({ name: 'share-understood' });
                   onClose();
                 }}
               >
                 I understand
               </Button>
             </div>
           )}
         </div>
       </Modal>
   ```

- [ ] **Step 6: Type-check and lint**

Run: `npx tsc --noEmit -p . 2>&1 | head -20 && npm run lint 2>&1 | tail -3`
Expected: no tsc output, no lint errors.

- [ ] **Step 7: Commit**

```bash
git add components/walkthrough/HomeButton.tsx components/ui/Shell.tsx components/settings/SettingsShell.tsx app/new/page.tsx components/portal/PortalTopBar.tsx components/portal/ShareModal.tsx
git commit -m "feat(shell): Home button beside the logo; Share window for walkthrough step 7

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---
### Task 11: The walkthrough upload screen (step 3)

**Files:**
- Create: `components/walkthrough/DemoUpload.tsx`
- Create: `components/walkthrough/WalkthroughUpload.tsx`
- Modify: `app/new/page.tsx` (imports, and the `NewPackagePage` export at the end of the file)

**Interfaces:**
- Consumes:
  - `useWalkthrough()` (Task 8): `ready`, `step`, `projectId`, `busy`, `createDemoPackage(name)`;
  - from Task 3: `DEMO_FILES`, `DEMO_COUNT` and `DemoKind`;
  - from Task 1: `WALKTHROUGH_PACKAGE_NAME`, `WALKTHROUGH_PROJECT_NAME` and `PACKAGE_NAME_MAX`;
  - `walkthroughSignal` (Task 2);
  - `getFileChip(filename, fileType)` (`lib/fileChips.ts`);
  - `ErrorBanner`, `Field` and `Input` (`components/ui/Primitives.tsx`), `Button`, `Column`, `Shell` and `TopBar` (with the `home` prop from Task 10).
- Produces:
  - `DemoUpload({ added, onChange })`;
  - `WalkthroughUpload()`;
  - the tags `demo-drop`, `package-name` and `create-package`;
  - the signal `demo-files-changed`.

Step 3 cannot be skipped. `/new?project=<the practice project>` shows this screen while the account is on step 3, and the normal form otherwise. An error from `createDemoPackage` shows in the page's error banner and in the step 3 bubble (spec, Failure handling); pressing the button again is the retry.

- [ ] **Step 1: Write `components/walkthrough/DemoUpload.tsx`**

```tsx
'use client';

import { useState } from 'react';
import { getFileChip } from '@/lib/fileChips';
import { DEMO_COUNT, DEMO_FILES, type DemoKind } from '@/lib/walkthrough/demoFiles';

/** A private drag type, so only the tray's cards can be dropped (a file from the desktop cannot). */
const DRAG_TYPE = 'application/x-stiko-demo';

/**
 * Step 3's drop box and demo tray (walkthrough spec §5). Only the four demo files go in: they are
 * already in storage, and the server copies them. Click a card, drag it, or use Add all.
 */
export default function DemoUpload({
  added,
  onChange,
}: {
  added: DemoKind[];
  onChange: (next: DemoKind[]) => void;
}) {
  const [over, setOver] = useState(false);
  const [refused, setRefused] = useState(false);

  const add = (id: DemoKind) => {
    setRefused(false);
    if (!added.includes(id)) onChange([...added, id]);
  };
  const remove = (id: DemoKind) => onChange(added.filter((k) => k !== id));
  const addAll = () => {
    setRefused(false);
    onChange(DEMO_FILES.map((f) => f.id));
  };
  const onDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setOver(false);
    const demo = DEMO_FILES.find((f) => f.id === e.dataTransfer.getData(DRAG_TYPE));
    if (demo) add(demo.id);
    else if (e.dataTransfer.files.length > 0) setRefused(true);
  };

  const inBox = DEMO_FILES.filter((f) => added.includes(f.id));
  const all = inBox.length === DEMO_COUNT;

  return (
    <div data-walkthrough="demo-drop" className="grid grid-cols-[minmax(0,1fr)_220px] gap-3">
      <div
        onDragOver={(e) => {
          e.preventDefault();
          setOver(true);
        }}
        onDragLeave={() => setOver(false)}
        onDrop={onDrop}
        className={`flex min-h-[220px] flex-col rounded-panel border-2 border-dashed p-3 transition duration-150 ${
          over ? 'border-stiko-primary bg-stiko-tint' : 'border-stiko-dashed bg-stiko-app'
        }`}
      >
        {inBox.length > 0 && (
          <ul className="flex flex-col gap-[6px]">
            {inBox.map((f) => {
              const chip = getFileChip(f.name, f.contentType);
              return (
                <li key={f.id} className="flex items-center gap-[10px] rounded-[10px] bg-white px-3 py-2 shadow-stiko-panel">
                  <span
                    className="rounded-chip px-[6px] py-[3px] text-[10px] font-extrabold"
                    style={{ background: chip.bg, color: chip.text }}
                  >
                    {chip.label}
                  </span>
                  <span className="min-w-0 flex-1 truncate text-[13px] font-semibold text-stiko-ink">{f.name}</span>
                  <button
                    type="button"
                    onClick={() => remove(f.id)}
                    aria-label={`Remove ${f.name}`}
                    className="flex h-6 w-6 items-center justify-center rounded-[7px] text-stiko-muted transition hover:bg-stiko-app hover:text-stiko-ink"
                  >
                    <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.8" strokeLinecap="round" aria-hidden>
                      <path d="M6 6l12 12M18 6L6 18" />
                    </svg>
                  </button>
                </li>
              );
            })}
          </ul>
        )}
        <div className="flex flex-1 flex-col items-center justify-center py-4 text-center">
          <p className="text-[14px] font-bold text-stiko-ink">{all ? 'All four demo files added' : 'Drop demo files here'}</p>
          {!all && <p className="mt-[3px] text-[12.5px] text-stiko-muted">Drag them from the right, or click one.</p>}
          {refused && (
            <p role="alert" className="mt-2 text-[12px] font-semibold text-[#B23A52]">
              In the walkthrough, use the demo files.
            </p>
          )}
        </div>
      </div>

      <div className="flex flex-col gap-2 rounded-panel bg-stiko-app p-3">
        <div>
          <p className="text-[12.5px] font-extrabold text-stiko-ink">Demo files</p>
          <p className="text-[11.5px] text-stiko-muted">Practice files for the walkthrough</p>
        </div>
        {DEMO_FILES.map((f) => {
          const chip = getFileChip(f.name, f.contentType);
          const isIn = added.includes(f.id);
          return (
            <button
              key={f.id}
              type="button"
              draggable={!isIn}
              disabled={isIn}
              onDragStart={(e) => {
                e.dataTransfer.setData(DRAG_TYPE, f.id);
                e.dataTransfer.effectAllowed = 'copy';
              }}
              onClick={() => add(f.id)}
              className={`flex items-center gap-2 rounded-[10px] bg-white px-[10px] py-2 text-left shadow-stiko-panel transition ${
                isIn ? 'cursor-default opacity-50' : 'cursor-grab hover:-translate-y-px active:cursor-grabbing'
              }`}
            >
              <span
                className="rounded-chip px-[6px] py-[3px] text-[10px] font-extrabold"
                style={{ background: chip.bg, color: chip.text }}
              >
                {chip.label}
              </span>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[12.5px] font-bold text-stiko-ink">{f.label}</span>
                <span className="block truncate text-[11px] text-stiko-muted">{isIn ? 'Added' : f.name}</span>
              </span>
            </button>
          );
        })}
        {!all && (
          <button
            type="button"
            onClick={addAll}
            className="mt-1 h-8 rounded-[9px] text-[12px] font-bold text-stiko-primary transition hover:bg-white"
          >
            Add all
          </button>
        )}
      </div>
    </div>
  );
}
```

- [ ] **Step 2: Write `components/walkthrough/WalkthroughUpload.tsx`**

```tsx
'use client';

import { useEffect, useState } from 'react';
import Button from '@/components/ui/Button';
import { Column, Shell, TopBar } from '@/components/ui/Shell';
import { ErrorBanner, Field, Input } from '@/components/ui/Primitives';
import { DEMO_COUNT, type DemoKind } from '@/lib/walkthrough/demoFiles';
import { PACKAGE_NAME_MAX, WALKTHROUGH_PACKAGE_NAME, WALKTHROUGH_PROJECT_NAME } from '@/lib/walkthrough/rules';
import { walkthroughSignal } from '@/lib/walkthrough/signals';
import DemoUpload from './DemoUpload';
import { useWalkthrough } from './WalkthroughProvider';

/**
 * /new during walkthrough step 3 (spec §5): the real New package layout, with the demo tray in
 * place of the file picker. The package name can be changed (it is a default, never a rule).
 * Invites are off: nobody gets an email about a package that is about to be deleted.
 */
export default function WalkthroughUpload() {
  const tour = useWalkthrough();
  const [added, setAdded] = useState<DemoKind[]>([]);
  const [name, setName] = useState(WALKTHROUGH_PACKAGE_NAME);
  const ready = added.length === DEMO_COUNT;

  useEffect(() => {
    walkthroughSignal({ name: 'demo-files-changed', count: added.length });
  }, [added.length]);

  return (
    <Shell>
      <TopBar home />
      <Column width={740}>
        <h1 className="text-[28px] font-extrabold tracking-title text-stiko-ink">New package</h1>
        <p className="mt-1 text-[13px] text-stiko-muted">
          Add the four demo files. They’re removed when the walkthrough ends.
        </p>

        <div className="mt-5 rounded-sheet bg-white p-[22px] shadow-stiko-panel">
          {tour.error && (
            <div className="mb-4">
              <ErrorBanner>{tour.error}</ErrorBanner>
            </div>
          )}
          <div className="flex flex-col gap-[18px]">
            <DemoUpload added={added} onChange={setAdded} />

            <div data-walkthrough="package-name">
              <Field label="Package name">
                <Input value={name} maxLength={PACKAGE_NAME_MAX} onChange={(e) => setName(e.target.value)} />
              </Field>
            </div>

            <div>
              <span className="mb-[6px] block text-[12px] font-bold text-stiko-secondary">Add to</span>
              <div className="rounded-[10px] bg-stiko-app px-3 py-[10px]">
                <span className="truncate text-[13px] font-semibold text-stiko-ink">{WALKTHROUGH_PROJECT_NAME}</span>
              </div>
            </div>

            <Field label="Invite reviewers" hint="(after the walkthrough)">
              <Input disabled placeholder="You can invite people once the walkthrough ends" />
            </Field>
          </div>
        </div>

        <div className="mt-4 flex items-center justify-between">
          <span className="text-[12.5px] text-stiko-faint">You can add files and people at any time.</span>
          <span data-walkthrough="create-package" className="flex">
            <Button disabled={!ready || tour.busy} onClick={() => void tour.createDemoPackage(name)}>
              {tour.busy ? 'Setting up…' : 'Create & send for review'}
            </Button>
          </span>
        </div>
      </Column>
    </Shell>
  );
}
```

- [ ] **Step 3: Route `/new` to it during step 3**

In `app/new/page.tsx`:

1. Add these imports after the `useResetOnPageShow` import:

   ```tsx
   import WalkthroughUpload from '@/components/walkthrough/WalkthroughUpload';
   import { useWalkthrough } from '@/components/walkthrough/WalkthroughProvider';
   ```

2. Replace the default export at the end of the file:

   ```tsx
   export default function NewPackagePage() {
     return (
       <Suspense>
         <NewPackage />
       </Suspense>
     );
   }
   ```

   with:

   ```tsx
   /**
    * Walkthrough step 3 swaps in the demo upload, for the practice project only. It waits for the
    * walkthrough state first, so the normal form never flashes before the swap.
    */
   function NewPackageRoute() {
     const searchParams = useSearchParams();
     const project = searchParams.get('project');
     const tour = useWalkthrough();
     if (project && !tour.ready) return null;
     if (project && tour.step === 3 && tour.projectId === project) return <WalkthroughUpload />;
     return <NewPackage />;
   }

   export default function NewPackagePage() {
     return (
       <Suspense>
         <NewPackageRoute />
       </Suspense>
     );
   }
   ```

- [ ] **Step 4: Type-check, lint, and the copy test**

Run: `npx tsc --noEmit -p . 2>&1 | head -20 && npm run lint 2>&1 | tail -3 && node --test scripts/tests/copyTerms.test.mjs 2>&1 | tail -4`
Expected: no tsc output, no lint errors, and `# fail 0`.

- [ ] **Step 5: Commit**

```bash
git add components/walkthrough/DemoUpload.tsx components/walkthrough/WalkthroughUpload.tsx app/new/page.tsx
git commit -m "feat(walkthrough): demo-file upload screen for step 3

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 12: Viewer hooks for steps 4–7

**Files:**
- Modify: `app/portal/[id]/page.tsx`:
  - imports;
  - `handleComposerSubmit` (about line 2126);
  - `handleAnnotationDone` (about line 2270);
  - after `handleAnnotationDiscard` (about line 2327);
  - both `onObjectCreated` props (about lines 2475 and 2768);
  - the `viewerAreaRef` div (about line 2581).
- Modify: `components/markup/DrawingTools.tsx` (`ToolButton` at about line 218, `pickTool` at about line 297, and the toolbar JSX at about lines 328–486)
- Modify: `components/markup/AnnotationBanner.tsx` (`ActionButton`, and the Apply button)
- Modify: `components/portal/CommentComposer.tsx` (the root `<div>` of the return, about line 50)
- Modify: `components/portal/FileTreeSidebar.tsx` (both root `<div>`s, about lines 204 and 227)
- Modify: `components/viewers/ModelErrorBoundary.tsx` (`componentDidCatch`)

**Interfaces:**
- Consumes: `walkthroughSignal`, `onWalkthroughCommand` and `WalkthroughCommand` (Task 2).
- Produces:
  - the signals `pin-mode`, `pin-placed`, `pin-cleared`, `comment-sent`, `markup-session`, `markup-object-added`, `markup-applied`, `file-switched` and `viewer-load-failed`;
  - handling for the `reset-tools` and `select-pdf` commands;
  - the tags `viewport`, `comment-pin`, `draw-tools`, `shapes-menu`, `arrow-tool`, `text-tool`, `markup-apply`, `composer` and `file-list`.

The viewer only reports facts. Whether a fact completes a step is the machine's job (Task 2). Nothing here changes behaviour for anyone, walkthrough or not: the signals are window events nobody else listens to, and the tags are inert attributes.

- [ ] **Step 1: Import the signals in the portal page**

In `app/portal/[id]/page.tsx`, add after the `cadConversion` import (line 62):

```tsx
import { onWalkthroughCommand, walkthroughSignal, type WalkthroughCommand } from '@/lib/walkthrough/signals';
```

- [ ] **Step 2: Report a sent comment**

In `handleComposerSubmit`, directly after

```tsx
      if (!res.ok) throw new Error(messageForStatus(res.status));
```

add

```tsx
      walkthroughSignal({ name: 'comment-sent', pinned: pendingTag !== null, hasAttachment: attachments.length > 0 });
```

It goes before the clears that follow, so step 4 sees the pin before `setPendingTag(null)` reports it gone.

- [ ] **Step 3: Report the green tick**

In `handleAnnotationDone`, change the `finally` block from

```tsx
    } finally {
      endSession();
      setTimeout(() => composerInputRef.current?.focus(), 0);
    }
```

to

```tsx
    } finally {
      // Before endSession: the session closing after the tick must not read as a discard.
      walkthroughSignal({ name: 'markup-applied' });
      endSession();
      setTimeout(() => composerInputRef.current?.focus(), 0);
    }
```

- [ ] **Step 4: Signals, commands and the object-created handler**

Directly after

```tsx
  const handleAnnotationDiscard = () => {
    endSession();
  };
```

add:

```tsx
  // Onboarding walkthrough (lib/walkthrough/signals.ts). Facts only: the provider decides what
  // completes a step.
  useEffect(() => {
    walkthroughSignal({ name: 'pin-mode', on: tagging });
  }, [tagging]);
  useEffect(() => {
    walkthroughSignal(pendingTag ? { name: 'pin-placed' } : { name: 'pin-cleared' });
  }, [pendingTag]);
  useEffect(() => {
    walkthroughSignal({ name: 'markup-session', open: annotating });
  }, [annotating]);
  useEffect(() => {
    if (selectedFileId) walkthroughSignal({ name: 'file-switched', fileId: selectedFileId });
  }, [selectedFileId]);

  // The canvas reports that something was drawn, not what; the tool still armed says what.
  // A text box reports twice (on creation, and on commit after the tool has gone back to
  // pointer), so a report under the pointer is ignored.
  const handleObjectCreated = () => {
    if (activeTool !== 'pointer') walkthroughSignal({ name: 'markup-object-added', type: activeTool });
    setActiveTool('pointer');
  };

  // Walkthrough commands. Skip step tidies the tools away; a 3D model that will not load hands
  // steps 4 and 5 to the PDF. Through a ref, so one subscription always sees current state.
  const walkthroughCommandRef = useRef<(command: WalkthroughCommand) => void>(() => {});
  walkthroughCommandRef.current = (command) => {
    if (command === 'reset-tools') {
      if (annotatingRef.current) endSession();
      setActiveTool('pointer');
      setTagging(false);
      setPendingTag(null);
    } else if (command === 'select-pdf') {
      const pdf = files.find((f) => /\.pdf$/i.test(f.filename));
      if (pdf) setSelectedFileId(pdf.id);
    }
  };
  useEffect(() => onWalkthroughCommand((command) => walkthroughCommandRef.current(command)), []);
```

This must come after `endSession` is declared (it is, at about line 2205). The component has no early return before its JSX, so these hooks always run.

- [ ] **Step 5: Use the handler on both canvases**

Replace every occurrence of

```tsx
onObjectCreated={() => setActiveTool('pointer')}
```

with

```tsx
onObjectCreated={handleObjectCreated}
```

using the Edit tool's `replace_all: true`. There are two: the viewer and the attachment canvas.

Run: `grep -n "onObjectCreated=" 'app/portal/[id]/page.tsx'`
Expected: two lines, both `onObjectCreated={handleObjectCreated}`.

- [ ] **Step 6: Tag the viewport**

Change

```tsx
          <div ref={viewerAreaRef} className="relative flex-1 overflow-hidden bg-white rounded-panel shadow-stiko-panel">
```

to

```tsx
          <div ref={viewerAreaRef} data-walkthrough="viewport" className="relative flex-1 overflow-hidden bg-white rounded-panel shadow-stiko-panel">
```

- [ ] **Step 7: Tag the markup toolbar**

In `components/markup/DrawingTools.tsx`:

1. Give `ToolButton` a `tourId` prop. Change its signature and wrapper to:

   ```tsx
   function ToolButton({
     label, active, onClick, hideLabel, expanded, disabled, tourId, children,
   }: {
     label: string;
     active: boolean;
     onClick: () => void;
     hideLabel?: boolean;
     expanded?: boolean;
     disabled?: boolean;
     /** data-walkthrough target (lib/walkthrough/steps.ts). */
     tourId?: string;
     children: React.ReactNode;
   }) {
     return (
       <div className="group relative flex" data-walkthrough={tourId}>
   ```

   Leave the rest of the body as it is.

2. Give `pickTool` a fourth parameter and pass it through:

   ```tsx
     const pickTool = (id: ToolType, label: string, icon: React.ReactNode, tourId?: string) => (
       <ToolButton
         key={id}
         label={label}
         tourId={tourId}
   ```

   Leave the rest of it as it is.

3. Tag the tools:
   - the Comment pin `ToolButton` gets `tourId="comment-pin"`;
   - `pickTool('freehand', 'Freehand', FreehandIcon)` becomes `pickTool('freehand', 'Freehand', FreehandIcon, 'draw-tools')`;
   - `pickTool('arrow', 'Arrow', ArrowIcon)` becomes `pickTool('arrow', 'Arrow', ArrowIcon, 'arrow-tool')`;
   - `pickTool('text', 'Text', TextIcon)` becomes `pickTool('text', 'Text', TextIcon, 'text-tool')`;
   - the Shapes `ToolButton` (label `"Shapes"`) gets `tourId="draw-tools"`;
   - the shapes sub-bar, the `<div className={SUB_BAR}>` directly inside `{menu === 'shapes' && (`, becomes `<div className={SUB_BAR} data-walkthrough="shapes-menu">`. Only that one: the measure and stroke sub-bars stay untagged.

- [ ] **Step 8: Tag the green tick**

In `components/markup/AnnotationBanner.tsx`:

1. Add the prop to `ActionButton`:

   ```tsx
   function ActionButton({
     label,
     tint,
     onClick,
     tourId,
     children,
   }: {
     label: string;
     tint: string;
     onClick: () => void;
     /** data-walkthrough target (lib/walkthrough/steps.ts). */
     tourId?: string;
     children: React.ReactNode;
   }) {
     return (
       <div className="group relative flex" data-walkthrough={tourId}>
   ```

2. Pass it on Apply: `<ActionButton label="Apply" tourId="markup-apply" tint={ACTION_TINTS.apply} onClick={onApply}>`.

- [ ] **Step 9: Tag the composer and the file list**

- `components/portal/CommentComposer.tsx`: change the return's root `<div className="bg-stiko-subtle rounded-xl p-3 flex flex-col gap-[10px]">` to `<div data-walkthrough="composer" className="bg-stiko-subtle rounded-xl p-3 flex flex-col gap-[10px]">`.
- `components/portal/FileTreeSidebar.tsx`: add `data-walkthrough="file-list"` to both root `<div>`s, the collapsed one (`<div className="flex flex-col items-center h-full bg-white …">`) and the open one (`<div className="flex flex-col h-full bg-white rounded-panel …">`).

- [ ] **Step 10: Report a model that will not load**

In `components/viewers/ModelErrorBoundary.tsx`, add `import { walkthroughSignal } from '@/lib/walkthrough/signals';` after the `ModelDisplayError` import, and change `componentDidCatch` to:

```tsx
  componentDidCatch(error: unknown) {
    console.warn('3D model could not be displayed.', error);
    // Walkthrough steps 4 and 5 move to the PDF instead of teaching on a broken model.
    walkthroughSignal({ name: 'viewer-load-failed' });
    this.props.onReady?.();
  }
```

- [ ] **Step 11: Type-check, lint, unit tests**

Run: `npx tsc --noEmit -p . 2>&1 | head -20 && npm run lint 2>&1 | tail -3 && npm test 2>&1 | tail -6`
Expected: no tsc output, no lint errors, and `# fail 0`.

- [ ] **Step 12: Commit**

```bash
git add 'app/portal/[id]/page.tsx' components/markup/DrawingTools.tsx components/markup/AnnotationBanner.tsx components/portal/CommentComposer.tsx components/portal/FileTreeSidebar.tsx components/viewers/ModelErrorBoundary.tsx
git commit -m "feat(viewer): walkthrough signals and targets for pins, markup, files

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 13: Run the server side against Postgres (PGlite harness)

**Files:** none in the repo. Everything here goes in a throwaway folder in the session scratchpad, written `$H` below. Never commit it, and never add PGlite to the repo's `package.json`.

**Interfaces:**
- Consumes every route and module from Tasks 4–7, unmodified.
- Produces: a pass/fail run, and fixes in those tasks' files if it finds anything.

Stiko has no staging and the sandbox cannot reach Neon, so this is the only place the new SQL runs before production. Real modules run against real Postgres (PGlite). Only five imports are swapped: `server-only`, `@/lib/db`, `@/lib/auth`, `@/lib/s3` and `@/lib/analytics/server`.

- [ ] **Step 1: Make the folder and install PGlite**

```bash
H="<this session's scratchpad>/walkthrough-harness"
mkdir -p "$H/stubs" && cd "$H" && npm init -y >/dev/null && npm install @electric-sql/pglite
```

Expected: `added 1 package`.

- [ ] **Step 2: Write the loader**

`$H/register.mjs`:

```js
import { register } from 'node:module';
register('./loader.mjs', import.meta.url);
```

`$H/loader.mjs`:

```js
// Resolves the repo's @/ alias and swaps five modules for stubs. REPO is the repo root.
import { statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const REPO = process.env.REPO;
const HERE = path.dirname(fileURLToPath(import.meta.url));
const stub = (name) => pathToFileURL(path.join(HERE, 'stubs', name)).href;

const BY_SPECIFIER = {
  'server-only': stub('empty.mjs'),
  '@/lib/db': stub('db.mjs'),
  '@/lib/auth': stub('auth.mjs'),
  '@/lib/s3': stub('s3.mjs'),
  '@/lib/analytics/server': stub('analytics.mjs'),
};
// The same modules reached by a relative import ('./s3.ts', '../db').
const BY_FILE = new Map(
  Object.entries(BY_SPECIFIER)
    .filter(([k]) => k.startsWith('@/'))
    .map(([k, v]) => [pathToFileURL(path.join(REPO, `${k.slice(2)}.ts`)).href, v]),
);

const isFile = (p) => {
  try {
    return statSync(p).isFile();
  } catch {
    return false;
  }
};
const withTsExtension = (base) =>
  [base, `${base}.ts`, `${base}.tsx`, path.join(base, 'index.ts')].find(isFile) ?? null;
const swap = (url) => ({ url: BY_FILE.get(url) ?? url, shortCircuit: true });

export async function resolve(specifier, context, next) {
  if (BY_SPECIFIER[specifier]) return { url: BY_SPECIFIER[specifier], shortCircuit: true };
  if (specifier.startsWith('@/')) {
    const file = withTsExtension(path.join(REPO, specifier.slice(2)));
    if (file) return swap(pathToFileURL(file).href);
  }
  if (specifier.startsWith('.') && context.parentURL?.startsWith('file:')) {
    const file = withTsExtension(path.resolve(path.dirname(fileURLToPath(context.parentURL)), specifier));
    if (file) return swap(pathToFileURL(file).href);
  }
  try {
    const out = await next(specifier, context);
    return BY_FILE.has(out.url) ? swap(out.url) : out;
  } catch (err) {
    // next/server and next/headers have no "exports" map: retry with the file's extension.
    if (!specifier.startsWith('.') && !specifier.startsWith('node:') && !specifier.endsWith('.js')) {
      return next(`${specifier}.js`, context);
    }
    throw err;
  }
}
```

- [ ] **Step 3: Write the stubs**

`$H/stubs/empty.mjs`:

```js
export {};
```

`$H/stubs/db.mjs`:

```js
// The Neon `sql` tag on PGlite. Arrays become Postgres array literals, as Neon sends them.
// globalThis.__failOn: any query whose text contains it throws, to test failure paths.
import { PGlite } from '@electric-sql/pglite';

export const pg = new PGlite();

const arrayLiteral = (values) =>
  `{${values.map((v) => (v === null ? 'NULL' : `"${String(v).replace(/["\\]/g, '\\$&')}"`)).join(',')}}`;

export async function sql(strings, ...values) {
  let text = strings[0];
  values.forEach((_, i) => {
    text += `$${i + 1}${strings[i + 1]}`;
  });
  if (globalThis.__failOn && text.includes(globalThis.__failOn)) {
    throw new Error(`injected failure on: ${globalThis.__failOn}`);
  }
  const res = await pg.query(text, values.map((v) => (Array.isArray(v) ? arrayLiteral(v) : v)));
  return res.rows;
}
// Neon runs these in one transaction; sequential is close enough for the paths exercised here.
sql.transaction = async (queries) => {
  const out = [];
  for (const q of queries) out.push(await q);
  return out;
};
sql.query = async (text, params = []) => (await pg.query(text, params)).rows;
```

`$H/stubs/auth.mjs`:

```js
export async function auth() {
  return globalThis.__session ?? null;
}
```

`$H/stubs/s3.mjs`:

```js
// R2 as a Map of key -> size. deleted records every delete, in order.
export const objects = new Map();
export const deleted = [];

export const s3 = {};
export const BUCKET = 'test-bucket';
export async function copyObject(sourceKey, destKey) {
  if (!objects.has(sourceKey)) throw new Error(`NoSuchKey: ${sourceKey}`);
  objects.set(destKey, objects.get(sourceKey));
}
export async function headObjectSize(key) {
  return objects.has(key) ? objects.get(key) : null;
}
export async function deleteObject(key) {
  deleted.push(key);
  objects.delete(key);
}
export async function deleteObjects(keys) {
  for (const key of keys) if (typeof key === 'string' && key.length > 0) await deleteObject(key);
}
const unused = (name) => async () => {
  throw new Error(`s3 stub: ${name} is not used by the walkthrough`);
};
export const getUploadPresignedUrl = unused('getUploadPresignedUrl');
export const getViewerPresignedUrl = unused('getViewerPresignedUrl');
export const getCommentAssetPresignedUrl = unused('getCommentAssetPresignedUrl');
export const getDownloadPresignedUrl = unused('getDownloadPresignedUrl');
export const getPublicUrl = (key) => `https://r2.test/${key}`;
export const uploadFromUrl = unused('uploadFromUrl');
export const createMultipartUpload = unused('createMultipartUpload');
export const completeMultipartUpload = unused('completeMultipartUpload');
export const abortMultipartUpload = unused('abortMultipartUpload');
```

`$H/stubs/analytics.mjs`:

```js
// Records every event: { event, opts }.
export const tracked = [];
export const serverAnalyticsEnabled = () => true;
export const runInBackground = (work) => {
  work.catch(() => {});
};
export async function track(event, opts) {
  tracked.push({ event, opts });
}
export const trackNow = track;
export async function identifyWorkspace() {}
export const identifyWorkspaceNow = identifyWorkspace;
export async function trackFileEvent(event, opts) {
  tracked.push({ event, opts });
}
export const posthogAnonymousId = () => null;
export const posthogCookieName = () => null;
```

Check the stub covers every export the real module has:

Run: `grep -o "^export [a-z]* [A-Za-z]*" "$REPO/lib/s3.ts" "$REPO/lib/analytics/server.ts" | awk '{print $NF}' | sort`
Expected: every name listed also appears in the matching stub. Add any that are missing as `unused(...)` (s3) or a no-op (analytics).

- [ ] **Step 4: Write the scenarios**

`$H/run.mjs`:

```js
// node --import ./register.mjs run.mjs   (with REPO set to the repo root)
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const REPO = process.env.REPO;
Object.assign(process.env, {
  WALKTHROUGH: 'on',
  CRON_SECRET: 'cron-test',
  HOWTO_VIDEO_URL: 'https://www.loom.com/share/0123456789abcdef0123456789abcdef',
  BILLING_ENABLED: 'true',
  STRIPE_SECRET_KEY: 'sk_test_x',
});

const { pg } = await import('./stubs/db.mjs');
const { objects, deleted } = await import('./stubs/s3.mjs');
const { tracked } = await import('./stubs/analytics.mjs');
const { NextRequest } = await import('next/server.js');
const load = (p) => import(pathToFileURL(path.join(REPO, p)).href);

await pg.exec(readFileSync(path.join(REPO, 'lib/schema.sql'), 'utf8'));
// It must also apply cleanly on top of a schema that already has it (re-runs, and the mirror).
await pg.exec(readFileSync(path.join(REPO, 'lib/migrations/023-walkthrough.sql'), 'utf8'));

const walk = await load('app/api/walkthrough/route.ts');
const start = await load('app/api/walkthrough/start/route.ts');
const project = await load('app/api/walkthrough/project/route.ts');
const pkg = await load('app/api/walkthrough/package/route.ts');
const step = await load('app/api/walkthrough/step/route.ts');
const end = await load('app/api/walkthrough/end/route.ts');
const upload = await load('app/api/files/upload/route.ts');
const portals = await load('app/api/portals/route.ts');
const versions = await load('app/api/versions/route.ts');
const portal = await load('app/api/portals/[id]/route.ts');
const cron = await load('app/api/cron/purge-trash/route.ts');
const store = await load('lib/walkthrough/store.ts');
const { getAccountUsage } = await load('lib/queries.ts');
const { DEMO_FILES } = await load('lib/walkthrough/demoFiles.ts');

const as = (id) => {
  globalThis.__session = id ? { user: { id, email: `${id}@example.test`, name: id } } : null;
};
const req = (url, body, method = 'POST', headers = {}) =>
  new NextRequest(`http://localhost${url}`, {
    method,
    headers: { 'content-type': 'application/json', ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
const call = async (handler, request, ctx) => {
  const res = await handler(request, ctx);
  return { status: res.status, body: await res.json().catch(() => null) };
};
const q = async (text, params = []) => (await pg.query(text, params)).rows;
const events = (name) => tracked.filter((t) => t.event === name);
let passed = 0;
const scenario = async (name, fn) => {
  await fn();
  passed += 1;
  console.log(`ok - ${name}`);
};

for (const id of ['u1', 'u2', 'u3', 'u4']) await q('INSERT INTO users (id, email) VALUES ($1, $2)', [id, `${id}@example.test`]);
for (const f of DEMO_FILES) objects.set(f.sourceKey, 1000);

let wp; // u1's practice project
let wportal; // u1's demo package

await scenario('marking is once only, and GET reports it', async () => {
  await store.markWalkthroughEligible('u1');
  await q("UPDATE users SET walkthrough_step = 1 WHERE id = 'u1'");
  await store.markWalkthroughEligible('u1');
  as('u1');
  const r = await call(walk.GET);
  assert.equal(r.status, 200);
  assert.equal(r.body.enabled, true);
  assert.equal(r.body.status, 'active');
  assert.equal(r.body.step, 1);
  assert.equal(r.body.started, false);
  assert.equal(r.body.videoUrl, process.env.HOWTO_VIDEO_URL);
  as(null);
  assert.equal((await call(walk.GET)).status, 401);
});

await scenario('start stamps once and fires walkthrough_started once', async () => {
  as('u1');
  const r = await call(start.POST, req('/api/walkthrough/start', { replay: false }));
  assert.equal(r.body.started, true);
  await call(start.POST, req('/api/walkthrough/start', { replay: false }));
  assert.equal(events('walkthrough_started').length, 1);
});

await scenario('an account that already owns a project is retired, silently', async () => {
  await store.markWalkthroughEligible('u2');
  await q("INSERT INTO projects (id, owner_id, name) VALUES ('p-u2', 'u2', 'Real')");
  as('u2');
  const r = await call(start.POST, req('/api/walkthrough/start', { replay: false }));
  assert.equal(r.body.status, 'skipped');
  assert.equal(r.body.step, null);
  assert.equal(events('walkthrough_started').length, 1);
});

await scenario('step 1 makes one practice project, idempotently', async () => {
  as('u1');
  const r = await call(project.POST, req('/api/walkthrough/project', { skipped: false }));
  assert.equal(r.status, 200);
  assert.equal(r.body.step, 2);
  wp = r.body.projectId;
  assert.ok(wp);
  const again = await call(project.POST, req('/api/walkthrough/project', { skipped: false }));
  assert.equal(again.status, 200);
  assert.equal(again.body.projectId, wp);
  assert.deepEqual(await q("SELECT name, is_walkthrough FROM projects WHERE owner_id = 'u1'"), [
    { name: 'Walkthrough project', is_walkthrough: true },
  ]);
  assert.equal(events('project_created').length, 0);
});

await scenario('the practice project ignores the Free project limit', async () => {
  await store.markWalkthroughEligible('u3');
  as('u3');
  await call(start.POST, req('/api/walkthrough/start', { replay: false }));
  await q("INSERT INTO projects (id, owner_id, name) VALUES ('p-u3a', 'u3', 'A'), ('p-u3b', 'u3', 'B')");
  const r = await call(project.POST, req('/api/walkthrough/project', { skipped: false }));
  assert.equal(r.status, 200);
  assert.ok(r.body.projectId);
  const usage = await getAccountUsage('u3');
  assert.equal(usage.projects.count, 2, 'the practice project is not counted');
});

await scenario('plain steps advance only from the step the account is on', async () => {
  as('u1');
  const ok = await call(step.POST, req('/api/walkthrough/step', { step: 2, skipped: false, auto: false }));
  assert.equal(ok.status, 200);
  assert.equal(ok.body.step, 3);
  const stale = await call(step.POST, req('/api/walkthrough/step', { step: 2, skipped: false, auto: false }));
  assert.equal(stale.status, 409);
  assert.equal(stale.body.step, 3);
  const notPlain = await call(step.POST, req('/api/walkthrough/step', { step: 3, skipped: true, auto: false }));
  assert.equal(notPlain.status, 409, 'step 3 cannot be skipped through /step');
});

await scenario('a failed copy leaves nothing behind and stays on step 3', async () => {
  as('u1');
  const pdf = DEMO_FILES.find((f) => f.id === 'pdf');
  objects.delete(pdf.sourceKey);
  const r = await call(pkg.POST, req('/api/walkthrough/package', { name: 'Lobby' }));
  assert.equal(r.status, 502);
  assert.equal((await call(walk.GET)).body.step, 3);
  assert.deepEqual(await q('SELECT id FROM portals WHERE project_id = $1', [wp]), []);
  assert.deepEqual([...objects.keys()].filter((k) => k.startsWith(`uploads/${wp}/`)), []);
  objects.set(pdf.sourceKey, 1000);
});

await scenario('step 3 copies the demo package, model first, idempotently', async () => {
  as('u1');
  const r = await call(pkg.POST, req('/api/walkthrough/package', { name: '  Lobby  ' }));
  assert.equal(r.status, 200);
  assert.equal(r.body.step, 4);
  wportal = r.body.portalId;
  assert.ok(wportal);
  assert.ok(r.body.link.startsWith(`/portal/${wportal}`), r.body.link);
  assert.deepEqual(await q('SELECT name FROM portals WHERE project_id = $1', [wp]), [{ name: 'Lobby' }]);
  const files = await q(
    `SELECT f.filename, f.file_size FROM files f JOIN versions v ON v.id = f.version_id
     WHERE v.portal_id = $1 AND v.published_at IS NOT NULL ORDER BY f.created_at`,
    [wportal],
  );
  assert.deepEqual(files.map((f) => f.filename), DEMO_FILES.map((f) => f.name));
  assert.ok(files.every((f) => Number(f.file_size) === 1000));
  const again = await call(pkg.POST, req('/api/walkthrough/package', { name: 'Lobby' }));
  assert.equal(again.status, 200);
  assert.equal(again.body.portalId, wportal);
  assert.equal((await q('SELECT id FROM portals WHERE project_id = $1', [wp])).length, 1);
  for (const name of ['project_created', 'file_uploaded', 'sent_for_review']) assert.equal(events(name).length, 0, name);
});

await scenario('nothing else can go into, or out of, the practice project', async () => {
  as('u1');
  const [{ versionId }] = await q('SELECT id AS "versionId" FROM versions WHERE portal_id = $1', [wportal]);
  const refused = (r) => {
    assert.equal(r.status, 409, JSON.stringify(r.body));
    assert.equal(r.body.code, 'walkthrough_project');
  };
  refused(await call(upload.POST, req('/api/files/upload', { versionId, filename: 'x.pdf', contentType: 'application/pdf', fileSize: 10 })));
  refused(await call(portals.POST, req('/api/portals', { name: 'Another', projectId: wp })));
  refused(await call(versions.POST, req('/api/versions', { portalId: wportal })));
  await q("INSERT INTO projects (id, owner_id, name) VALUES ('p-u1', 'u1', 'Mine')");
  await q("INSERT INTO portals (id, project_id, name) VALUES ('po-u1', 'p-u1', 'Real package')");
  refused(await call(portal.PATCH, req(`/api/portals/${wportal}`, { projectId: 'p-u1' }, 'PATCH'), { params: { id: wportal } }));
  refused(await call(portal.PATCH, req('/api/portals/po-u1', { projectId: wp }, 'PATCH'), { params: { id: 'po-u1' } }));
});

await scenario('comments on the demo package still work', async () => {
  const [{ id: fileId }] = await q(
    'SELECT f.id FROM files f JOIN versions v ON v.id = f.version_id WHERE v.portal_id = $1 LIMIT 1',
    [wportal],
  );
  await q(
    "INSERT INTO comments (id, file_id, content, author, attachments) VALUES ('c1', $1, 'Looks good', 'u1', '[]')",
    [fileId],
  );
});

await scenario('finishing early is refused; finishing at step 8 purges everything', async () => {
  as('u1');
  const early = await call(end.POST, req('/api/walkthrough/end', { outcome: 'finished' }));
  assert.equal(early.status, 409);
  await q("UPDATE users SET walkthrough_step = 8 WHERE id = 'u1'");
  const keys = [...objects.keys()].filter((k) => k.startsWith(`uploads/${wp}/`));
  assert.equal(keys.length, DEMO_FILES.length);
  const r = await call(end.POST, req('/api/walkthrough/end', { outcome: 'finished', skippedStep: false }));
  assert.equal(r.status, 200);
  assert.equal(r.body.status, 'finished');
  assert.equal(r.body.hasProjects, true, 'p-u1 is still there');
  assert.deepEqual(await q('SELECT id FROM projects WHERE id = $1', [wp]), []);
  assert.deepEqual(await q("SELECT id FROM comments WHERE id = 'c1'"), [], 'comments go with the project');
  assert.deepEqual(await q('SELECT id FROM portals WHERE id = $1', [wportal]), []);
  for (const k of keys) assert.ok(deleted.includes(k), k);
  assert.equal(events('walkthrough_finished').length, 1);
  const step8 = events('walkthrough_step_completed').filter((e) => e.opts.properties.step === 8);
  assert.equal(step8.length, 1);
  assert.equal(step8[0].opts.properties.step_key, 'home');
  const twice = await call(end.POST, req('/api/walkthrough/end', { outcome: 'finished' }));
  assert.equal(twice.status, 200);
  assert.equal(events('walkthrough_finished').length, 1, 'idempotent');
});

await scenario('replay starts again; skipping reports the step it stopped at', async () => {
  as('u1');
  const r = await call(start.POST, req('/api/walkthrough/start', { replay: true }));
  assert.equal(r.body.status, 'active');
  assert.equal(r.body.step, 1);
  assert.equal(r.body.started, true);
  await call(project.POST, req('/api/walkthrough/project', { skipped: true }));
  const s = await call(end.POST, req('/api/walkthrough/end', { outcome: 'skipped' }));
  assert.equal(s.body.status, 'skipped');
  assert.equal(events('walkthrough_skipped').at(-1).opts.properties.at_step, 2);
  assert.deepEqual(await q("SELECT id FROM projects WHERE owner_id = 'u1' AND is_walkthrough"), []);
});

await scenario('the nightly job purges practice projects older than 7 days, only', async () => {
  await q(`INSERT INTO projects (id, owner_id, name, is_walkthrough, created_at) VALUES
    ('old', 'u4', 'Walkthrough project', TRUE, now() - interval '8 days'),
    ('new', 'u4', 'Walkthrough project', TRUE, now() - interval '6 days')`);
  const r = await call(cron.GET, req('/api/cron/purge-trash', undefined, 'GET', { authorization: 'Bearer cron-test' }));
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual((await q("SELECT id FROM projects WHERE owner_id = 'u4' ORDER BY id")).map((p) => p.id), ['new']);
});

console.log(`\n${passed} scenarios passed`);
```

- [ ] **Step 5: Run it**

```bash
cd "$H" && REPO=/Users/user/Desktop/STIKO-main node --import ./register.mjs run.mjs
```

Expected: 13 `ok - …` lines and `13 scenarios passed`.

When a scenario fails, decide which side is wrong before changing anything:
- **The harness is wrong** (a column it seeds, a route's body shape): fix `run.mjs`.
- **The code is wrong:** fix it in the task's file, run `npm test` again, and commit the fix with its own message (`fix(walkthrough): …`).
- **PGlite differs from Neon** (type coercion, JSONB key order): note it and adjust the assertion, not the code.

- [ ] **Step 6: Record the result**

No commit (nothing in the repo changed unless a fix was needed). Note in the task report how many scenarios passed and which fixes, if any, came out of it.

---

### Task 14: Static checks and a browser pass

**Files:** none, unless something fails.

**Interfaces:** consumes the whole feature (Tasks 1–12).

The controller runs this task, not a subagent: it needs the browser tools and the local-verification notes in memory (`stiko-local-visual-verification.md`).

- [ ] **Step 1: Static checks**

```bash
npx tsc --noEmit -p . && npm run lint && npm test
AUTH_SECRET=dev-only-local-harness DATABASE_URL='postgresql://u:p@127.0.0.1:5432/db' \
R2_ACCESS_KEY_ID=dev R2_SECRET_ACCESS_KEY=dev \
R2_ENDPOINT_URL='https://example.invalid' R2_BUCKET_NAME=dev npm run build
```

Expected: no type errors and no lint errors; `npm test` ends `# fail 0`; and the build completes with `/new`, `/` and `/portal/[id]` listed.

- [ ] **Step 2: Start the dev server**

Run `npm run dev` in the background. The checkout's `.env.local` and the browser's live session give a real signed-in dashboard. The account has no projects, which is the first-run case this feature is for.

- [ ] **Step 3: Stub the walkthrough API in the page**

Open `http://localhost:3000/` with chrome-devtools `new_page`, then `navigate_page` with this `initScript`. It plays the server's part with the same rules, keeping state in `sessionStorage` so navigations carry it.

```js
(() => {
  const KEY = 'wt-stub';
  const fresh = {
    enabled: true, status: 'active', step: 1, started: false, projectId: null, portalId: null,
    videoUrl: 'https://www.loom.com/share/0123456789abcdef0123456789abcdef',
  };
  const S = JSON.parse(sessionStorage.getItem(KEY) || 'null') || fresh;
  const save = () => sessionStorage.setItem(KEY, JSON.stringify(S));
  const json = (body, status = 200) =>
    Promise.resolve(new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } }));
  // ProjectSummary and DisclosureState (lib/queries.ts, lib/disclosure.ts). A null disclosure
  // renders the dashboard's error screen, so it must be the full empty shape.
  const PROJECT = {
    id: 'wp-stub', name: 'Walkthrough project', ownedByMe: true, createdByName: null, myRole: 'owner', packageLimit: null,
  };
  const DISCLOSURE = {
    packageCount: 0, fileCount: 0, notificationCount: 0, needsYouCount: 0, packagesInProject: 0,
    peopleCount: 0, reviewerCount: 0, hasPublishedVersion: false, versionCount: 0,
  };
  const realFetch = window.fetch;
  window.fetch = function (input, init) {
    const url = new URL(typeof input === 'string' ? input : input.url, location.href);
    const body = init && init.body ? JSON.parse(init.body) : {};
    switch (url.pathname) {
      case '/api/walkthrough':
        return json(S);
      case '/api/walkthrough/start':
        if (body.replay) Object.assign(S, fresh, { started: true });
        else S.started = true;
        save();
        return json(S);
      case '/api/walkthrough/project':
        if (S.step === 1) Object.assign(S, { step: 2, projectId: PROJECT.id });
        save();
        return json(S);
      case '/api/walkthrough/step':
        if (S.step !== body.step) return json(S, 409);
        S.step += 1;
        save();
        return json(S);
      case '/api/walkthrough/package':
        Object.assign(S, { step: 4, portalId: window.__wtPortal || 'demo-portal' });
        save();
        return json({ ...S, link: `/portal/${S.portalId}` });
      case '/api/walkthrough/end':
        if (S.status === 'active' && body.outcome === 'finished' && S.step !== 8) return json(S, 409);
        Object.assign(S, { status: body.outcome, step: null, projectId: null, portalId: null });
        save();
        return json({ ...S, hasProjects: false });
      case '/api/notifications':
        return json([]);
      case '/api/home':
        return json({
          packages: [],
          projects: S.projectId ? [PROJECT] : [],
          disclosure: DISCLOSURE,
          isGuestOnly: false,
        });
      default:
        return realFetch.apply(this, arguments);
    }
  };
})();
```

If `ProjectSummary` or `DisclosureState` has gained fields since this plan was written, add them to `PROJECT` and `DISCLOSURE` above.

- [ ] **Step 4: Walk the dashboard and the upload screen at 1280 × 800**

`resize_page` to 1280 × 800 and check each item, with a screenshot each time:
1. Step 1: everything is dimmed except a ringed New project with its bubble. The bar reads "1 of 9" with Skip walkthrough. ⌘K does not open.
2. Click New project: the Packages panel opens on "Walkthrough project", and Add a package is ringed (step 2).
3. Click Add a package: `/new?project=wp-stub` shows the demo tray (step 3). The bubble's counter moves from 0 to 4 of 4 as files are added by drag, by click and with Add all. A file dragged in from the desktop shows "In the walkthrough, use the demo files." Create & send for review stays disabled until all four are in, and then it is ringed with the name field lit. Step 3's bubble has no Skip step.
4. Reload `/`, `sessionStorage.removeItem('wt-stub')` and reload again. Then click Skip step on step 1: the practice project is made and step 2 shows.
5. At step 2, open Settings directly. The bar shows with Continue walkthrough. Back on `/`, the "Pick up where you left off?" prompt shows; Continue walkthrough takes you to step 2's page.
6. Skip walkthrough, once each from step 1, from step 3 (on `/new`) and from step 6 (in the viewer, Step 5 below): the layer goes, you land on `/`, and Help is ringed with the two items previewed (step 9). Got it clears it. After a reload, New project glows for about 5 seconds with "Now you can create your own project." and then stops.
7. Help → Watch the how-to video opens a modal with the Loom embed. Set `S.videoUrl = null` (edit `wt-stub` in sessionStorage) and reload: only Replay the walkthrough shows. Replay starts again at step 1.

- [ ] **Step 5: Walk the viewer**

Follow the portal section of `stiko-local-visual-verification.md` to load a package page with stubbed data that includes a GLB, a PDF, a PNG and an MP4. Set `window.__wtPortal` to that package's id in the `initScript`, and set `S` to `{…, step: 4, projectId: 'wp-stub', portalId: <id>, started: true}`. Then check:
1. Step 4: the comment pin is ringed, with the viewport left clickable. Arming the pin moves the bubble on, placing a pin moves it on again, and sending the comment moves to step 5.
2. Step 5: draw something (freehand, and a shape), then an arrow, then text, then the green tick, then send. The bubble follows each, and Discard starts the step again.
3. Step 6: picking another file in the file list moves to step 7.
4. Step 7: Share is ringed. In the window, the controls are disabled and I understand moves to step 8.
5. Step 8: ← Home is ringed. Clicking it ends the walkthrough and lands on `/` with Help ringed.
6. A Skip step at steps 4–7 moves on, closes any open markup session or Share window, and saves.
7. A public-link view (signed out) shows no Home button.
8. The broken-3D path: reset `S` to step 4 and make the GLB's request fail (stub its viewer URL to a 404 in the `initScript`). The PDF opens on its own, and the step 4 and 5 hints say "the drawing" instead of "the model". Then make the PDF fail too: after 8 seconds the step is skipped, with no second fallback.

- [ ] **Step 6: Check 1024 px and below**

`resize_page` to 1024 × 768 and repeat items 1–3 of Step 4: the bubble stays inside the window and does not cover its target. At 1000 × 768 there is no layer at all, and the walkthrough waits.

- [ ] **Step 7: Check reduced motion**

`emulate` `prefers-reduced-motion: reduce`: the ring shows without the pulse, both in the walkthrough and in the empty-dashboard glow.

- [ ] **Step 8: Fix and commit anything found**

Fix each problem in its task's files, run Step 1 again, and commit each fix on its own with a `fix(walkthrough): …` message, naming the files explicitly. Stop the dev server when done.

---

### Task 15: Demo files script and rollout runbook

**Files:**
- Create: `scripts/uploadDemoFiles.mjs`
- Create: `docs/superpowers/runbooks/2026-12-07-onboarding-walkthrough-rollout.md`

**Interfaces:**
- Consumes: `DEMO_FILES` and `DEMO_PREFIX` (Task 3), via a relative `.ts` import, which Node 25 runs natively.
- Produces: the user's rollout steps, and the one paste block they need.

- [ ] **Step 1: Write `scripts/uploadDemoFiles.mjs`**

```js
#!/usr/bin/env node
/**
 * Puts the walkthrough's four demo files into R2 under demo/walkthrough/
 * (lib/walkthrough/demoFiles.ts). Run once before turning WALKTHROUGH on, and again whenever the
 * files change.
 *
 * Usage:  node scripts/uploadDemoFiles.mjs <folder>
 * The folder holds the four files under their storage names: desk-lamp.glb, floor-plan.pdf,
 * living-room.png and site-walk.mp4.
 *
 * Reads the four R2_* values from .env.local itself, trimmed (a value there has a leading space),
 * and never prints them. Nothing else in .env.local is read.
 */
import { readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { DEMO_FILES } from '../lib/walkthrough/demoFiles.ts';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const folder = process.argv[2];
if (!folder) {
  console.error('Usage: node scripts/uploadDemoFiles.mjs <folder>');
  process.exit(1);
}

const NEEDED = ['R2_ACCESS_KEY_ID', 'R2_SECRET_ACCESS_KEY', 'R2_ENDPOINT_URL', 'R2_BUCKET_NAME'];
const env = {};
for (const line of readFileSync(path.join(root, '.env.local'), 'utf8').split('\n')) {
  const at = line.indexOf('=');
  if (at === -1) continue;
  const key = line.slice(0, at).trim();
  if (NEEDED.includes(key)) env[key] = line.slice(at + 1).trim().replace(/^(['"])(.*)\1$/, '$2');
}
const missing = NEEDED.filter((k) => !env[k]);
if (missing.length > 0) {
  console.error(`.env.local is missing: ${missing.join(', ')}`);
  process.exit(1);
}

const files = DEMO_FILES.map((demo) => {
  const local = path.join(folder, path.basename(demo.sourceKey));
  try {
    return { demo, local, size: statSync(local).size };
  } catch {
    console.error(`Missing: ${local}`);
    process.exit(1);
  }
});

const s3 = new S3Client({
  region: 'auto',
  endpoint: env.R2_ENDPOINT_URL,
  credentials: { accessKeyId: env.R2_ACCESS_KEY_ID, secretAccessKey: env.R2_SECRET_ACCESS_KEY },
});

for (const { demo, local, size } of files) {
  await s3.send(
    new PutObjectCommand({
      Bucket: env.R2_BUCKET_NAME,
      Key: demo.sourceKey,
      Body: readFileSync(local),
      ContentType: demo.contentType,
    }),
  );
  console.log(`✓ ${demo.sourceKey}  (${(size / 1024 / 1024).toFixed(1)} MB, ${demo.contentType})`);
}
console.log(`\nAll ${files.length} demo files are in R2.`);
```

- [ ] **Step 2: Check it fails cleanly without arguments or files**

Run: `node scripts/uploadDemoFiles.mjs; echo "exit $?"; node scripts/uploadDemoFiles.mjs /nonexistent; echo "exit $?"`
Expected: the usage line and `exit 1`; then either `Missing: /nonexistent/desk-lamp.glb` and `exit 1`, or `.env.local is missing: …` and `exit 1`. Nothing secret is printed, and no upload is attempted.

- [ ] **Step 3: Write the runbook**

Create `docs/superpowers/runbooks/2026-12-07-onboarding-walkthrough-rollout.md`:

````markdown
# Onboarding walkthrough: rollout

Spec: `docs/superpowers/specs/2026-12-07-onboarding-walkthrough-design.md`.
Plan: `docs/superpowers/plans/2026-12-07-onboarding-walkthrough.md`.

The code ships switched off. Nothing changes for anyone until `WALKTHROUGH=on` is set in Vercel. The empty dashboard, the New project glow, Help (once a video link is set) and ← Home ship to everyone at once.

## Before you start

You need:
- the four demo files, named `desk-lamp.glb`, `floor-plan.pdf`, `living-room.png` and `site-walk.mp4`, in one folder;
- the how-to video link (YouTube, Loom or Vimeo, `https` only). It is optional: without it, Help shows only Replay the walkthrough.

Run every command below in the VS Code terminal, in the `STIKO-main` folder, on the `feature/onboarding-walkthrough` branch.

## 1. See which migrations are outstanding

```bash
DATABASE_URL="$(grep -m1 '^DATABASE_URL=' .env.local | cut -d= -f2- | sed -e 's/^[[:space:]]*//' -e 's/[[:space:]]*$//')" npm run migrate -- --dry 2>&1 | sed -E 's#postgres(ql)?://[^ ]*#<redacted-url>#g'
```

The list should end with `023-walkthrough.sql`. If it lists anything else as well, stop and ask before going on.

## 2. Apply migration 023, before merging

```bash
DATABASE_URL="$(grep -m1 '^DATABASE_URL=' .env.local | cut -d= -f2- | sed -e 's/^[[:space:]]*//' -e 's/[[:space:]]*$//')" npm run migrate 2>&1 | sed -E 's#postgres(ql)?://[^ ]*#<redacted-url>#g'
```

Expect a ✓ for each `023-walkthrough.sql` statement. The migration only adds columns, so the live app is unaffected. The new code reads these columns, so this step comes before the merge, never after.

## 3. Upload the demo files

```bash
node scripts/uploadDemoFiles.mjs ~/path/to/demo-folder
```

Expect four ✓ lines and `All 4 demo files are in R2.`

## 4. Merge and push (the walkthrough is still off)

```bash
git checkout main && git pull && git merge --no-ff feature/onboarding-walkthrough -m "merge: onboarding walkthrough" && npm test && git push
```

Vercel deploys main. Check that the empty dashboard and ← Home look right on production.

## 5. Switch it on

In Vercel → the stiko project → Settings → Environment Variables (Production):
- `WALKTHROUGH` = `on`
- `HOWTO_VIDEO_URL` = the video link, if you have it

Then Deployments → the latest → Redeploy, untick "Use existing build cache". Environment changes only apply to a new deploy.

Sign up with a fresh email address and go through all nine steps on a laptop-size window. Check that the practice project is gone from the dashboard afterwards.

## Rollback

- **Turn the walkthrough off:** set `WALKTHROUGH` to anything but `on` (or delete it) and redeploy. People in the middle of it see their dashboard as normal. Leftover practice projects are removed by the nightly job within 7 days.
- **Remove the whole feature:** `git revert -m 1 <merge commit> && git push`. Migration 023 can stay. Its columns are unused without the code, and harmless.
````

- [ ] **Step 4: Commit**

```bash
git add scripts/uploadDemoFiles.mjs docs/superpowers/runbooks/2026-12-07-onboarding-walkthrough-rollout.md
git commit -m "chore(walkthrough): demo-file upload script and rollout runbook

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

- [ ] **Step 5: Hand over**

Tell the user, in plain words:
- what is ready, and that it is not merged;
- that two things are owed (the four demo files and the video link), with the exact names the files need;
- the runbook path, and that steps 1–5 there are the whole rollout, migration first.

Give the merge command as one paste block. Do not push or merge yourself.

If the user doesn't have the demo files yet and wants to try it, stand-ins can be made locally:
- for the MP4: `ffmpeg -f lavfi -i testsrc=duration=5:size=640x360:rate=24 -pix_fmt yuv420p site-walk.mp4`;
- for the GLB: `public/jet_engine.glb`, copied as `desk-lamp.glb`;
- for the PDF and PNG: any small PDF and PNG, renamed `floor-plan.pdf` and `living-room.png`.

Don't upload stand-ins without asking: production users would see them.
