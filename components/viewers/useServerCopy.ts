'use client';

import { useEffect, useRef, useState } from 'react';
import {
  COPY_POLL_INTERVAL_MS,
  COPY_WAIT_LIMIT_MS,
  LARGE_COPY_WAIT_LIMIT_MS,
  copyExpected,
  copyPollStep,
  noCopyOutcome,
  wantsServerCopy,
  type CopyStatusBody,
} from '@/lib/serverCopy';

export type ServerCopyView = 'idle' | 'waiting' | 'failed' | 'slow';

/**
 * Per tab: whether the start route said this file's copy exists or is coming. The route is asked once
 * per file per tab; later opens check the status instead. Only definite answers are kept, so a 503 or
 * a network failure is asked again next time.
 */
const expectedByFile = new Map<string, boolean>();

interface Options {
  fileId: string;
  filename: string;
  /** Bytes: a mesh-family file wants a copy only over MAX_MODEL_BYTES (wantsServerCopy). */
  fileSize: number;
  convertedStorageKey: string | null;
  /** The browser's own conversion of this file is on screen. */
  modelShown: boolean;
  /** The browser's own conversion of this file failed. */
  browserFailed: boolean;
  /**
   * The browser never tries this file (skipsBrowser in lib/serverCopy.ts). It counts as failed from
   * the start: a coming copy is waited for (LARGE_COPY_WAIT_LIMIT_MS before "still preparing"). When no
   * copy is coming, a STEP / IGES / BREP file shows the failure at once, since nothing else will open
   * it; a mesh-family file goes back to the browser through onNoCopy (noCopyOutcome) when it is at most
   * BROWSER_FALLBACK_MAX_BYTES (the "200 MB" rule) or its format's copies are switched off, and shows
   * the failure above that or when its copy failed for good.
   */
  skipBrowser?: boolean;
  /**
   * No copy is coming for a file the browser skips, and its original may open in the browser after all
   * (noCopyOutcome: a mesh-family file up to BROWSER_FALLBACK_MAX_BYTES, or of a format whose copies are
   * switched off). The parent stops skipping the browser for it. Without this, such a file shows the
   * failure view.
   */
  onNoCopy?: () => void;
  /** The copy exists: the parent records it on the file, and the viewer reopens on it. */
  onCopy: (convertedStorageKey: string) => void;
}

/**
 * The viewer's side of server copies (spec: docs/superpowers/specs/2026-12-13-step-server-copies-design.md,
 * "Viewer"). For a file that wants a copy (wantsServerCopy: a STEP / IGES / BREP file, or a mesh-family
 * file over 100 MiB) with no copy: start one, then watch it while the browser converts, or, for a file
 * the browser skips, instead of it. A copy that lands before the model is on screen, or after the
 * browser failed, goes to onCopy. A model already on screen is never swapped. The decisions are
 * copyExpected and copyPollStep in lib/serverCopy.ts; this is only the fetching and the timers.
 */
export function useServerCopy({
  fileId,
  filename,
  fileSize,
  convertedStorageKey,
  modelShown,
  browserFailed,
  skipBrowser = false,
  onNoCopy,
  onCopy,
}: Options): ServerCopyView {
  const [state, setState] = useState<{ fileId: string; view: ServerCopyView }>({ fileId, view: 'idle' });
  // Read by the timers, so they always see the latest render's values.
  const shown = useRef(modelShown);
  const failed = useRef(browserFailed || skipBrowser);
  const skip = useRef(skipBrowser);
  const copied = useRef(onCopy);
  const noCopy = useRef(onNoCopy);
  // Fixed per file, but kept in a ref like the rest so the start effect still runs once per file: a
  // refreshed file list that restated the size must not restart the copy request.
  const size = useRef(fileSize);
  useEffect(() => {
    size.current = fileSize;
    shown.current = modelShown;
    failed.current = browserFailed || skipBrowser;
    skip.current = skipBrowser;
    copied.current = onCopy;
    noCopy.current = onNoCopy;
  });

  const candidate = wantsServerCopy(filename, fileSize) && !convertedStorageKey;

  useEffect(() => {
    if (!candidate) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let failedAt: number | null = null;
    const show = (view: ServerCopyView) => setState({ fileId, view });

    /** True when watching is over. */
    const settle = (body: CopyStatusBody | null): boolean => {
      if (failed.current && failedAt === null) failedAt = Date.now();
      // An unanswered check is not a verdict: it counts as still processing, under the same time limit.
      const status = body ? body.conversionStatus : 'processing';
      const key = body?.convertedStorageKey ?? null;
      const limit = skip.current ? LARGE_COPY_WAIT_LIMIT_MS : COPY_WAIT_LIMIT_MS;
      const step = copyPollStep(status, key, shown.current, failedAt, Date.now(), limit);
      if (step === 'wait') {
        show('waiting');
        return false;
      }
      if (step === 'swap' && key) copied.current(key);
      else show(step === 'show-failed' ? 'failed' : step === 'show-slow' ? 'slow' : 'idle');
      return true;
    };

    const poll = async () => {
      if (cancelled) return;
      let body: CopyStatusBody | null = null;
      try {
        const res = await fetch(`/api/files/${fileId}/conversion-status`);
        body = res.ok ? ((await res.json()) as CopyStatusBody) : null;
      } catch {
        // Not a verdict: settle() treats it as still processing.
      }
      if (cancelled || settle(body)) return;
      timer = setTimeout(poll, COPY_POLL_INTERVAL_MS);
    };

    const start = async () => {
      // A file the browser skips asks the start route on every open: nothing else re-claims a copy job
      // that crashed, and the route is idempotent. Everything else keeps the per-tab answer.
      let expected = skip.current ? undefined : expectedByFile.get(fileId);
      let first: CopyStatusBody | null = null;
      let ok = false;
      if (expected === undefined) {
        try {
          const res = await fetch(`/api/files/${fileId}/server-copy`, { method: 'POST' });
          ok = res.ok;
          first = (await res.json().catch(() => null)) as CopyStatusBody | null;
          expected = copyExpected(res.ok, first);
          if (res.ok) expectedByFile.set(fileId, expected);
        } catch {
          expected = false;
        }
      }
      if (cancelled) return;
      if (!expected) {
        // No copy is coming. The browser may still be trying. For a file it skips, a mesh-family file
        // opens in the browser after all when noCopyOutcome allows it (up to BROWSER_FALLBACK_MAX_BYTES,
        // or its format's copies are switched off); anything else shows the failure.
        if (skip.current) {
          if (noCopyOutcome(filename, size.current, ok, first) === 'browser' && noCopy.current) noCopy.current();
          else show('failed');
        }
        return;
      }
      if (first && settle(first)) return;
      timer = setTimeout(poll, first ? COPY_POLL_INTERVAL_MS : 0);
    };

    void start();
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [fileId, filename, candidate]);

  return candidate && state.fileId === fileId ? state.view : 'idle';
}
