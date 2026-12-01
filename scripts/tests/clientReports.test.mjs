import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildUploadReport, cleanDetails, normalizeClientReports, normalizeCrashReports, pageOf, MAX_REPORTS_PER_REQUEST } from '../../lib/clientReports.ts';

test('a file name never leaves the browser, only its extension', () => {
  const r = buildUploadReport(
    { kind: 'upload_failed', filename: 'Secret Client Tower.obj', reason: 'network', status: null, sizeBytes: 104983967, parts: 13, partsDone: 4 },
    { online: true, deviceMemoryGb: 8 }
  );
  assert.deepEqual(r, { kind: 'upload_failed', details: { ext: 'obj', reason: 'network', sizeBytes: 104983967, parts: 13, partsDone: 4, online: true, deviceMemoryGb: 8 } });
  assert.doesNotMatch(JSON.stringify(r), /Secret|Tower/);
});

test('unknown keys, wrong types and free text are dropped', () => {
  assert.deepEqual(cleanDetails({ email: 'a@b.c', reason: 'has spaces in it', status: '500', online: 'yes', __proto__: { ext: 'x' } }), {});
  assert.deepEqual(cleanDetails(null), {});
  assert.deepEqual(cleanDetails({ sizeBytes: Infinity, retries: 2 }), { retries: 2 });
});

test('only known kinds are accepted, and a page cannot forge a browser crash report', () => {
  const out = normalizeClientReports({ reports: [{ kind: 'tab_died', details: { files: 3 } }, { kind: 'crash', details: {} }, { kind: 'x' }, null, 7] });
  assert.deepEqual(out, [{ kind: 'tab_died', details: { files: 3 } }]);
  assert.equal(normalizeClientReports({ reports: Array(50).fill({ kind: 'tab_died' }) }).length, MAX_REPORTS_PER_REQUEST);
  for (const bad of [null, [], 'x', { reports: 'x' }]) assert.deepEqual(normalizeClientReports(bad), []);
});

test('a crash report keeps the reason and the kind of page, never the address', () => {
  const out = normalizeCrashReports([
    { type: 'crash', url: 'https://app.stiko.design/invite/4f1b-secret-token', body: { reason: 'oom' } },
    { type: 'deprecation', url: 'https://app.stiko.design/', body: {} },
    { type: 'crash', url: 'https://app.stiko.design/new?project=abc', body: {} },
  ]);
  assert.deepEqual(out, [
    { kind: 'crash', details: { reason: 'oom', page: 'invite' } },
    { kind: 'crash', details: { reason: 'unspecified', page: 'new' } },
  ]);
  assert.doesNotMatch(JSON.stringify(out), /secret|abc/);
  assert.equal(pageOf('https://app.stiko.design/'), 'home');
  assert.equal(pageOf('https://x/4F1B2'), 'other');
  assert.equal(pageOf('nope'), 'unknown');
});
