// Big synthetic files for the fidelity gate, written straight to disk tile by tile: nothing is held whole
// in memory, and nothing comes from a customer or a real model. Every file is a landscape of 128 × 128-quad
// grid tiles (32,768 triangles each): terraces (sharp creases) under a fine ripple (smooth shading). Each
// terrace step is 0.5 high over one grid step, so its walls stand about 27° to the terraces along the grid
// and more across it: edges on both sides of the viewer's 30° crease threshold (CREASE_THRESHOLD_DEG),
// while the ripple's stay under it. exact.obj has 224,870 interior crease segments besides its 23,040 tile
// outlines (with steps 0.25 high it had none). What each kind holds:
//   obj        one object per tile, positions, UVs and normals, three materials by name (usemtl, no .mtl)
//   obj-exact  the same, 45 tiles (1,474,560 triangles, about 131 MiB): over 100 MiB, so it gets a copy, and
//              within EDGE_MAX_TRIANGLES, so the copy is exact
//   stl        binary, one solid of positions and facet normals; no colour, no materials
//   ply        binary, positions and an RGB colour per vertex (one colour per tile); no normals, no UVs
//   dae        one node per tile, positions, normals and UVs, three phong materials; no lines, no lights
//   dae-exact  45 tiles, 1,474,560 triangles and about 137 MiB, so an exact copy: per-input indices
//              (as most exporters write them), an RGB or RGBA colour per vertex, two to three materials per
//              tile as groups, quads (polylist) on some tiles, lines, a directional light turned under a
//              turned parent and a point light, mirrored and turned tiles, and one node an exporter marks
//              hidden (an FCOLLADA <visibility>: three's ColladaLoader has no visibility, so it is drawn)
//   3mf        one object per tile, positions only, no materials (three's default material)
//   3mf-colour coloured and textured, the materials extension under the m: prefix: tiles textured through
//              a texture2dgroup (a generated 4096 × 4096 PNG), tiles coloured corner by corner from a
//              colorgroup, and tiles mixing base materials (one with metallic display properties) and
//              colours by band; mirrored and turned build items, and a component object. [MiB] is the
//              size of the model XML (default 440, under V8's ~512 MiB string limit, so three's own loader
//              reads it); the package is then over 100 MiB
//   3ds        one object per tile, positions and UVs, three materials (colours); no normals
//   glb-parts  a GLB, one named node per tile (a part), positions, normals and UVs, three materials
//              (colours); every tile has the same index and UV bytes, so the copy's dedup shares them; and one
//              point light (KHR_lights_punctual) on a turned node under a turned parent, both placed
//   glb-many   a GLB of [parts] named parts (default PARTS_LINE + 1000, lib/model/glbCopy.ts), each a small
//              8 × 8-quad patch (128 triangles) placed by its node's translation: more parts than a copy keeps
//   glb-textured  a GLB, one named tile per texture, each its own material with its own generated PNG
//              (4096 × 4096 at 64 MiB and over, else 128 × 128): mostly images, so its copy is near its size
//   gltf-big   glb-parts as a .gltf: one buffer, embedded as a base64 data: URI, [MiB] the size of the text
//   node copy-worker/mesh/gen/make_big.mjs <kind> <out> [MiB, default 300; for glb-many the part count]
// obj-exact and dae-exact have a fixed size; every other kind is written until it reaches [MiB].
import { closeSync, openSync, statSync, writeSync } from 'node:fs';
import { crc32, deflateSync } from 'node:zlib';
import { Zip, ZipDeflate, ZipPassThrough, strToU8 } from 'fflate';
import { PARTS_LINE } from '../../../lib/model/glbCopy.ts';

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

/**
 * An RGB PNG, pixel(x, y, rgb) filling rgb with 0-255 values. Written from code, as every gate image is.
 */
