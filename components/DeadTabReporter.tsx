'use client';

import { useEffect } from 'react';
import { deadRunReport, findDeadRuns, removeNote } from '@/lib/uploadBreadcrumb';
import { sendClientReports } from '@/lib/sendClientReports';

/** Long enough for a tab waking from sleep to refresh its note before it is called dead. */
const SECOND_LOOK_MS = 15_000;

/** Right after a crash the note is still fresh, so look again once it can have gone stale. */
const LATER_MS = 180_000;

/**
 * Reports tabs that died while uploading ("Aw, Snap"), from whatever page is opened next. A dead
 * tab cannot speak for itself; see lib/uploadBreadcrumb.ts.
 */
export default function DeadTabReporter() {
  useEffect(() => {
    let stopped = false;
    const timers: ReturnType<typeof setTimeout>[] = [];

    const look = () => {
      if (stopped) return;
      let store: Storage;
      try {
        store = window.localStorage;
      } catch {
        return;
      }
      const first = findDeadRuns(store, Date.now());
      if (first.length === 0) return;
      timers.push(
        setTimeout(async () => {
          if (stopped) return;
          const stillDead = findDeadRuns(store, Date.now()).filter((d) =>
            first.some((f) => f.runId === d.runId && f.crumb.beatAt === d.crumb.beatAt)
          );
          if (stillDead.length === 0) return;
          const sent = await sendClientReports(stillDead.map((d) => deadRunReport(d.crumb, Date.now())));
          // Kept when it could not be sent (signed out, offline), for a later page to try.
          if (sent) stillDead.forEach((d) => removeNote(store, d.runId));
        }, SECOND_LOOK_MS)
      );
    };

    look();
    timers.push(setTimeout(look, LATER_MS));
    return () => {
      stopped = true;
      timers.forEach(clearTimeout);
    };
  }, []);

  return null;
}
