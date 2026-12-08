'use client';

import { useState } from 'react';
import Popover from '@/components/ui/Popover';
import Modal from '@/components/ui/Modal';
import Button from '@/components/ui/Button';
import { captureClient } from '@/lib/analytics/client';
import { embedUrlFor } from '@/lib/walkthrough/video';
import { useWalkthrough } from '@/components/walkthrough/WalkthroughProvider';

/**
 * Help, in the dashboard top bar (walkthrough spec §7): the how-to video, when HOWTO_VIDEO_URL is
 * set, and Replay the walkthrough, when it is on and the window is wide enough. With neither, the
 * button is not shown at all.
 */
export default function HelpMenu({ hasProjects }: { hasProjects: boolean }) {
  const tour = useWalkthrough();
  const [open, setOpen] = useState(false);
  const [player, setPlayer] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const canReplay = tour.enabled && tour.wide;
  if (!tour.videoUrl && !canReplay) return null;

  const toggle = () => {
    // Step 9 points here: opening the menu counts as Got it.
    if (tour.onScreen && tour.step === 9) tour.acknowledgeHelp();
    setOpen((v) => !v);
  };
  const watch = () => {
    setOpen(false);
    captureClient('walkthrough_help_opened', { item: 'video' });
    if (!tour.videoUrl) return;
    const embed = embedUrlFor(tour.videoUrl);
    if (embed) setPlayer(embed);
    else window.open(tour.videoUrl, '_blank', 'noopener,noreferrer');
  };
  const replay = () => {
    setConfirming(false);
    setOpen(false);
    captureClient('walkthrough_help_opened', { item: 'replay' });
    void tour.replayWalkthrough();
  };
  const askReplay = () => {
    if (!hasProjects) return replay();
    setOpen(false);
    setConfirming(true);
  };

  const item = 'flex w-full items-center gap-[10px] rounded-[10px] px-3 py-[9px] text-left text-[13px] font-semibold text-stiko-secondary transition hover:bg-stiko-app hover:text-stiko-ink';
  const badge = 'flex h-6 w-6 shrink-0 items-center justify-center rounded-[7px] bg-stiko-tint text-stiko-primary';

  return (
    <div className="relative">
      <button
        type="button"
        data-walkthrough="help"
        onClick={toggle}
        aria-expanded={open}
        className="flex h-8 items-center gap-[6px] rounded-[10px] border border-stiko-sheet bg-white px-3 text-[12.5px] font-bold text-stiko-secondary transition hover:text-stiko-ink"
      >
        <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
          <circle cx="12" cy="12" r="9.5" />
          <path d="M9.6 9.3a2.5 2.5 0 0 1 4.8.9c0 1.7-2.4 2.2-2.4 3.6" />
          <path d="M12 17.2h.01" />
        </svg>
        Help
      </button>

      <Popover isOpen={open} onClose={() => setOpen(false)} width={260}>
        <div className="p-2">
          {tour.videoUrl && (
            <button type="button" onClick={watch} className={item}>
              <span className={badge}>
                <svg width="10" height="10" viewBox="0 0 8 8" fill="currentColor" aria-hidden><path d="M1.5 0.8v6.4L7 4z" /></svg>
              </span>
              Watch the how-to video
            </button>
          )}
          {canReplay && (
            <button type="button" onClick={askReplay} className={item}>
              <span className={badge}>
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                  <path d="M3 12a9 9 0 1 0 3-6.7L3 8" />
                  <path d="M3 3v5h5" />
                </svg>
              </span>
              Replay the walkthrough
            </button>
          )}
        </div>
      </Popover>

      <Modal isOpen={player !== null} onClose={() => setPlayer(null)} title="How to use stiko" width={760}>
        {player && (
          <div className="relative aspect-video w-full overflow-hidden rounded-[10px] bg-black">
            <iframe
              src={player}
              title="How to use stiko"
              className="absolute inset-0 h-full w-full border-0"
              allow="autoplay; fullscreen; picture-in-picture"
              allowFullScreen
            />
          </div>
        )}
      </Modal>

      <Modal
        isOpen={confirming}
        onClose={() => setConfirming(false)}
        title="Replay the walkthrough?"
        footer={
          <>
            <Button variant="ghost" onClick={() => setConfirming(false)}>Cancel</Button>
            <Button onClick={replay}>Replay</Button>
          </>
        }
      >
        <p className="text-[13px] leading-[1.55] text-stiko-secondary">
          This adds a practice project for a few minutes. It’s removed when you finish.
        </p>
      </Modal>
    </div>
  );
}
