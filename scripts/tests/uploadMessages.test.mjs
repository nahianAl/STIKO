import { test } from 'node:test';
import assert from 'node:assert/strict';
import { notUploadedMessage, publishWithoutLabel, skippedMessage } from '../../lib/uploadMessages.ts';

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

test('skipping says nothing is published yet and what the choices are', () => {
  assert.equal(skippedMessage(1, 14), '1 file skipped. Nothing is published yet: add it back, or publish without it.');
  assert.match(skippedMessage(2, 3), /2 files skipped\. .*add them back, or publish without them\./);
  assert.equal(skippedMessage(2, 0), '2 files skipped. Add one back to continue.');
  assert.equal(publishWithoutLabel(1), 'Publish without 1 file');
  assert.equal(publishWithoutLabel(3), 'Publish without 3 files');
});