function png(width, height, pixel) {
  const stride = width * 3 + 1;
  const raw = Buffer.alloc(stride * height);
  const rgb = [0, 0, 0];
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      pixel(x, y, rgb);
      raw[y * stride + 1 + x * 3] = rgb[0];
      raw[y * stride + 2 + x * 3] = rgb[1];
      raw[y * stride + 3 + x * 3] = rgb[2];
    }
  }
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
    const head = Buffer.alloc(4);
    head.writeUInt32BE(data.length);
    const tail = Buffer.alloc(4);
    tail.writeUInt32BE(crc32(body));
    return Buffer.concat([head, body, tail]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr.set([8, 2, 0, 0, 0], 8); // 8 bits, RGB, deflate, no filter method change, no interlace
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

/** A 32-bit integer hash of two integers: the noise in the generated images. */
const hash2 = (x, y) => {
  let h = Math.imul(x, 0x27d4eb2d) ^ Math.imul(y, 0x165667b1);
  h = Math.imul(h ^ (h >>> 15), 0x85ebca6b);
  return (h ^ (h >>> 13)) >>> 0;
};

/**
 * Earth colours by height band, and fine noise in the low bits: the noise keeps the PNG from shrinking. Each
 * seed gives other noise, so two textures are never the same bytes (a GLB copy's dedup would merge them).
 */
function terrainTexture(size, seed = 0) {
  return png(size, size, (x, y, rgb) => {
    const band = Math.floor(4 + 4 * Math.sin(x / 97) * Math.cos(y / 131)) & 7;
    const n = hash2(x, y + seed * size);
    rgb[0] = (90 + band * 18 + (n & 63)) & 255;
    rgb[1] = (70 + band * 14 + ((n >>> 8) & 63)) & 255;
    rgb[2] = (40 + band * 9 + ((n >>> 16) & 63)) & 255;
  });
}

// V8's longest string: ThreeMFLoader decodes the whole model XML into one (Node's kStringMaxLength).
const MAX_STRING = 0x1fffffe8;

/** The 3MF transform (row-major 4 × 3, points as rows) that mirrors tile t's square onto itself, across x. */
const mirrorItem = (cx) => `-1 0 0 0 1 0 0 0 1 ${2 * cx} 0 0`;
/** ... and the one that turns it a quarter turn about its centre. */
const turnItem = (cx, cy) => `0 1 0 -1 0 0 0 0 1 ${cx + cy} ${cy - cx} 0`;

function threeMfColour(w, xmlTarget) {
  const zip = new Zip((error, chunk) => {
    if (error) throw error;
    w.write(Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength));
  });
  const add = (name, data, stored = false) => {
    const file = stored ? new ZipPassThrough(name) : new ZipDeflate(name, { level: 6 });
    zip.add(file);
    file.push(typeof data === 'string' ? strToU8(data) : data, true);
  };
  add('[Content_Types].xml', '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
    + '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
    + '<Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/>'
    + '<Default Extension="png" ContentType="image/png"/></Types>');
  add('_rels/.rels', '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
    + '<Relationship Target="/3D/3dmodel.model" Id="rel0" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/></Relationships>');
  add('3D/_rels/3dmodel.model.rels', '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
    + '<Relationship Target="/3D/Texture/terrain.png" Id="rel1" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dtexture"/></Relationships>');
  add('3D/Texture/terrain.png', terrainTexture(4096), true); // stored: a PNG does not deflate further
  const model = new ZipDeflate('3D/3dmodel.model', { level: 6 });
  zip.add(model);
  let xml = 0;
  const put = (text, last = false) => {
    const bytes = strToU8(text);
    xml += bytes.length;
    model.push(bytes, last);
  };
  const palette = Array.from({ length: 16 }, (_, k) => {
    const hex = (x) => Math.round(x).toString(16).padStart(2, '0').toUpperCase();
    const alpha = k % 4 === 3 ? hex(128 + k * 7) : ''; // ThreeMFLoader reads #RRGGBB and drops the alpha
    return `#${hex(127 + 120 * Math.sin(k))}${hex(127 + 120 * Math.sin(k * 1.7 + 2))}${hex(127 + 120 * Math.sin(k * 2.3 + 4))}${alpha}`;
  });
  put('<?xml version="1.0" encoding="UTF-8"?>\n<model unit="millimeter" xml:lang="en-US" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02"'
    + ' xmlns:m="http://schemas.microsoft.com/3dmanufacturing/material/2015/02"><resources>\n'
    + '<m:pbmetallicdisplayproperties id="2"><m:pbmetallic name="steel" metallicness="0.875" roughness="0.25"/><m:pbmetallic name="clay" metallicness="0" roughness="0.75"/></m:pbmetallicdisplayproperties>\n'
    + '<basematerials id="3"><base name="clay" displaycolor="#CC4D33"/><base name="steel" displaycolor="#808080" displaypropertiesid="2"/><base name="moss" displaycolor="#66B34DFF"/></basematerials>\n'
    + `<m:colorgroup id="4">${palette.map((c) => `<m:color color="${c}"/>`).join('')}</m:colorgroup>\n`
    + '<m:texture2d id="5" path="/3D/Texture/terrain.png" contenttype="image/png" tilestyleu="wrap" tilestylev="mirror" filter="linear"/>\n');
  // One texture group for every textured tile: tex2coord k is vertex k's UV, twice round the image.
  const { uvs } = tile(0);
  const coords = [];
  for (let v = 0; v < V; v++) coords.push(`<m:tex2coord u="${num(uvs[v * 2] * 2)}" v="${num(uvs[v * 2 + 1] * 2)}"/>`);
  put(`<m:texture2dgroup id="6" texid="5">${coords.join('')}</m:texture2dgroup>\n`);
  const colourOf = (z) => ((Math.floor(z * 2) % 16) + 16) % 16;
  const bandOf = (f) => Math.floor(f / (2 * Q * 16)) % 4; // 16 rows of quads per band
  let t = 0;
  const tail = (n) => 4096 + n * 160; // the build items and the closing tags, written last
  for (; xml + tail(t) < xmlTarget; t++) {
    const { positions, index } = tile(t);
    const kind = t % 3; // 0 textured, 1 coloured, 2 base materials and colours by band
    const parts = [`<object id="${100 + t}" type="model" name="tile_${t}"${kind === 0 ? ' pid="6" pindex="0"' : kind === 1 ? ' pid="4" pindex="0"' : ' pid="3" pindex="0"'}><mesh><vertices>`];
    for (let v = 0; v < V; v++) parts.push(`<vertex x="${num(positions[v * 3])}" y="${num(positions[v * 3 + 1])}" z="${num(positions[v * 3 + 2])}"/>`);
    parts.push('</vertices><triangles>');
    for (let k = 0, f = 0; k < index.length; k += 3, f++) {
      const [a, b, c] = [index[k], index[k + 1], index[k + 2]];
      const colours = () => `p1="${colourOf(positions[a * 3 + 2])}" p2="${colourOf(positions[b * 3 + 2])}" p3="${colourOf(positions[c * 3 + 2])}"`;
      let props = '';
      if (kind === 0) props = ` p1="${a}" p2="${b}" p3="${c}"`;
      else if (kind === 1) props = ` ${colours()}`;
      else props = ['', ' pid="3" p1="1"', ` pid="4" ${colours()}`, ' pid="3" p1="2"'][bandOf(f)];
      parts.push(`<triangle v1="${a}" v2="${b}" v3="${c}"${props}/>`);
    }
    parts.push('</triangles></mesh></object>\n');
    put(parts.join(''));
  }
  // A component object: the first two tiles again, the first moved down a tile and a half, the second turned in
  // place; its build item moves the pair down a tile and a half again, below the grid.
  const below = -1.5 * Q;
  put(`<object id="99" type="model" name="pair"><components><component objectid="100" transform="1 0 0 0 1 0 0 0 1 0 ${below} 0"/>`
    + `<component objectid="101" transform="${turnItem(Q * 1.5, Q * 0.5)}"/></components></object>\n`);
  const items = [];
  for (let k = 0; k < t; k++) {
    const cx = (k % 64) * Q + Q / 2;
    const cy = Math.floor(k / 64) * Q + Q / 2;
    const transform = k % 5 === 3 ? mirrorItem(cx) : k % 7 === 5 ? turnItem(cx, cy) : null;
    items.push(`<item objectid="${100 + k}"${transform ? ` transform="${transform}"` : ''}/>`);
  }
  items.push(`<item objectid="99" transform="1 0 0 0 1 0 0 0 1 0 ${below} 0"/>`);
  put(`</resources><build>${items.join('')}</build></model>\n`, true);
  zip.end();
  if (xml >= MAX_STRING) throw new Error(`3mf-colour: the model XML is ${xml} bytes, past V8's string limit`);
  return { xml, tiles: t };
}

