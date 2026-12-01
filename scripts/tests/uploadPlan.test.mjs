import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MAX_PARTS, MIN_PART_SIZE, MULTIPART_THRESHOLD, missingParts, partRange, planParts } from '../../lib/uploadPlan.ts';

const MIB = 1024 * 1024;

test('small files go up in one PUT', () => {
  assert.equal(planParts(0), null);
  assert.equal(planParts(MULTIPART_THRESHOLD), null);
  assert.equal(planParts(Number.NaN), null);
});

test('the parts cover the file exactly, with no gap and no overlap', () => {
  for (const size of [MULTIPART_THRESHOLD + 1, 24 * MIB, 104_983_967, 4 * 1024 * MIB, 6000 * MIB + 5]) {
    const plan = planParts(size);
    assert.ok(plan.partCount <= MAX_PARTS, `${size}`);
    assert.ok(plan.partSize >= MIN_PART_SIZE);
    let at = 0;
    for (let n = 1; n <= plan.partCount; n++) {
      const { start, end } = partRange(n, plan.partSize, size);
      assert.equal(start, at);
      assert.ok(end > start, `part ${n} of ${size} is empty`);
      // R2: every part but the last must be the same size.
      if (n < plan.partCount) assert.equal(end - start, plan.partSize);
      at = end;
    }
    assert.equal(at, size);
  }
});

test('the 100 MB file that got stuck is 13 parts, so a drop costs 8 MB and not 100', () => {
  assert.deepEqual(planParts(104_983_967), { partSize: 8 * MIB, partCount: 13 });
});

test('a part that is absent or the wrong size is missing', () => {
  const size = 20 * MIB;
  const ok = [1, 2].map((partNumber) => ({ partNumber, size: 8 * MIB, etag: 'x' }));
  assert.deepEqual(missingParts([...ok, { partNumber: 3, size: 4 * MIB, etag: 'x' }], size), []);
  assert.deepEqual(missingParts(ok, size), [3]);
  assert.deepEqual(missingParts([...ok, { partNumber: 3, size: 4 * MIB - 1, etag: 'x' }], size), [3]);
  assert.deepEqual(missingParts([], size), [1, 2, 3]);
});
