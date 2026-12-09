/**
 * Onboarding walkthrough: how signals move the current step along. Pure (node --test).
 *
 * The provider owns the step number, which is saved on the account. This owns what happens inside
 * a step: which sub-hint shows, and when the step is done. Sub-hints follow real state rather than a
 * script, so switching pin mode off mid-step 4 goes back to "Click the pin" (spec: The sequence).
 */
import type { WalkthroughCommand, WalkthroughSignal } from './signals.ts';
import { DEMO_MIN } from './demoFiles.ts';

export interface Marks {
  draw: boolean;
  arrow: boolean;
}

/**
 * A breather with nothing lit (user, 2026-12-08: the walkthrough moved too fast). 'explore' opens
 * step 4, before the pin; 'look' ends step 6, once another file is open. pause-over ends it: the
 * clock (PAUSE_MS, from when the open file is on screen) or the Next button.
 */
export type Pause = 'explore' | 'look';

/** How long a pause lasts once its file is on screen. */
export const PAUSE_MS = 12_000;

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
  /** The 3D viewer failed on this page. A page fact: steps 4 and 5 act on it when they start. */
  modelFailed: boolean;
  /** Another file (the PDF the model fell back to, in practice) failed to load. Cleared when a file is opened. */
  drawingFailed: boolean;
  /** Demo files in the drop box at step 3. */
  demoCount: number;
  pause: Pause | null;
  /** The file the viewer last finished with (shown, or failed to show). A page fact. */
  shownFileId: string | null;
}

export type Effect = { type: 'complete' } | { type: 'command'; command: WalkthroughCommand };

export type Outcome = { progress: Progress; effects: Effect[] };

/** Freehand, highlighter or any shape is the "draw" in "Mark it up". An arrow is its own; text counts for neither. */
export const DRAW_TYPES: ReadonlySet<string> = new Set(['freehand', 'highlight', 'line', 'rect', 'ellipse', 'cloud']);

const NO_MARKS: Marks = { draw: false, arrow: false };
/** Step 5's sub-hint for the green tick, and the last one: the markup is attached, send the comment. */
const TICK = 2;
const SEND = 3;
const AUTO_SKIPPABLE: ReadonlySet<number> = new Set([2, 4, 5, 6, 7, 8]);

const stay = (progress: Progress): Outcome => ({ progress, effects: [] });
const complete = (progress: Progress): Outcome => ({ progress, effects: [{ type: 'complete' }] });
/** Steps 4 and 5 move to the PDF when the model fails, once per run. */
const fallBackToPdf = (p: Progress): Outcome =>
  p.fallbackPdf ? stay(p) : { progress: { ...p, fallbackPdf: true }, effects: [{ type: 'command', command: 'select-pdf' }] };

export function initialProgress(): Progress {
  return {
    sub: 0, marks: NO_MARKS, stepStartFileId: null, currentFileId: null, fallbackPdf: false, modelFailed: false,
    drawingFailed: false, demoCount: 0, pause: null, shownFileId: null,
  };
}

/** A new step begins: its sub-hints reset, while what is true of the page carries over. */
export function startStep(p: Progress, step: number): Progress {
  return {
    ...p,
    sub: step === 3 && p.demoCount >= DEMO_MIN ? 1 : 0,
    marks: NO_MARKS,
    stepStartFileId: step === 6 ? p.currentFileId : null,
    pause: step === 4 ? 'explore' : null,
  };
}

/**
 * Applies one signal. `step` is null when no step is on screen: page facts (the open file, the demo
 * count) are still recorded, so a step that starts later knows them, but nothing completes.
 */
