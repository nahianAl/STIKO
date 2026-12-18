// Streaming 3MF reader that builds the SAME three.js tree as three's ThreeMFLoader (r169) for the
// cases it covers, without a DOM: the model XML of a 1 GB 3MF is ~5 GB once inflated, which no
// DOMParser (browser or linkedom) can hold. The zip entry is inflated in chunks and scanned tag by tag;
// threemf_build.mjs then builds the scene from what was read, through the loader's own steps.
//
// Covered, exactly as ThreeMFLoader does them: objects with meshes, object names, components with
// transforms (buildComposite), build items with transforms (build), and the 3MF Materials and Properties
// elements the loader reads: base materials with their metallic display properties, colour groups, and
// textures (texture2d and texture2dgroup, the image found through the model's relationships). An object's
// triangles are grouped by resource (a triangle's pid, else its object's, else 'default': analyzeObject),
// each group making the loader's meshes. A package or model that ThreeMFLoader would not read this way
// (several model parts, no relationships, no build, ...), would throw on (a colour with no color, a base
// with no displaycolor, ...), or would read through an accident of its own (an image it cannot find, a
// name like 'constructor'), is reported as unsupported: read_mesh.mjs then hands the file to ThreeMFLoader,
// which reads it or rejects it.
//
// Elements are matched by local name (<m:colorgroup> is a colorgroup), as a browser's querySelectorAll
// matches them for ThreeMFLoader. Attributes are read as getAttribute returns them: in either quote
// style, with any space around '=', and a '>' inside a quoted value is part of the value. Values come as a
// browser's XML parser hands them over: their literal tabs and line ends read as spaces
// (normalizeAttributeValue), and then character references and the five predefined entities are replaced
// (decodeReferences), so '&#9;' is a real tab. Any other reference ('&foo;', '&#0;', a lone '&') makes the
// file one a browser cannot parse, and the reader declines it; so does a DOCTYPE (it can define entities).
// Both are checked in the model and in each relationships part. Text between tags is not read, so not
// checked. A vertex or triangle outside a mesh (a slice stack's, an extension's) is
// ignored, as ThreeMFLoader, which reads only a mesh's 'vertices vertex' and 'triangles triangle', ignores it.
//
// Memory: a triangle's data goes into typed arrays that grow (Grow): its vertex indices, its p1–p3 with
// a flag for each one present, and its pid as a place in a table of the distinct pid strings (at most
// MAX_PIDS of them). Nothing is ever kept as one JS object or Map entry per triangle or per vertex.
import { openSync, readSync, closeSync } from 'node:fs';
import { Unzip, UnzipInflate, UnzipPassThrough } from 'fflate';
import { THREE, normalizeAttributeValue } from './three_env.mjs';
import { Decline, buildScene } from './threemf_build.mjs';

/** More distinct pid strings than this in one file, and the reader declines it: the table stays small. */
export const MAX_PIDS = 65536;

/**
 * A typed array that grows. Places never set read as 0. It starts small (`initial` places, at least 1: room()
 * doubles, and 0 doubled stays 0): a resource group's buffer lives to the end of the read, and a mesh makes
 * several, so a big first buffer for each costs a file with many groups or objects gigabytes. Doubling makes
 * the starting size irrelevant for a big buffer.
 */
export class Grow {
  constructor(T, initial = 1 << 8) { this.T = T; this.a = new T(initial); this.n = 0; }
  room(n) {
    if (n <= this.a.length) return;
    let size = this.a.length * 2;
    while (size < n) size *= 2;
    const b = new this.T(size);
    b.set(this.a);
    this.a = b;
  }
  push2(x, y) {
    this.room(this.n + 2);
    this.a[this.n++] = x; this.a[this.n++] = y;
  }
  push3(x, y, z) {
    this.room(this.n + 3);
    this.a[this.n++] = x; this.a[this.n++] = y; this.a[this.n++] = z;
  }
  /** a[i] = x; the places skipped to reach i stay 0. */
  set(i, x) {
    this.room(i + 1);
    this.a[i] = x;
    if (i >= this.n) this.n = i + 1;
  }
  /** The first `length` values, 0 past the last one set. */
  done(length = this.n) {
    this.room(length);
    return this.a.slice(0, length);
  }
}

