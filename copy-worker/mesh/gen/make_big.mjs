// Big synthetic files for the fidelity gate, written straight to disk tile by tile: nothing is held whole
// in memory, and nothing comes from a customer or a real model. The content is a landscape of grid
// tiles: terraces (sharp creases) under a fine ripple (smooth shading), three materials, UVs, normals.
// Each terrace step is 0.5 high over one grid step, so its walls stand about 27° to the terraces along the
// grid and more across it: edges on both sides of the viewer's 30° crease threshold (CREASE_THRESHOLD_DEG),
// while the ripple's stay under it. exact.obj has 224,870 interior crease segments besides its 23,040 tile
// outlines (with steps 0.25 high it had none).
//   node copy-worker/mesh/gen/make_big.mjs <obj|obj-exact|stl|ply|dae|3mf|3ds> <out> [MiB, default 300]
// obj-exact is 45 tiles (1,474,560 triangles, about 140 MB): over 100 MiB, so it gets a copy, and within
// EDGE_MAX_TRIANGLES, so the copy is exact. Every other kind is written until it reaches [MiB].
import { closeSync, openSync, statSync, writeSync } from 'node:fs';
import { Zip, ZipDeflate, strToU8 } from 'fflate';

const Q = 128; // quads per tile side
const V = (Q + 1) * (Q + 1); // 16,641 vertices: under 3DS's 65,535 per object
const T = Q * Q * 2; // 32,768 triangles per tile
const MIB = 1024 * 1024;
const COLORS = [[204, 77, 51], [51, 128, 204], [102, 179, 77]];

const height = (x, y) => Math.round((Math.sin(x * 0.05) + Math.cos(y * 0.07)) * 4) / 2 + 0.05 * Math.sin(x * 0.9 + y * 1.3);
const num = (x) => String(Math.round(x * 1e4) / 1e4);

/** Tile t: positions, normals, UVs and the triangle index, on its square of a 64-tile-wide grid. */
function tile(t) {
  const ox = (t % 64) * Q;
  const oy = Math.floor(t / 64) * Q;
  const positions = new Float32Array(V * 3);
  const normals = new Float32Array(V * 3);
  const uvs = new Float32Array(V * 2);
  for (let j = 0, v = 0; j <= Q; j++) {
    for (let i = 0; i <= Q; i++, v++) {
      const x = ox + i;
      const y = oy + j;
      positions.set([x, y, height(x, y)], v * 3);
      const dx = height(x + 0.5, y) - height(x - 0.5, y);
      const dy = height(x, y + 0.5) - height(x, y - 0.5);
      const l = Math.hypot(dx, dy, 1);
      normals.set([-dx / l, -dy / l, 1 / l], v * 3);
      uvs.set([i / Q, j / Q], v * 2);
    }
  }
  const index = new Uint32Array(T * 3);
  for (let j = 0, k = 0; j < Q; j++) {
    for (let i = 0; i < Q; i++, k += 6) {
      const a = j * (Q + 1) + i;
      index.set([a, a + 1, a + Q + 2, a, a + Q + 2, a + Q + 1], k);
    }
  }
  return { positions, normals, uvs, index, material: t % 3 };
}

function sink(path) {
  const fd = openSync(path, 'w');
  return {
    bytes: 0,
    write(data) {
      const b = typeof data === 'string' ? Buffer.from(data, 'utf8') : data;
      writeSync(fd, b);
      this.bytes += b.length;
    },
    close() { closeSync(fd); },
  };
}

