// Small synthetic files of every mesh format, written from code: nothing here comes from a customer or
// from a real model. The names include 'secret-part-name' so tests can check no name reaches a log.
import { strToU8, zipSync } from 'fflate';

const PNG_1X1 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
export const pngBytes = () => Buffer.from(PNG_1X1, 'base64');
export const pngDataUrl = () => `data:image/png;base64,${PNG_1X1}`;

/** A twisted ring: 36 points, 48 triangles, every coordinate exact in float32. */
export function ring(n = 12) {
  const v = [];
  const f = [];
  for (let i = 0; i < n; i++) {
    const a = (i / n) * 2 * Math.PI;
    for (const [r, z] of [[4, 0], [5, 0.5], [4, 1]]) {
      v.push([Math.fround(r * Math.cos(a)), Math.fround(r * Math.sin(a)), Math.fround(z + (i % 3) / 8)]);
    }
  }
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    for (let k = 0; k < 2; k++) {
      const a = i * 3 + k, b = i * 3 + k + 1, c = j * 3 + k, d = j * 3 + k + 1;
      f.push([a, c, b], [b, c, d]);
    }
  }
  return { v, f };
}

export function objText() {
  const { v, f } = ring();
  const face = ([a, b, c]) => `f ${a + 1}/${a + 1} ${b + 1}/${b + 1} ${c + 1}/${c + 1}`;
  return [
    '# synthetic', 'o secret-part-name', 's 1',
    ...v.map(([x, y, z], i) => `v ${x} ${y} ${z} ${(i % 3) / 2} 0.5 1`),
    ...v.map((_, i) => `vt ${(i % 7) / 7} ${(i % 5) / 5}`),
    'usemtl red', ...f.slice(0, 12).map(face),
    'usemtl blue', ...f.slice(12).map(face),
    'o wire', 'l 1 2 3 4',
    'o dots', 'p 5 6 7',
  ].join('\n') + '\n';
}

export function stlBinary() {
  const { v, f } = ring();
  const b = Buffer.alloc(84 + f.length * 50);
  b.write('synthetic', 0, 'latin1');
  b.writeUInt32LE(f.length, 80);
  f.forEach((tri, i) => {
    const o = 84 + i * 50; // the facet normal stays 0, 0, 0: the copy drops it anyway
    tri.forEach((k, j) => v[k].forEach((c, axis) => b.writeFloatLE(c, o + 12 + j * 12 + axis * 4)));
  });
  return b;
}

/**
 * A binary STL coloured as VisCAM and SolidView write it: "COLOR=" and a default RGBA in the header, and a
 * 15-bit colour in each facet's attribute bytes (bit 15 set: that facet takes the default). STLLoader reads
 * it as vertex colours.
 */
export function stlColoured() {
  const b = stlBinary();
  b.fill(0, 0, 80);
  b.write('COLOR=', 0, 'latin1');
  b.set([200, 100, 50, 255], 6);
  const n = b.readUInt32LE(80);
  for (let i = 0; i < n; i++) b.writeUInt16LE(i % 3 === 0 ? 0x8000 : ((i * 7) % 32) | (((i * 3) % 32) << 5) | (((i * 5) % 32) << 10), 84 + i * 50 + 48);
  return b;
}

export function stlAscii() {
  const { v, f } = ring();
  const out = ['solid synthetic'];
  for (const tri of f) {
    out.push(' facet normal 0 0 1', '  outer loop', ...tri.map((k) => `   vertex ${v[k].join(' ')}`), '  endloop', ' endfacet');
  }
  out.push('endsolid synthetic');
  return out.join('\n') + '\n';
}

export function plyAscii() {
  const { v, f } = ring();
  return [
    'ply', 'format ascii 1.0', `element vertex ${v.length}`, 'property float x', 'property float y', 'property float z',
    'property uchar red', 'property uchar green', 'property uchar blue',
    `element face ${f.length}`, 'property list uchar int vertex_indices', 'end_header',
    ...v.map((p, i) => `${p.join(' ')} ${(i * 40) % 256} 128 255`),
    ...f.map((t) => `3 ${t.join(' ')}`),
  ].join('\n') + '\n';
}

