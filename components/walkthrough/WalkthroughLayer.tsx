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
