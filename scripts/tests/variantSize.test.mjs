import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isAcceptableVariantSize } from '../../lib/model/variantSize.ts';

test('a copy may be a little larger than the original, never a way around the size limits', () => {
  const original = 35_300_000;
  assert.equal(isAcceptableVariantSize(9_300_000, original), true);
  assert.equal(isAcceptableVariantSize(original + 1000, original), true);
  assert.equal(isAcceptableVariantSize(500_000_000, 1000), false);
  for (const bad of [0, -1, 1.5, '10', null, undefined, NaN]) assert.equal(isAcceptableVariantSize(bad, original), false);
});