export function plyBinary() {
  const { v, f } = ring();
  const header = Buffer.from([
    'ply', 'format binary_little_endian 1.0', `element vertex ${v.length}`, 'property float x', 'property float y', 'property float z',
    `element face ${f.length}`, 'property list uchar uint vertex_indices', 'end_header', '',
  ].join('\n'), 'latin1');
  const body = Buffer.alloc(v.length * 12 + f.length * 13);
  let o = 0;
  for (const p of v) for (const c of p) { body.writeFloatLE(c, o); o += 4; }
  for (const t of f) {
    body.writeUInt8(3, o++);
    for (const k of t) { body.writeUInt32LE(k, o); o += 4; }
  }
  return Buffer.concat([header, body]);
}

/** A scan with no faces: points only. */
export function plyPoints() {
  const { v } = ring();
  return ['ply', 'format ascii 1.0', `element vertex ${v.length}`, 'property float x', 'property float y', 'property float z', 'end_header',
    ...v.map((p) => p.join(' '))].join('\n') + '\n';
}

/** texture: a file name the blue material's diffuse map points at, next to the file (never inside it). */
export function daeText(texture) {
  const { v, f } = ring();
  const list = (tris) => tris.flat().join(' ');
  const blue = texture
    ? '<newparam sid="surf"><surface type="2D"><init_from>img</init_from></surface></newparam><newparam sid="samp"><sampler2D><source>surf</source></sampler2D></newparam><technique sid="common"><lambert><diffuse><texture texture="samp" texcoord="UV"/></diffuse></lambert></technique>'
    : '<technique sid="common"><lambert><diffuse><color>0 0 1 1</color></diffuse></lambert></technique>';
  return `<?xml version="1.0" encoding="utf-8"?>
<COLLADA xmlns="http://www.collada.org/2005/11/COLLADASchema" version="1.4.1">
  <asset><unit name="centimeter" meter="0.01"/><up_axis>Z_UP</up_axis></asset>${texture ? `
  <library_images><image id="img"><init_from>${texture}</init_from></image></library_images>` : ''}
  <library_effects>
    <effect id="red-fx"><profile_COMMON><technique sid="common"><phong><diffuse><color>1 0 0 1</color></diffuse><shininess><float>20</float></shininess></phong></technique></profile_COMMON></effect>
    <effect id="blue-fx"><profile_COMMON>${blue}</profile_COMMON></effect>
  </library_effects>
  <library_materials>
    <material id="red" name="red"><instance_effect url="#red-fx"/></material>
    <material id="blue" name="blue"><instance_effect url="#blue-fx"/></material>
  </library_materials>
  <library_geometries>
    <geometry id="ring" name="ring"><mesh>
      <source id="ring-pos"><float_array id="ring-pos-a" count="${v.length * 3}">${v.flat().join(' ')}</float_array>
        <technique_common><accessor source="#ring-pos-a" count="${v.length}" stride="3"><param name="X" type="float"/><param name="Y" type="float"/><param name="Z" type="float"/></accessor></technique_common></source>
      <vertices id="ring-v"><input semantic="POSITION" source="#ring-pos"/></vertices>
      <triangles material="m0" count="12"><input semantic="VERTEX" source="#ring-v" offset="0"/><p>${list(f.slice(0, 12))}</p></triangles>
      <polylist material="m1" count="${f.length - 12}"><input semantic="VERTEX" source="#ring-v" offset="0"/><vcount>${f.slice(12).map(() => 3).join(' ')}</vcount><p>${list(f.slice(12))}</p></polylist>
      <lines count="2"><input semantic="VERTEX" source="#ring-v" offset="0"/><p>0 1 1 2</p></lines>
    </mesh></geometry>
  </library_geometries>
  <library_lights><light id="sun" name="sun"><technique_common><directional><color>1 0.9 0.8</color></directional></technique_common></light></library_lights>
  <library_visual_scenes><visual_scene id="scene">
    <node id="outer" name="outer"><translate>1 2 3</translate><rotate>0 0 1 30</rotate>
      <node id="part" name="secret-part-name"><scale>1 1 2</scale>
        <instance_geometry url="#ring"><bind_material><technique_common>
          <instance_material symbol="m0" target="#red"/><instance_material symbol="m1" target="#blue"/>
        </technique_common></bind_material></instance_geometry>
      </node>
    </node>
    <node id="light" name="sun"><rotate>1 0 0 -45</rotate><instance_light url="#sun"/></node>
  </visual_scene></library_visual_scenes>
  <scene><instance_visual_scene url="#scene"/></scene>
</COLLADA>
`;
}

