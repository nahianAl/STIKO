/**
 * Where the walkthrough's hint bubble goes. Pure (node --test).
 * Below the target, else above, else right, else left, else inside its top-right corner, always
 * on screen and clear of the floating bar (at the bottom, or at the top when it has moved there).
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
/** The floating bar: 44 px tall, 20 px in from the bottom edge (or the top edge, once it has risen). */
export const BAR_HEIGHT = 44;
export const BAR_INSET = 20;
/** The floating bar owns the bottom of the screen, or the top while it has risen. */
export const BAR_CLEARANCE = BAR_INSET + BAR_HEIGHT + MARGIN;
/** A lit control's ring and glow reach about this far past its box. */
const RING_REACH = 8;
const ARROW_INSET = 18;

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

export type BarSide = 'bottom' | 'top';

/**
 * Whether the bar leaves the bottom for the top. It does when its bottom-position rectangle (centred,
 * `BAR_INSET` above the window's bottom edge, `barWidth` wide) would cover a lit control, or when
 * the analytics consent banner is up (it owns the bottom centre). A target at least half the window
 * tall is a region, not a control (the 3D viewport, the file list), and the bar may overlap it.
 * Always asks about the bottom position, whichever one the bar is in now, so it cannot flip-flop.
 */
export function barRises(targets: Rect[], view: Size, barWidth: number, consentBanner: boolean): boolean {
  if (consentBanner) return true;
  const left = (view.width - barWidth) / 2;
  const right = left + barWidth;
  const bottom = view.height - BAR_INSET;
  const top = bottom - BAR_HEIGHT;
  return targets.some(
    (t) =>
      t.width > 0 &&
      t.height > 0 &&
      t.height < view.height / 2 &&
      t.left - RING_REACH < right &&
      t.left + t.width + RING_REACH > left &&
      t.top - RING_REACH < bottom &&
      t.top + t.height + RING_REACH > top,
  );
}

/** `bar` says where the floating bar is, so the bubble keeps clear of it. */
export function placeBubble(target: Rect, bubble: Size, view: Size, bar: BarSide = 'bottom'): Placement {
  const right = target.left + target.width;
  const bottom = target.top + target.height;
  const cx = target.left + target.width / 2;
  const cy = target.top + target.height / 2;
  const ceil = bar === 'top' ? BAR_CLEARANCE : MARGIN;
  const floor = bar === 'top' ? view.height - MARGIN : view.height - BAR_CLEARANCE;
  // A target scrolled wholly out of view gets the on-screen fallback rather than a bubble
  // pointing off the edge.
  const onScreen = bottom > 0 && target.top < floor && right > 0 && target.left < view.width;

  const hLeft = clamp(cx - bubble.width / 2, MARGIN, view.width - bubble.width - MARGIN);
  const vTop = clamp(cy - bubble.height / 2, ceil, floor - bubble.height);
  const hArrow = clamp(cx - hLeft, ARROW_INSET, bubble.width - ARROW_INSET);
  const vArrow = clamp(cy - vTop, ARROW_INSET, bubble.height - ARROW_INSET);

  if (onScreen) {
    if (bottom + GAP + bubble.height <= floor) {
      return { left: hLeft, top: bottom + GAP, side: 'below', arrow: hArrow };
    }
    if (target.top - GAP - bubble.height >= ceil) {
      return { left: hLeft, top: target.top - GAP - bubble.height, side: 'above', arrow: hArrow };
    }
    if (right + GAP + bubble.width <= view.width - MARGIN) {
      return { left: right + GAP, top: vTop, side: 'right', arrow: vArrow };
    }
    if (target.left - GAP - bubble.width >= MARGIN) {
      return { left: target.left - GAP - bubble.width, top: vTop, side: 'left', arrow: vArrow };
    }
  }
  // Nothing outside fits (the target fills the screen, like the 3D viewport).
  return {
    left: clamp(Math.min(right, view.width) - bubble.width - MARGIN - GAP, MARGIN, view.width - bubble.width - MARGIN),
    top: clamp(Math.max(target.top, 0) + MARGIN + GAP, ceil, Math.max(ceil, floor - bubble.height)),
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
