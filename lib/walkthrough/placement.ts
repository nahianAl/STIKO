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
  // A target scrolled wholly out of view gets the on-screen fallback rather than a bubble
  // pointing off the edge.
  const onScreen = bottom > 0 && target.top < floor && right > 0 && target.left < view.width;

  const hLeft = clamp(cx - bubble.width / 2, MARGIN, view.width - bubble.width - MARGIN);
  const vTop = clamp(cy - bubble.height / 2, MARGIN, floor - bubble.height);
  const hArrow = clamp(cx - hLeft, ARROW_INSET, bubble.width - ARROW_INSET);
  const vArrow = clamp(cy - vTop, ARROW_INSET, bubble.height - ARROW_INSET);

  if (onScreen) {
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