export function model3mf(colored) {
  const { v, f } = ring();
  const vertices = v.map(([x, y, z]) => `<vertex x="${x}" y="${y}" z="${z}"/>`).join('');
  const triangles = f.map(([a, b, c]) => `<triangle v1="${a}" v2="${b}" v3="${c}"${colored ? ' pid="9" p1="0"' : ''}/>`).join('');
  return `<?xml version="1.0" encoding="UTF-8"?>
<model unit="millimeter" xml:lang="en-US" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02">
  <resources>
    ${colored ? '<basematerials id="9"><base name="red" displaycolor="#FF0000"/></basematerials>' : ''}
    <object id="1" type="model" name="secret-part-name"><mesh><vertices>${vertices}</vertices><triangles>${triangles}</triangles></mesh></object>
    <object id="2" type="model" name="pair"><components><component objectid="1"/><component objectid="1" transform="1 0 0 0 1 0 0 0 1 12 0 0"/></components></object>
  </resources>
  <build><item objectid="2" transform="0 1 0 -1 0 0 0 0 1 0 0 3"/><item objectid="1"/></build>
</model>`;
}

/**
 * A 3MF model of rings, one object each, the k-th's build item moving it 12 × k along x, after `resources`
 * (XML; '' for none). objects: [{ attrs, props }]: attrs, the object's own extra attributes (' pid="7"');
 * props(a, b, c, i), the extra attributes of its i-th triangle, whose corners are a, b and c. Each object is
 * named 'secret-part-name-<its id>'. The materials namespace is declared under the m: prefix.
 */
export function ringsModel(resources, objects) {
  const { v, f } = ring();
  const vertices = v.map(([x, y, z]) => `<vertex x="${x}" y="${y}" z="${z}"/>`).join('');
  const object = ({ attrs = '', props = () => '' }, k) => `<object id="${k + 1}" type="model" name="secret-part-name-${k + 1}"${attrs}><mesh>`
    + `<vertices>${vertices}</vertices><triangles>${f.map(([a, b, c], i) => `<triangle v1="${a}" v2="${b}" v3="${c}"${props(a, b, c, i)}/>`).join('')}</triangles></mesh></object>`;
  return `<?xml version="1.0" encoding="UTF-8"?>
<model unit="millimeter" xml:lang="en-US" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02" xmlns:m="http://schemas.microsoft.com/3dmanufacturing/material/2015/02">
  <resources>
    ${resources}
    ${objects.map(object).join('\n    ')}
  </resources>
  <build>${objects.map((_, k) => `<item objectid="${k + 1}" transform="1 0 0 0 1 0 0 0 1 ${12 * k} 0 0"/>`).join('')}</build>
</model>`;
}

/**
 * A model relationships part (3D/_rels/<model>.rels) with one texture Relationship per target; a null target
 * writes a Relationship with no Target.
 */
export function modelRels(...targets) {
  return '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
    + targets.map((target, k) => `<Relationship${target === null ? '' : ` Target="${target}"`} Id="tex${k}" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dtexture"/>`).join('')
    + '</Relationships>';
}

/** threeMfPackage's parts for one image, the 1 × 1 PNG at /3D/Texture/secret-texture.png, and its relationship. */
export const textureParts = () => ({
  '3D/_rels/3dmodel.model.rels': modelRels('/3D/Texture/secret-texture.png'),
  '3D/Texture/secret-texture.png': pngBytes(),
});

/**
 * A copy of a zip (one fflate wrote: no comments, no ZIP64) whose central directory leaves the uncompressed
 * size of the entry `name` to a ZIP64 field (0xFFFFFFFF), as a writer does for an entry of 4 GiB or more.
 * The local headers keep the real size, so a streaming read is unchanged.
 */
export function withZip64Size(zip, name) {
  const out = Buffer.from(zip);
  const end = out.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  const count = out.readUInt16LE(end + 10);
  for (let p = out.readUInt32LE(end + 16), k = 0; k < count; k++) {
    const nameLength = out.readUInt16LE(p + 28);
    if (out.toString('utf8', p + 46, p + 46 + nameLength) === name) out.writeUInt32LE(0xffffffff, p + 24);
    p += 46 + nameLength + out.readUInt16LE(p + 30) + out.readUInt16LE(p + 32);
  }
  return out;
}

const CONTENT_TYPES_3MF = '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/><Default Extension="png" ContentType="image/png"/></Types>';
const RELS_3MF = '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Target="/3D/3dmodel.model" Id="rel0" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/></Relationships>';

