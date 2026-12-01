/**
 * A note an uploading tab keeps about itself, so that if it dies a later page load can say so.
 *
 * A tab that shows "Aw, Snap" runs no more code: it cannot report anything. But it also cannot tidy
 * up. A note that stopped being refreshed, and was not removed on the way out, is a tab that died.
 *
 * Pure over a Storage-like object, so it runs under `node --test`.
 */
import { cleanDetails, type ClientReport } from './clientReports.ts';

const PREFIX = 'stiko:upload-run:';

/** How often a live tab refreshes its note. Hidden tabs are throttled to about once a minute. */
export const BEAT_MS = 10_000;

/** A note this old is not from a live tab, even a hidden one. */
export const STALE_MS = 150_000;

/** Too old to mean anything. Removed unreported. */
const EXPIRED_MS = 7 * 24 * 60 * 60 * 1000;

export interface Breadcrumb {
  startedAt: number;
  beatAt: number;
  activity: string;
  files: number;
  filesDone: number;
  bytes: number;
  currentExt?: string;
  currentBytes?: number;
  currentProgress?: number;
  heapMb?: number;
  deviceMemoryGb?: number;
  hidden?: boolean;
}

export type NoteStore = Pick<Storage, 'getItem' | 'setItem' | 'removeItem' | 'key' | 'length'>;

/** Storage can be full, blocked or absent. Losing a note is fine; breaking an upload is not. */
function quietly<T>(work: () => T, fallback: T): T {
  try {
    return work();
  } catch {
    return fallback;
  }
}

export function writeNote(store: NoteStore, runId: string, crumb: Breadcrumb): void {
  quietly(() => store.setItem(PREFIX + runId, JSON.stringify(crumb)), undefined);
}

export function removeNote(store: NoteStore, runId: string): void {
  quietly(() => store.removeItem(PREFIX + runId), undefined);
}

/** Notes left by tabs that look dead. Expired and unreadable ones are removed on the way past. */
export function findDeadRuns(store: NoteStore, now: number): { runId: string; crumb: Breadcrumb }[] {
  return quietly(() => {
    const keys: string[] = [];
    for (let i = 0; i < store.length; i++) {
      const key = store.key(i);
      if (key && key.startsWith(PREFIX)) keys.push(key);
    }
    const dead: { runId: string; crumb: Breadcrumb }[] = [];
    for (const key of keys) {
      const crumb = quietly(() => JSON.parse(store.getItem(key) ?? 'null') as Breadcrumb | null, null);
      const beatAt = crumb?.beatAt;
      if (!crumb || typeof beatAt !== 'number' || now - beatAt > EXPIRED_MS) {
        store.removeItem(key);
        continue;
      }
      if (now - beatAt >= STALE_MS) dead.push({ runId: key.slice(PREFIX.length), crumb });
    }
    return dead;
  }, []);
}

export function deadRunReport(crumb: Breadcrumb, now: number): ClientReport {
  return {
    kind: 'tab_died',
    details: cleanDetails({
      ...crumb,
      elapsedMs: crumb.beatAt - crumb.startedAt,
      silentMs: now - crumb.beatAt,
    }),
  };
}
