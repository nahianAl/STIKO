import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SUB_HINTS, TARGET_IDS, hintFor, pauseCopy } from '../../lib/walkthrough/steps.ts';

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

test('step 5 is draw, arrow, tick, send: no text note', () => {
  assert.equal(SUB_HINTS[5], 4);
  const titles = [0, 1, 2, 3].map((sub) => hintFor(5, sub, CONTEXTS[0]).title);
  assert.deepEqual(titles, ['Mark it up', 'Add an arrow', 'Press the green tick', 'Send it']);
  assert.ok(!TARGET_IDS.includes('text-tool'));
});

test('pause copy: model or drawing to explore, then a file to look at', () => {
  const explore = pauseCopy('explore', CONTEXTS[0]);
  assert.match(explore.title, /look around/i);
  assert.match(explore.body, /model/);
  const onPdf = pauseCopy('explore', CONTEXTS[1]);
  assert.match(onPdf.body, /drawing/);
  assert.doesNotMatch(`${onPdf.title} ${onPdf.body}`, /the model/);
  const look = pauseCopy('look', CONTEXTS[0]);
  assert.ok(look.title.length > 0 && look.body.length > 0);
  for (const c of [explore, onPdf, look]) assert.doesNotMatch(`${c.title} ${c.body}`, /portal|version|participant/i);
});
