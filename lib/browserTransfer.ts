/**
 * The browser's side of lib/transfer.ts, shared by every upload in the tab: file uploads
 * (lib/useUpload.ts) and comment attachments (lib/uploadAttachment.ts).
 */
import { createTransferSlots } from './transferSlots.ts';
import type { TransferEnv } from './transfer.ts';

/** One per tab, not per hook: the browser's connection limit is shared by everything in the tab. */
export const slots = createTransferSlots();

/** How long to wait for a dropped connection to come back before trying anyway. */
const OFFLINE_WAIT_MS = 60_000;

export const sleep = (ms: number, signal?: AbortSignal) =>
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

export const waitForOnline = (signal?: AbortSignal) =>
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

export const browserTransferEnv: TransferEnv = {
  slots,
  createXhr: () => new XMLHttpRequest(),
  sleep,
  waitForOnline,
};