/**
 * A 3MF package: content types, the root relationships and the model part, plus any other parts (a texture,
 * the model's own relationships). A part given as null is left out; model null leaves out the model part.
 * options: fflate's zip options ({ level: 0 } stores every part uncompressed).
 */
export function threeMfPackage(model, parts = {}, options = {}) {
  const entries = { '[Content_Types].xml': CONTENT_TYPES_3MF, '_rels/.rels': RELS_3MF, '3D/3dmodel.model': model, ...parts };
  return Buffer.from(zipSync(Object.fromEntries(Object.entries(entries)
    .filter(([, data]) => data !== null)
    .map(([name, data]) => [name, typeof data === 'string' ? strToU8(data) : new Uint8Array(data)])), options));
}

/** colored: triangles take a base material, which the streaming reader declines (three's loader reads it). */
export function threeMf(colored = false) {
  return threeMfPackage(model3mf(colored));
}

/** The plain model with every attribute in single quotes and spaced around its =, as XML also allows. */
export function threeMfQuoted() {
  return threeMfPackage(model3mf(false).replace(/([\w:]+)="([^"]*)"/g, "$1 = '$2'"));
}

/**
 * The 3MF materials extension: one ring textured through a texture2d group (a PNG inside the package), one
 * coloured corner by corner from a colour group, one in a base material with metallic display properties.
 * prefix: write the extension's elements as most exporters do, under a namespace prefix ('m:'); '' writes
 * the same file without prefixes.
 */
export function threeMfMaterials(prefix = '') {
  const P = prefix;
  const { v, f } = ring();
  const vertices = v.map(([x, y, z]) => `<vertex x="${x}" y="${y}" z="${z}"/>`).join('');
  const mesh = (props) => `<mesh><vertices>${vertices}</vertices><triangles>${f.map(([a, b, c]) => `<triangle v1="${a}" v2="${b}" v3="${c}"${props(a, b, c)}/>`).join('')}</triangles></mesh>`;
  const ns = P ? ` xmlns:${P.slice(0, -1)}="http://schemas.microsoft.com/3dmanufacturing/material/2015/02"` : '';
  const model = `<?xml version="1.0" encoding="UTF-8"?>
<model unit="millimeter" xml:lang="en-US" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02"${ns}>
  <resources>
    <${P}texture2d id="5" path="/3D/Texture/secret-texture.png" contenttype="image/png" tilestyleu="mirror" filter="nearest"/>
    <${P}texture2dgroup id="6" texid="5">${v.map((_, i) => `<${P}tex2coord u="${(i % 7) / 7}" v="${(i % 5) / 5}"/>`).join('')}</${P}texture2dgroup>
    <${P}colorgroup id="7"><${P}color color="#FF0000"/><${P}color color="#00FF00"/><${P}color color="#0000FF80"/></${P}colorgroup>
    <${P}pbmetallicdisplayproperties id="8"><${P}pbmetallic name="steel" metallicness="0.875" roughness="0.25"/></${P}pbmetallicdisplayproperties>
    <basematerials id="9"><base name="steel" displaycolor="#808080" displaypropertiesid="8"/></basematerials>
    <object id="1" type="model" name="textured">${mesh((a, b, c) => ` pid="6" p1="${a}" p2="${b}" p3="${c}"`)}</object>
    <object id="2" type="model" name="coloured">${mesh((a, b, c) => ` pid="7" p1="${a % 3}" p2="${b % 3}" p3="${c % 3}"`)}</object>
    <object id="3" type="model" name="steel" pid="9" pindex="0">${mesh(() => '')}</object>
  </resources>
  <build><item objectid="1"/><item objectid="2" transform="1 0 0 0 1 0 0 0 1 12 0 0"/><item objectid="3" transform="1 0 0 0 1 0 0 0 1 24 0 0"/></build>
</model>`;
  return threeMfPackage(model, {
    '3D/_rels/3dmodel.model.rels': '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Target="/3D/Texture/secret-texture.png" Id="rel1" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dtexture"/></Relationships>',
    '3D/Texture/secret-texture.png': pngBytes(),
  });
}

