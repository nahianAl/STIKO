import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  BAR_CLEARANCE, BAR_HEIGHT, BAR_INSET, GAP, MARGIN, barRises, placeBubble, sameRect, unionRect,
} from '../../lib/walkthrough/placement.ts';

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

test('a target scrolled out of view keeps the bubble on screen, without an arrow', () => {
  const view = { width: 1280, height: 800 };
  const bubble = { width: 320, height: 150 };
  for (const target of [
    { left: 400, top: 900, width: 100, height: 40 },
    { left: 400, top: -200, width: 100, height: 100 },
    { left: -300, top: 300, width: 100, height: 40 },
    { left: 1400, top: 300, width: 100, height: 40 },
  ]) {
    const p = placeBubble(target, bubble, view);
    assert.equal(p.side, 'inside', JSON.stringify(target));
    assert.equal(p.arrow, null);
    assert.ok(p.top >= MARGIN && p.top + bubble.height <= view.height - BAR_CLEARANCE, JSON.stringify(p));
    assert.ok(p.left >= MARGIN && p.left + bubble.width <= view.width - MARGIN, JSON.stringify(p));
  }
});

test('a target partly off the top still gets its bubble below it', () => {
  const p = placeBubble({ left: 400, top: -50, width: 100, height: 100 }, { width: 320, height: 150 }, { width: 1280, height: 800 });
  assert.equal(p.side, 'below');
  assert.equal(p.top, 50 + GAP);
});

test('with the bar at the top, the bubble keeps clear of it and may use the bottom', () => {
  // Below would have run into the bottom bar; with the bar at the top it fits.
  const low = { left: 500, top: 560, width: 200, height: 40 };
  assert.equal(placeBubble(low, bubble, view, 'bottom').side, 'above');
  const below = placeBubble(low, bubble, view, 'top');
  assert.equal(below.side, 'below');
  assert.ok(below.top + bubble.height <= view.height - MARGIN);
  // Above would have run up under the bar.
  const high = placeBubble({ left: 500, top: 90, width: 200, height: 40 }, bubble, view, 'top');
  assert.equal(high.side, 'below');
  const tall = placeBubble({ left: 500, top: 100, width: 200, height: 690 }, bubble, view, 'top');
  assert.ok(tall.top >= BAR_CLEARANCE, JSON.stringify(tall));
});

test('the bar side defaults to the bottom', () => {
  const target = { left: 500, top: 560, width: 200, height: 40 };
  assert.deepEqual(placeBubble(target, bubble, view), placeBubble(target, bubble, view, 'bottom'));
});

test('with the bar at the top, a target scrolled out of view still gets an on-screen bubble below the bar', () => {
  for (const target of [
    { left: 400, top: 900, width: 100, height: 40 },
    { left: 400, top: -200, width: 100, height: 100 },
  ]) {
    const p = placeBubble(target, bubble, view, 'top');
    assert.equal(p.side, 'inside', JSON.stringify(target));
    assert.ok(p.top >= BAR_CLEARANCE && p.top + bubble.height <= view.height - MARGIN, JSON.stringify(p));
  }
});

// The bar is 478 px wide in the tests below: centred at 1280, it covers x 401-879, y 736-780.
const barWidth = 478;

test('the bar rises when its bottom position would cover a lit control', () => {
  // Apply and Discard on the markup banner, bottom centre.
  const apply = { left: 720, top: 736, width: 34, height: 34 };
  assert.equal(barRises([apply], view, barWidth, false), true);
  assert.equal(BAR_HEIGHT + BAR_INSET, 64);
});

test('the bar stays at the bottom for a control it does not touch', () => {
  const newProject = { left: 1100, top: 80, width: 120, height: 34 };
  assert.equal(barRises([newProject], view, barWidth, false), false);
  // Beside the bar, same height.
  const beside = { left: 1000, top: 740, width: 120, height: 34 };
  assert.equal(barRises([beside], view, barWidth, false), false);
  // Just above it, well clear of the ring's glow.
  const above = { left: 600, top: 600, width: 100, height: 34 };
  assert.equal(barRises([above], view, barWidth, false), false);
  assert.equal(barRises([], view, barWidth, false), false);
});

test('the ring around a control just above the bar counts as covered', () => {
  const touching = { left: 600, top: 700, width: 100, height: 32 }; // bottom 732, the ring reaches 740
  assert.equal(barRises([touching], view, barWidth, false), true);
});

test('a target half the window tall or more is a region and the bar may overlap it', () => {
  const viewport = { left: 290, top: 76, width: 700, height: 680 };
  assert.equal(barRises([viewport], view, barWidth, false), false);
  const justUnder = { left: 500, top: 400, width: 200, height: 399 };
  assert.equal(barRises([justUnder], view, barWidth, false), true);
  const half = { left: 500, top: 400, width: 200, height: 400 };
  assert.equal(barRises([half], view, barWidth, false), false);
});

test('one covered control among several is enough, and empty rects are ignored', () => {
  const far = { left: 20, top: 90, width: 100, height: 30 };
  const covered = { left: 700, top: 740, width: 40, height: 30 };
  assert.equal(barRises([far, covered], view, barWidth, false), true);
  assert.equal(barRises([{ left: 700, top: 740, width: 0, height: 0 }], view, barWidth, false), false);
});

test('the cookie consent banner always lifts the bar, with or without targets', () => {
  assert.equal(barRises([], view, barWidth, true), true);
  assert.equal(barRises([{ left: 1100, top: 80, width: 120, height: 34 }], view, barWidth, true), true);
});

test('the bar question uses the window it is asked about', () => {
  const apply = { left: 720, top: 736, width: 34, height: 34 };
  assert.equal(barRises([apply], { width: 1280, height: 1000 }, barWidth, false), false, 'the bar would sit 200 px lower');
  assert.equal(barRises([apply], { width: 2400, height: 800 }, barWidth, false), false, 'the bar would be centred further right');
});
