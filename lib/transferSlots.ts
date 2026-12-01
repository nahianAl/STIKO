/**
 * A first-come-first-served limit on how many transfers are in flight at once.
 *
 * Storage speaks HTTP/1.1, so a browser opens at most six connections to it, and a seventh request
 * waits inside the browser without ever reporting progress. The stall watchdog would read that wait
 * as a dead connection and abort it. So every PUT takes a slot first and starts its watchdog only
 * once it has one. Four, not six: the viewer's own downloads come from the same host.
 */
export const TRANSFER_SLOTS = 4;

export interface TransferSlots {
  /** Runs `work` once a slot is free. Rejects with the signal's reason if aborted while waiting. */
  run<T>(work: () => Promise<T>, signal?: AbortSignal): Promise<T>;
}

export function createTransferSlots(limit: number = TRANSFER_SLOTS): TransferSlots {
  let inUse = 0;
  const waiting: Array<() => void> = [];

  const release = () => {
    inUse--;
    const next = waiting.shift();
    if (next) next();
  };

  const acquire = (signal?: AbortSignal): Promise<void> =>
    new Promise((resolve, reject) => {
      if (signal?.aborted) return reject(signal.reason);
      if (inUse < limit) {
        inUse++;
        return resolve();
      }
      const grant = () => {
        signal?.removeEventListener('abort', onAbort);
        inUse++;
        resolve();
      };
      const onAbort = () => {
        const i = waiting.indexOf(grant);
        if (i >= 0) waiting.splice(i, 1);
        reject(signal?.reason);
      };
      signal?.addEventListener('abort', onAbort, { once: true });
      waiting.push(grant);
    });

  return {
    async run(work, signal) {
      await acquire(signal);
      try {
        return await work();
      } finally {
        release();
      }
    },
  };
}
