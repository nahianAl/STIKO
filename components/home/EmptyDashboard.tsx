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
