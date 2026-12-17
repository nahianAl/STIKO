// Lets three.js's own loaders run under Node, so a server viewing copy is built from exactly the scene
// the browser's loader builds. Only what the loaders touch is stubbed:
//  - images are never decoded: ImageLoader hands back a record of the URL, and the copy writer stores
//    the ORIGINAL image bytes (blob:, data:) untouched;
//  - FileLoader reads only blob: and data: URLs, bytes from the file itself; any other URL fails later,
//    through onError, as a browser's fetch of a file that was never uploaded fails;
//  - DOMParser (3MF and COLLADA parse XML with it) comes from linkedom, loaded the first time a loader
//    asks, so the other formats never need it. withLocalNames() matches a 3MF's elements as a browser does.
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
  const src = this.path && !/^(blob:|data:)/.test(url) ? this.path + url : url;
  // A blob's bytes are held from the start: ThreeMFLoader revokes its blob URL as soon as the image loads.
  const image = { __src: src, __blob: src.startsWith('blob:') ? resolveObjectURL(src) : undefined, width: 1, height: 1 };
  if (onLoad) queueMicrotask(() => onLoad(image));
  return image;
};
// The source loaders here read images through TextureLoader and so this ImageLoader. GLTFLoader, which
// opens the copy (load_copy.mjs), would use ImageBitmapLoader where createImageBitmap exists; Node has none.

// Under Node, three's FileLoader throws at once on a relative URL (`new Request('tex.tga')`), which aborts
// the whole read, and would fetch an absolute one. A browser opens the file, and only that texture's fetch
// fails, later. (ColladaLoader reads .tga textures through FileLoader.)
THREE.FileLoader.prototype.load = function (url = '', onLoad, onProgress, onError) {
  const src = this.manager.resolveURL(this.path !== undefined ? this.path + url : url);
  const blob = src.startsWith('blob:') ? resolveObjectURL(src) : undefined;
  const { responseType, mimeType } = this;
  this.manager.itemStart(src);
  sourceBytes(src, blob)
    .then((found) => {
      if (!found) throw new Error('THREE.FileLoader: only the uploaded file itself can be read');
      return response(found, responseType, mimeType);
    })
    .then(
      (data) => onLoad?.(data),
      (err) => {
        onError?.(err);
        this.manager.itemError(src);
      },
    )
    .catch((err) => {
      // A callback threw: a browser reports it in the console and goes on, where Node would end the process.
      console.error(err);
      this.manager.itemError(src);
    })
    .finally(() => this.manager.itemEnd(src));
};

/** FileLoader's result for its responseType, as it builds it from a fetch's Response. */
function response({ bytes, type }, responseType, mimeType) {
  switch (responseType) {
    case 'arraybuffer': return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
    case 'blob': return new Blob([bytes], { type });
    case 'json': return JSON.parse(new TextDecoder().decode(bytes));
    case 'document': return new DOMParser().parseFromString(new TextDecoder().decode(bytes), mimeType);
    default: return new TextDecoder(/charset="?([^;"\s]*)"?/i.exec(mimeType ?? '')?.[1]?.toLowerCase() || 'utf-8').decode(bytes);
  }
}

/** The bytes and type a blob: or data: URL holds, or null: another URL, or a blob already let go. */
async function sourceBytes(src, blob) {
  if (src.startsWith('blob:')) {
    blob ??= resolveObjectURL(src);
    return blob ? { bytes: new Uint8Array(await blob.arrayBuffer()), type: blob.type } : null;
  }
  if (src.startsWith('data:')) {
    const comma = src.indexOf(',');
    const head = src.slice(0, comma);
    const data = src.slice(comma + 1);
    const bytes = new Uint8Array(head.endsWith(';base64') ? Buffer.from(data, 'base64') : Buffer.from(decodeURIComponent(data)));
    return { bytes, type: head.slice(5).split(';')[0] };
  }
  return null;
}

/** The original bytes of an image a loader referenced, or null when it pointed outside the file. */
export async function imageBytes(image) {
  const src = image?.__src;
  if (!src) return null;
  // null for a file next to the original: a single-file upload never has it, in the browser or here
  const found = await sourceBytes(src, image.__blob);
  return found && { bytes: found.bytes, mime: found.type || sniff(found.bytes) };
}

function sniff(bytes) {
  if (bytes[0] === 0x89 && bytes[1] === 0x50) return 'image/png';
  if (bytes[0] === 0xff && bytes[1] === 0xd8) return 'image/jpeg';
  return 'application/octet-stream';
}

// An element's namespace prefix in a start or end tag (<m:colorgroup>, </m:colorgroup>). Text and attribute
// values cannot hold a '<', so only tags match (and, harmlessly, tag-like text inside comments or CDATA).
const ELEMENT_PREFIX = /<(\/?)[^\s<>/!?:="']+:(?=[^\s<>/:])/g;

/**
 * An attribute value as a browser's XML parser hands it over (XML 1.0, sections 2.11 and 3.3.3): a line end
 * (CR LF, or a lone CR) and every tab, line feed or carriage return reads as one space. linkedom keeps them,
 * so ThreeMFLoader's split(' ') of a transform written with tabs or across lines would read other numbers
 * than a browser's. The streaming 3MF reader (threemf_stream.mjs) uses this too.
 */
export const normalizeAttributeValue = (value) => value.replace(/\r\n|[\t\n\r]/g, ' ');

// Is there a quoted value holding a tab, line feed or carriage return? A quick test first: most files have none.
const SPACED_VALUE = /=\s*(?:"[^"<]*[\t\n\r]|'[^'<]*[\t\n\r])/;
// A start tag, quoted values and all: a value never holds a '<', but may hold a '>'.
const START_TAG = /<[^\s<>/!?][^<>"']*(?:(?:"[^"<]*"|'[^'<]*')[^<>"']*)*>/g;
const QUOTED = /"[^"]*"|'[^']*'/g;

/** XML text with every attribute value normalized as a browser's parser normalizes it (normalizeAttributeValue). */
function normalizeAttributes(text) {
  if (!SPACED_VALUE.test(text)) return text;
  return text.replace(START_TAG, (tag) => (/[\t\n\r]/.test(tag) ? tag.replace(QUOTED, normalizeAttributeValue) : tag));
}

/**
 * Runs fn (synchronous) with a DOMParser that matches elements by local name, as a browser's does:
 * Chrome's querySelectorAll('colorgroup') finds <m:colorgroup>, linkedom's does not, so under linkedom
 * alone ThreeMFLoader drops every mesh coloured or textured through the usual m: prefix. The prefixes
 * are taken off the element names before parsing; attributes keep theirs, as getAttribute needs them.
 * Attribute values are normalized as a browser's parser normalizes them (normalizeAttributeValue).
 * For 3MF only: ColladaLoader matches by nodeName, and there a browser keeps the prefix too.
 */
export function withLocalNames(fn) {
  const own = Object.getOwnPropertyDescriptor(globalThis, 'DOMParser');
  const Parser = globalThis.DOMParser;
  class LocalNameDOMParser {
    parseFromString(text, type) {
      return new Parser().parseFromString(normalizeAttributes(text.replace(ELEMENT_PREFIX, '<$1')), type);
    }
  }
  Object.defineProperty(globalThis, 'DOMParser', { configurable: true, writable: true, value: LocalNameDOMParser });
  try {
    return fn();
  } finally {
    if (own) Object.defineProperty(globalThis, 'DOMParser', own);
    else delete globalThis.DOMParser;
  }
}

export { THREE };