function parseTransform(transform) {
  const t = transform.split(' ').map((s) => parseFloat(s)); // ThreeMFLoader: split(' ') + parseFloat
  const m = new THREE.Matrix4();
  m.set(t[0], t[3], t[6], t[9], t[1], t[4], t[7], t[10], t[2], t[5], t[8], t[11], 0, 0, 0, 1);
  return m;
}

// ThreeMFLoader's own tests of the zip's entry names, tried in this order.
const RELS_PART = /_rels\/.rels$/;
const MODEL_RELS_PART = /3D\/_rels\/.*\.model\.rels$/;
export const MODEL_PART = /^3D\/.*\.model$/;
const TEXTURE_PART = /^3D\/Textures?\/.*/;

const isSpace = (c) => c === 32 || c === 9 || c === 10 || c === 13;
const SPACED = /[\t\n\r]/;
const GT = 62, SLASH = 47, EQ = 61, DQ = 34, SQ = 39, BANG = 33, QUERY = 63;

// The entities XML itself defines. A 3MF can define no others: a DOCTYPE is declined.
const PREDEFINED = new Map([['lt', '<'], ['gt', '>'], ['amp', '&'], ['quot', '"'], ['apos', "'"]]);
const DECIMAL = /^#[0-9]+$/;
const HEX = /^#x[0-9a-fA-F]+$/;
/** Is c a character XML allows (its Char production)? A reference to any other is not well-formed. */
const isXmlChar = (c) => c === 0x9 || c === 0xa || c === 0xd || (c >= 0x20 && c <= 0xd7ff) || (c >= 0xe000 && c <= 0xfffd) || (c >= 0x10000 && c <= 0x10ffff);

/**
 * An attribute value with its references replaced, as a browser's XML parser replaces them: the five
 * predefined entities (&lt; &gt; &amp; &quot; &apos;) and character references (&#NNN; and &#xHHH;) to a
 * character XML allows. null for anything else ('&foo;', '&AMP;', '&#0;', '&#X41;', a lone '&'): a
 * browser's parser rejects the whole file as not well-formed. What a reference gives is not read again
 * ('&amp;lt;' is '&lt;').
 */
export function decodeReferences(value) {
  let out = '';
  let from = 0;
  for (let amp = value.indexOf('&'); amp >= 0; amp = value.indexOf('&', from)) {
    const semi = value.indexOf(';', amp + 1);
    if (semi < 0) return null;
    const ref = value.slice(amp + 1, semi);
    let text;
    if (DECIMAL.test(ref) || HEX.test(ref)) {
      const code = ref[1] === 'x' ? parseInt(ref.slice(2), 16) : parseInt(ref.slice(1), 10);
      if (!isXmlChar(code)) return null;
      text = String.fromCodePoint(code);
    } else {
      text = PREDEFINED.get(ref);
      if (text === undefined) return null;
    }
    out += value.slice(from, amp) + text;
    from = semi + 1;
  }
  return out + value.slice(from);
}

/**
 * XML markup, tag by tag. feed(text) reads every complete piece of markup in text, and returns the index of
 * the first one that runs past its end (to carry into the next chunk) or text.length. For each start or end
 * tag it calls onTag(name, close, empty), with name stripped of its prefix, and empty true for a tag that
 * closes itself (<x/>, which has no end tag); the tag's attributes are then in keys / values (count of
 * them). Comments, CDATA sections and processing instructions are skipped; declarations
 * (<!DOCTYPE ...>) are skipped and counted. Attribute values are as a browser's XML parser hands them
 * over (see the top); a value with a reference it would reject is counted in malformed, and kept as written.
 */
class TagScanner {
  constructor(onTag) { this.onTag = onTag; this.keys = []; this.values = []; this.count = 0; this.declarations = 0; this.malformed = 0; }

  feed(text) {
    let i = 0;
    for (;;) {
      const lt = text.indexOf('<', i);
      if (lt < 0) return text.length;
      const end = this.markup(text, lt);
      if (end < 0) return lt;
      i = end + 1;
    }
  }

  /** The value of an attribute of the current tag, or undefined. */
  get(key) {
    for (let k = 0; k < this.count; k++) if (this.keys[k] === key) return this.values[k];
    return undefined;
  }

