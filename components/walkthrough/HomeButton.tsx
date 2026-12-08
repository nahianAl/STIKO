'use client';

import Link from 'next/link';
import { useWalkthrough } from './WalkthroughProvider';

/**
 * ← Home, beside the logo on every signed-in page except the dashboard (walkthrough spec §7).
 * At walkthrough step 8 it ends the walkthrough instead of only navigating: the provider purges
 * the practice project, then takes the user home itself.
 */
export default function HomeButton() {
  const tour = useWalkthrough();
  const ending = tour.onScreen && tour.step === 8;
  return (
    <>
      <span aria-hidden className="h-5 w-px shrink-0 bg-stiko-divider" />
      <Link
        href="/"
        data-walkthrough="home"
        onClick={(e) => {
          if (!ending) return;
          e.preventDefault();
          tour.finish(false);
        }}
        className="flex h-8 shrink-0 items-center gap-[6px] rounded-[10px] px-[10px] text-[12.5px] font-bold text-stiko-secondary transition hover:bg-stiko-app hover:text-stiko-ink"
      >
        <svg className="h-[13px] w-[13px]" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2.4} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
          <path d="M19 12H5M11 18l-6-6 6-6" />
        </svg>
        Home
      </Link>
    </>
  );
}
