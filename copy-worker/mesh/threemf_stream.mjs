// Streaming 3MF reader that builds the SAME three.js tree as three's ThreeMFLoader (r169) for the
// cases it covers, without a DOM: the model XML of a 1 GB 3MF is ~5 GB once inflated, which no
// DOMParser (browser or linkedom) can hold. The zip entry is inflated in chunks and scanned tag by tag.
//
// Covered, exactly as ThreeMFLoader does them: objects with meshes (buildDefaultMesh: indexed,
// MeshPhongMaterial { name '__DEFAULT', white, flatShading }), object names, components with
// transforms (buildComposite), build items with transforms (build). Anything ThreeMFLoader would
// colour or texture (pid / p1 / basematerials / colorgroup / texture2dgroup) is reported as
// unsupported rather than guessed at: the prototype refuses instead of changing the look.
import { openSync, readSync, closeSync } from 'node:fs';
import { Unzip, UnzipInflate, UnzipPassThrough } from 'fflate';
import { THREE } from './three_env.mjs';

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

const ATTR = /([\w:]+)\s*=\s*"([^"]*)"/g;
function attrs(s) { const o = {}; let m; ATTR.lastIndex = 0; while ((m = ATTR.exec(s))) o[m[1]] = m[2]; return o; }

export function read3mf(path) {
  const objects = new Map();  // id -> { id, name, pid, mesh: {vertices, triangles}, components }
  const build = [];
  const unsupported = new Set();
  let cur = null, verts = null, tris = null, inBuild = false;
  let rels = '', modelName = null;

  const onTag = (body) => {
    if (body[0] === '?' || body[0] === '!') return;
    const close = body[0] === '/';
    const name = (close ? body.slice(1) : body).split(/[\s/]/, 1)[0].replace(/^\w+:/, '');
    if (close) {
      if (name === 'mesh' && cur) { cur.mesh = { vertices: verts.done(), triangles: new Uint32Array(tris.done()) }; verts = tris = null; }
      else if (name === 'object') cur = null;
      else if (name === 'build') inBuild = false;
      return;
    }
    switch (name) {
      case 'vertex': {
        // ThreeMFLoader: parseFloat(getAttribute('x')) etc., stored as Float32Array
        const a = attrs(body);
        verts.push3(parseFloat(a.x), parseFloat(a.y), parseFloat(a.z));
        break;
      }
      case 'triangle': {
        const a = attrs(body);
        if (a.pid !== undefined || a.p1 !== undefined) unsupported.add('per-triangle properties (pid/p1)');
        tris.push3(parseInt(a.v1, 10), parseInt(a.v2, 10), parseInt(a.v3, 10));
        break;
      }
      case 'object': {
        const a = attrs(body);
        if (a.pid !== undefined) unsupported.add('object pid (materials/colours)');
        cur = { id: a.id, name: a.name, components: [] };
        objects.set(a.id, cur);
        break;
      }
      case 'mesh': verts = new Grow(Float32Array); tris = new Grow(Float64Array); break;
      case 'component': { const a = attrs(body); cur.components.push({ objectId: a.objectid, transform: a.transform ? parseTransform(a.transform) : null }); break; }
      case 'build': inBuild = true; break;
      case 'item': if (inBuild) { const a = attrs(body); build.push({ objectId: a.objectid, transform: a.transform ? parseTransform(a.transform) : null }); } break;
      case 'basematerials': case 'colorgroup': case 'texture2dgroup': case 'texture2d': case 'pbmetallicdisplayproperties':
        unsupported.add(name); break;
    }
  };

  // Tag scanner over decoded text chunks, carrying a partial tag across chunk boundaries.
  let carry = '';
  const dec = new TextDecoder('utf-8');
  // Fast path for the two tags that are ~all of the bytes: read each attribute value between its
  // quotes and hand it to parseFloat / parseInt, exactly as getAttribute + parseFloat would.
  const fastVertexOrTriangle = (text, lt, gt) => {
    const isV = text.charCodeAt(lt + 1) === 118 /* v */ && text.startsWith('vertex', lt + 1);
    const isT = !isV && text.charCodeAt(lt + 1) === 116 /* t */ && text.startsWith('triangle', lt + 1) && text.charCodeAt(lt + 9) !== 115 /* not "triangles" */;
    if (!isV && !isT) return false;
    let j = lt + (isV ? 7 : 9), x, y, z;
    for (;;) {
      const eq = text.indexOf('="', j);
      if (eq < 0 || eq > gt) break;
      let k = eq - 1; while (k > j && text.charCodeAt(k) > 32) k--;
      const key = text.slice(k + 1, eq);
      const end = text.indexOf('"', eq + 2);
      const val = text.slice(eq + 2, end);
      if (isV) { if (key === 'x') x = parseFloat(val); else if (key === 'y') y = parseFloat(val); else if (key === 'z') z = parseFloat(val); }
      else if (key === 'v1') x = parseInt(val, 10); else if (key === 'v2') y = parseInt(val, 10); else if (key === 'v3') z = parseInt(val, 10);
      else unsupported.add('per-triangle properties (pid/p1)');
      j = end + 1;
    }
    (isV ? verts : tris).push3(x, y, z);
    return true;
  };
  const feed = (bytes, final) => {
    const text = carry + dec.decode(bytes, { stream: !final });
    let i = 0;
    for (;;) {
      const lt = text.indexOf('<', i);
      if (lt < 0) { carry = ''; break; }
      const gt = text.indexOf('>', lt);
      if (gt < 0) { carry = text.slice(lt); break; }
      if (!fastVertexOrTriangle(text, lt, gt)) onTag(text.slice(lt + 1, gt));
      i = gt + 1;
    }
  };

  const uz = new Unzip((file) => {
    if (file.name === '_rels/.rels') { file.ondata = (e, d) => { rels += new TextDecoder().decode(d); }; file.start(); }
    else if (file.name.toLowerCase().endsWith('.model')) {
      if (modelName) { unsupported.add('more than one model part'); return; }
      modelName = file.name;
      file.ondata = (err, chunk, final) => { if (err) throw err; feed(chunk, final); };
      file.start();
    }
  });
  uz.register(UnzipInflate); uz.register(UnzipPassThrough);
  const fd = openSync(path, 'r'); const buf = Buffer.allocUnsafe(32 << 20); let pos = 0;
  for (;;) { const n = readSync(fd, buf, 0, buf.length, pos); pos += n; uz.push(new Uint8Array(buf.subarray(0, n)), n === 0); if (!n) break; }
  closeSync(fd);
  const target = /Target="\/?([^"]+\.model)"/i.exec(rels)?.[1];
  if (target && modelName && target.toLowerCase() !== modelName.toLowerCase()) unsupported.add(`rels point at ${target}, read ${modelName}`);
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
