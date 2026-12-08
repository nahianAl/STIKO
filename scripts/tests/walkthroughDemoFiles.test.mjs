import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEMO_COUNT, DEMO_FILES, DEMO_PREFIX } from '../../lib/walkthrough/demoFiles.ts';

test('four demo files, one of each kind, the model first', () => {
  assert.equal(DEMO_COUNT, 4);
  assert.deepEqual(DEMO_FILES.map((f) => f.id), ['model', 'pdf', 'image', 'video']);
});

test('every source key sits under the demo prefix and keeps its display name’s extension', () => {
  for (const f of DEMO_FILES) {
    assert.ok(f.sourceKey.startsWith(DEMO_PREFIX), f.sourceKey);
    const ext = (s) => s.slice(s.lastIndexOf('.')).toLowerCase();
    assert.equal(ext(f.sourceKey), ext(f.name), f.name);
  }
});

test('content types match the kinds', () => {
  const types = Object.fromEntries(DEMO_FILES.map((f) => [f.id, f.contentType]));
  assert.deepEqual(types, { model: 'model/gltf-binary', pdf: 'application/pdf', image: 'image/png', video: 'video/mp4' });
});
