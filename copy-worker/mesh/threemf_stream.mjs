// Streaming 3MF reader that builds the SAME three.js tree as three's ThreeMFLoader (r169) for the
// cases it covers, without a DOM: the model XML of a 1 GB 3MF is ~5 GB once inflated, which no
// DOMParser (browser or linkedom) can hold. The zip entry is inflated in chunks and scanned tag by tag.
//
// Covered, exactly as ThreeMFLoader does them: objects with meshes (buildDefaultMesh: indexed,
// MeshPhongMaterial { name '__DEFAULT', white, flatShading }), object names, components with
// transforms (buildComposite), build items with transforms (build). Anything ThreeMFLoader would
// colour or texture (pid / p1 / basematerials / colorgroup / texture2dgroup) is reported as
// unsupported rather than guessed at: the prototype refuses instead of changing the look. So is a
// package or model that ThreeMFLoader would not read this way (no relationships, no model part, no
// build, ...): read_mesh.mjs then hands the file to ThreeMFLoader, which reads it or rejects it.
//
// Elements are matched by local name (<m:colorgroup> is a colorgroup), as a browser's querySelectorAll
// matches them for ThreeMFLoader. Attributes are read as getAttribute returns them: in either quote
// style, with any space around '=', and a '>' inside a quoted value is part of the value. Values are
// not entity-decoded; their tabs and line ends read as spaces, as a browser's parser hands them over
// (normalizeAttributeValue). A vertex or triangle outside a mesh (a slice stack's, an extension's) is
// ignored, as ThreeMFLoader, which reads only a mesh's 'vertices vertex' and 'triangles triangle', ignores it.
import { openSync, readSync, closeSync } from 'node:fs';
import { Unzip, UnzipInflate, UnzipPassThrough } from 'fflate';
import { THREE, normalizeAttributeValue } from './three_env.mjs';

class Grow {
  constructor(T) { this.T = T; this.a = new T(1 << 16); this.n = 0; }
  push3(x, y, z) {
    if (this.n + 3 > this.a.length) { const b = new this.T(this.a.length * 2); b.set(this.a); this.a = b; }
    this.a[this.n++] = x; this.a[this.n++] = y; this.a[this.n++] = z;
  }
  done() { return this.a.slice(0, this.n); }
}

function parseTransform(transform) {
  const t = transform.split(' ').map((s) => parseFloat(s)); // ThreeMFLoader: split(' ') + parseFloat
  const m = new THREE.Matrix4();
  m.set(t[0], t[3], t[6], t[9], t[1], t[4], t[7], t[10], t[2], t[5], t[8], t[11], 0, 0, 0, 1);
  return m;
}

// ThreeMFLoader's own tests of the zip's entry names.
const RELS_PART = /_rels\/.rels$/;
const MODEL_PART = /^3D\/.*\.model$/;

const isSpace = (c) => c === 32 || c === 9 || c === 10 || c === 13;
const SPACED = /[\t\n\r]/;
const GT = 62, SLASH = 47, EQ = 61, DQ = 34, SQ = 39, BANG = 33, QUERY = 63;

/**
 * XML markup, tag by tag. feed(text) reads every complete piece of markup in text, and returns the index of
 * the first one that runs past its end (to carry into the next chunk) or text.length. For each start or end
 * tag it calls onTag(name, close), with name stripped of its prefix; the tag's attributes are then in keys /
 * values (count of them). Comments, CDATA sections and processing instructions are skipped; declarations
 * (<!DOCTYPE ...>) are skipped and counted.
 */
class TagScanner {
  constructor(onTag) { this.onTag = onTag; this.keys = []; this.values = []; this.count = 0; this.declarations = 0; }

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
    this.onTag(name, close);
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
      const value = text.slice(i + 1, v1);
      this.values[this.count++] = SPACED.test(value) ? normalizeAttributeValue(value) : value;
      i = v1 + 1;
    }
  }
}

function closer(text, token, from) {
  const at = text.indexOf(token, from);
  return at < 0 ? -1 : at + token.length - 1;
}

