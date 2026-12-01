import { test } from 'node:test';
import assert from 'node:assert/strict';
import { STALE_MS, deadRunReport, findDeadRuns, removeNote, writeNote } from '../../lib/uploadBreadcrumb.ts';

const memory = () => {
  const m = new Map();
  return { get length() { return m.size; }, key: (i) => [...m.keys()][i] ?? null, getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, v), removeItem: (k) => m.delete(k) };
};
const crumb = (beatAt, o = {}) => ({ startedAt: beatAt - 60_000, beatAt, activity: 'uploading', files: 15, filesDone: 14, bytes: 1, ...o });

test('a tab that stopped refreshing its note is found; a live one and a tidy one are not', () => {
  const s = memory();
  const now = 1e12;
  s.setItem('someone-elses-key', '1');
  writeNote(s, 'dead', crumb(now - STALE_MS));
  writeNote(s, 'hidden-but-alive', crumb(now - 65_000));
  writeNote(s, 'closed', crumb(now - STALE_MS));
  removeNote(s, 'closed');
  assert.deepEqual(findDeadRuns(s, now).map((d) => d.runId), ['dead']);
});

test('week-old and unreadable notes are cleared and never reported', () => {
  const s = memory();
  const now = 1e12;
  writeNote(s, 'ancient', crumb(now - 8 * 24 * 3600_000));
  s.setItem('stiko:upload-run:junk', '{nope');
  assert.deepEqual(findDeadRuns(s, now), []);
  assert.equal(s.length, 0);
});

test('blocked storage never throws', () => {
  const broken = { get length() { throw new Error('blocked'); }, setItem() { throw new Error('full'); }, removeItem() { throw new Error('x'); } };
  writeNote(broken, 'a', crumb(1));
  removeNote(broken, 'a');
  assert.deepEqual(findDeadRuns(broken, 1), []);
});

test('the report says what the tab was doing, and nothing else', () => {
  const now = 1e12;
  const r = deadRunReport(crumb(now - 200_000, { activity: 'optimizing', currentExt: 'glb', heapMb: 900, filename: 'secret.glb' }), now);
  assert.equal(r.kind, 'tab_died');
  assert.deepEqual(r.details, { activity: 'optimizing', files: 15, filesDone: 14, bytes: 1, currentExt: 'glb', heapMb: 900, elapsedMs: 60_000, silentMs: 200_000 });
});
