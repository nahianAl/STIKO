import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  PAUSE_MS, applySignal, canAutoSkip, commandsOnSkip, enterStep, initialProgress, isViewerBroken, pauseState, startStep,
} from '../../lib/walkthrough/machine.ts';
import { DEMO_COUNT, DEMO_MIN } from '../../lib/walkthrough/demoFiles.ts';

const modelFailed = { name: 'viewer-load-failed', model: true };
const drawingFailed = { name: 'viewer-load-failed', model: false };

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

test('step 3 moves to Send once two demo files are in, and back if one is removed', () => {
  assert.equal(DEMO_MIN, 2);
  assert.equal(run(3, [{ name: 'demo-files-changed', count: 1 }]).progress.sub, 0);
  assert.equal(run(3, [{ name: 'demo-files-changed', count: 2 }]).progress.sub, 1);
  assert.equal(run(3, [{ name: 'demo-files-changed', count: DEMO_COUNT }]).progress.sub, 1, 'more than two is fine');
  const back = run(3, [{ name: 'demo-files-changed', count: 2 }, { name: 'demo-files-changed', count: 1 }]);
  assert.equal(back.progress.sub, 0);
  assert.equal(back.completed, false, 'step 3 completes on the server, never here');
});

const over = { name: 'pause-over' };
const shown = (fileId) => ({ name: 'file-shown', fileId });
const switched = (fileId) => ({ name: 'file-switched', fileId });

test('pauses run 12 seconds', () => {
  assert.equal(PAUSE_MS, 12_000);
});

test('step 4 opens with time to look around, before the pin', () => {
  const p = startStep(initialProgress(), 4);
  assert.equal(p.pause, 'explore');
  assert.equal(p.sub, 0);
  assert.equal(run(4, [over]).progress.pause, null, 'the clock ran out, or Next was pressed');
  assert.equal(run(4, [over]).progress.sub, 0, 'then Pin a comment');
  // The page reports pin mode off and no pin on load: neither ends the look-around.
  const loaded = run(4, [{ name: 'pin-mode', on: false }, { name: 'pin-cleared' }, switched('m'), shown('m')]);
  assert.equal(loaded.progress.pause, 'explore');
});

test('picking up the pin during the look-around ends it and moves on', () => {
  const r = run(4, [{ name: 'pin-mode', on: true }]);
  assert.equal(r.progress.pause, null);
  assert.equal(r.progress.sub, 1);
});

test('the pause clock runs only while the open file is on screen', () => {
  const at4 = startStep(initialProgress(), 4);
  assert.deepEqual(pauseState(at4, 4), { kind: 'explore', ready: false }, 'no file yet');
  const opened = run(4, [switched('m')], at4).progress;
  assert.equal(pauseState(opened, 4).ready, false, 'chosen, still loading');
  const ready = run(4, [shown('m')], opened).progress;
  assert.equal(pauseState(ready, 4).ready, true);
  assert.equal(pauseState(run(4, [switched('pdf')], ready).progress, 4).ready, false, 'another file is loading');
  assert.equal(pauseState(run(4, [shown('m'), switched('m')], at4).progress, 4).ready, true, 'shown can arrive first');
  assert.equal(pauseState(run(4, [over], ready).progress, 4), null);
  assert.equal(pauseState(ready, 5), null, 'only steps 4 and 6 pause');
});