const f6 = (x) => String(Math.round(x * 1e6) / 1e6);

/** dae-exact: see the header. 45 tiles, so 1,474,560 triangles: an exact copy. */
function daeExact(w) {
  const TILES = 45;
  const effect = (id, shader, rgb, extra = '') => `<effect id="${id}"><profile_COMMON><technique sid="common"><${shader}><diffuse><color>${rgb.map((c) => num(c / 255)).join(' ')} 1</color></diffuse>${extra}</${shader}></technique></profile_COMMON></effect>`;
  w.write('<?xml version="1.0" encoding="utf-8"?>\n<COLLADA xmlns="http://www.collada.org/2005/11/COLLADASchema" version="1.4.1">'
    + '<asset><unit name="centimeter" meter="0.01"/><up_axis>Z_UP</up_axis></asset>\n<library_effects>'
    + effect('e0', 'phong', COLORS[0], '<shininess><float>20</float></shininess>')
    + effect('e1', 'phong', COLORS[1], '<specular><color>0.5 0.5 0.5 1</color></specular><shininess><float>40</float></shininess>')
    + effect('e2', 'lambert', COLORS[2])
    + effect('e3', 'phong', [230, 220, 200], '<transparent opaque="A_ONE"><color>1 1 1 0.5</color></transparent><transparency><float>1</float></transparency>')
    + effect('eL', 'lambert', [20, 20, 20])
    + '</library_effects>\n<library_materials>'
    + ['0', '1', '2', '3', 'L'].map((m) => `<material id="m${m}" name="material_${m}"><instance_effect url="#e${m}"/></material>`).join('')
    + '</library_materials>\n<library_lights>'
    + '<light id="sun" name="sun"><technique_common><directional><color>1 0.95 0.85</color></directional></technique_common></light>'
    + '<light id="bulb" name="bulb"><technique_common><point><color>0.9 0.9 1</color><constant_attenuation>1</constant_attenuation><linear_attenuation>0</linear_attenuation><quadratic_attenuation>0.0001</quadratic_attenuation></point></technique_common></light>'
    + '</library_lights>\n<library_geometries>\n');
  const source = (id, data, stride, names) => `<source id="${id}"><float_array id="${id}-a" count="${data.length}">${Array.from(data, num).join(' ')}</float_array>`
    + `<technique_common><accessor source="#${id}-a" count="${data.length / stride}" stride="${stride}">${names.map((n) => `<param name="${n}" type="float"/>`).join('')}</accessor></technique_common></source>`;
  for (let t = 0; t < TILES; t++) {
    const { positions, normals, uvs, index } = tile(t);
    const rgba = t % 2 === 1; // odd tiles carry an alpha too
    const colours = new Float32Array(V * (rgba ? 4 : 3));
    for (let v = 0; v < V; v++) {
      const z = positions[v * 3 + 2];
      const c = [0.5 + 0.5 * Math.sin(z), 0.5 + 0.5 * Math.cos(z * 0.7), 0.5 + 0.5 * Math.sin(z * 1.3 + 1)];
      if (rgba) c.push(0.25 + 0.75 * (((v * 7) % 13) / 12));
      colours.set(c, v * c.length);
    }
    const inputs = `<input semantic="VERTEX" source="#g${t}-v" offset="0"/><input semantic="NORMAL" source="#g${t}-n" offset="1"/>`
      + `<input semantic="TEXCOORD" source="#g${t}-t" offset="2" set="0"/><input semantic="COLOR" source="#g${t}-c" offset="3"/>`;
    const corners = (list) => list.map((i) => `${i} ${i} ${i} ${i}`).join(' ');
    const parts = [`<geometry id="g${t}" name="tile_${t}"><mesh>`,
      source(`g${t}-p`, positions, 3, ['X', 'Y', 'Z']), source(`g${t}-n`, normals, 3, ['X', 'Y', 'Z']), source(`g${t}-t`, uvs, 2, ['S', 'T']),
      source(`g${t}-c`, colours, rgba ? 4 : 3, rgba ? ['R', 'G', 'B', 'A'] : ['R', 'G', 'B']),
      `<vertices id="g${t}-v"><input semantic="POSITION" source="#g${t}-p"/></vertices>`];
    // Bands of 32 rows of quads, each with its own material symbol: groups of one geometry.
    const symbols = t % 3 === 2 ? ['a', 'b', 'c', 'a'] : ['a', 'b', 'a', 'b'];
    const rows = Q / symbols.length;
    for (let band = 0; band < symbols.length; band++) {
      const quads = [];
      for (let j = band * rows; j < (band + 1) * rows; j++) for (let i = 0; i < Q; i++) quads.push(j * (Q + 1) + i);
      if (t % 4 === 3) { // quads, as a polylist: ColladaLoader cuts each in two
        parts.push(`<polylist material="${symbols[band]}" count="${quads.length}">${inputs}<vcount>${quads.map(() => 4).join(' ')}</vcount>`
          + `<p>${quads.map((a) => corners([a, a + 1, a + Q + 2, a + Q + 1])).join(' ')}</p></polylist>`);
      } else {
        parts.push(`<triangles material="${symbols[band]}" count="${quads.length * 2}">${inputs}`
          + `<p>${quads.map((a) => corners([a, a + 1, a + Q + 2, a, a + Q + 2, a + Q + 1])).join(' ')}</p></triangles>`);
      }
    }
    // Contour lines along every 16th row, coloured as the vertices are.
    const segments = [];
    for (let j = 0; j <= Q; j += 16) for (let i = 0; i < Q; i++) segments.push(j * (Q + 1) + i, j * (Q + 1) + i + 1);
    parts.push(`<lines material="l" count="${segments.length / 2}"><input semantic="VERTEX" source="#g${t}-v" offset="0"/><input semantic="COLOR" source="#g${t}-c" offset="1"/>`
      + `<p>${segments.map((i) => `${i} ${i}`).join(' ')}</p></lines>`);
    parts.push('</mesh></geometry>\n');
    w.write(parts.join(''));
  }
  w.write('</library_geometries>\n<library_visual_scenes><visual_scene id="s">'
    // The lights: a turned parent, the sun turned again inside it, and a bulb.
    + '<node id="lights" name="lights"><translate>4000 2000 300</translate><rotate>0 0 1 30</rotate><rotate>1 0 0 -20</rotate>'
    + '<node id="sun" name="sun"><translate>100 -50 400</translate><rotate>1 0 0 -45</rotate><rotate>0 1 0 15</rotate><instance_light url="#sun"/></node>'
    + '<node id="bulb" name="bulb"><translate>-300 200 150</translate><instance_light url="#bulb"/></node></node>\n');
  const bind = (k) => `<bind_material><technique_common><instance_material symbol="a" target="#m${k % 3}"/><instance_material symbol="b" target="#m${(k + 1) % 3}"/>`
    + '<instance_material symbol="c" target="#m3"/><instance_material symbol="l" target="#mL"/></technique_common></bind_material>';
  for (let k = 0; k < TILES; k++) {
    const cx = (k % 64) * Q + Q / 2;
    const cy = Math.floor(k / 64) * Q + Q / 2;
    // Mirrored (across x, onto its own square) or turned a quarter about its centre; the rest as they are.
    const transform = k % 5 === 3 ? `<translate>${2 * cx} 0 0</translate><scale>-1 1 1</scale>`
      : k % 7 === 5 ? `<translate>${cx + cy} ${cy - cx} 0</translate><rotate>0 0 1 90</rotate>` : '';
    const hidden = k === 8 ? '<extra><technique profile="FCOLLADA"><visibility>0</visibility></technique></extra>' : '';
    w.write(`<node id="n${k}" name="tile_${k}">${transform}<instance_geometry url="#g${k}">${bind(k)}</instance_geometry>${hidden}</node>\n`);
  }
  w.write('</visual_scene></library_visual_scenes><scene><instance_visual_scene url="#s"/></scene></COLLADA>\n');
}