export function read3mf(path) {
  const objects = new Map(); // id -> { id, name, mesh: {vertices, triangles}, components, hasComponents }
  const build = [];
  const unsupported = new Set();
  let cur = null, verts = null, tris = null, inBuild = false;
  const seen = { model: 0, resources: 0, build: 0 };

  const tags = new TagScanner((name, close) => {
    if (close) {
      if (name === 'mesh' && cur && verts) { cur.mesh = { vertices: verts.done(), triangles: new Uint32Array(tris.done()) }; verts = tris = null; }
      else if (name === 'object') cur = null;
      else if (name === 'build') inBuild = false;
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
        let v1, v2, v3;
        for (let k = 0; k < tags.count; k++) {
          const key = tags.keys[k];
          if (key === 'v1') v1 = parseInt(tags.values[k], 10);
          else if (key === 'v2') v2 = parseInt(tags.values[k], 10);
          else if (key === 'v3') v3 = parseInt(tags.values[k], 10);
          else unsupported.add('per-triangle properties (pid/p1)');
        }
        tris.push3(v1, v2, v3);
        break;
      }
      case 'object': {
        if (tags.get('pid') !== undefined) unsupported.add('object pid (materials/colours)');
        const id = tags.get('id');
        cur = { id, name: tags.get('name'), components: [], hasComponents: false };
        objects.set(id, cur);
        break;
      }
      case 'mesh': verts = new Grow(Float32Array); tris = new Grow(Float64Array); break;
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
      case 'resources': seen.resources++; break;
      case 'basematerials': case 'colorgroup': case 'texture2dgroup': case 'texture2d': case 'pbmetallicdisplayproperties':
        unsupported.add(name); break;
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
  const uz = new Unzip((file) => {
    if (RELS_PART.test(file.name)) {
      const chunks = [];
      relsParts.push(chunks);
      file.ondata = (err, chunk) => { if (err) throw err; chunks.push(chunk); };
      file.start();
    } else if (MODEL_PART.test(file.name)) {
      modelParts.push(file.name);
      if (modelParts.length > 1) return; // declined below: ThreeMFLoader reads every model part
      file.ondata = (err, chunk, final) => { if (err) throw err; feed(chunk, final); };
      file.start();
    }
  });
  uz.register(UnzipInflate); uz.register(UnzipPassThrough);
  const fd = openSync(path, 'r'); const buf = Buffer.allocUnsafe(32 << 20); let pos = 0;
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
    const targets = [];
    const rels = new TagScanner((name, close) => { if (!close && name === 'Relationship') targets.push(rels.get('Target')); });
    rels.feed(new TextDecoder().decode(Buffer.concat(relsParts[0])));
    const target = targets.find((t) => t === undefined || t.split('.').pop().toLowerCase() === 'model');
    if (target === undefined || target.substring(1) !== modelParts[0]) unsupported.add('the relationships do not name the model part');
  }
  for (const [name, count] of Object.entries(seen)) if (count !== 1) unsupported.add(`${count} ${name} elements`);
  if (tags.declarations) unsupported.add('a DOCTYPE');
  for (const o of objects.values()) if (!o.mesh && !o.hasComponents) unsupported.add('an object with no mesh and no components');
  if (unsupported.size) return { root: null, unsupported: [...unsupported] };

  // ---- build, as ThreeMFLoader's buildObjects + build ----
  const built = new Map();
  const buildObject = (id) => {
    if (built.has(id)) return built.get(id);
    const o = objects.get(id);
    let obj;
    if (o.mesh) {
      const g = new THREE.BufferGeometry();
      g.setIndex(new THREE.BufferAttribute(o.mesh.triangles, 1));
      g.setAttribute('position', new THREE.BufferAttribute(o.mesh.vertices, 3));
      const mat = new THREE.MeshPhongMaterial({ name: THREE.Loader.DEFAULT_MATERIAL_NAME, color: 0xffffff, flatShading: true });
      const mesh = new THREE.Mesh(g, mat);
      if (o.name) mesh.name = o.name;
      obj = new THREE.Group(); obj.add(mesh);
    } else {
      obj = new THREE.Group();
      for (const c of o.components) {
        const child = buildObject(c.objectId).clone();
        if (c.transform) child.applyMatrix4(c.transform);
        obj.add(child);
      }
    }
    if (o.name) obj.name = o.name;
    built.set(id, obj);
    return obj;
  };
  for (const id of objects.keys()) buildObject(id);
  const root = new THREE.Group();
  for (const item of build) {
    const o = built.get(item.objectId).clone();
    if (item.transform) o.applyMatrix4(item.transform);
    root.add(o);
  }
  return { root, unsupported: [] };
}
