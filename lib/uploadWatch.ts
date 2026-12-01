'use client';

/**
 * Two things that outlive any one component while an upload runs: the "leave this page?" warning,
 * and the note that lets a dead tab be reported later (lib/uploadBreadcrumb.ts).
 */
import { extensionOf } from './fileFormats.ts';
import { BEAT_MS, removeNote, writeNote } from './uploadBreadcrumb.ts';
import { deviceDetails } from './sendClientReports.ts';
import type { UploadItem } from '../components/ui/UploadProgress';
import type { UploadActivity } from './uploadEngine.ts';

const FIRST_BEAT_MS = 1_500;

let uploading = 0;

function warnBeforeLeaving(e: BeforeUnloadEvent) {
  e.preventDefault();
  // Chrome before 119 needs this; the text is never shown.
  e.returnValue = '';
}

/** One per engine. Feed it every activity change. */
export function createUploadWatch(items: () => UploadItem[]) {
  let current: UploadActivity = 'idle';
  let timer: ReturnType<typeof setInterval> | null = null;
  let runId = '';
  let startedAt = 0;

  const store = () => {
    try {
      return window.localStorage;
    } catch {
      return null;
    }
  };

  const beat = () => {
    const s = store();
    if (!s) return;
    const list = items();
    const moving = list.find((i) => i.state === 'uploading' || i.state === 'optimizing');
    const device = deviceDetails() as { heapMb?: number; deviceMemoryGb?: number; hidden?: boolean };
    writeNote(s, runId, {
      startedAt,
      beatAt: Date.now(),
      activity: current,
      files: list.length,
      filesDone: list.filter((i) => i.state === 'done' || i.state === 'optimizing').length,
      bytes: list.reduce((t, i) => t + i.bytes, 0),
      currentExt: moving ? extensionOf(moving.filename) : undefined,
      currentBytes: moving?.bytes,
      currentProgress: moving?.progress,
      heapMb: device.heapMb,
      deviceMemoryGb: device.deviceMemoryGb,
      hidden: device.hidden,
    });
  };

  // Leaving the ordinary way: closing, reloading, going elsewhere. A crash never gets here.
  const onPageHide = () => {
    const s = store();
    if (s) removeNote(s, runId);
  };

  return (next: UploadActivity) => {
    if (next === current) return;
    const was = current;
    current = next;

    if (next === 'uploading') {
      if (uploading++ === 0) window.addEventListener('beforeunload', warnBeforeLeaving);
    } else if (was === 'uploading') {
      if (--uploading === 0) window.removeEventListener('beforeunload', warnBeforeLeaving);
    }

    if (was === 'idle') {
      runId = Math.random().toString(36).slice(2) + Date.now().toString(36);
      startedAt = Date.now();
      window.addEventListener('pagehide', onPageHide);
      timer = setInterval(beat, BEAT_MS);
      // The first note is written before anything has started moving; this one says what is.
      setTimeout(() => {
        if (current !== 'idle') beat();
      }, FIRST_BEAT_MS);
    }
    if (next === 'idle') {
      if (timer) clearInterval(timer);
      timer = null;
      window.removeEventListener('pagehide', onPageHide);
      onPageHide();
    } else {
      beat();
    }
  };
}
