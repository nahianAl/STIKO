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
