'use client';

import { useState } from 'react';
import type { UploadItem } from '@/components/ui/UploadProgress';
import { prepareViewerVariant, shouldOptimize } from '@/lib/model/runOptimize';
import { isDrawingFilename } from '@/lib/drawingConversion';
import { cadFormatEnabled } from '@/lib/cadConversion';
import { openUpgradeDialog, readPlanLimit } from '@/lib/planLimitClient';
import { REQUEST_TIMEOUT_MS } from '@/lib/uploadRetry';
import { createTransferSlots } from '@/lib/transferSlots';
import { createUploadEngine } from '@/lib/uploadEngine';
import { createUploadWatch } from '@/lib/uploadWatch';
import { buildUploadReport } from '@/lib/clientReports';
import { deviceDetails, sendClientReports } from '@/lib/sendClientReports';

/**
 * Parallel, per-file upload with progress, resume, skip and retry: gap #12.
 *
 * The behaviour lives in lib/uploadEngine.ts, where it is tested. This gives it the browser and
 * mirrors its rows into React.
 */

/** One per tab, not per hook: the browser's connection limit is shared by everything in the tab. */
const slots = createTransferSlots();

/** How long to wait for a dropped connection to come back before trying anyway. */
const OFFLINE_WAIT_MS = 60_000;

const sleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve) => {
    if (signal?.aborted) return resolve();
    const done = () => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal?.addEventListener('abort', done, { once: true });
  });

const waitForOnline = (signal?: AbortSignal) =>
  new Promise<void>((resolve) => {
    if (navigator.onLine || signal?.aborted) return resolve();
    const done = () => {
      clearTimeout(timer);
      window.removeEventListener('online', done);
      signal?.removeEventListener('abort', done);
      resolve();
    };
    const timer = setTimeout(done, OFFLINE_WAIT_MS);
    window.addEventListener('online', done);
    signal?.addEventListener('abort', done, { once: true });
  });

function afterRegistered(fileId: string, filename: string) {
  // DWG/DXF: start the PDF conversion now so it is usually ready before anyone opens the file.
  // Nothing waits on it; the viewer triggers it again if this is lost.
  if (isDrawingFilename(filename)) {
    fetch(`/api/files/${fileId}/convert-drawing`, { method: 'POST', keepalive: true }).catch(() => {});
  }
  // Native CAD (SolidWorks, Inventor, …): the same for its GLB.
  if (cadFormatEnabled(filename)) {
    fetch(`/api/files/${fileId}/convert-cad`, { method: 'POST', keepalive: true }).catch(() => {});
  }
}

export function useUpload() {
  const [items, setItems] = useState<UploadItem[]>([]);
  const [running, setRunning] = useState(false);

  const [engine] = useState(() => {
    let watch: ReturnType<typeof createUploadWatch> | null = null;
    const created = createUploadEngine(
      {
        slots,
        createXhr: () => new XMLHttpRequest(),
        sleep,
        waitForOnline,
        fetch: (input, init) => fetch(input, init),
        requestTimeoutMs: REQUEST_TIMEOUT_MS,
        isOnline: () => navigator.onLine,
        // GLB only, deliberately: see shouldOptimize.
        shouldPrepareVariant: shouldOptimize,
        prepareVariant: prepareViewerVariant,
        readPlanLimit,
        openUpgradeDialog,
        afterRegistered,
        report: (r) => void sendClientReports([buildUploadReport(r, deviceDetails())]),
        onActivity: (activity) => {
          watch ??= createUploadWatch(created.items);
          watch(activity);
        },
      },
      (next) => {
        setItems(next);
        setRunning(created.isRunning());
      }
    );
    return created;
  });

  return {
    items,
    /** A pool is sending files. Retrying a single row has to wait for it. */
    running,
    start: engine.start,
    retry: engine.retry,
    retryFailed: engine.retryFailed,
    skip: engine.skip,
    reset: engine.reset,
    releaseUnlanded: engine.releaseUnlanded,
    /** Read the engine rather than React, so they are correct on the line after an await. */
    wasBlocked: engine.wasBlocked,
    allLanded: engine.allLanded,
    hasFailedOrBlocked: engine.hasFailedOrBlocked,
    canPublishWithout: engine.canPublishWithout,

    // For rendering only: these lag the engine by a render.
    allDone: items.length > 0 && items.every((i) => i.state === 'done' || i.state === 'optimizing'),
    anyFailed: items.some((i) => i.state === 'failed'),
    anyBlocked: items.some((i) => i.state === 'blocked'),
    skippedCount: items.filter((i) => i.state === 'skipped').length,
    busy: running || items.some((i) => i.state === 'pending' || i.state === 'uploading'),
    doneCount: items.filter((i) => i.state === 'done' || i.state === 'optimizing').length,
    leftCount: items.filter((i) => i.state === 'failed' || i.state === 'blocked' || i.state === 'skipped').length,
  };
}
