'use client';

import { useEffect, useRef, useState } from 'react';
import {
  COPY_POLL_INTERVAL_MS,
  copyExpected,
  copyPollStep,
  isServerCopyFilename,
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
  convertedStorageKey: string | null;
  /** The browser's own conversion of this file is on screen. */
  modelShown: boolean;
  /** The browser's own conversion of this file failed. */
  browserFailed: boolean;
  /** The copy exists: the parent records it on the file, and the viewer reopens on it. */
  onCopy: (convertedStorageKey: string) => void;
}

/**
 * The viewer's side of server copies (spec: docs/superpowers/specs/2026-12-13-step-server-copies-design.md,
 * "Viewer"). For a STEP / IGES / BREP file with no copy: start one, then watch it while the browser
 * converts. A copy that lands before the model is on screen, or after the browser failed, goes to
 * onCopy. A model already on screen is never swapped. The decisions are copyExpected and copyPollStep
 * in lib/serverCopy.ts; this is only the fetching and the timers.
 */
export function useServerCopy({
  fileId,
  filename,
  convertedStorageKey,
  modelShown,
  browserFailed,
  onCopy,
}: Options): ServerCopyView {
  const [state, setState] = useState<{ fileId: string; view: ServerCopyView }>({ fileId, view: 'idle' });
  // Read by the timers, so they always see the latest render's values.
  const shown = useRef(modelShown);
  const failed = useRef(browserFailed);
  const copied = useRef(onCopy);
  useEffect(() => {
    shown.current = modelShown;
    failed.current = browserFailed;
    copied.current = onCopy;
  });

  const candidate = isServerCopyFilename(filename) && !convertedStorageKey;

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
      const step = copyPollStep(status, key, shown.current, failedAt, Date.now());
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
      let expected = expectedByFile.get(fileId);
      let first: CopyStatusBody | null = null;
      if (expected === undefined) {
        try {
          const res = await fetch(`/api/files/${fileId}/server-copy`, { method: 'POST' });
          first = (await res.json().catch(() => null)) as CopyStatusBody | null;
          expected = copyExpected(res.ok, first);
          if (res.ok) expectedByFile.set(fileId, expected);
        } catch {
          expected = false;
        }
      }
      if (cancelled || !expected) return;
      if (first && settle(first)) return;
      timer = setTimeout(poll, first ? COPY_POLL_INTERVAL_MS : 0);
    };

    void start();
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [fileId, candidate]);

  return candidate && state.fileId === fileId ? state.view : 'idle';
}
