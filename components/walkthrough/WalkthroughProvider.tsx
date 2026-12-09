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
  applySignal, canAutoSkip, commandsOnSkip, enterStep, initialProgress, isViewerBroken, pauseState, type Effect, type Pause,
  type Progress,
} from '@/lib/walkthrough/machine';
import { hintFor, pauseCopy, type Hint } from '@/lib/walkthrough/steps';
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
  /** Null during a pause: nothing is lit then. */
  hint: Hint | null;
  /**
   * A breather before step 4's pin and after step 6's switch (machine.ts, Pause). Its clock runs
   * only while `ready`, the open file being on screen.
   */
  pause: { kind: Pause; ready: boolean; title: string; body: string } | null;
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
  /** Steps 4 and 5 have nothing to teach on: the model failed and the PDF it fell back to failed too. */
  viewerBroken: boolean;
  createProject: (skipped: boolean) => Promise<boolean>;
  /** Step 3: the package, made of the demo files added (ids, at least DEMO_MIN). */
  createDemoPackage: (name: string, files: string[]) => Promise<boolean>;
  skipStep: () => void;
  autoSkip: () => void;
  skipWalkthrough: () => void;
  finish: (skipped: boolean) => void;
  acknowledgeHelp: () => void;
  replayWalkthrough: () => Promise<void>;
  continueWalkthrough: () => void;
}