/** A binary 3DS: one object with two material groups. */
export function tds() {
  const { v, f } = ring();
  const chunk = (id, ...parts) => {
    const body = Buffer.concat(parts);
    const head = Buffer.alloc(6);
    head.writeUInt16LE(id, 0);
    head.writeUInt32LE(6 + body.length, 2);
    return Buffer.concat([head, body]);
  };
  const cstr = (s) => Buffer.from(`${s}\0`, 'latin1');
  const u16 = (...n) => { const b = Buffer.alloc(2 * n.length); n.forEach((x, i) => b.writeUInt16LE(x, 2 * i)); return b; };
  const u32 = (n) => { const b = Buffer.alloc(4); b.writeUInt32LE(n); return b; };
  const f32 = (list) => { const b = Buffer.alloc(4 * list.length); list.forEach((x, i) => b.writeFloatLE(x, 4 * i)); return b; };
  const material = (name, [r, g, b]) => chunk(0xafff, chunk(0xa000, cstr(name)), chunk(0xa020, chunk(0x0011, Buffer.from([r, g, b]))));
  const group = (name, faces) => chunk(0x4130, cstr(name), u16(faces.length), u16(...faces));
  const all = f.map((_, i) => i);
  const mesh = chunk(0x4100,
    chunk(0x4110, u16(v.length), f32(v.flat())),
    chunk(0x4120, u16(f.length), ...f.map(([a, b, c]) => u16(a, b, c, 0)), group('red', all.slice(0, 12)), group('blue', all.slice(12))));
  return chunk(0x4d4d, chunk(0x0002, u32(3)),
    chunk(0x3d3d, chunk(0x3d3e, u32(3)), material('red', [255, 0, 0]), material('blue', [0, 0, 255]), chunk(0x4000, cstr('secret-part-name'), mesh)));
}

/** An ASCII FBX 7.4: one model, two materials by polygon. FBXLoader is the judge of this text. */
export function fbxAscii() {
  const { v, f } = ring();
  const pvi = f.flatMap(([a, b, c]) => [a, b, -c - 1]);
  return `; FBX 7.4.0 project file
FBXHeaderExtension:  {
	FBXHeaderVersion: 1003
	FBXVersion: 7400
}
Objects:  {
	Geometry: 1000, "Geometry::ring", "Mesh" {
		Vertices: *${v.length * 3} {
			a: ${v.flat().join(',')}
		}
		PolygonVertexIndex: *${pvi.length} {
			a: ${pvi.join(',')}
		}
		GeometryVersion: 124
		LayerElementMaterial: 0 {
			Version: 101
			Name: ""
			MappingInformationType: "ByPolygon"
			ReferenceInformationType: "IndexToDirect"
			Materials: *${f.length} {
				a: ${f.map((_, i) => (i < 12 ? 0 : 1)).join(',')}
			}
		}
		Layer: 0 {
			Version: 100
			LayerElement:  {
				Type: "LayerElementMaterial"
				TypedIndex: 0
			}
		}
	}
	Model: 2000, "Model::secret-part-name", "Mesh" {
		Version: 232
		Properties70:  {
			P: "Lcl Translation", "Lcl Translation", "", "A",1,2,3
			P: "Lcl Rotation", "Lcl Rotation", "", "A",0,0,30
		}
	}
	Material: 3000, "Material::red", "" {
		Version: 102
		ShadingModel: "phong"
		Properties70:  {
			P: "DiffuseColor", "Color", "", "A",1,0,0
			P: "Shininess", "double", "Number", "",20
		}
	}
	Material: 3001, "Material::blue", "" {
		Version: 102
		ShadingModel: "lambert"
		Properties70:  {
			P: "DiffuseColor", "Color", "", "A",0,0,1
		}
	}
}
Connections:  {
	C: "OO",1000,2000
	C: "OO",3000,2000
	C: "OO",3001,2000
	C: "OO",2000,0
}
`;
}

/** One file of every format and shape the fixtures cover, as [format, bytes or text]. */
export const FIXTURE_FILES = [
  ['obj', objText()], ['stl', stlBinary()], ['ply', plyBinary()],
  ['dae', daeText()], ['3mf', threeMf()], ['3mf', threeMf(true)],
  ['3ds', tds()], ['fbx', fbxAscii()],
  // The materials extension, with and without the m: prefix most exporters write; attributes in single
  // quotes; a texture the file names but does not hold; ASCII and point-only PLY; ASCII and coloured STL.
  ['3mf', threeMfMaterials('m:')], ['3mf', threeMfMaterials('')], ['3mf', threeMfQuoted()],
  ['dae', daeText('tex.png')], ['ply', plyAscii()], ['ply', plyPoints()],
  ['stl', stlAscii()], ['stl', stlColoured()],
];