// ---- GLB and glTF (copy-worker/gltf/): one named node per part, each with one mesh of one primitive ----

const TILE_BYTES = V * 32 + T * 12; // positions, normals and UVs (32 bytes a vertex), and the uint32 index
const PATCH = 8; // quads per glb-many patch side
const PATCH_V = (PATCH + 1) * (PATCH + 1);
const PLAIN = COLORS.map((c, k) => ({
  name: `material_${k}`,
  pbrMetallicRoughness: { baseColorFactor: [...c.map((x) => x / 255), 1], metallicFactor: 0, roughnessFactor: 0.8 },
}));

/** glb-many's part i: an 8 × 8-quad patch about its own origin; its node puts it on a 200-wide grid. */
function patch(i) {
  const positions = new Float32Array(PATCH_V * 3);
  const normals = new Float32Array(PATCH_V * 3);
  for (let j = 0, v = 0; j <= PATCH; j++) {
    for (let k = 0; k <= PATCH; k++, v++) {
      positions.set([k, j, 0.25 * Math.sin((k + i) * 0.7) * Math.cos(j * 0.9)], v * 3);
      normals.set([0, 0, 1], v * 3);
    }
  }
  const index = new Uint32Array(PATCH * PATCH * 6);
  for (let j = 0, q = 0; j < PATCH; j++) {
    for (let k = 0; k < PATCH; k++, q += 6) {
      const a = j * (PATCH + 1) + k;
      index.set([a, a + 1, a + PATCH + 2, a, a + PATCH + 2, a + PATCH + 1], q);
    }
  }
  return { positions, normals, index, translation: [(i % 200) * 10, Math.floor(i / 200) * 10, 0] };
}

