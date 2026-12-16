// Lets three.js's own loaders run under Node, so a server viewing copy is built from exactly the scene
// the browser's loader builds. Only what the loaders touch is stubbed:
//  - images are never decoded: ImageLoader hands back a record of the URL, and the copy writer stores
//    the ORIGINAL image bytes (blob:, data:) untouched;
//  - DOMParser (3MF and COLLADA parse XML with it) comes from linkedom, loaded the first time a loader
//    asks, so the other formats never need it.
import { resolveObjectURL } from 'node:buffer';
import { createRequire } from 'node:module';
import * as THREE from 'three';

const require = createRequire(import.meta.url);

globalThis.self ??= globalThis;
globalThis.window ??= globalThis;
if (!('DOMParser' in globalThis)) {
  let DOMParser;
  // linkedom, not xmldom: 3MFLoader needs querySelectorAll, which xmldom lacks.
  Object.defineProperty(globalThis, 'DOMParser', {
    configurable: true,
    get: () => (DOMParser ??= require('linkedom').DOMParser),
  });
}

THREE.ImageLoader.prototype.load = function (url, onLoad) {
  const image = { __src: this.path && !/^(blob:|data:)/.test(url) ? this.path + url : url, width: 1, height: 1 };
  if (onLoad) queueMicrotask(() => onLoad(image));
  return image;
};
// FBX may also go through ImageBitmapLoader when createImageBitmap exists; it does not under Node.

/** The original bytes of an image a loader referenced, or null when it pointed outside the file. */
export async function imageBytes(image) {
  const src = image?.__src;
  if (!src) return null;
  if (src.startsWith('blob:')) {
    const blob = resolveObjectURL(src);
    if (!blob) return null;
    const bytes = new Uint8Array(await blob.arrayBuffer());
    return { bytes, mime: blob.type || sniff(bytes) };
  }
  if (src.startsWith('data:')) {
    const comma = src.indexOf(',');
    const head = src.slice(0, comma);
    const data = src.slice(comma + 1);
    const bytes = new Uint8Array(head.endsWith(';base64') ? Buffer.from(data, 'base64') : Buffer.from(decodeURIComponent(data)));
    return { bytes, mime: head.slice(5).split(';')[0] || sniff(bytes) };
  }
  return null; // a file next to the original: a single-file upload never has it, in the browser or here
}

function sniff(bytes) {
  if (bytes[0] === 0x89 && bytes[1] === 0x50) return 'image/png';
  if (bytes[0] === 0xff && bytes[1] === 0xd8) return 'image/jpeg';
  return 'application/octet-stream';
}

export { THREE };