const IDLE: WalkthroughApi = {
  ready: false, enabled: false, videoUrl: null, wide: false, step: null, hint: null, pause: null, onScreen: false,
  offRoute: false, glowAllowed: false, projectId: null, portalId: null, busy: false, error: null, demoCount: 0,
  viewerBroken: false,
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

/** The cookie notice that public/stiko-tracking.js puts at the bottom centre until it is answered. */
const CONSENT_NOTICE = '[role="dialog"][aria-label="Cookie consent"]';

/**
 * How long the walkthrough waits, from the page loading, for public/stiko-tracking.js to say whether
 * it will ask for consent. A blocked script (an ad blocker) or a hung geo lookup then holds the
 * walkthrough back by at most this long, once per page load.
 */
const CONSENT_WAIT_MS = 2500;

/**
 * True while the walkthrough should hold back for the cookie notice. That is while:
 * - the notice is in the document (it covers lit controls and hint bubbles, so the visitor answers
 *   it first); it is removed on Accept or Decline, hence the observer; or
 * - the tracking script has not answered yet. It is loaded after hydration and settles to
 *   'granted', 'denied' or 'not_required', or to 'pending' (and only then adds the notice), after a
 *   cookie read or a geo lookup, so until `window.stikoTracking.state` is something other than
 *   'loading' the notice may still be on its way. That unknown wait ends after CONSENT_WAIT_MS;
 *   from then on only a notice in the document counts, and it still wins whenever it is there.
 * `window.stikoTracking` is read on mount and again on every 'stiko:tracking' event, as
 * AnalyticsProvider does.
 */
function useConsentPending(): boolean {
  const [pending, setPending] = useState(false);
  useEffect(() => {
    let waitOver = false;
    let current = false;
    const refresh = () => {
      const noticeUp = document.querySelector(CONSENT_NOTICE) !== null;
      const w = window as unknown as { stikoTracking?: { state: string } };
      const trackingKnown = w.stikoTracking !== undefined && w.stikoTracking.state !== 'loading';
      const next = noticeUp || (!trackingKnown && !waitOver);
      if (next === current) return;
      current = next;
      setPending(next);
    };
    refresh();
    const observer = new MutationObserver(refresh);
    observer.observe(document.body, { childList: true });
    window.addEventListener('stiko:tracking', refresh);
    const timer = window.setTimeout(() => {
      waitOver = true;
      refresh();
    }, CONSENT_WAIT_MS);
    return () => {
      observer.disconnect();
      window.removeEventListener('stiko:tracking', refresh);
      window.clearTimeout(timer);
    };
  }, []);
  return pending;
}

/** Sends the screens every command among `effects` (the PDF fallback when a step is entered). */
function dispatchCommands(effects: Effect[]): void {
  for (const effect of effects) if (effect.type === 'command') walkthroughCommand(effect.command);
}

/** How long the off-route bar is held back while a walkthrough-driven navigation lands. */
const ARRIVAL_GRACE_MS = 4000;

/** How often step 4 re-reads the server while the demo package is still being copied. */
const PACKAGE_POLL_MS = 1500;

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
  const consentPending = useConsentPending();
  // Narrower than MIN_WIDTH_PX, or with the cookie notice up, the walkthrough shows nothing.
  const shown = wide && !consentPending;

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
  const onScreen = shown && step !== null && onPage;
  const offRoute = shown && running && !onPage && !arriving && showsOffRouteBar(pathname);
  const glowAllowed = ready && !helpEpilogue && !(wide && payload?.enabled === true && payload.status === 'active');

  // Step 4 with no package yet: another tab (or a request whose answer was lost) is still copying
  // the demo files. Re-read until the package lands, or until the server heals the step back to 3
  // (it does once a dead copy is 2 minutes old).
  const waitingForPackage = running && savedStep !== null && savedStep >= 4 && portalId === null;
  useEffect(() => {
    if (!waitingForPackage) return;
    const t = setInterval(() => {
      fetch('/api/walkthrough')
        .then((r) => (r.ok ? r.json() : null))
        .then(adopt)
        .catch(() => {});
    }, PACKAGE_POLL_MS);
    return () => clearInterval(t);
  }, [waitingForPackage, adopt]);

  // First automatic display, on the dashboard only. The server starts it, or retires an account
  // that already owns a project.
  const startAsked = useRef(false);
  useEffect(() => {
    if (!payload?.enabled || payload.status !== 'active' || payload.started) return;
    if (!shown || pathname !== '/' || startAsked.current) return;
    startAsked.current = true;
    void post('/api/walkthrough/start', { replay: false }).then((r) => adopt(r?.data));
  }, [payload, shown, pathname, adopt]);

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
  // kept and retried when the next step completes. A 409 from a server already past the step means
  // the save landed (its answer was lost), so the entry is done; any other 409 means another tab
  // moved on, so the queue is dropped and the server's step adopted. A second call while one runs
  // gets the same promise, so callers can await the queue settling.
  const queue = useRef<{ step: number; skipped: boolean; auto: boolean }[]>([]);
  const flushing = useRef<Promise<void> | null>(null);
  const flush = useCallback((): Promise<void> => {
    if (flushing.current) return flushing.current;
    const run = (async () => {
      while (queue.current.length > 0) {
        const entry = queue.current[0];
        const r = await post('/api/walkthrough/step', entry);
        if (!r || r.status >= 500) return;
        if (r.status === 409) {
          if (isPayload(r.data) && r.data.step !== null && r.data.step > entry.step) {
            queue.current.shift();
            if (queue.current.length === 0) adopt(r.data);
            continue;
          }
          queue.current = [];
          adopt(r.data);
          return;
        }
        queue.current.shift();
        if (queue.current.length === 0) adopt(r.data);
      }
    })().finally(() => {
      flushing.current = null;
    });
    flushing.current = run;
    return run;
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
    if (outcome === 'finished') {
      // The server must be on step 8 for this call, so an earlier save that failed has to land first.
      await flush();
      if (queue.current.length > 0) {
        done();
        setError('Couldn’t save your progress. Check your connection and try again.');
        return;
      }
    } else if (flushing.current) {
      // A step save already in flight has to land before the run ends. Answering after /end, it
      // would adopt an active run again, and the dashboard would offer to pick up a purged package.
      await flushing.current;
    }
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
  }, [adopt, flush, pathname, router]);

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

  const createDemoPackage = useCallback(async (name: string, files: string[]): Promise<boolean> => {
    if (busyRef.current) return false;
    begin();
    // The server must be on step 3 for this call, so an earlier save that failed has to land first.
    await flush();
    if (queue.current.length > 0) {
      done();
      setError('Couldn’t save your progress. Check your connection and try again.');
      return false;
    }
    const r = await post('/api/walkthrough/package', { name, files });
    done();
    const link = field(r, 'link');
    if (r?.status === 200 && typeof link === 'string') {
      setArriving(true);
      router.push(link);
      adopt(r.data);
      return true;
    }
    if (r && isPayload(r.data)) adopt(r.data);
    if (r?.status === 409) {
      // The server is on an earlier step (the demo screen was opened by a direct URL, or after
      // Back), so the button would otherwise do nothing and say nothing. Any other 409 means the
      // server has moved on, and the adopted step shows it.
      if (isPayload(r.data) && r.data.step !== null && r.data.step < 3) {
        setError('Finish the earlier walkthrough steps first.');
      }
    } else {
      const message = field(r, 'error');
      setError(typeof message === 'string' ? message : 'Couldn’t set up the demo files. Try again.');
    }
    return false;
  }, [adopt, flush, router]);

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
    if (savedStep === null) return;
    const target = pathForStep(savedStep, ids);
    const q = target.indexOf('?');
    // A query-only move (/new → /new?project=) does not change the pathname, so the effect that
    // re-reads the query would not run.
    setSearch(q === -1 ? '' : target.slice(q));
    setArriving(true);
    router.push(target);
  }, [savedStep, ids, router]);

  const paused = pauseState(progress, step);
  const pauseKind = paused?.kind ?? null;
  const pauseReady = paused?.ready ?? false;
  const pause = useMemo<WalkthroughApi['pause']>(
    () => (pauseKind ? { kind: pauseKind, ready: pauseReady, ...pauseCopy(pauseKind, { fallbackPdf: progress.fallbackPdf, hasProjects }) } : null),
    [pauseKind, pauseReady, progress.fallbackPdf, hasProjects],
  );
  const hint = useMemo<Hint | null>(
    () => (step === null || pauseKind ? null : hintFor(step, progress.sub, { fallbackPdf: progress.fallbackPdf, hasProjects })),
    [step, pauseKind, progress.sub, progress.fallbackPdf, hasProjects],
  );

  const viewerBroken = isViewerBroken(progress, step);

  const api = useMemo<WalkthroughApi>(() => ({
    ready,
    enabled: payload?.enabled === true,
    videoUrl: payload?.videoUrl ?? null,
    wide,
    step,
    hint,
    pause,
    onScreen,
    offRoute,
    glowAllowed,
    projectId,
    portalId,
    busy,
    error,
    demoCount: progress.demoCount,
    viewerBroken,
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
    ready, payload, wide, step, hint, pause, onScreen, offRoute, glowAllowed, projectId, portalId, busy, error,
    progress.demoCount, viewerBroken, createProject, createDemoPackage, skip, skipWalkthrough, finish, acknowledgeHelp,
    replayWalkthrough, continueWalkthrough,
  ]);

  return (
    <WalkthroughContext.Provider value={api}>
      {children}
      <WalkthroughLayer tour={api} />
    </WalkthroughContext.Provider>
  );
}
