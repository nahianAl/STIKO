import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { DEMO_COUNT, DEMO_CREDITS, DEMO_FILES, DEMO_PREFIX } from '../../lib/walkthrough/demoFiles.ts';
import { isCadFilename } from '../../lib/cadConversion.ts';
import { extensionOf } from '../../lib/fileFormats.ts';

const ext = (s) => s.slice(s.lastIndexOf('.')).toLowerCase();

test('nine demo files with unique ids and names', () => {
  assert.equal(DEMO_COUNT, 9);
  assert.equal(new Set(DEMO_FILES.map((f) => f.id)).size, DEMO_COUNT);
  assert.equal(new Set(DEMO_FILES.map((f) => f.name)).size, DEMO_COUNT);
});

test('the first file is a GLB, which the viewer opens at once', () => {
  assert.equal(extensionOf(DEMO_FILES[0].name), 'glb');
  assert.equal(DEMO_FILES[0].contentType, 'model/gltf-binary');
});

test('there is a PDF for the fallback when a model fails', () => {
  assert.ok(DEMO_FILES.some((f) => /\.pdf$/i.test(f.name) && f.contentType === 'application/pdf'));
});

test('every source key sits under the demo prefix and keeps its display name’s extension', () => {
  for (const f of DEMO_FILES) {
    assert.ok(f.sourceKey.startsWith(DEMO_PREFIX), f.sourceKey);
    assert.equal(ext(f.sourceKey), ext(f.name), f.name);
  }
});

test('every native CAD part ships its ready-made GLB beside it, and nothing else has one', () => {
  for (const f of DEMO_FILES) {
    if (isCadFilename(f.name)) {
      // Without it the viewer would send the part to the CAD worker for every new owner.
      assert.equal(f.convertedSourceKey, `${f.sourceKey}.glb`, f.name);
    } else {
      assert.equal(f.convertedSourceKey, undefined, f.name);
    }
  }
  assert.ok(DEMO_FILES.some((f) => isCadFilename(f.name)), 'the set includes a SolidWorks part');
});

test('every demo file has a thumbnail', () => {
  for (const f of DEMO_FILES) {
    const thumb = path.join(process.cwd(), 'components/walkthrough/demo-thumbs', `${f.id}.jpg`);
    assert.ok(existsSync(thumb), thumb);
  }
});

test('credits link out over https', () => {
  assert.ok(DEMO_CREDITS.length > 0);
  for (const c of DEMO_CREDITS) assert.match(c.href, /^https:\/\//, c.text);
});