/**
 * Writes a GLB (or, with { gltf: true }, a .gltf whose one buffer is a base64 data: URI) in two passes over its
 * parts: the JSON first, which needs every buffer view's length and every position's bounds, then the binary,
 * part by part, so only one part is ever held. part(i) gives { positions, normals?, uvs?, index, translation? }
 * (Float32Array, Uint32Array) and is called twice for each i. Part i is node `part_<i>` with mesh `part_<i>`,
 * drawn with materials[materialOf(i)]. images: PNG bytes, held whole, one texture each, written first. light:
 * after the parts, node `lights` (turned and placed) holding node `lamp` (turned and placed), a point light.
 */
function writeGltf(w, count, part, { materials, materialOf, images = [], gltf = false, light = false }) {
  const json = {
    asset: { version: '2.0', generator: 'Stiko fidelity gate (make_big.mjs)' },
    ...(light ? {
      extensionsUsed: ['KHR_lights_punctual'],
      extensions: { KHR_lights_punctual: { lights: [{ name: 'lamp', type: 'point', color: [1, 0.95, 0.85], intensity: 800 }] } },
    } : {}),
    scene: 0,
    scenes: [{ nodes: Array.from({ length: count }, (_, i) => i) }],
    nodes: [], meshes: [], materials, accessors: [], bufferViews: [],
  };
  let offset = 0;
  const view = (byteLength, target) => {
    json.bufferViews.push({ buffer: 0, byteOffset: offset, byteLength, ...(target ? { target } : {}) });
    offset += byteLength;
    return json.bufferViews.length - 1;
  };
  if (images.length) {
    json.images = images.map((bytes) => ({ bufferView: view(bytes.length), mimeType: 'image/png' }));
    json.textures = images.map((_, k) => ({ source: k }));
  }
  const padding = (4 - (offset % 4)) % 4; // accessors start on 4 bytes
  offset += padding;
  for (let i = 0; i < count; i++) {
    const p = part(i);
    const min = [Infinity, Infinity, Infinity];
    const max = [-Infinity, -Infinity, -Infinity];
    for (let k = 0; k < p.positions.length; k++) {
      min[k % 3] = Math.min(min[k % 3], p.positions[k]);
      max[k % 3] = Math.max(max[k % 3], p.positions[k]);
    }
    const n = p.positions.length / 3;
    const accessor = (array, type, extra = {}) => {
      json.accessors.push({ bufferView: view(array.byteLength, array instanceof Uint32Array ? 34963 : 34962),
        componentType: array instanceof Uint32Array ? 5125 : 5126, count: array instanceof Uint32Array ? array.length : n, type, ...extra });
      return json.accessors.length - 1;
    };
    const attributes = { POSITION: accessor(p.positions, 'VEC3', { min, max }) };
    if (p.normals) attributes.NORMAL = accessor(p.normals, 'VEC3');
    if (p.uvs) attributes.TEXCOORD_0 = accessor(p.uvs, 'VEC2');
    const indices = accessor(p.index, 'SCALAR');
    json.meshes.push({ name: `part_${i}`, primitives: [{ attributes, indices, material: materialOf(i) }] });
    json.nodes.push({ name: `part_${i}`, mesh: i, ...(p.translation ? { translation: p.translation } : {}) });
  }
  if (light) {
    // A turn of deg degrees about a unit axis, as a glTF quaternion (x, y, z, w).
    const turn = (deg, axis) => [...axis.map((a) => a * Math.sin((deg * Math.PI) / 360)), Math.cos((deg * Math.PI) / 360)];
    json.scenes[0].nodes.push(count);
    json.nodes.push({ name: 'lights', translation: [64, 64, 120], rotation: turn(30, [0, 0, 1]), children: [count + 1] });
    json.nodes.push({ name: 'lamp', translation: [12, -20, 40], rotation: turn(45, [1, 0, 0]), extensions: { KHR_lights_punctual: { light: 0 } } });
  }
  const bytes = offset;
  const parts = function* () {
    yield* images;
    yield Buffer.alloc(padding);
    for (let i = 0; i < count; i++) {
      const p = part(i);
      for (const a of [p.positions, p.normals, p.uvs, p.index]) if (a) yield Buffer.from(a.buffer, a.byteOffset, a.byteLength);
    }
  };
  if (gltf) {
    json.buffers = [{ byteLength: bytes, uri: 'data:application/octet-stream;base64,' }];
    const text = JSON.stringify(json);
    const cut = text.lastIndexOf('"}]}'); // the uri's closing quote, the buffer, the list and the document
    w.write(text.slice(0, cut));
    let carry = Buffer.alloc(0); // base64 goes 3 bytes at a time: what is left over waits for the next chunk
    for (const chunk of parts()) {
      const all = carry.length ? Buffer.concat([carry, chunk]) : chunk;
      const whole = all.length - (all.length % 3);
      w.write(all.subarray(0, whole).toString('base64'));
      carry = Buffer.from(all.subarray(whole));
    }
    w.write(carry.toString('base64'));
    w.write(text.slice(cut));
    return;
  }
  json.buffers = [{ byteLength: bytes }];
  const text = Buffer.from(JSON.stringify(json));
  const jsonChunk = Buffer.concat([text, Buffer.alloc((4 - (text.length % 4)) % 4, 0x20)]);
  const header = Buffer.alloc(20);
  header.write('glTF', 0, 'latin1');
  header.writeUInt32LE(2, 4);
  header.writeUInt32LE(12 + 8 + jsonChunk.length + 8 + bytes, 8);
  header.writeUInt32LE(jsonChunk.length, 12);
  header.writeUInt32LE(0x4e4f534a, 16); // JSON
  w.write(header);
  w.write(jsonChunk);
  const bin = Buffer.alloc(8);
  bin.writeUInt32LE(bytes, 0);
  bin.writeUInt32LE(0x004e4942, 4); // BIN
  w.write(bin);
  for (const chunk of parts()) w.write(chunk);
}

