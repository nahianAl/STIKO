'use client';

import Link from 'next/link';
import { useWalkthrough } from './WalkthroughProvider';

/**
 * A bare ‹ to the left of the logo, back to the dashboard, on every signed-in page except the
 * dashboard (walkthrough spec §7). At walkthrough step 8 it ends the walkthrough instead of only
 * navigating: the provider purges the practice project, then takes the user home itself.
 */
export default function HomeButton() {
  const tour = useWalkthrough();
  const ending = tour.onScreen && tour.step === 8;
  return (
    <Link
      href="/"
      aria-label="Home"
      title="Home"
      data-walkthrough="home"
      onClick={(e) => {
        if (!ending) return;
        e.preventDefault();
        tour.finish(false);
      }}
      className="-ml-[9px] -mr-1 flex h-8 w-8 shrink-0 items-center justify-center rounded-[10px] text-stiko-secondary transition hover:bg-stiko-app hover:text-stiko-ink"
    >
      <svg className="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2.6} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
        <path d="M15 18l-6-6 6-6" />
      </svg>
    </Link>
  );
}