function obj(w, target, tiles) {
  w.write('# Stiko fidelity gate: synthetic landscape\n');
  let base = 1;
  for (let t = 0; tiles ? t < tiles : w.bytes < target; t++) {
    const { positions, normals, uvs, index, material } = tile(t);
    const lines = [`o tile_${t}`, `usemtl material_${material}`];
    for (let v = 0; v < V; v++) lines.push(`v ${num(positions[v * 3])} ${num(positions[v * 3 + 1])} ${num(positions[v * 3 + 2])}`);
    for (let v = 0; v < V; v++) lines.push(`vt ${num(uvs[v * 2])} ${num(uvs[v * 2 + 1])}`);
    for (let v = 0; v < V; v++) lines.push(`vn ${num(normals[v * 3])} ${num(normals[v * 3 + 1])} ${num(normals[v * 3 + 2])}`);
    for (let k = 0; k < index.length; k += 3) {
      const [a, b, c] = [index[k] + base, index[k + 1] + base, index[k + 2] + base];
      lines.push(`f ${a}/${a}/${a} ${b}/${b}/${b} ${c}/${c}/${c}`);
    }
    w.write(`${lines.join('\n')}\n`);
    base += V;
  }
}

function stl(w, target) {
  const tiles = Math.ceil((target - 84) / (T * 50));
  const head = Buffer.alloc(84); // not "solid…": that would read as ASCII
  head.write('Stiko fidelity gate: synthetic landscape', 0, 'latin1');
  head.writeUInt32LE(tiles * T, 80);
  w.write(head);
  const p = [0, 1, 2].map(() => new Float32Array(3));
  for (let t = 0; t < tiles; t++) {
    const { positions, index } = tile(t);
    const b = Buffer.alloc(T * 50);
    for (let f = 0; f < T; f++) {
      for (let c = 0; c < 3; c++) p[c].set(positions.subarray(index[f * 3 + c] * 3, index[f * 3 + c] * 3 + 3));
      const u = [p[1][0] - p[0][0], p[1][1] - p[0][1], p[1][2] - p[0][2]];
      const v = [p[2][0] - p[0][0], p[2][1] - p[0][1], p[2][2] - p[0][2]];
      const n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
      const l = Math.hypot(...n) || 1;
      const o = f * 50;
      n.forEach((x, axis) => b.writeFloatLE(x / l, o + axis * 4));
      for (let c = 0; c < 3; c++) for (let axis = 0; axis < 3; axis++) b.writeFloatLE(p[c][axis], o + 12 + c * 12 + axis * 4);
    }
    w.write(b);
  }
}

function ply(w, target) {
  const tiles = Math.ceil(target / (V * 15 + T * 13));
  w.write(['ply', 'format binary_little_endian 1.0', 'comment Stiko fidelity gate: synthetic landscape',
    `element vertex ${tiles * V}`, 'property float x', 'property float y', 'property float z',
    'property uchar red', 'property uchar green', 'property uchar blue',
    `element face ${tiles * T}`, 'property list uchar int vertex_indices', 'end_header', ''].join('\n'));
  for (let t = 0; t < tiles; t++) {
    const { positions, material } = tile(t);
    const b = Buffer.alloc(V * 15);
    for (let v = 0; v < V; v++) {
      for (let axis = 0; axis < 3; axis++) b.writeFloatLE(positions[v * 3 + axis], v * 15 + axis * 4);
      COLORS[material].forEach((c, k) => b.writeUInt8(c, v * 15 + 12 + k));
    }
    w.write(b);
  }
  for (let t = 0; t < tiles; t++) {
    const { index } = tile(t);
    const b = Buffer.alloc(T * 13);
    for (let f = 0; f < T; f++) {
      b.writeUInt8(3, f * 13);
      for (let c = 0; c < 3; c++) b.writeInt32LE(t * V + index[f * 3 + c], f * 13 + 1 + c * 4);
    }
    w.write(b);
  }
}

