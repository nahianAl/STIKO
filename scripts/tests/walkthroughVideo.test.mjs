import { test } from 'node:test';
import assert from 'node:assert/strict';
import { embedUrlFor, safeVideoUrl } from '../../lib/walkthrough/video.ts';

test('the configured link must be https', () => {
  assert.equal(safeVideoUrl(' https://www.loom.com/share/abc '), 'https://www.loom.com/share/abc');
  assert.equal(safeVideoUrl('http://www.loom.com/share/abc'), null);
  assert.equal(safeVideoUrl('javascript:alert(1)'), null);
  assert.equal(safeVideoUrl('not a url'), null);
  assert.equal(safeVideoUrl(undefined), null);
  assert.equal(safeVideoUrl(''), null);
});

test('YouTube watch, short, embed and youtu.be links play without cookies', () => {
  const want = 'https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ';
  assert.equal(embedUrlFor('https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=10'), want);
  assert.equal(embedUrlFor('https://youtu.be/dQw4w9WgXcQ'), want);
  assert.equal(embedUrlFor('https://www.youtube.com/shorts/dQw4w9WgXcQ'), want);
  assert.equal(embedUrlFor('https://m.youtube.com/watch?v=dQw4w9WgXcQ'), want);
});

test('Loom share links embed', () => {
  assert.equal(embedUrlFor('https://www.loom.com/share/0a1b2c3d4e'), 'https://www.loom.com/embed/0a1b2c3d4e');
});

test('Vimeo links embed, keeping a private link’s hash', () => {
  assert.equal(embedUrlFor('https://vimeo.com/123456'), 'https://player.vimeo.com/video/123456');
  assert.equal(embedUrlFor('https://vimeo.com/123456/abcdef12'), 'https://player.vimeo.com/video/123456?h=abcdef12');
  assert.equal(embedUrlFor('https://player.vimeo.com/video/123456'), 'https://player.vimeo.com/video/123456');
});

test('anything else opens in a new tab instead', () => {
  assert.equal(embedUrlFor('https://example.com/how-to.mp4'), null);
  assert.equal(embedUrlFor('https://www.youtube.com/watch?v=%3Cscript%3E'), null);
  assert.equal(embedUrlFor('nonsense'), null);
});

test('Vimeo keeps an unlisted video\'s private key in every link form', () => {
  const want = 'https://player.vimeo.com/video/76979871?h=8272103f6e';
  assert.equal(embedUrlFor('https://vimeo.com/76979871/8272103f6e'), want);
  assert.equal(embedUrlFor('https://vimeo.com/76979871?h=8272103f6e'), want);
  assert.equal(embedUrlFor('https://player.vimeo.com/video/76979871?h=8272103f6e'), want);
  assert.equal(embedUrlFor('https://player.vimeo.com/video/76979871?h=bad"key'), 'https://player.vimeo.com/video/76979871');
});

test('look-alike hosts never reach the player', () => {
  for (const link of ['https://youtube.com.evil.com/watch?v=abc', 'https://youtube.com@evil.com/watch?v=abc', 'https://evil.com/youtu.be/abc', 'javascript:alert(1)']) {
    assert.equal(embedUrlFor(link), null, link);
  }
});
