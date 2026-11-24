import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  notUploadedMessage, refusalSentence, formatLargeSize, sizeRefusalText, unsupportedFormatText,
} from '../../lib/uploadMessages.ts';

test('a batch stopped by a full plan says storage is full and how to recover', () => {
  const msg = notUploadedMessage(true);
  assert.match(msg, /Storage is full/);
  assert.match(msg, /Upgrade or free up space/);
});

test('any other left-behind file keeps the generic retry copy', () => {
  const msg = notUploadedMessage(false);
  assert.match(msg, /Some files didn’t upload/);
  assert.match(msg, /nothing is published until they all land/);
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

test('format-only refusals keep the sentence the notice has always shown', () => {
  assert.equal(refusalSentence([fmt('a.skp')]), "stiko can't open this format yet. Everything else was added.");
  assert.equal(
    refusalSentence([fmt('a.skp'), fmt('b.xyz')]),
    "stiko can't open these formats yet. Everything else was added."
  );
});

test('once any file is refused for size, each line gives its own reason', () => {
  assert.equal(refusalSentence([big('a.glb')]), 'Everything else was added.');
  assert.equal(refusalSentence([fmt('a.skp'), big('b.stl')]), 'Everything else was added.');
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

test('an unsupported file says so on its own line', () => {
  assert.equal(unsupportedFormatText('skp'), "stiko can't open .skp files yet.");
  assert.equal(unsupportedFormatText(''), "stiko can't open files with no extension yet.");
});

test('refusal copy never suggests compressing and never uses the retired words', () => {
  const all = [
    refusalSentence([fmt('a.skp')]),
    refusalSentence([big('a.glb')]),
    sizeRefusalText(150 * MIB),
    unsupportedFormatText('skp'),
  ];
  for (const s of all) {
    assert.doesNotMatch(s, /compress|zip|draco/i);
    assert.doesNotMatch(s, /version|portal/i);
  }
});