  /** Reads the markup at lt; returns the index of its last character, or -1 if it is not all in text. */
  markup(text, lt) {
    const first = text.charCodeAt(lt + 1);
    if (first === BANG) {
      if (text.startsWith('<!--', lt)) return closer(text, '-->', lt + 4);
      if (text.startsWith('<![CDATA[', lt)) return closer(text, ']]>', lt + 9);
      if (text.length - lt < 9) return -1; // too short yet to tell which
      const end = closer(text, '>', lt + 2);
      if (end >= 0) this.declarations++;
      return end;
    }
    if (first === QUERY) return closer(text, '?>', lt + 2);
    const close = first === SLASH;
    const start = close ? lt + 2 : lt + 1;
    let i = start;
    let c = text.charCodeAt(i);
    while (i < text.length && !isSpace(c) && c !== SLASH && c !== GT) c = text.charCodeAt(++i);
    if (i >= text.length) return -1;
    const end = this.attributes(text, i);
    if (end < 0) return -1;
    let name = text.slice(start, i);
    const colon = name.indexOf(':');
    if (colon >= 0) name = name.slice(colon + 1);
    this.onTag(name, close, !close && text.charCodeAt(end - 1) === SLASH);
    return end;
  }

  /** Reads the attributes from i into keys / values; returns the index of the tag's '>', or -1. */
  attributes(text, i) {
    const n = text.length;
    this.count = 0;
    for (;;) {
      let c = text.charCodeAt(i);
      while (isSpace(c)) c = text.charCodeAt(++i);
      if (c === GT) return i;
      if (i >= n) return -1;
      if (c === SLASH) { i++; continue; }
      const k0 = i;
      while (i < n && c !== EQ && c !== GT && c !== SLASH && !isSpace(c)) c = text.charCodeAt(++i);
      const k1 = i;
      while (isSpace(c)) c = text.charCodeAt(++i);
      if (c !== EQ) { if (i >= n) return -1; continue; } // a name with no value: not XML, skipped
      c = text.charCodeAt(++i);
      while (isSpace(c)) c = text.charCodeAt(++i);
      if (c !== DQ && c !== SQ) { if (i >= n) return -1; continue; } // an unquoted value: not XML, skipped
      const v1 = text.indexOf(c === DQ ? '"' : "'", i + 1);
      if (v1 < 0) return -1;
      this.keys[this.count] = text.slice(k0, k1);
      // As a browser's parser: literal tabs and line ends become spaces first, then references are replaced
      // (so '&#9;' stays a tab). Only a value with an '&' is decoded.
      let value = text.slice(i + 1, v1);
      if (SPACED.test(value)) value = normalizeAttributeValue(value);
      if (value.includes('&')) {
        const decoded = decodeReferences(value);
        if (decoded === null) this.malformed++;
        else value = decoded;
      }
      this.values[this.count++] = value;
      i = v1 + 1;
    }
  }
}

function closer(text, token, from) {
  const at = text.indexOf(token, from);
  return at < 0 ? -1 : at + token.length - 1;
}

/** Why the reader declines a file with a reference a browser's XML parser would reject (see decodeReferences). */
const MALFORMED_REFERENCE = 'an undefined or malformed entity reference';

/**
 * The Target of each Relationship in a relationships part given as its chunks (undefined for one with no
 * Target), read as the model is: by local name, attributes decoded as a browser decodes them. A DOCTYPE or a
 * reference a browser would reject in the part is added to unsupported, as the model part's are.
 */
function relationshipTargets(chunks, unsupported) {
  const targets = [];
  const rels = new TagScanner((name, close) => { if (!close && name === 'Relationship') targets.push(rels.get('Target')); });
  rels.feed(new TextDecoder().decode(Buffer.concat(chunks)));
  if (rels.declarations) unsupported.add('a DOCTYPE');
  if (rels.malformed) unsupported.add(MALFORMED_REFERENCE);
  return targets;
}

/**
 * Reads the 3MF at `path`. It is read from the file `readBytes` at a time (at least 1; 1 MiB by default): fflate
 * hands a model part's inflater everything one read holds, which then comes back as one chunk and one string, so a
 * big read would make a big string (and, for a part that compresses well, an impossible one). Tests use tiny sizes
 * to cut the markup and the characters of the model in every place.
 */
