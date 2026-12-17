import { test } from 'node:test';
import assert from 'node:assert/strict';
import { THREE, withLocalNames } from '../three_env.mjs';

/** FileLoader.load as a promise; also checks that a failure comes later, not during load(). */
function load(url, responseType = 'arraybuffer') {
  return new Promise((resolve, reject) => {
    let returned = false;
    new THREE.FileLoader().setResponseType(responseType).load(url, resolve, undefined, (err) => {
      assert.ok(returned, 'the failure comes after load() returns, as a failed fetch does');
      reject(err);
    });
    returned = true;
  });
}

test('FileLoader reads blob: and data: URLs; any other URL fails later through onError, unfetched', async () => {
  assert.deepEqual(new Uint8Array(await load('data:application/octet-stream;base64,AQID')), new Uint8Array([1, 2, 3]));
  assert.equal(await load('data:text/plain,a%20b', 'text'), 'a b');
  const url = URL.createObjectURL(new Blob([new Uint8Array([4, 5, 6])]));
  assert.deepEqual(new Uint8Array(await load(url)), new Uint8Array([4, 5, 6]));
  for (const other of ['tex.tga', '/textures/tex.tga', 'https://example.com/tex.tga']) await assert.rejects(load(other), other);
});

test('withLocalNames: elements match by local name inside it, and DOMParser is restored after, even on a throw', () => {
  const xml = '<model xmlns="http://a" xmlns:m="http://b"><m:colorgroup id="7"><m:color color="#FF0000"/></m:colorgroup></model>';
  const before = globalThis.DOMParser;
  const found = withLocalNames(() => {
    const doc = new DOMParser().parseFromString(xml, 'application/xml');
    return [doc.querySelectorAll('colorgroup color').length, doc.querySelector('colorgroup').getAttribute('id'), doc.querySelector('model').getAttribute('xmlns:m')];
  });
  assert.deepEqual(found, [1, '7', 'http://b']);
  assert.equal(globalThis.DOMParser, before);
  assert.throws(() => withLocalNames(() => { throw new Error('inside'); }), /inside/);
  assert.equal(globalThis.DOMParser, before);
});
