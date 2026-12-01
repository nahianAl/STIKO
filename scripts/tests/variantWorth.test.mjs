import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isVariantWorthStoring } from '../../lib/model/variantWorth.ts';

const counts = (o) => ({ primitives: 10, triangles: 1, lineIndices: 0, parts: 0, nodes: 1, bytes: 35_300_000, ...o });
const worth = (before, after) => isVariantWorthStoring({ before: counts(before), after: counts(after) });

test('a copy that is no smaller, no simpler and has no parts is not uploaded a second time', () => {
  assert.equal(worth({}, {}), false);
  assert.equal(worth({}, { bytes: 35_000_000, primitives: 9 }), false);
});

test('any one real gain keeps it', () => {
  assert.equal(worth({}, { bytes: 9_300_000 }), true);
  assert.equal(worth({ primitives: 7995 }, { primitives: 26 }), true);
  // Same bytes, same draw calls, but the parts panel needs the markers.
  assert.equal(worth({ parts: 12 }, { parts: 12 }), true);
});
