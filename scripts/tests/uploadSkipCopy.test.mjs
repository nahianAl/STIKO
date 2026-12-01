import { test } from 'node:test';
import assert from 'node:assert/strict';
import { publishWithoutLabel, skippedMessage } from '../../lib/uploadMessages.ts';

test('skipping says nothing is published yet and what the choices are', () => {
  assert.equal(skippedMessage(1, 14), '1 file skipped. Nothing is published yet: add it back, or publish without it.');
  assert.match(skippedMessage(2, 3), /2 files skipped\. .*add them back, or publish without them\./);
  assert.equal(skippedMessage(2, 0), '2 files skipped. Add one back to continue.');
  assert.equal(publishWithoutLabel(1), 'Publish without 1 file');
  assert.equal(publishWithoutLabel(3), 'Publish without 3 files');
});