const tilePart = (i) => {
  const { positions, normals, uvs, index } = tile(i);
  return { positions, normals, uvs, index };
};

function glbParts(w, target, gltf = false) {
  const binary = gltf ? (target * 3) / 4 : target; // a .gltf's text holds 4 base64 characters per 3 bytes
  writeGltf(w, Math.max(1, Math.ceil(binary / TILE_BYTES)), tilePart, { materials: PLAIN, materialOf: (i) => i % 3, gltf, light: true });
}

function glbMany(w, count) {
  writeGltf(w, count, patch, { materials: PLAIN, materialOf: (i) => i % 3 });
}

function glbTextured(w, target) {
  const side = target >= 64 * MIB ? 4096 : 128;
  const images = [];
  let bytes = 0;
  while (images.length === 0 || bytes < target) {
    const image = terrainTexture(side, images.length);
    images.push(image);
    bytes += image.length + TILE_BYTES;
  }
  const materials = images.map((_, k) => ({
    name: `textured_${k}`, pbrMetallicRoughness: { baseColorTexture: { index: k }, metallicFactor: 0, roughnessFactor: 0.8 },
  }));
  writeGltf(w, images.length, tilePart, { materials, materialOf: (i) => i, images });
}

const [kind, out, mib] = process.argv.slice(2);
const target = Number(mib ?? 300) * MIB;
const KINDS = {
  obj, stl, ply, dae, '3mf': threeMf, '3ds': tds,
  'glb-parts': glbParts, 'glb-textured': glbTextured, 'gltf-big': (w, bytes) => glbParts(w, bytes, true),
};
const FIXED = ['obj-exact', 'dae-exact', '3mf-colour', 'glb-many'];
if (!(kind in KINDS) && !FIXED.includes(kind)) {
  process.stderr.write('usage: make_big.mjs <obj|obj-exact|stl|ply|dae|dae-exact|3mf|3mf-colour|3ds|glb-parts|glb-many|glb-textured|gltf-big> <out> [MiB | parts]\n');
  process.exit(64);
}
const w = sink(out);
let note = '';
if (kind === 'obj-exact') obj(w, 0, 45);
else if (kind === 'dae-exact') daeExact(w);
else if (kind === '3mf-colour') {
  const { xml, tiles } = threeMfColour(w, Number(mib ?? 440) * MIB);
  note = `, model XML ${(xml / MIB).toFixed(1)} MiB, ${tiles} tiles + 2 in a component`;
} else if (kind === 'glb-many') {
  const parts = Number(mib ?? PARTS_LINE + 1000);
  glbMany(w, parts);
  note = `, ${parts} parts`;
} else KINDS[kind](w, target);
w.close();
const size = statSync(out).size;
// At their full sizes these must get a copy: over 100 MiB.
if ((kind === 'obj-exact' || kind === 'dae-exact' || (kind === '3mf-colour' && mib === undefined)) && size <= 100 * MIB) {
  throw new Error(`${kind} is ${size} bytes: not over 100 MiB`);
}
process.stdout.write(`${kind}: ${(size / MIB).toFixed(1)} MiB${note}\n`);
