import { test } from 'node:test';
import assert from 'node:assert/strict';
import { UploadFailure, apiFailure, asUploadFailure, failureMessage, storageFailure } from '../../lib/uploadFailure.ts';

test('storage answers map to the reason a retry would cure', () => {
  assert.equal(storageFailure(403).reason, 'expired');
  assert.equal(storageFailure(404).reason, 'expired');
  assert.equal(storageFailure(503).reason, 'storage_error');
  assert.equal(storageFailure(429).reason, 'storage_error');
  assert.equal(storageFailure(400).reason, 'storage_refused');
});

test('api answers say what the person can do about them', () => {
  assert.equal(apiFailure(401).reason, 'signed_out');
  assert.equal(apiFailure(403).reason, 'no_permission');
  assert.equal(apiFailure(404).reason, 'gone');
  assert.equal(apiFailure(413).reason, 'too_large');
  assert.equal(apiFailure(500).reason, 'server');
});

test('being offline outranks "the connection dropped"', () => {
  assert.equal(asUploadFailure(new UploadFailure('network'), false).reason, 'offline');
  assert.equal(asUploadFailure(new UploadFailure('network'), true).reason, 'network');
  assert.equal(asUploadFailure(new TypeError('Failed to fetch'), false).reason, 'offline');
  // A refusal from storage is a refusal whatever the network is doing now.
  assert.equal(asUploadFailure(new UploadFailure('expired', 403), false).reason, 'expired');
});

test('a file that moved on disk is named as such', () => {
  assert.equal(asUploadFailure(Object.assign(new Error('x'), { name: 'NotReadableError' }), true).reason, 'file_unreadable');
});

test('every reason has its own copy, and none of it uses a retired word', () => {
  const reasons = ['offline', 'network', 'stalled', 'expired', 'storage_refused', 'storage_error', 'file_unreadable', 'signed_out', 'no_permission', 'gone', 'too_large', 'server', 'unknown'];
  assert.equal(new Set(reasons.map(failureMessage)).size, reasons.length);
  for (const r of reasons) assert.doesNotMatch(failureMessage(r), /version|portal/i);
});
