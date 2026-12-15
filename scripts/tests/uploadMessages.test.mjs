import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  notUploadedMessage, refusalSentence, formatLargeSize, sizeRefusalText, unsupportedFormatText,
} from '../../lib/uploadMessages.ts';
import { uploadLimitsFor } from '../../lib/modelLimits.ts';

test('a batch stopped by a full plan says storage is full and how to recover', () => {
  const msg = notUploadedMessage(true);
  assert.match(msg, /Storage is full/);
  assert.match(msg, /Upgrade or free up space/);
});

test('any other left-behind file keeps the generic retry copy', () => {
  const msg = notUploadedMessage(false);
  assert.match(msg, /Some files didn’t upload/);
  assert.match(msg, /publish without them/);
  assert.doesNotMatch(msg, /Storage is full/);
});

test('the copy never uses the retired words', () => {
  for (const blocked of [true, false]) {
    assert.doesNotMatch(notUploadedMessage(blocked), /version|portal/i);
  }
});

const MIB = 1024 * 1024;
const fmt = (name) => ({ name, reason: 'format', bytes: 10 });
const big = (name, bytes = 150 * MIB) => ({ name, reason: 'size', bytes });

test('format-only refusals keep the sentence the notice has always shown when something was added', () => {
  assert.equal(refusalSentence([fmt('a.skp')], 2), "stiko can't open this format yet. Everything else was added.");
  assert.equal(
    refusalSentence([fmt('a.skp'), fmt('b.xyz')], 1),
    "stiko can't open these formats yet. Everything else was added."
  );
});

test('format-only refusals with nothing added drop the claim that the rest went in', () => {
  assert.equal(refusalSentence([fmt('a.skp')], 0), "stiko can't open this format yet.");
  assert.equal(refusalSentence([fmt('a.skp'), fmt('b.xyz')], 0), "stiko can't open these formats yet.");
});

test('once any file is refused for size and something was added, the sentence says the rest went in', () => {
  assert.equal(refusalSentence([big('a.glb')], 1), 'Everything else was added.');
  assert.equal(refusalSentence([fmt('a.skp'), big('b.stl')], 3), 'Everything else was added.');
});

test('once any file is refused for size and nothing was added, there is no sentence at all', () => {
  assert.equal(refusalSentence([big('a.glb')], 0), null);
  assert.equal(refusalSentence([fmt('a.skp'), big('b.stl')], 0), null);
});

test('a too-large file reads its size, the limit and what to do', () => {
  assert.equal(
    sizeRefusalText(150 * MIB),
    '150.0 MB. 3D files can be up to 100 MB. Export a lighter file, then upload.'
  );
});

test('a size just over the limit never reads as within it', () => {
  // 1 byte over rounds to "100.0" with toFixed; rounding up keeps it visibly over.
  assert.equal(formatLargeSize(100 * MIB + 1), '100.1 MB');
});

test('multi-gigabyte files read in GB', () => {
  assert.equal(formatLargeSize(3 * 1024 * MIB), '3.0 GB');
});

test('a size just under 1 GiB reads in GB, never as 1024.0 MB', () => {
  // 1023.97 MiB rounds up to 1024.0, so the unit is chosen after rounding.
  assert.equal(formatLargeSize(Math.round(1023.97 * MIB)), '1.0 GB');
  assert.equal(formatLargeSize(1024 * MIB - 1), '1.0 GB');
  // Just clear of that, it is still megabytes.
  assert.equal(formatLargeSize(Math.round(1023.5 * MIB)), '1023.5 MB');
  assert.equal(formatLargeSize(1024 * MIB), '1.0 GB');
});

test('an unsupported file says so on its own line', () => {
  assert.equal(unsupportedFormatText('skp'), "stiko can't open .skp files yet.");
  assert.equal(unsupportedFormatText(''), "stiko can't open files with no extension yet.");
});

test('refusal copy never suggests compressing and never uses the retired words', () => {
  const sentences = [
    refusalSentence([fmt('a.skp')], 0),
    refusalSentence([fmt('a.skp')], 1),
    refusalSentence([fmt('a.skp'), fmt('b.xyz')], 0),
    refusalSentence([fmt('a.skp'), fmt('b.xyz')], 1),
    refusalSentence([big('a.glb')], 0),
    refusalSentence([big('a.glb')], 1),
    refusalSentence([fmt('a.skp'), big('b.stl')], 0),
    refusalSentence([fmt('a.skp'), big('b.stl')], 1),
  ].filter((s) => s !== null);
  assert.ok(sentences.length > 0);
  const all = [
    ...sentences,
    sizeRefusalText(150 * MIB),
    unsupportedFormatText('skp'),
    unsupportedFormatText(''),
  ];
  for (const s of all) {
    assert.doesNotMatch(s, /compress|zip|draco/i);
    assert.doesNotMatch(s, /version|portal/i);
  }
});

test("an admin's size refusal names the large formats and gives no export advice", () => {
  const admin = uploadLimitsFor('admin@example.com', 'admin@example.com', 'step,iges,brep');
  assert.equal(
    sizeRefusalText(600 * MIB, admin),
    '600.0 MB. STEP, IGES and BREP files can be up to 500 MB. Other 3D files can be up to 100 MB.'
  );
  const person = uploadLimitsFor('someone@example.com', 'admin@example.com', 'step,iges,brep');
  assert.equal(sizeRefusalText(150 * MIB, person), sizeRefusalText(150 * MIB));
});