test('a broken viewer gets no pause, so the step can skip itself', () => {
  const broken = run(4, [modelFailed, drawingFailed]).progress;
  assert.equal(broken.pause, 'explore');
  assert.equal(pauseState(broken, 4), null);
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

test('step 5: mark, arrow, tick, send', () => {
  const steps = [
    [{ name: 'markup-session', open: true }, 0],
    [{ name: 'markup-object-added', type: 'freehand' }, 1],
    [{ name: 'markup-object-added', type: 'arrow' }, 2],
    [{ name: 'markup-applied' }, 3],
    [{ name: 'markup-session', open: false }, 3], // the session closing after the tick undoes nothing
  ];
  let progress = startStep(initialProgress(), 5);
  for (const [signal, sub] of steps) {
    progress = applySignal(progress, 5, signal).progress;
    assert.equal(progress.sub, sub, signal.name);
  }
  const out = applySignal(progress, 5, { name: 'comment-sent', pinned: false, hasAttachment: true });
  assert.deepEqual(out.effects, [{ type: 'complete' }]);
});

test('step 5: a second press of the tick leaves the step on Send, and the comment still completes it', () => {
  const r = run(5, [
    { name: 'markup-object-added', type: 'freehand' },
    { name: 'markup-object-added', type: 'arrow' },
    { name: 'markup-applied' },
    { name: 'markup-applied' }, // a double-click on the tick while the snapshot is still being made
  ]);
  assert.equal(r.progress.sub, 3);
  assert.deepEqual(r.progress.marks, { draw: true, arrow: true });
  const out = applySignal(r.progress, 5, { name: 'comment-sent', pinned: false, hasAttachment: true });
  assert.deepEqual(out.effects, [{ type: 'complete' }]);
});

test('step 5: the marks can come in any order, and every shape counts as the drawing', () => {
  for (const shape of ['line', 'rect', 'ellipse', 'cloud', 'highlight']) {
    const r = run(5, [
      { name: 'markup-object-added', type: 'arrow' },
      { name: 'markup-object-added', type: shape },
    ]);
    assert.equal(r.progress.sub, 2, shape);
  }
});

test('step 5: text is not asked for any more, and is no drawing or arrow either', () => {
  assert.equal(run(5, [{ name: 'markup-object-added', type: 'text' }]).progress.sub, 0);
  const r = run(5, [
    { name: 'markup-object-added', type: 'freehand' },
    { name: 'markup-object-added', type: 'text' },
    { name: 'markup-object-added', type: 'arrow' },
  ]);
  assert.equal(r.progress.sub, 2, 'straight to the tick');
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
  assert.deepEqual(r.progress.marks, { draw: false, arrow: false });
});

test('step 5: pressing the tick before both marks starts again', () => {
  const r = run(5, [{ name: 'markup-object-added', type: 'freehand' }, { name: 'markup-applied' }]);
  assert.equal(r.progress.sub, 0);
});

test('step 5: a comment without the markup attached does not count, and starts again', () => {
  const r = run(5, [
    { name: 'markup-object-added', type: 'rect' },
    { name: 'markup-object-added', type: 'arrow' },
    { name: 'markup-applied' },
    { name: 'comment-sent', pinned: false, hasAttachment: false },
  ]);
  assert.equal(r.completed, false);
  assert.equal(r.progress.sub, 0);
});

test('step 6: another file gives time to look at it, then completes; the same file does nothing', () => {
  const opened = applySignal(initialProgress(), null, switched('model')).progress;
  const atSix = startStep(opened, 6);
  assert.equal(atSix.stepStartFileId, 'model');
  assert.equal(atSix.pause, null);
  const same = applySignal(atSix, 6, switched('model'));
  assert.equal(same.effects.length, 0);
  assert.equal(same.progress.pause, null);
  const other = applySignal(atSix, 6, switched('pdf'));
  assert.deepEqual(other.effects, [], 'not yet: time to look first');
  assert.equal(other.progress.pause, 'look');
  assert.deepEqual(pauseState(other.progress, 6), { kind: 'look', ready: false });
  const seen = applySignal(other.progress, 6, shown('pdf')).progress;
  assert.equal(pauseState(seen, 6).ready, true);
  const more = run(6, [switched('png'), switched('model')], seen);
  assert.equal(more.completed, false, 'opening more files during the look is fine');
  assert.equal(more.progress.pause, 'look');
  assert.deepEqual(applySignal(seen, 6, over).effects, [{ type: 'complete' }]);
});

test('pause-over outside a pause changes nothing', () => {
  assert.equal(run(6, [switched('model'), over]).completed, false);
  for (const step of [5, 7]) assert.deepEqual(run(step, [over]).effects, [], String(step));
});

test('step 6 resumed before the first file is known takes the first one as its start', () => {
  const r = run(6, [switched('model')]);
  assert.equal(r.progress.pause, null);
  assert.equal(run(6, [switched('model'), switched('png')]).progress.pause, 'look');
  assert.equal(run(6, [switched('model'), switched('png'), over]).completed, true);
});

test('step 7: open, close, open, understand', () => {
  assert.equal(run(7, [{ name: 'share-opened' }]).progress.sub, 1);
  assert.equal(run(7, [{ name: 'share-opened' }, { name: 'share-closed' }]).progress.sub, 0);
  assert.equal(run(7, [{ name: 'share-opened' }, { name: 'share-understood' }]).completed, true);
});

test('the 3D model failing at step 4 or 5 switches to the PDF once', () => {
  for (const step of [4, 5]) {
    const first = run(step, [modelFailed]);
    assert.equal(first.progress.fallbackPdf, true);
    assert.deepEqual(first.effects, [{ type: 'command', command: 'select-pdf' }]);
    const again = run(step, [modelFailed], first.progress);
    assert.deepEqual(again.effects, [], 'no second fallback');
  }
  assert.deepEqual(run(6, [modelFailed]).effects, []);
});

test('a model failure, then a drawing failure, sets both facts and falls back only once', () => {
  for (const step of [4, 5]) {
    const r = run(step, [modelFailed, drawingFailed]);
    assert.equal(r.progress.modelFailed, true);
    assert.equal(r.progress.drawingFailed, true);
    assert.equal(r.progress.fallbackPdf, true);
    assert.deepEqual(r.effects, [{ type: 'command', command: 'select-pdf' }], 'the drawing failing is no second fallback');
    assert.equal(isViewerBroken(r.progress, step), true);
  }
});

test('a drawing failure alone does not fall back and does not mark the model as failed', () => {
  for (const step of [4, 5]) {
    const r = run(step, [drawingFailed]);
    assert.equal(r.progress.drawingFailed, true);
    assert.equal(r.progress.modelFailed, false);
    assert.equal(r.progress.fallbackPdf, false);
    assert.deepEqual(r.effects, []);
    assert.equal(isViewerBroken(r.progress, step), false, 'the model was never replaced, so nothing ran out');
  }
});

test('a drawing failure is recorded as a page fact when no step is on screen', () => {
  const p = applySignal(initialProgress(), null, drawingFailed);
  assert.equal(p.progress.drawingFailed, true);
  assert.deepEqual(p.effects, []);
  assert.equal(p.progress.modelFailed, false);
});

test('opening another file clears a drawing failure, so a stale one cannot skip steps 4 and 5', () => {
  const failed = run(4, [modelFailed, drawingFailed]).progress;
  assert.equal(isViewerBroken(failed, 4), true);
  const opened = applySignal(failed, 4, { name: 'file-switched', fileId: 'other' }).progress;
  assert.equal(opened.drawingFailed, false);
  assert.equal(isViewerBroken(opened, 4), false);
  assert.equal(opened.modelFailed, true, 'the model still failed');
  assert.equal(opened.fallbackPdf, true);
});

test('the viewer counts as broken only at steps 4 and 5, once the PDF fallback has also failed', () => {
  const both = { ...initialProgress(), fallbackPdf: true, drawingFailed: true };
  for (const step of [4, 5]) assert.equal(isViewerBroken(both, step), true, String(step));
  for (const step of [null, 1, 2, 3, 6, 7, 8, 9]) assert.equal(isViewerBroken(both, step), false, String(step));
  assert.equal(isViewerBroken({ ...both, fallbackPdf: false }, 4), false);
  assert.equal(isViewerBroken({ ...both, drawingFailed: false }, 4), false);
});

test('the facts survive skipping step 4, so step 5 starts out broken too', () => {
  const broken = run(4, [modelFailed, drawingFailed]).progress;
  const atFive = enterStep(broken, 5);
  assert.equal(isViewerBroken(atFive.progress, 5), true);
  assert.deepEqual(atFive.effects, [], 'no second fallback');
});

test('page facts are tracked even when no step is on screen', () => {
  let p = applySignal(initialProgress(), null, { name: 'file-switched', fileId: 'f1' }).progress;
  p = applySignal(p, null, shown('f1')).progress;
  assert.equal(p.shownFileId, 'f1');
  p = applySignal(p, null, { name: 'demo-files-changed', count: 2 }).progress;
  assert.equal(p.currentFileId, 'f1');
  assert.equal(p.demoCount, 2);
  assert.deepEqual(applySignal(p, null, { name: 'add-package-clicked' }).effects, []);
});

test('a new step clears sub-hints and marks but keeps what is true of the page', () => {
  const mid = run(5, [{ name: 'markup-object-added', type: 'freehand' }, { name: 'file-switched', fileId: 'f9' }]).progress;
  const next = startStep(mid, 6);
  assert.equal(next.sub, 0);
  assert.deepEqual(next.marks, { draw: false, arrow: false });
  assert.equal(next.currentFileId, 'f9');
  assert.equal(next.stepStartFileId, 'f9');
  const withFiles = { ...initialProgress(), demoCount: DEMO_MIN };
  assert.equal(startStep(withFiles, 3).sub, 1, 'step 3 resumed with enough demo files already in');
  assert.equal(startStep({ ...initialProgress(), demoCount: 1 }, 3).sub, 0);
});

test('steps 1, 3 and 9 are never auto-skipped; skips put tools down and close Share', () => {
  assert.deepEqual([1, 2, 3, 4, 5, 6, 7, 8, 9].filter(canAutoSkip), [2, 4, 5, 6, 7, 8]);
  assert.deepEqual(commandsOnSkip(4), ['reset-tools']);
  assert.deepEqual(commandsOnSkip(5), ['reset-tools']);
  assert.deepEqual(commandsOnSkip(7), ['close-share']);
  assert.deepEqual(commandsOnSkip(6), []);
});

test('a model failure before step 4 is on screen still switches to the PDF when it starts', () => {
  const failed = applySignal(initialProgress(), null, modelFailed);
  assert.deepEqual(failed.effects, [], 'nothing on screen yet');
  assert.equal(failed.progress.modelFailed, true);
  const entered = enterStep(failed.progress, 4);
  assert.equal(entered.progress.fallbackPdf, true);
  assert.deepEqual(entered.effects, [{ type: 'command', command: 'select-pdf' }]);
  assert.deepEqual(enterStep(entered.progress, 5).effects, [], 'once per run');
});

test('entering a step without a model failure has no effects', () => {
  for (const step of [1, 2, 3, 4, 5, 6, 7, 8]) assert.deepEqual(enterStep(initialProgress(), step).effects, [], String(step));
  const failed = applySignal(initialProgress(), null, modelFailed).progress;
  assert.deepEqual(enterStep(failed, 6).effects, [], 'only steps 4 and 5 fall back');
});

test('enterStep falls back only for a model failure, never for a drawing failure', () => {
  const drawing = applySignal(initialProgress(), null, drawingFailed).progress;
  for (const step of [4, 5]) {
    assert.deepEqual(enterStep(drawing, step).effects, [], String(step));
    assert.equal(enterStep(drawing, step).progress.fallbackPdf, false);
  }
  const model = applySignal(initialProgress(), null, modelFailed).progress;
  for (const step of [4, 5]) {
    assert.deepEqual(enterStep(model, step).effects, [{ type: 'command', command: 'select-pdf' }], String(step));
  }
});

test('enterStep resets sub-hints exactly as startStep does', () => {
  const p = { ...initialProgress(), sub: 2, demoCount: DEMO_COUNT, currentFileId: 'f1' };
  for (const step of [3, 5, 6]) assert.deepEqual(enterStep(p, step).progress, startStep(p, step));
});