function dae(w, target) {
  const color = (m) => COLORS[m].map((c) => num(c / 255)).join(' ');
  w.write('<?xml version="1.0" encoding="utf-8"?>\n<COLLADA xmlns="http://www.collada.org/2005/11/COLLADASchema" version="1.4.1">'
    + '<asset><unit name="centimeter" meter="0.01"/><up_axis>Z_UP</up_axis></asset><library_effects>'
    + [0, 1, 2].map((m) => `<effect id="e${m}"><profile_COMMON><technique sid="common"><phong><diffuse><color>${color(m)} 1</color></diffuse></phong></technique></profile_COMMON></effect>`).join('')
    + '</library_effects><library_materials>'
    + [0, 1, 2].map((m) => `<material id="m${m}" name="material_${m}"><instance_effect url="#e${m}"/></material>`).join('')
    + '</library_materials><library_geometries>\n');
  const source = (id, data, stride, names) => `<source id="${id}"><float_array id="${id}-a" count="${data.length}">${Array.from(data, num).join(' ')}</float_array>`
    + `<technique_common><accessor source="#${id}-a" count="${data.length / stride}" stride="${stride}">${names.map((n) => `<param name="${n}" type="float"/>`).join('')}</accessor></technique_common></source>`;
  let t = 0;
  for (; w.bytes < target; t++) {
    const { positions, normals, uvs, index } = tile(t);
    w.write(`<geometry id="g${t}" name="tile_${t}"><mesh>`
      + source(`g${t}-p`, positions, 3, ['X', 'Y', 'Z']) + source(`g${t}-n`, normals, 3, ['X', 'Y', 'Z']) + source(`g${t}-t`, uvs, 2, ['S', 'T'])
      + `<vertices id="g${t}-v"><input semantic="POSITION" source="#g${t}-p"/></vertices>`
      + `<triangles material="m" count="${T}"><input semantic="VERTEX" source="#g${t}-v" offset="0"/><input semantic="NORMAL" source="#g${t}-n" offset="0"/>`
      + `<input semantic="TEXCOORD" source="#g${t}-t" offset="0" set="0"/><p>${index.join(' ')}</p></triangles></mesh></geometry>\n`);
  }
  w.write('</library_geometries><library_visual_scenes><visual_scene id="s">');
  for (let k = 0; k < t; k++) {
    w.write(`<node id="n${k}" name="tile_${k}"><instance_geometry url="#g${k}"><bind_material><technique_common>`
      + `<instance_material symbol="m" target="#m${k % 3}"/></technique_common></bind_material></instance_geometry></node>`);
  }
  w.write('</visual_scene></library_visual_scenes><scene><instance_visual_scene url="#s"/></scene></COLLADA>\n');
}

function threeMf(w, target) {
  const zip = new Zip((error, chunk) => {
    if (error) throw error;
    w.write(Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength));
  });
  const add = (name, text) => {
    const file = new ZipDeflate(name, { level: 6 });
    zip.add(file);
    file.push(strToU8(text), true);
  };
  add('[Content_Types].xml', '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
    + '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
    + '<Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/></Types>');
  add('_rels/.rels', '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
    + '<Relationship Target="/3D/3dmodel.model" Id="rel0" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/></Relationships>');
  const model = new ZipDeflate('3D/3dmodel.model', { level: 6 });
  zip.add(model);
  model.push(strToU8('<?xml version="1.0" encoding="UTF-8"?><model unit="millimeter" xml:lang="en-US" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02"><resources>'));
  let t = 0;
  for (; w.bytes < target; t++) {
    const { positions, index } = tile(t);
    const parts = [`<object id="${t + 1}" type="model"><mesh><vertices>`];
    for (let v = 0; v < V; v++) parts.push(`<vertex x="${num(positions[v * 3])}" y="${num(positions[v * 3 + 1])}" z="${num(positions[v * 3 + 2])}"/>`);
    parts.push('</vertices><triangles>');
    for (let k = 0; k < index.length; k += 3) parts.push(`<triangle v1="${index[k]}" v2="${index[k + 1]}" v3="${index[k + 2]}"/>`);
    parts.push('</triangles></mesh></object>');
    model.push(strToU8(parts.join('')));
  }
  const items = Array.from({ length: t }, (_, k) => `<item objectid="${k + 1}"/>`).join('');
  model.push(strToU8(`</resources><build>${items}</build></model>`), true);
  zip.end();
}