export function read3mf(path, { readBytes = 1 << 20 } = {}) {
  const objects = new Map(); // id -> { id, name, pid, pindex, mesh, components, hasComponents }
  const build = [];
  const unsupported = new Set();
  let cur = null, inBuild = false;
  // The mesh being read: vertices, triangles' v1 v2 v3, and (made at the first triangle that needs them)
  // their p1–p3 flags and values and their pids.
  let verts = null, tris = null, flags = null, props = null, tpids = null;
  const seen = { model: 0, resources: 0, build: 0 };

  // The resource groups, by id as ThreeMFLoader keys them (getAttribute's null as 'null'): a later group with
  // the same id replaces the earlier one, as the loader's plain-object assignment does. Only groups inside
  // <resources> count (parseResourcesNode). `group` is the one whose children are being read.
  const resources = {
    colorgroup: new Map(), basematerials: new Map(), pbmetallicdisplayproperties: new Map(), texture2d: new Map(), texture2dgroup: new Map(),
  };
  let inResources = false;
  let group = null;
  const openGroup = (kind, record, empty) => {
    const id = String(tags.get('id') ?? null);
    if (id in Object.prototype) unsupported.add('a resource name that is also a built-in property name');
    if (group) unsupported.add('a resource group inside another');
    resources[kind].set(id, record);
    if (!empty) group = { kind, record };
  };

  // Each distinct pid string, triangles' and objects', once: a triangle keeps its place here.
  const pids = [];
  const pidPlace = new Map();
  const pidOf = (pid) => {
    let k = pidPlace.get(pid);
    if (k === undefined) {
      // ThreeMFLoader looks a pid up in plain objects, where 'constructor' or '__proto__' finds a built-in.
      if (pid in Object.prototype) unsupported.add('a resource name that is also a built-in property name');
      if (pids.length === MAX_PIDS) {
        unsupported.add(`more than ${MAX_PIDS} distinct pids`);
        return 0; // the file is declined: nothing is built from this
      }
      k = pids.length;
      pids.push(pid);
      pidPlace.set(pid, k);
    }
    return k;
  };

  const tags = new TagScanner((name, close, empty) => {
    if (close) {
      if (name === 'mesh' && cur && verts) {
        const raw = tris.done();
        const count = raw.length / 3;
        cur.mesh = {
          vertices: verts.done(),
          // the loader's Uint32Array of every v1 v2 v3; kept as read where one is no uint32 (NaN, negative,
          // too big), as the coloured, textured and material meshes read the parseInt value itself
          triangles: raw.every((v) => v === v >>> 0) ? new Uint32Array(raw) : raw,
          flags: flags && flags.done(count),
          props: props && props.done(3 * count),
          pids: tpids && tpids.done(count),
        };
        verts = tris = flags = props = tpids = null;
      } else if (name === 'object') cur = null;
      else if (name === 'build') inBuild = false;
      else if (name === 'resources') inResources = false;
      else if (name === group?.kind) group = null;
      return;
    }
    switch (name) {
      case 'vertex':
        if (!verts) break; // outside a mesh (see the top)
        // ThreeMFLoader: parseFloat(getAttribute('x')) etc., stored as Float32Array
        verts.push3(parseFloat(tags.get('x')), parseFloat(tags.get('y')), parseFloat(tags.get('z')));
        break;
      case 'triangle': {
        if (!tris) break; // outside a mesh
        // parseMeshNode: v1–v3 always parseInt; p1–p3 parseInt and pid as text, only when not empty ('' is
        // falsy); a p that parses to NaN is present, and stays NaN.
        let v1, v2, v3, p1, p2, p3, pid;
        let has = 0;
        for (let k = 0; k < tags.count; k++) {
          const key = tags.keys[k];
          const value = tags.values[k];
          if (key === 'v1') v1 = parseInt(value, 10);
          else if (key === 'v2') v2 = parseInt(value, 10);
          else if (key === 'v3') v3 = parseInt(value, 10);
          else if (value === '') continue;
          else if (key === 'p1') { p1 = parseInt(value, 10); has |= 1; }
          else if (key === 'p2') { p2 = parseInt(value, 10); has |= 2; }
          else if (key === 'p3') { p3 = parseInt(value, 10); has |= 4; }
          else if (key === 'pid') pid = value;
        }
        const t = tris.n / 3;
        tris.push3(v1, v2, v3);
        if (has) {
          (flags ??= new Grow(Uint8Array)).set(t, has);
          props ??= new Grow(Float64Array);
          props.set(3 * t, p1);
          props.set(3 * t + 1, p2);
          props.set(3 * t + 2, p3);
        }
        if (pid !== undefined) (tpids ??= new Grow(Int32Array)).set(t, pidOf(pid) + 1);
        break;
      }
      case 'object': {
        const id = tags.get('id');
        const pid = tags.get('pid');
        // parseObjectNode keeps pid and pindex as text, only when not empty
        cur = { id, name: tags.get('name'), pid: pid ? pidOf(pid) : -1, pindex: tags.get('pindex') || undefined, components: [], hasComponents: false };
        objects.set(id, cur);
        break;
      }
      case 'mesh': verts = new Grow(Float32Array); tris = new Grow(Float64Array); flags = props = tpids = null; break;
      case 'components': if (cur) cur.hasComponents = true; break;
      case 'component': {
        const transform = tags.get('transform');
        cur.components.push({ objectId: tags.get('objectid'), transform: transform ? parseTransform(transform) : null });
        break;
      }
      case 'build': inBuild = true; seen.build++; break;
      case 'item':
        if (inBuild) {
          const transform = tags.get('transform');
          build.push({ objectId: tags.get('objectid'), transform: transform ? parseTransform(transform) : null });
        }
        break;
      case 'model': seen.model++; break;
      case 'resources': seen.resources++; inResources = !empty; break;
      // parseColorGroupNode: one Color for the group, set from each colour's first 7 characters (#RRGGBB: the
      // alpha is dropped); a colour three cannot parse leaves it as it was.
      case 'colorgroup':
        if (inResources) openGroup(name, { colors: new Grow(Float32Array), color: new THREE.Color() }, empty);
        break;
      case 'color': {
        if (group?.kind !== 'colorgroup') break;
        const color = tags.get('color');
        if (color === undefined) { unsupported.add('a colour with no color attribute'); break; } // the loader throws
        const { record } = group;
        record.color.setStyle(color.substring(0, 7), THREE.SRGBColorSpace);
        record.colors.push3(record.color.r, record.color.g, record.color.b);
        break;
      }
      // parseBasematerialsNode: each base's index is its place in the group; name, displaycolor and
      // displaypropertiesid as getAttribute gives them (null when missing).
      case 'basematerials':
        if (inResources) openGroup(name, { bases: [] }, empty);
        break;
      case 'base': {
        if (group?.kind !== 'basematerials') break;
        const { bases } = group.record;
        const displaypropertiesid = tags.get('displaypropertiesid') ?? null;
        if (displaypropertiesid !== null && displaypropertiesid in Object.prototype) unsupported.add('a resource name that is also a built-in property name');
        bases.push({ name: tags.get('name') ?? null, displaycolor: tags.get('displaycolor') ?? null, displaypropertiesid, index: bases.length });
        break;
      }
      // parseMetallicDisplaypropertiesNode: metallicness and roughness through parseFloat.
      case 'pbmetallicdisplayproperties':
        if (inResources) openGroup(name, { data: [] }, empty);
        break;
      case 'pbmetallic':
        if (group?.kind !== 'pbmetallicdisplayproperties') break;
        group.record.data.push({ metallicness: parseFloat(tags.get('metallicness')), roughness: parseFloat(tags.get('roughness')) });
        break;
      // parseTexture2DNode and parseTextures2DGroupNode: attributes as getAttribute gives them (null when
      // missing), and each tex2coord's u and v through parseFloat.
      case 'texture2d':
        if (inResources) {
          const at = (key) => tags.get(key) ?? null;
          openGroup(name, { path: at('path'), contenttype: at('contenttype'), tilestyleu: at('tilestyleu'), tilestylev: at('tilestylev'), filter: at('filter') }, empty);
        }
        break;
      case 'texture2dgroup': {
        if (!inResources) break;
        const texid = String(tags.get('texid') ?? null);
        if (texid in Object.prototype) unsupported.add('a resource name that is also a built-in property name');
        openGroup(name, { texid, uvs: new Grow(Float32Array) }, empty);
        break;
      }
      case 'tex2coord':
        if (group?.kind === 'texture2dgroup') group.record.uvs.push2(parseFloat(tags.get('u')), parseFloat(tags.get('v')));
        break;
    }
  });

  // The model part, chunk by chunk: markup cut by a chunk's end is carried into the next.
  let carry = '';
  const dec = new TextDecoder('utf-8');
  const feed = (bytes, final) => {
    const text = carry + dec.decode(bytes, { stream: !final });
    carry = text.slice(tags.feed(text));
  };

  const relsParts = [];
  const modelParts = [];
  let modelRels = null; // the last model relationships part, as ThreeMFLoader's loop keeps the last
  const textureParts = new Map(); // name -> its bytes, in chunks
  const collect = (file, chunks) => {
    file.ondata = (err, chunk) => { if (err) throw err; chunks.push(chunk); };
    file.start();
  };
  const uz = new Unzip((file) => {
    if (RELS_PART.test(file.name)) {
      const chunks = [];
      relsParts.push(chunks);
      collect(file, chunks);
    } else if (MODEL_RELS_PART.test(file.name)) {
      collect(file, (modelRels = []));
    } else if (MODEL_PART.test(file.name)) {
      modelParts.push(file.name);
      if (modelParts.length > 1) return; // declined below: ThreeMFLoader reads every model part
      file.ondata = (err, chunk, final) => { if (err) throw err; feed(chunk, final); };
      file.start();
    } else if (TEXTURE_PART.test(file.name)) {
      const chunks = [];
      textureParts.set(file.name, chunks);
      collect(file, chunks);
    }
  });
  uz.register(UnzipInflate); uz.register(UnzipPassThrough);
  const fd = openSync(path, 'r'); const buf = Buffer.allocUnsafe(readBytes); let pos = 0;
  try {
    for (;;) { const n = readSync(fd, buf, 0, buf.length, pos); pos += n; uz.push(new Uint8Array(buf.subarray(0, n)), n === 0); if (!n) break; }
  } finally {
    closeSync(fd);
  }

  // What ThreeMFLoader must find, or it throws (or reads the package another way): one relationships part
  // and one model part; a first relationship with a Target ending in .model, which minus its first
  // character names that part; and in the model one model element, one resources and one build.
  if (relsParts.length !== 1) unsupported.add(`${relsParts.length} relationship parts`);
  if (modelParts.length !== 1) unsupported.add(`${modelParts.length} model parts`);
  if (relsParts.length === 1 && modelParts.length === 1) {
    const targets = relationshipTargets(relsParts[0], unsupported);
    const target = targets.find((t) => t === undefined || t.split('.').pop().toLowerCase() === 'model');
    if (target === undefined || target.substring(1) !== modelParts[0]) unsupported.add('the relationships do not name the model part');
  }
  // buildObjects: an image is found by a model relationship's Target, as the part the Target names without its
  // first character. A Relationship with no Target makes the loader throw.
  const textures = new Map();
  if (modelRels) {
    for (const target of relationshipTargets(modelRels, unsupported)) {
      if (target === undefined) unsupported.add('a model relationship with no Target');
      else if (textureParts.has(target.substring(1))) textures.set(target, Buffer.concat(textureParts.get(target.substring(1))));
    }
  }
  for (const [name, count] of Object.entries(seen)) if (count !== 1) unsupported.add(`${count} ${name} elements`);
  if (tags.declarations) unsupported.add('a DOCTYPE');
  if (tags.malformed) unsupported.add(MALFORMED_REFERENCE);
  for (const o of objects.values()) if (!o.mesh && !o.hasComponents) unsupported.add('an object with no mesh and no components');
  if (unsupported.size) return { root: null, unsupported: [...unsupported] };

  for (const record of resources.colorgroup.values()) record.colors = record.colors.done();
  for (const record of resources.texture2dgroup.values()) record.uvs = record.uvs.done();
  try {
    return { root: buildScene({ objects, build, pids, resources, textures }), unsupported: [] };
  } catch (error) {
    if (error instanceof Decline) return { root: null, unsupported: [error.message] };
    throw error;
  }
}