export function applySignal(p: Progress, step: number | null, s: WalkthroughSignal): Outcome {
  let next = p;
  if (s.name === 'file-switched') next = { ...next, currentFileId: s.fileId, drawingFailed: false };
  if (s.name === 'demo-files-changed') next = { ...next, demoCount: s.count };
  if (s.name === 'file-shown') next = { ...next, shownFileId: s.fileId };
  if (s.name === 'viewer-load-failed') next = s.model ? { ...next, modelFailed: true } : { ...next, drawingFailed: true };

  switch (step) {
    case 2:
      return s.name === 'add-package-clicked' ? complete(next) : stay(next);
    case 3:
      return s.name === 'demo-files-changed' ? stay({ ...next, sub: s.count >= DEMO_MIN ? 1 : 0 }) : stay(next);
    case 4:
    case 5:
      // Only the 3D model falls back, and only once: a PDF that fails too is skipped by the timer
      // (viewerBroken), with no second fallback.
      if (s.name === 'viewer-load-failed') return s.model ? fallBackToPdf(next) : stay(next);
      return step === 4 ? pinStep(next, s) : markupStep(next, s);
    case 6:
      // Another file opened: time to look at it before the step completes.
      if (s.name === 'pause-over') return next.pause === 'look' ? complete({ ...next, pause: null }) : stay(next);
      if (s.name !== 'file-switched' || next.pause === 'look') return stay(next);
      if (next.stepStartFileId === null) return stay({ ...next, stepStartFileId: s.fileId });
      return s.fileId !== next.stepStartFileId ? stay({ ...next, pause: 'look' }) : stay(next);
    case 7:
      if (s.name === 'share-opened') return stay({ ...next, sub: 1 });
      if (s.name === 'share-closed') return stay({ ...next, sub: 0 });
      return s.name === 'share-understood' ? complete(next) : stay(next);
    default:
      return stay(next);
  }
}

/**
 * Enters a step: startStep, plus the PDF fallback when the model failed before step 4 or 5 was on
 * screen (a reload into the viewer can report the failure before the account's step has loaded).
 * The provider dispatches the returned commands.
 */
export function enterStep(p: Progress, step: number): Outcome {
  const progress = startStep(p, step);
  return (step === 4 || step === 5) && progress.modelFailed ? fallBackToPdf(progress) : stay(progress);
}

/** Step 4: look around (the pause), then arm the pin (0), place it (1), write and send (2). */
function pinStep(from: Progress, s: WalkthroughSignal): Outcome {
  if (s.name === 'pause-over') return stay({ ...from, pause: null });
  // Picking up the pin ends the look-around early. The "off" the page reports on load does not.
  const p = s.name === 'pin-mode' && s.on ? { ...from, pause: null } : from;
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

/** Step 5's sub-hint follows what has been drawn, in any order: drawing, arrow, then the tick. */
function markupSub(m: Marks): number {
  if (!m.draw) return 0;
  if (!m.arrow) return 1;
  return TICK;
}

function markupStep(p: Progress, s: WalkthroughSignal): Outcome {
  const restart: Progress = { ...p, sub: 0, marks: NO_MARKS };
  switch (s.name) {
    case 'markup-object-added': {
      if (p.sub >= SEND) return stay(p);
      const marks: Marks = {
        draw: p.marks.draw || DRAW_TYPES.has(s.type),
        arrow: p.marks.arrow || s.type === 'arrow',
      };
      return stay({ ...p, marks, sub: markupSub(marks) });
    }
    case 'markup-applied':
      // A second press of the tick (a double-click while the snapshot is still being made) must not
      // undo the first one.
      if (p.sub >= SEND) return stay(p);
      return stay(p.sub === TICK ? { ...p, sub: SEND } : restart);
    case 'markup-session':
      // Closed without the tick (Discard, or a reset): start the step again. The app sends
      // markup-applied before the session closes (app/portal/[id]/page.tsx, ahead of endSession),
      // so the close that follows a tick lands on SEND and changes nothing.
      return !s.open && p.sub < SEND ? stay(restart) : stay(p);
    case 'comment-sent':
      if (p.sub !== SEND) return stay(p);
      return s.hasAttachment ? complete(p) : stay(restart);
    default:
      return stay(p);
  }
}

/**
 * The pause on screen, and whether its clock runs: only once the open file is on screen (or has
 * failed to be), so a slow model still gets its full time. None on a broken viewer: there is
 * nothing to look at, and step 4 must be free to skip itself.
 */
export function pauseState(p: Progress, step: number | null): { kind: Pause; ready: boolean } | null {
  if (!p.pause || (step !== 4 && step !== 6) || isViewerBroken(p, step)) return null;
  return { kind: p.pause, ready: p.currentFileId !== null && p.shownFileId === p.currentFileId };
}

/** Steps 4 and 5 ran out of viewers: the model failed, the PDF it fell back to failed too. */
export function isViewerBroken(p: Progress, step: number | null): boolean {
  return (step === 4 || step === 5) && p.fallbackPdf && p.drawingFailed;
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
