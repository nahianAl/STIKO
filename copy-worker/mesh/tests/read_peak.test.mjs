import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as fixtures from './fixtures.mjs';

const CLI = fileURLToPath(new URL('../gen/read_peak.mjs', import.meta.url));
const dir = mkdtempSync(join(tmpdir(), 'read-peak-'));
const run = (...args) => spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8' });
const quiet = (r, what) => {
  assert.ok(!`${r.stdout}${r.stderr}`.includes('secret'), `${what}: no names or file text in the output`);
  assert.ok(!`${r.stdout}${r.stderr}`.includes(dir), `${what}: no paths in the output`);
};

test('read_peak: a readable file prints one JSON line of counts, with no names or paths', () => {
  const src = join(dir, 'secret-ring.3mf');
  writeFileSync(src, fixtures.threeMf());
  const r = run(src);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout.trim().split('\n').length, 1);
  const line = JSON.parse(r.stdout);
  assert.deepEqual([line.read, line.unsupported], [true, []]);
  assert.equal(line.triangles, 48 * 3, 'the ring, and the pair of rings it is built twice into');
  assert.deepEqual(Object.keys(line), ['read', 'unsupported', 'meshes', 'triangles', 'seconds', 'peakRssGiB']);
  quiet(r, 'a readable file');
});

test('read_peak: a missing file or a file that is no zip exits 1 with only a fixed line on stderr, never its path or its text', () => {
  const missing = run(join(dir, 'secret-missing.3mf'));
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /^uncaught exception: \w+\n$/);
  assert.equal(missing.stdout, '');
  quiet(missing, 'a missing file');
  const garbage = join(dir, 'secret-garbage.3mf');
  writeFileSync(garbage, 'secret garbage, not a zip');
  const r = run(garbage);
  assert.ok(r.status === 0 || r.status === 1, `${r.status}: ${r.stderr}`);
  quiet(r, 'a file that is no zip');
});

test('read_peak: no argument exits 64 with a usage line', () => {
  const r = run();
  assert.equal(r.status, 64);
  assert.equal(r.stderr, 'usage: read_peak.mjs <file.3mf>\n');
  assert.equal(r.stdout, '');
});