function tds(w, target) {
  const head = (id, length) => { const b = Buffer.alloc(6); b.writeUInt16LE(id, 0); b.writeUInt32LE(length, 2); return b; };
  const cstr = (s) => Buffer.from(`${s}\0`, 'latin1');
  const chunk = (id, ...parts) => { const body = Buffer.concat(parts); return Buffer.concat([head(id, 6 + body.length), body]); };
  const u16 = (n) => { const b = Buffer.alloc(2); b.writeUInt16LE(n); return b; };
  const u32 = (n) => { const b = Buffer.alloc(4); b.writeUInt32LE(n); return b; };
  const objectChunk = (t) => {
    const { positions, uvs, index, material } = tile(t);
    const points = Buffer.alloc(V * 12);
    positions.forEach((x, k) => points.writeFloatLE(x, k * 4));
    const tex = Buffer.alloc(V * 8);
    uvs.forEach((x, k) => tex.writeFloatLE(x, k * 4));
    const faces = Buffer.alloc(T * 8);
    for (let f = 0; f < T; f++) for (let c = 0; c < 3; c++) faces.writeUInt16LE(index[f * 3 + c], f * 8 + c * 2);
    const members = Buffer.alloc(T * 2);
    for (let f = 0; f < T; f++) members.writeUInt16LE(f, f * 2);
    return chunk(0x4000, cstr(`tile_${t}`), chunk(0x4100,
      chunk(0x4110, u16(V), points),
      chunk(0x4140, u16(V), tex),
      chunk(0x4120, u16(T), faces, chunk(0x4130, cstr(`material_${material}`), u16(T), members))));
  };
  // Every object's size is known without building it: the chunk lengths ahead of them need the total.
  const objectSize = (t) => 6 + `tile_${t}`.length + 1 + 6 + (8 + V * 12) + (8 + V * 8) + (8 + T * 8 + 6 + 11 + 2 + T * 2);
  const materials = Buffer.concat([0, 1, 2].map((m) => chunk(0xafff, chunk(0xa000, cstr(`material_${m}`)), chunk(0xa020, chunk(0x0011, Buffer.from(COLORS[m]))))));
  const tiles = Math.ceil(target / objectSize(0));
  let objects = 0;
  for (let t = 0; t < tiles; t++) objects += objectSize(t);
  const meshVersion = chunk(0x3d3e, u32(3));
  const edit = 6 + meshVersion.length + materials.length + objects;
  const version = chunk(0x0002, u32(3));
  w.write(head(0x4d4d, 6 + version.length + edit));
  w.write(version);
  w.write(head(0x3d3d, edit));
  w.write(meshVersion);
  w.write(materials);
  for (let t = 0; t < tiles; t++) {
    const object = objectChunk(t);
    if (object.length !== objectSize(t)) throw new Error('3DS object size');
    w.write(object);
  }
}

const [kind, out, mib] = process.argv.slice(2);
const target = Number(mib ?? 300) * MIB;
const KINDS = { obj, stl, ply, dae, '3mf': threeMf, '3ds': tds };
if (!(kind in KINDS) && kind !== 'obj-exact') {
  process.stderr.write('usage: make_big.mjs <obj|obj-exact|stl|ply|dae|3mf|3ds> <out> [MiB]\n');
  process.exit(64);
}
const w = sink(out);
if (kind === 'obj-exact') obj(w, 0, 45);
else KINDS[kind](w, target);
w.close();
const size = statSync(out).size;
if (kind === 'obj-exact' && size <= 100 * MIB) throw new Error(`obj-exact is ${size} bytes: not over 100 MiB`);
process.stdout.write(`${kind}: ${(size / MIB).toFixed(1)} MiB\n`);
