import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as fixtures from './fixtures.mjs';

const CLI = fileURLToPath(new URL('../build_mesh.mjs', import.meta.url));
const dir = mkdtempSync(join(tmpdir(), 'mesh-cli-'));
const run = (...args) => spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8' });

test('a readable file: exit 0, a GLB, and one JSON line of counts with no names', () => {
  const src = join(dir, 'a.obj');
  const out = join(dir, 'a.glb');
  writeFileSync(src, fixtures.objText());
  const r = run('obj', src, out);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(readFileSync(out).subarray(0, 4).toString('latin1'), 'glTF');
  const line = JSON.parse(r.stdout.trim());
  assert.equal(line.mode, 'exact');
  assert.equal(line.triangles, 48); // fixtures.ring(): 12 steps of 4 triangles
  assert.ok(!`${r.stdout}${r.stderr}`.includes('secret'), 'no names in the output');
  assert.ok(!`${r.stdout}${r.stderr}`.includes(dir), 'no paths in the output');
});

test('every format the worker takes makes a copy', () => {
  for (const [format, data] of [
    ['stl', fixtures.stlBinary()], ['ply', fixtures.plyBinary()], ['dae', fixtures.daeText()],
    ['3mf', fixtures.threeMf()], ['3ds', fixtures.tds()], ['fbx', fixtures.fbxAscii()],
  ]) {
    const src = join(dir, `x.${format}`);
    writeFileSync(src, data);
    const r = run(format, src, join(dir, `x.${format}.glb`));
    assert.equal(r.status, 0, `${format}: ${r.stderr}`);
  }
});

test('a file its loader rejects: exit 2, and only a fixed line on stderr', () => {
  const src = join(dir, 'bad.fbx');
  writeFileSync(src, 'secret garbage');
  const r = run('fbx', src, join(dir, 'bad.glb'));
  assert.equal(r.status, 2);
  assert.match(r.stderr, /^unreadable: \w+\n$/);
});

test('a file with nothing to draw: exit 3', () => {
  const src = join(dir, 'empty.obj');
  writeFileSync(src, '# nothing\n');
  assert.equal(run('obj', src, join(dir, 'empty.glb')).status, 3);
});

test('a format it does not take, or missing arguments: exit 64', () => {
  assert.equal(run('glb', 'a', 'b').status, 64);
  assert.equal(run('obj').status, 64);
});
