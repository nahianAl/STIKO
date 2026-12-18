import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { resolveObjectURL } from 'node:buffer';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { THREE, imageBytes, withLocalNames } from '../three_env.mjs';
import { OBJLoader } from 'three/examples/jsm/loaders/OBJLoader.js';
import { STLLoader } from 'three/examples/jsm/loaders/STLLoader.js';
import { PLYLoader } from 'three/examples/jsm/loaders/PLYLoader.js';
import { ColladaLoader } from 'three/examples/jsm/loaders/ColladaLoader.js';
import { ThreeMFLoader } from 'three/examples/jsm/loaders/3MFLoader.js';
import { FBXLoader } from 'three/examples/jsm/loaders/FBXLoader.js';
import { TDSLoader } from 'three/examples/jsm/loaders/TDSLoader.js';
import { readMesh } from '../read_mesh.mjs';
import { Grow, MAX_PIDS, decodeReferences, read3mf } from '../threemf_stream.mjs';
import { expandedPositions, sceneSummary, textureBytes } from '../describe.mjs';
import * as fixtures from './fixtures.mjs';

console.warn = console.info = console.debug = console.error = () => {}; // the loaders' own chatter (ThreeMFLoader logs "Unsupported resource type." for each group it skips)
const files = {};
let dir;
before(() => {
  dir = mkdtempSync(join(tmpdir(), 'mesh-read-'));
  const put = (name, data) => writeFileSync((files[name] = join(dir, name)), data);
  put('a.obj', fixtures.objText());
  put('b.stl', fixtures.stlBinary());
  put('c.stl', fixtures.stlAscii());
  put('d.ply', fixtures.plyAscii());
  put('e.ply', fixtures.plyBinary());
  put('f.ply', fixtures.plyPoints());
  put('g.dae', fixtures.daeText());
  put('h.3mf', fixtures.threeMf());
  put('i.3mf', fixtures.threeMf(true));
  put('j.3ds', fixtures.tds());
  put('k.fbx', fixtures.fbxAscii());
  put('l.3mf', fixtures.threeMfMaterials());
  put('m.3mf', fixtures.threeMfMaterials('m:'));
  put('n.3mf', fixtures.threeMfQuoted());
  put('o.dae', fixtures.daeText('tex.tga'));
});
const bytes = (name) => { const b = readFileSync(files[name] ?? name); return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength); };
const text = (name) => readFileSync(files[name], 'utf8');
const drawn = (summary) => summary.filter((o) => o.attributes).length;
async function same(ours, three) {
  const a = await sceneSummary(ours);
  assert.ok(drawn(a) > 0, 'the fixture has something to draw');
  assert.deepEqual(a, await sceneSummary(three));
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 0)); // images arrive a task later (three_env)

/** For each mesh, in traversal order: its material and its map, numbered by first use. A copy shares what the loader shares. */
function sharing(root) {
  const materials = new Map();
  const textures = new Map();
  const number = (seen, x) => {
    if (!seen.has(x)) seen.set(x, seen.size);
    return seen.get(x);
  };
  const out = [];
  root.traverse((o) => {
    if (o.isMesh) out.push([number(materials, o.material), o.material.map ? number(textures, o.material.map) : null]);
  });
  return out;
}

/**
 * Writes the 3MF and checks that the streaming reader covers it and builds what ThreeMFLoader builds (as a
 * browser runs it: elements by local name), sharing included. Returns the streamed root.
 */
async function streamsAsThree(name, data) {
  const path = join(dir, name);
  writeFileSync(path, data);
  const streamed = read3mf(path);
  assert.ok(streamed.root, `the streaming reader covers ${name}: ${streamed.unsupported}`);
  const three = withLocalNames(() => new ThreeMFLoader().parse(bytes(path)));
  await tick();
  await same(streamed.root, three);
  assert.deepEqual(sharing(streamed.root), sharing(three), `${name}: the same materials and textures shared`);
  return streamed.root;
}

/** Writes the 3MF and checks that the streaming reader declines it, for this reason. Returns its path. */
function declines(name, data, reason) {
  const path = join(dir, name);
  writeFileSync(path, data);
  const streamed = read3mf(path);
  assert.equal(streamed.root, null, name);
  assert.ok(streamed.unsupported.includes(reason), `${name}: ${streamed.unsupported}`);
  return path;
}

/** The meshes under root, in traversal order. */
const meshesOf = (root) => {
  const out = [];
  root.traverse((o) => { if (o.isMesh) out.push(o); });
  return out;
};

test('OBJ: the streaming reader builds what OBJLoader builds', async () => {
  const r = await readMesh(files['a.obj'], 'obj');
  assert.deepEqual([r.zUp, r.defaultMaterial], [false, false]);
  await same(r.root, new OBJLoader().parse(text('a.obj')));
});

test('DAE: the streaming reader builds what ColladaLoader builds', async () => {
  await same((await readMesh(files['g.dae'], 'dae')).root, new ColladaLoader().parse(text('g.dae'), '').scene);
});

test('3MF: the streaming reader builds what ThreeMFLoader builds, plain or in a base material', async () => {
  for (const name of ['h.3mf', 'i.3mf']) {
    assert.ok(read3mf(files[name]).root, `the streaming reader covers ${name}`);
    const r = await readMesh(files[name], '3mf');
    assert.equal(r.zUp, true, name);
    await same(r.root, new ThreeMFLoader().parse(bytes(name)));
  }
});

test('PLY: the streaming reader builds what PLYLoader builds, plus the viewer’s normals', async () => {
  for (const name of ['d.ply', 'e.ply', 'f.ply']) {
    const r = await readMesh(files[name], 'ply');
    assert.equal(r.defaultMaterial, true, name);
    const g = new PLYLoader().parse(bytes(name));
    g.computeVertexNormals();
    await same(new THREE.Mesh(r.root.geometry), new THREE.Mesh(g));
  }
});

test('STL: welded, without normals, the same triangles in the same order', async () => {
  for (const name of ['b.stl', 'c.stl']) {
    const r = await readMesh(files[name], 'stl');
    const g = r.root.geometry;
    assert.equal(r.defaultMaterial, true, name);
    assert.equal(g.getAttribute('normal'), undefined, name);
    assert.ok(g.index && g.attributes.position.count < g.index.count, `${name}: corners are shared`);
    assert.deepEqual(expandedPositions(g), Array.from(new STLLoader().parse(bytes(name)).attributes.position.array), name);
  }
});

test('FBX and 3DS: three’s own loaders', async () => {
  await same((await readMesh(files['k.fbx'], 'fbx')).root, new FBXLoader().parse(bytes('k.fbx'), ''));
  await same((await readMesh(files['j.3ds'], '3ds')).root, new TDSLoader().parse(bytes('j.3ds'), ''));
});

test('a file its loader rejects throws', async () => {
  writeFileSync(join(dir, 'bad.fbx'), 'not an fbx');
  await assert.rejects(readMesh(join(dir, 'bad.fbx'), 'fbx'));
});

test('3MF: a file ThreeMFLoader rejects throws: not a zip, no relationships, no model part, no build', async () => {
  const cases = {
    'bad.3mf': Buffer.from('not a 3mf at all'),
    'bad-no-rels.3mf': fixtures.threeMfPackage(fixtures.model3mf(), { '_rels/.rels': null }),
    'bad-no-model.3mf': fixtures.threeMfPackage(null),
    'bad-no-build.3mf': fixtures.threeMfPackage(fixtures.model3mf().replace(/<build>.*<\/build>/s, '')),
  };
  for (const [name, data] of Object.entries(cases)) {
    writeFileSync(join(dir, name), data);
    assert.throws(() => new ThreeMFLoader().parse(bytes(join(dir, name))), name);
    await assert.rejects(readMesh(join(dir, name), '3mf'), name);
  }
});

test('3MF: a texture keeps its bytes, though ThreeMFLoader revokes its blob URL once the image loads', async () => {
  assert.ok(read3mf(files['l.3mf']).root, 'the streaming reader covers it');
  const r = await readMesh(files['l.3mf'], '3mf');
  const maps = [];
  r.root.traverse((o) => o.material?.map && maps.push(o.material.map));
  assert.equal(maps.length, 1);
  const png = new Uint8Array(fixtures.pngBytes());
  assert.deepEqual(await textureBytes(maps[0]), png);
  assert.deepEqual(await imageBytes(maps[0].image), { bytes: png, mime: 'image/png' });
  await same(r.root, new ThreeMFLoader().parse(bytes('l.3mf')));
});

test('3MF: m:-prefixed materials read as a browser reads them, by local name, in colour and texture', async () => {
  // Chrome's querySelectorAll('colorgroup') finds <m:colorgroup>; linkedom alone does not, so three's loader
  // under Node is no judge here unless it too matches by local name (withLocalNames). A second judge is the
  // same file without prefixes.
  await streamsAsThree('m-again.3mf', fixtures.threeMfMaterials('m:'));
  const summary = await sceneSummary((await readMesh(files['m.3mf'], '3mf')).root);
  assert.deepEqual(summary, await sceneSummary((await readMesh(files['l.3mf'], '3mf')).root));
  const meshes = summary.filter((o) => o.attributes);
  assert.deepEqual(meshes.map((o) => [o.name, o.materials[0].type, Object.keys(o.attributes).sort()]), [
    ['textured', 'MeshPhongMaterial', ['position', 'uv']],
    ['coloured', 'MeshPhongMaterial', ['color', 'position']],
    ['steel', 'MeshStandardMaterial', ['position']],
  ]);
  assert.equal(meshes[0].materials[0].maps.map.pixels, createHash('sha1').update(fixtures.pngBytes()).digest('hex'));
  assert.equal(meshes[1].materials[0].props.vertexColors, true);
  assert.deepEqual([meshes[2].materials[0].props.metalness, meshes[2].materials[0].props.roughness], [0.875, 0.25]);
});

test('3MF: the streaming reader and the fallback agree, also when every element carries a prefix', async () => {
  const path = join(dir, 'core-prefixed.3mf');
  writeFileSync(path, fixtures.threeMfPackage(fixtures.model3mf().replace(/<(\/?)(\w+)/g, '<$1p:$2').replace('xmlns=', 'xmlns:p=')));
  const streamed = read3mf(path);
  assert.ok(streamed.root, 'the streaming reader covers this file');
  const summary = await sceneSummary(streamed.root);
  assert.deepEqual(summary, await sceneSummary(withLocalNames(() => new ThreeMFLoader().parse(bytes(path)))));
  assert.deepEqual(summary, await sceneSummary(new ThreeMFLoader().parse(bytes('h.3mf'))));
});

test('3MF: single quotes and spaces around = stream as ThreeMFLoader reads them', async () => {
  const streamed = read3mf(files['n.3mf']);
  assert.ok(streamed.root, 'the streaming reader covers this file');
  await same(streamed.root, new ThreeMFLoader().parse(bytes('n.3mf')));
});

test('3MF: a > inside an attribute value does not end the tag', async () => {
  const path = join(dir, 'gt.3mf');
  writeFileSync(path, fixtures.threeMfPackage(fixtures.model3mf().replace('name="pair"', 'name="pair > of rings" type="model"')));
  const ours = await sceneSummary(read3mf(path).root);
  assert.deepEqual(ours.map((o) => o.name), ['', 'pair > of rings', 'secret-part-name', 'secret-part-name', 'secret-part-name', 'secret-part-name', 'secret-part-name', 'secret-part-name']);
  // linkedom hands three's loader the name re-escaped ('pair &gt; of rings'): recorded for the final review.
  const unnamed = (summary) => summary.map((o) => ({ ...o, name: undefined }));
  assert.deepEqual(unnamed(ours), unnamed(await sceneSummary(new ThreeMFLoader().parse(bytes(path)))));
});

test('3MF: a vertex or triangle outside a mesh (a slice stack) is ignored, as ThreeMFLoader ignores it', async () => {
  // The slice extension's polygons have vertices of their own, in a slicestack beside the objects; an
  // extension can put other elements inside an object, outside its mesh. ThreeMFLoader reads only a mesh's
  // 'vertices vertex' and 'triangles triangle'.
  const slices = '<s:slicestack id="10" zbottom="0"><s:slice ztop="1"><s:vertices><s:vertex x="0" y="0"/><s:vertex x="9" y="0"/><s:vertex x="0" y="9"/></s:vertices>'
    + '<s:polygon startv="0"><s:segment v2="1"/><s:segment v2="2"/><s:segment v2="0"/></s:polygon></s:slice></s:slicestack>';
  const model = fixtures.model3mf()
    .replace('xmlns="', 'xmlns:s="http://schemas.microsoft.com/3dmanufacturing/slice/2015/07" xmlns:x="urn:x" xmlns="')
    .replace('<resources>', `<resources>${slices}`)
    .replace('<object id="1" type="model" name="secret-part-name">', '<object id="1" type="model" name="secret-part-name"><x:extra><x:vertex x="5" y="5" z="5"/><x:triangle v1="0" v2="1" v3="2"/></x:extra>');
  const path = join(dir, 'slices.3mf');
  writeFileSync(path, fixtures.threeMfPackage(model));
  const streamed = read3mf(path);
  assert.ok(streamed.root, `the streaming reader covers this file: ${streamed.unsupported}`);
  const summary = await sceneSummary(streamed.root);
  assert.deepEqual(summary, await sceneSummary(withLocalNames(() => new ThreeMFLoader().parse(bytes(path)))));
  assert.deepEqual(summary, await sceneSummary(new ThreeMFLoader().parse(bytes('h.3mf'))));
  assert.ok((await readMesh(path, '3mf')).root);
});

test('3MF: a transform written with tabs and line ends reads as a browser reads it, in the stream and in three’s loader', async () => {
  // A browser's XML parser turns each tab, line feed and carriage return (CR LF as one) in an attribute
  // value into a space (XML 1.0, 3.3.3); linkedom does not, so three_env does it for linkedom.
  const plain = fixtures.model3mf();
  const spaced = plain.replace('transform="0 1 0 -1 0 0 0 0 1 0 0 3"', 'transform="0\t1\t0\n-1 0 0\r\n0 0 1\r0 0 3"');
  assert.notEqual(spaced, plain);
  const path = join(dir, 'tabs.3mf');
  writeFileSync(path, fixtures.threeMfPackage(spaced));
  const expected = await sceneSummary(new ThreeMFLoader().parse(bytes('h.3mf')));
  const streamed = read3mf(path);
  assert.ok(streamed.root, 'the streaming reader covers this file');
  assert.deepEqual(await sceneSummary(streamed.root), expected, 'the stream');
  assert.deepEqual(await sceneSummary(withLocalNames(() => new ThreeMFLoader().parse(bytes(path)))), expected, 'three’s loader through linkedom');
});

test('3MF: triangles grouped by resource as ThreeMFLoader groups them: an unknown pid makes no mesh; a default group draws ALL the object\'s triangles', async () => {
  const model = fixtures.ringsModel('', [
    { props: (a, b, c, i) => (i < 12 ? ' pid="5"' : '') }, // groups '5' (no such resource) and 'default'
    { attrs: ' pid="5"', props: (a, b, c, i) => (i % 2 ? ' pid="default"' : '') }, // '5', and 'default' by name
    { attrs: ' pid="5"' }, // '5' only: an empty group
    { props: (a, b, c, i) => ` p1="${i}" m:other="1"` }, // a p1 with no resource; another attribute
    { attrs: ' pid="" pindex=""', props: (a, b, c, i) => (i % 4 ? '' : ' pid=""') }, // empty means none
  ]);
  const root = await streamsAsThree('groups.3mf', fixtures.threeMfPackage(model));
  assert.deepEqual(meshesOf(root).map((m) => [m.name, m.geometry.index.count, m.material.name]), [
    ['secret-part-name-1', 144, '__DEFAULT'], // all 48 triangles, not just the 36 without a pid
    ['secret-part-name-2', 144, '__DEFAULT'],
    ['secret-part-name-4', 144, '__DEFAULT'],
    ['secret-part-name-5', 144, '__DEFAULT'],
  ]);
  assert.equal(root.children[2].children.length, 0, 'the object whose only resource is unknown is an empty group');
});

test('3MF: an object whose mesh has no triangles is an empty group, as in ThreeMFLoader', async () => {
  const model = fixtures.model3mf()
    .replace('<object id="2"', '<object id="3" type="model" name="bare"><mesh><vertices><vertex x="0" y="0" z="0"/></vertices><triangles></triangles></mesh></object><object id="2"')
    .replace('<item objectid="1"/>', '<item objectid="1"/><item objectid="3"/>');
  const root = await streamsAsThree('bare.3mf', fixtures.threeMfPackage(model));
  assert.equal(root.children[2].name, 'bare');
  assert.equal(root.children[2].children.length, 0);
});

test(`3MF: up to ${MAX_PIDS} distinct pids stream; one more and the reader declines`, async () => {
  // One ring to draw, and an object (not in the build: every object is still read and built) whose n
  // triangles each name a pid of their own, none of them a resource.
  const many = (n) => fixtures.ringsModel('', [{}]).replace('</resources>', '<object id="9" type="model"><mesh><vertices>'
    + '<vertex x="0" y="0" z="0"/><vertex x="1" y="0" z="0"/><vertex x="0" y="1" z="0"/></vertices><triangles>'
    + Array.from({ length: n }, (_, i) => `<triangle v1="0" v2="1" v3="2" pid="p${i}"/>`).join('')
    + '</triangles></mesh></object></resources>');
  await streamsAsThree('pids-max.3mf', fixtures.threeMfPackage(many(MAX_PIDS)));
  declines('pids-over.3mf', fixtures.threeMfPackage(many(MAX_PIDS + 1)), `more than ${MAX_PIDS} distinct pids`);
});

test('3MF: a pid that names a built-in property (constructor, __proto__) is declined: ThreeMFLoader throws on it', async () => {
  for (const [name, model] of [
    ['pid-constructor.3mf', fixtures.ringsModel('', [{ props: () => ' pid="constructor"' }])],
    ['pid-proto.3mf', fixtures.ringsModel('', [{ attrs: ' pid="__proto__"' }])],
  ]) {
    const path = declines(name, fixtures.threeMfPackage(model), 'a resource name that is also a built-in property name');
    assert.throws(() => withLocalNames(() => new ThreeMFLoader().parse(bytes(path))), name);
    await assert.rejects(readMesh(path, '3mf'), name);
  }
});

test('3MF: decodeReferences replaces what a browser\'s XML parser replaces in an attribute value, and nothing else', () => {
  for (const [value, decoded] of [
    ['plain', 'plain'],
    ['Tom &amp; Jerry', 'Tom & Jerry'],
    ['&lt;&gt;&quot;&apos;&amp;amp;', '<>"\'&amp;'], // what a reference gives is not read again
    ['&#65;&#x42;&#x6a;&#0067;', 'ABjC'],
    ['&#x1F600;&#128512;', '\u{1F600}\u{1F600}'],
    ['&#9;&#10;&#13;', '\t\n\r'],
  ]) assert.equal(decodeReferences(value), decoded, value);
  // An undefined entity (names are case-sensitive), a reference with no ';', a lone '&', and character
  // references that are malformed (an uppercase X, a sign, a point) or name no XML character: a browser's
  // parser rejects each.
  for (const value of ['&foo;', '&AMP;', '&amp', 'a & b', '&;', '&#;', '&#x;', '&#X41;', '&#-1;', '&#1.5;', '&#0;', '&#8;', '&#xD800;', '&#xFFFE;', '&#x110000;', '&#99999999999999999999;']) {
    assert.equal(decodeReferences(value), null, value);
  }
});

test('3MF: attribute values decoded as a browser decodes them, after literal tabs and line ends become spaces', async () => {
  // Judged by what a browser's parser gives, not by ThreeMFLoader under linkedom, which decodes nothing.
  const model = fixtures.ringsModel('', [{}, {}])
    .replace('name="secret-part-name-1"', 'name="Tom &amp; Jerry&#9;&lt;1&gt;\tline&#10;end"')
    .replace('name="secret-part-name-2"', "name='&#x53;&#101;cret &quot;part&quot; &apos;2&apos;'");
  // the relationship's Target too: '&#46;' is the '.' of '.model'
  const rels = '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
    + '<Relationship Target="/3D/3dmodel&#46;model" Id="rel0" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/></Relationships>';
  const path = join(dir, 'entities.3mf');
  writeFileSync(path, fixtures.threeMfPackage(model, { '_rels/.rels': rels }));
  const { root, unsupported } = read3mf(path);
  assert.ok(root, `the streaming reader covers it: ${unsupported}`);
  // each build item's group, then its meshes: every one takes the object's name
  assert.deepEqual(root.children.map((o) => [o.name, ...meshesOf(o).map((m) => m.name)]), [
    ['Tom & Jerry\t<1> line\nend', 'Tom & Jerry\t<1> line\nend'],
    ['Secret "part" \'2\'', 'Secret "part" \'2\''],
  ]);
});

test('3MF: a reference a browser cannot parse is declined, so ThreeMFLoader reads the file as before', async () => {
  const reason = 'an undefined or malformed entity reference';
  const named = (value) => fixtures.threeMfPackage(fixtures.ringsModel('', [{}]).replace('name="secret-part-name-1"', `name="${value}"`));
  for (const [name, value] of [['undefined-entity.3mf', 'a &foo; b'], ['lone-amp.3mf', 'a & b'], ['no-character.3mf', 'a&#0;b']]) {
    const path = declines(name, named(value), reason);
    assert.ok((await readMesh(path, '3mf')).root, `${name}: ThreeMFLoader reads it (under linkedom)`);
  }
  // in the package's relationships too
  const rels = '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
    + '<Relationship Target="/3D/3dmodel.model" Id="rel&bogus;" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/></Relationships>';
  declines('rels-entity.3mf', fixtures.threeMfPackage(fixtures.ringsModel('', [{}]), { '_rels/.rels': rels }), reason);
});

const DOCTYPE = '<!DOCTYPE Relationships [<!ENTITY t "/3D/3dmodel.model">]>';

test('3MF: a DOCTYPE in the package relationships is declined, as one in the model is, so ThreeMFLoader reads the file as before', async () => {
  const rels = `<?xml version="1.0" encoding="UTF-8"?>${DOCTYPE}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">`
    + '<Relationship Target="/3D/3dmodel.model" Id="rel0" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/></Relationships>';
  const path = declines('rels-doctype.3mf', fixtures.threeMfPackage(fixtures.ringsModel('', [{}]), { '_rels/.rels': rels }), 'a DOCTYPE');
  assert.ok((await readMesh(path, '3mf')).root, 'ThreeMFLoader reads it (under linkedom)');
});

test('3MF: a DOCTYPE in the model relationships is declined, as one in the model is, so ThreeMFLoader reads the file as before', async () => {
  const rels = fixtures.modelRels('/3D/Texture/secret-texture.png').replace('?><Relationships', `?>${DOCTYPE}<Relationships`);
  const path = declines('model-rels-doctype.3mf', fixtures.threeMfPackage(fixtures.ringsModel('', [{}]), {
    ...fixtures.textureParts(), '3D/_rels/3dmodel.model.rels': rels,
  }), 'a DOCTYPE');
  assert.ok((await readMesh(path, '3mf')).root, 'ThreeMFLoader reads it (under linkedom)');
});

/** A colour as ThreeMFLoader stores it: three's sRGB reading of #RRGGBB, in a Float32Array. */
const linear = (hex) => new THREE.Color().setStyle(hex, THREE.SRGBColorSpace).toArray().map(Math.fround);

test('3MF: colour groups: p1 only, p1 to p3, and the object\'s pid and pindex standing in, as ThreeMFLoader reads them', async () => {
  const resources = '<m:colorgroup id="7"><m:color color="#FF0000"/><m:color color="#00FF00"/><m:color color="#0000FF80"/></m:colorgroup>'
    + '<colorgroup id="8"/>'; // an empty group, closed in its own tag
  const model = fixtures.ringsModel(resources, [
    { props: (a, b, c, i) => ` pid="7" p1="${i % 3}"` }, // p1 only: every corner takes it
    { props: (a, b, c) => ` pid="7" p1="${a % 3}" p2="${b % 3}" p3="${c % 3}"` }, // a colour per corner
    // the object's pid, and its pindex for a missing p1; a missing p2 or p3 takes p1; an empty p3 is missing
    { attrs: ' pid="7" pindex="2"', props: (a, b, c, i) => ['', ' p1="1"', ' p2="0"', ' p3="1"', ' p2="0" p3=""'][i % 5] },
    { attrs: ' pid="7" pindex=""', props: (a, b, c, i) => (i % 2 ? ' p2="1"' : '') }, // no p1, and an empty pindex is none: NaN
  ]);
  const meshes = meshesOf(await streamsAsThree('colours.3mf', fixtures.threeMfPackage(model)));
  assert.equal(meshes.length, 4);
  for (const m of meshes) assert.deepEqual([m.material.type, m.material.vertexColors, m.geometry.index], ['MeshPhongMaterial', true, null]);
  assert.deepEqual(Array.from(meshes[0].geometry.attributes.color.array.slice(0, 9)), [...linear('#FF0000'), ...linear('#FF0000'), ...linear('#FF0000')]);
  assert.deepEqual(Array.from(meshes[2].geometry.attributes.color.array.slice(0, 3)), linear('#0000FF'), 'pindex 2, alpha dropped');
  assert.ok(Number.isNaN(meshes[3].geometry.attributes.color.array[0]));
  assert.notEqual(meshes[0].material, meshes[1].material, 'a new material for every mesh');
});

test('3MF: colour groups: an index missing, out of range or not a number reads NaN, as in ThreeMFLoader; a colour three cannot parse keeps the one before', async () => {
  const resources = '<colorgroup id="7"><color color="#336699"/><color color="nonsense"/><color color="#F00"/><color color="red"/><color color="#00FF00AA"/></colorgroup>';
  // a p1 that parses to NaN ('x') stays NaN; a missing one (null) takes the pindex
  const p1 = ['99', 'x', '-1', '4', '1e0', ' 2', '0x1', '3', null];
  const model = fixtures.ringsModel(resources, [
    { attrs: ' pindex="1"', props: (a, b, c, i) => `${p1[i % 9] === null ? '' : ` p1="${p1[i % 9]}"`} pid="7" p2="${i % 6}"` },
    { attrs: ' pid="7" pindex="0x1"' }, // (pindex * 3) reads '0x1' as 1
    { attrs: ' pid="7" pindex=" 2"' },
    { attrs: ' pid="7" pindex="1.5"' }, // colors[4.5]: undefined, so NaN
    { attrs: ' pid="7" pindex="-0"' },
  ]);
  await streamsAsThree('colour-edges.3mf', fixtures.threeMfPackage(model));
});

test('3MF: Grow starts small, keeps every value past its capacity, zero-fills skipped places, and done() returns a copy', () => {
  // Every resource group and every mesh holds Grows for the whole read: a big first buffer for each is what
  // the review measured at +528 MiB for 2,000 colour groups.
  for (const T of [Uint8Array, Int32Array, Float32Array, Float64Array]) assert.ok(new Grow(T).a.length <= 256, `${T.name}: a small first buffer`);
  assert.ok(new Grow(Float32Array).a.length >= 1, 'room() needs a first buffer of at least 1');
  const g = new Grow(Float64Array);
  const first = g.a.length;
  const want = [];
  for (let k = 0; k < 3 * first + 5; k++) { g.push3(k, -k, k + 0.5); want.push(k, -k, k + 0.5); }
  assert.ok(g.a.length > first, 'it grew');
  assert.equal(g.n, want.length);
  assert.deepEqual(Array.from(g.done()), want, 'push3 past the capacity keeps every value');
  const h = new Grow(Float32Array);
  for (let k = 0; k < 4 * first; k++) h.push2(k, 2 * k);
  assert.deepEqual(Array.from(h.done()), Array.from({ length: 8 * first }, (_, i) => (i % 2 ? 2 * ((i - 1) / 2) : i / 2)), 'push2 past the capacity keeps every value');
  const s = new Grow(Int32Array);
  s.set(2, 7);
  s.set(5 * first, 9);
  assert.equal(s.n, 5 * first + 1);
  const got = s.done();
  assert.equal(got.length, 5 * first + 1);
  assert.deepEqual([got[0], got[1], got[2], got[5 * first - 1], got[5 * first]], [0, 0, 7, 0, 9], 'the places skipped read 0');
  const padded = s.done(5 * first + 10);
  assert.equal(padded.length, 5 * first + 10);
  assert.deepEqual([padded[5 * first], padded[5 * first + 1], padded[5 * first + 9]], [9, 0, 0], 'done(length) pads with 0');
  s.set(0, 123);
  s.set(5 * first, 456);
  assert.deepEqual([got[0], got[5 * first], padded[0]], [0, 9, 0], 'done() is a copy: the Grow changing later does not change it');
});

test('3MF: a few hundred colour groups, each used by its own one-triangle object, read as ThreeMFLoader reads them', async () => {
  // Many groups and many objects at once: every group's colours, and every mesh's buffers, are made small.
  const count = 300;
  const hex = (k) => `#${((k * 7919) % 0xffffff).toString(16).padStart(6, '0')}`;
  const groups = Array.from({ length: count }, (_, k) => `<colorgroup id="${k + 1}"><color color="${hex(k)}"/><color color="${hex(k + 1)}"/></colorgroup>`).join('');
  const objects = Array.from({ length: count }, (_, k) => `<object id="${count + k + 1}" type="model" name="secret-part-name-${k}"><mesh>`
    + '<vertices><vertex x="0" y="0" z="0"/><vertex x="1" y="0" z="0"/><vertex x="0" y="1" z="0"/></vertices>'
    + `<triangles><triangle v1="0" v2="1" v3="2" pid="${k + 1}" p1="${k % 2}" p2="${(k + 1) % 2}"/></triangles></mesh></object>`).join('');
  const items = Array.from({ length: count }, (_, k) => `<item objectid="${count + k + 1}" transform="1 0 0 0 1 0 0 0 1 ${2 * k} 0 0"/>`).join('');
  const model = '<?xml version="1.0" encoding="UTF-8"?><model unit="millimeter" xml:lang="en-US" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02">'
    + `<resources>${groups}${objects}</resources><build>${items}</build></model>`;
  const meshes = meshesOf(await streamsAsThree('many-groups.3mf', fixtures.threeMfPackage(model)));
  assert.equal(meshes.length, count);
  // object 3 reads group 4's colours: p1 = 1 (its second colour, hex(4)), p2 = 0 (hex(3)), p3 = p1
  assert.deepEqual(Array.from(meshes[3].geometry.attributes.color.array), [...linear(hex(4)), ...linear(hex(3)), ...linear(hex(4))]);
  assert.equal(new Set(meshes.map((m) => m.material)).size, count, 'a new material for every mesh');
});

test('3MF: the stream reads the same at any read size: the carry across chunks, the <! look-ahead and a UTF-8 character cut in two', async () => {
  // Every other 3MF test reads its whole file in one chunk, so the carry (markup cut by a chunk's end) has no
  // test of its own. The model: every kind of triangle under the m: prefix, a name with multi-byte
  // characters, a comment and a processing instruction inside <resources> (their '<' and '>' are not tags), and
  // a '>' inside an attribute value.
  const coords = Array.from({ length: 36 }, (_, k) => `<m:tex2coord u="${(k % 7) / 7}" v="${(k % 5) / 5}"/>`).join('');
  const resources = '<!-- a comment with a <tag> and a > in it --><?pi a processing instruction with a <tag> in it?>'
    + '<m:colorgroup id="7"><m:color color="#FF0000"/><m:color color="#00FF00"/></m:colorgroup>'
    + `<m:texture2d id="5" path="/3D/Texture/secret-texture.png" contenttype="image/png" filter="nearest"/><m:texture2dgroup id="6" texid="5">${coords}</m:texture2dgroup>`
    + '<m:pbmetallicdisplayproperties id="8"><m:pbmetallic name="steel" metallicness="0.875" roughness="0.25"/></m:pbmetallicdisplayproperties>'
    + '<m:basematerials id="9"><m:base name="steel" displaycolor="#808080" displaypropertiesid="8"/><m:base name="clay" displaycolor="#CC4D33"/></m:basematerials>';
  const kinds = (a, b, c, i) => ['', ` pid="7" p1="${a % 2}" p2="${b % 2}"`, ` pid="6" p1="${a}" p2="${b}" p3="${c}"`, ' pid="9" p1="0"', ' pid="9" p1="1"'][i % 5];
  // (an attribute no reader reads holds the '>': linkedom hands three's loader a name re-escaped, see the test above)
  const objects = [{ attrs: ' note="x > y"', props: kinds }, { attrs: ' pid="9" pindex="1" note="x > y"', props: (a, b, c, i) => (i % 3 ? kinds(a, b, c, i) : '') }];
  const named = fixtures.ringsModel(resources, objects)
    .replace('name="secret-part-name-1"', 'name="secret-ü-😀 a"')
    .replace('name="secret-part-name-2"', 'name="secret-ü-😀 \'c\'"');
  const parts = fixtures.textureParts();
  const deflated = fixtures.threeMfPackage(named, parts);
  const stored = fixtures.threeMfPackage(named, parts, { level: 0 });
  assert.deepEqual([deflated.readUInt16LE(8), stored.readUInt16LE(8)], [8, 0], 'the second package keeps its parts uncompressed');
  // the same model with its name written as a reference, which three's loader under linkedom does not decode
  const referenced = fixtures.threeMfPackage(fixtures.ringsModel(resources, objects).replace('name="secret-part-name-1"', 'name="secret-ü-&#128512;-😀"'), parts);

  const summaryAt = async (name, data, readBytes) => {
    const path = join(dir, name);
    writeFileSync(path, data);
    const { root, unsupported } = read3mf(path, readBytes === undefined ? undefined : { readBytes });
    assert.ok(root, `${name} at ${readBytes ?? 'the default'}: ${unsupported}`);
    await tick();
    return sceneSummary(root);
  };
  const root = await streamsAsThree('read-sizes.3mf', deflated); // the default read is three's scene
  assert.equal(meshesOf(root).length, 9, 'texture, colour, steel, clay and the default, then the same four');
  assert.equal(root.children[0].name, 'secret-ü-😀 a');
  for (const [name, data] of [['read-sizes.3mf', deflated], ['read-sizes-stored.3mf', stored], ['read-sizes-reference.3mf', referenced]]) {
    const expected = await summaryAt(name, data);
    assert.ok(drawn(expected) > 0, name);
    for (const readBytes of [1, 7, 64, 4096]) assert.deepEqual(await summaryAt(name, data, readBytes), expected, `${name} read ${readBytes} bytes at a time`);
  }
  assert.equal((await summaryAt('read-sizes-reference.3mf', referenced, 7))[1].name, 'secret-ü-😀-😀', 'a reference is decoded whole, whichever way the read cuts it');
});

test('3MF: a base whose displaypropertiesid names display properties that are not metallic, or nothing, is a Phong material, as in ThreeMFLoader', async () => {
  // Exporters write translucent and specular display properties, which the loader does not read; a plain lookup
  // of the id in the metallic ones would throw on these files instead of making a copy.
  const resources = '<m:translucentdisplayproperties id="8"><m:translucent name="glass" attenuation="0.1 0.1 0.1" refractiveindex="1.5 1.5 1.5" roughness="0.5"/></m:translucentdisplayproperties>'
    + '<basematerials id="9"><base name="red" displaycolor="#FF0000" displaypropertiesid="8"/><base name="green" displaycolor="#00FF00" displaypropertiesid="99"/></basematerials>';
  const model = fixtures.ringsModel(resources, [{ props: (a, b, c, i) => ` pid="9" p1="${i % 2}"` }]);
  const meshes = meshesOf(await streamsAsThree('other-display-properties.3mf', fixtures.threeMfPackage(model)));
  assert.deepEqual(meshes.map((m) => [m.material.name, m.material.type]), [['red', 'MeshPhongMaterial'], ['green', 'MeshPhongMaterial']]);
});

test('3MF: vertex indices that are no uint32 (negative, empty, too big, 1e3, 2.9, not a number, past the end) read as ThreeMFLoader reads them, in default, colour, texture and base meshes', async () => {
  const vertices = [[0, 0, 0], [1, 0, 0], [0, 1, 0], [1, 1, 0.5]].map(([x, y, z]) => `<vertex x="${x}" y="${y}" z="${z}"/>`).join('');
  const resources = '<colorgroup id="7"><color color="#FF0000"/><color color="#00FF00"/><color color="#0000FF"/></colorgroup>'
    + '<texture2d id="5" path="/3D/Texture/secret-texture.png" contenttype="image/png"/>'
    + `<texture2dgroup id="6" texid="5">${Array.from({ length: 6 }, (_, k) => `<tex2coord u="${k / 8}" v="${(k % 3) / 4}"/>`).join('')}</texture2dgroup>`
    + '<basematerials id="9"><base name="red" displaycolor="#FF0000"/><base name="green" displaycolor="#00FF00"/></basematerials>';
  const kinds = ['', ' pid="7" p1="0" p2="1" p3="2"', ' pid="6" p1="0" p2="1" p3="2"', ' pid="9" p1="0"', ' pid="9" p1="1"'];
  const bad = ['-1', '', '4294967298', '1e3', '2.9', 'x', '99999'];
  const triangles = [];
  for (const [n, value] of bad.entries()) {
    for (const [k, props] of kinds.entries()) {
      const corner = ['0', '1', '2'];
      corner[(n + k) % 3] = value; // which of v1, v2, v3 is the bad one moves about
      triangles.push(`<triangle v1="${corner[0]}" v2="${corner[1]}" v3="${corner[2]}"${props}/>`);
    }
  }
  triangles.push('<triangle v1="0" v2="1" v3="3"/>', '<triangle v1="0" v2="1" v3="3" pid="9" p1="0"/>'); // and good ones, among them
  const model = '<?xml version="1.0" encoding="UTF-8"?><model unit="millimeter" xml:lang="en-US" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02">'
    + `<resources>${resources}<object id="1" type="model" name="secret-part-name"><mesh><vertices>${vertices}</vertices><triangles>${triangles.join('')}</triangles></mesh></object></resources>`
    + '<build><item objectid="1"/></build></model>';
  const meshes = meshesOf(await streamsAsThree('bad-indices.3mf', fixtures.threeMfPackage(model, fixtures.textureParts())));
  assert.equal(meshes.length, 5, 'default, colour, texture and the two bases');
});

test('3MF: groups in the order ThreeMFLoader makes them: array-index pids ascending, then the rest as first named', async () => {
  const hex = { 10: '#FF0000', 2: '#00FF00', b: '#0000FF', a: '#FFFF00', '01': '#00FFFF' };
  const resources = ['10', '2', 'b', 'a', '01'].map((id) => `<colorgroup id="${id}"><color color="${hex[id]}"/></colorgroup>`).join('');
  const names = ['b', '10', 'default', 'a', '2', '01', 'nothing'];
  const model = fixtures.ringsModel(resources, [{ props: (a, b, c, i) => (names[i % 7] === 'default' ? '' : ` pid="${names[i % 7]}" p1="0"`) }]);
  const meshes = meshesOf(await streamsAsThree('order.3mf', fixtures.threeMfPackage(model)));
  // '2' and '10' first (ascending), then 'b', 'default', 'a', '01' as the triangles first name them; 'nothing' makes no mesh
  assert.deepEqual(meshes.map((m) => (m.geometry.attributes.color ? Array.from(m.geometry.attributes.color.array.slice(0, 3)) : m.material.name)),
    [linear(hex[2]), linear(hex[10]), linear(hex.b), '__DEFAULT', linear(hex.a), linear(hex['01'])]);
});

test('3MF: a later resource group with the same id replaces the earlier; a group outside <resources> is not one', async () => {
  const resources = '<colorgroup id="7"><color color="#FF0000"/></colorgroup><colorgroup id="7"><color color="#0000FF"/></colorgroup>';
  const model = fixtures.ringsModel(resources, [{ props: () => ' pid="7" p1="0"' }, { props: () => ' pid="9" p1="0"' }, {}])
    .replace('</resources>', '</resources><colorgroup id="9"><color color="#00FF00"/></colorgroup>');
  const meshes = meshesOf(await streamsAsThree('duplicate.3mf', fixtures.threeMfPackage(model)));
  assert.deepEqual(Array.from(meshes[0].geometry.attributes.color.array.slice(0, 3)), linear('#0000FF'));
  assert.equal(meshes.length, 2, 'pid 9 names no resource: no mesh');
});

test('3MF: declined, so read by ThreeMFLoader as before: a colour with no color, a group inside a group, a group named like a built-in', async () => {
  const ring = (resources) => fixtures.threeMfPackage(fixtures.ringsModel(resources, [{ props: () => ' pid="7" p1="0"' }]));
  const noColour = declines('no-colour.3mf', ring('<colorgroup id="7"><color color="#FF0000"/><color/></colorgroup>'), 'a colour with no color attribute');
  assert.throws(() => withLocalNames(() => new ThreeMFLoader().parse(bytes(noColour))), 'ThreeMFLoader throws on it');
  await assert.rejects(readMesh(noColour, '3mf'));
  const nested = declines('nested.3mf', ring('<colorgroup id="7"><color color="#FF0000"/><colorgroup id="8"><color color="#00FF00"/></colorgroup></colorgroup>'), 'a resource group inside another');
  assert.ok((await readMesh(nested, '3mf')).root, 'ThreeMFLoader reads it');
  declines('builtin-group.3mf', ring('<colorgroup id="constructor"><color color="#FF0000"/></colorgroup><colorgroup id="7"><color color="#FF0000"/></colorgroup>'), 'a resource name that is also a built-in property name');
});

test('3MF: base materials: Phong, or Standard from metallic display properties; the opacity of a 9-character displaycolor; one material per base, shared', async () => {
  const resources = '<m:pbmetallicdisplayproperties id="8"><m:pbmetallic name="steel" metallicness="0.875" roughness="0.25"/><m:pbmetallic name="clay" metallicness="0" roughness="0.75"/></m:pbmetallicdisplayproperties>'
    + '<basematerials id="9"><base name="clay" displaycolor="#CC4D33"/><base name="steel" displaycolor="#808080" displaypropertiesid="8"/>'
    + '<base name="moss" displaycolor="#66B34D80"/><base name="unused"/></basematerials>'; // a base no triangle uses needs no displaycolor
  const model = fixtures.ringsModel(resources, [
    { attrs: ' pid="9" pindex="0"' }, // every triangle in base 0
    { props: (a, b, c, i) => ` pid="9" p1="${[2, 1, 0][i % 3]}"` }, // split by base: 0, 1, 2
    { attrs: ' pid="9" pindex="1"', props: (a, b, c, i) => (i % 2 ? ' p1="2"' : ' p1="-0"') }, // -0 is base 0, as the key '0'
  ]);
  const meshes = meshesOf(await streamsAsThree('bases.3mf', fixtures.threeMfPackage(model)));
  assert.deepEqual(meshes.map((m) => [m.material.name, m.material.type, m.geometry.index]), [
    ['clay', 'MeshPhongMaterial', null],
    ['clay', 'MeshPhongMaterial', null], ['steel', 'MeshStandardMaterial', null], ['moss', 'MeshPhongMaterial', null],
    ['clay', 'MeshPhongMaterial', null], ['moss', 'MeshPhongMaterial', null],
  ]);
  assert.equal(meshes[0].material, meshes[4].material, 'one material per base, across objects');
  // the metallic entry at the BASE's index (1), as the loader takes it
  assert.deepEqual([meshes[2].material.roughness, meshes[2].material.metalness], [0.75, 0]);
  assert.deepEqual([meshes[3].material.opacity, meshes[3].material.transparent], [0x80 / 255, false]);
});

test('3MF: a pid that names both base materials and a colour group is base materials, as getResourceType looks', async () => {
  const resources = '<colorgroup id="9"><color color="#00FF00"/></colorgroup><basematerials id="9"><base name="clay" displaycolor="#CC4D33"/></basematerials>';
  const meshes = meshesOf(await streamsAsThree('base-first.3mf', fixtures.threeMfPackage(fixtures.ringsModel(resources, [{ props: () => ' pid="9" p1="0"' }]))));
  assert.deepEqual(meshes.map((m) => m.material.name), ['clay']);
});

test('3MF: base materials: an index that names no base is declined, where ThreeMFLoader throws', async () => {
  const resources = '<basematerials id="9"><base name="a" displaycolor="#FF0000"/><base name="b" displaycolor="#00FF00"/></basematerials>';
  const cases = {
    'base-past.3mf': [{ props: () => ' pid="9" p1="2"' }],
    'base-nan.3mf': [{ props: () => ' pid="9" p1="x"' }],
    'base-negative.3mf': [{ props: () => ' pid="9" p1="-1"' }],
    'base-pindex-text.3mf': [{ attrs: ' pid="9" pindex="01"' }], // the key '01' is no array index
    'base-none.3mf': [{ attrs: ' pid="9"' }], // no p1, no pindex: the key 'undefined'
  };
  for (const [name, objects] of Object.entries(cases)) {
    const path = declines(name, fixtures.threeMfPackage(fixtures.ringsModel(resources, objects)), 'a basematerials index with no base');
    assert.throws(() => withLocalNames(() => new ThreeMFLoader().parse(bytes(path))), name);
    await assert.rejects(readMesh(path, '3mf'), name);
  }
});

test('3MF: base materials: declined where ThreeMFLoader throws building one: no displaycolor, no metallic entry at its index', async () => {
  const ring = (resources) => fixtures.threeMfPackage(fixtures.ringsModel(resources, [{ props: () => ' pid="9" p1="1"' }]));
  const cases = [
    ['base-no-colour.3mf', '<basematerials id="9"><base name="a" displaycolor="#FF0000"/><base name="b"/></basematerials>', 'a base material with no displaycolor'],
    ['base-no-metal.3mf', '<pbmetallicdisplayproperties id="8"><pbmetallic name="steel" metallicness="1" roughness="0"/></pbmetallicdisplayproperties>'
      + '<basematerials id="9"><base name="a" displaycolor="#FF0000"/><base name="b" displaycolor="#00FF00" displaypropertiesid="8"/></basematerials>',
    'metallic display properties with no entry for the base'],
  ];
  for (const [name, resources, reason] of cases) {
    const path = declines(name, ring(resources), reason);
    assert.throws(() => withLocalNames(() => new ThreeMFLoader().parse(bytes(path))), name);
    await assert.rejects(readMesh(path, '3mf'), name);
  }
  declines('base-builtin.3mf', ring('<basematerials id="9"><base name="a" displaycolor="#FF0000"/><base name="b" displaycolor="#00FF00" displaypropertiesid="toString"/></basematerials>'),
    'a resource name that is also a built-in property name');
});

test('3MF: base materials: a name, a colour and a pid with references are decoded as a browser decodes them', async () => {
  // Judged by what a browser's parser gives, not by ThreeMFLoader under linkedom, which decodes nothing.
  const resources = '<basematerials id="9"><base name="Steel &amp; Co &#x2014; &lt;brushed&gt;" displaycolor="&#35;FF0000"/></basematerials>';
  const path = join(dir, 'base-entities.3mf');
  writeFileSync(path, fixtures.threeMfPackage(fixtures.ringsModel(resources, [{ attrs: ' pid="&#57;" pindex="0"' }]))); // pid '9'
  const { root, unsupported } = read3mf(path);
  assert.ok(root, `the streaming reader covers it: ${unsupported}`);
  const meshes = meshesOf(root);
  assert.equal(meshes.length, 1);
  assert.equal(meshes[0].material.type, 'MeshPhongMaterial');
  assert.equal(meshes[0].material.name, 'Steel & Co — <brushed>');
  assert.deepEqual(meshes[0].material.color.toArray(), [1, 0, 0]);
});

test('3MF: textures: UVs from p1 to p3 with no stand-ins; one texture per texture2dgroup, shared; the image kept, its URL revoked', async () => {
  const coords = Array.from({ length: 36 }, (_, k) => `<m:tex2coord u="${(k % 7) / 7}" v="${(k % 5) / 5}"/>`).join('');
  const resources = '<m:texture2d id="5" path="/3D/Texture/secret-texture.png" contenttype="image/png"/>'
    + `<m:texture2dgroup id="6" texid="5">${coords}</m:texture2dgroup><m:texture2dgroup id="7" texid="5">${coords}</m:texture2dgroup>`;
  const model = fixtures.ringsModel(resources, [
    { props: (a, b, c) => ` pid="6" p1="${a}" p2="${b}" p3="${c}"` },
    { props: (a) => ` pid="6" p1="${a}"` }, // no p2, no p3: NaN, not p1
    { props: (a, b, c) => ` pid="7" p1="${a}" p2="${b}" p3="${c}"` }, // another group of the same image: another texture
    { attrs: ' pid="6" pindex="0"' }, // no p at all: NaN, not the pindex
    { props: (a, b, c, i) => (i % 2 ? ` pid="6" p1="${a}" p2="${b}" p3="${c}"` : ' pid="6"') }, // some triangles with no p among some with: NaN, not index 0
    { props: (a, b, c) => ` pid="6" p1="x" p2="${b}" p3="${c}"` }, // a p1 that parses to NaN: NaN, as when absent
  ]);
  const meshes = meshesOf(await streamsAsThree('textures.3mf', fixtures.threeMfPackage(model, fixtures.textureParts())));
  assert.equal(meshes.length, 6);
  assert.equal(meshes[0].material.map, meshes[1].material.map, 'one texture per texture2dgroup');
  assert.notEqual(meshes[0].material.map, meshes[2].material.map);
  assert.notEqual(meshes[0].material, meshes[1].material, 'a new material for every mesh');
  const uv = meshes[1].geometry.attributes.uv.array;
  assert.ok(!Number.isNaN(uv[0]) && Number.isNaN(uv[2]) && Number.isNaN(uv[4]));
  assert.ok(Number.isNaN(meshes[3].geometry.attributes.uv.array[0]));
  const mixed = meshes[4].geometry.attributes.uv.array;
  assert.ok(mixed.slice(0, 6).every(Number.isNaN) && !Number.isNaN(mixed[6]));
  const unparsed = meshes[5].geometry.attributes.uv.array;
  assert.ok(Number.isNaN(unparsed[0]) && Number.isNaN(unparsed[1]) && !Number.isNaN(unparsed[2]));
  assert.deepEqual(await textureBytes(meshes[2].material.map), new Uint8Array(fixtures.pngBytes()));
  assert.equal(resolveObjectURL(meshes[0].material.map.image.__src), undefined, 'the blob URL is revoked once the image loads');
});

test('3MF: textures: every tilestyle and filter, as ThreeMFLoader sets them; a texid that names no texture2d gives no map', async () => {
  const styles = [['wrap', 'mirror', 'auto'], ['mirror', 'clamp', 'linear'], ['clamp', 'none', 'nearest'], ['none', 'wrap', 'odd'], [null, null, null], ['odd', 'odd', 'linear']];
  const attr = (key, value) => (value === null ? '' : ` ${key}="${value}"`);
  const resources = styles.map(([u, v, filter], k) => `<texture2d id="t${k}" path="/3D/Textures/secret-texture.png" contenttype="image/png"${attr('tilestyleu', u)}${attr('tilestylev', v)}${attr('filter', filter)}/>`
    + `<texture2dgroup id="g${k}" texid="t${k}"><tex2coord u="0.25" v="0.75"/></texture2dgroup>`).join('')
    + '<texture2dgroup id="none" texid="t99"><tex2coord u="0.25" v="0.75"/></texture2dgroup>';
  const objects = [...styles.map((_, k) => ({ props: () => ` pid="g${k}" p1="0" p2="0" p3="0"` })), { props: () => ' pid="none" p1="0" p2="0" p3="0"' }];
  // the image under 3D/Textures/, which ThreeMFLoader also takes for a texture part
  const parts = { '3D/_rels/3dmodel.model.rels': fixtures.modelRels('/3D/Textures/secret-texture.png'), '3D/Textures/secret-texture.png': fixtures.pngBytes() };
  const meshes = meshesOf(await streamsAsThree('tilestyles.3mf', fixtures.threeMfPackage(fixtures.ringsModel(resources, objects), parts)));
  const { RepeatWrapping: R, MirroredRepeatWrapping: M, ClampToEdgeWrapping: C, LinearFilter: L, NearestFilter: N, LinearMipmapLinearFilter: LM } = THREE;
  assert.deepEqual(meshes.slice(0, 6).map(({ material: { map } }) => [map.wrapS, map.wrapT, map.magFilter, map.minFilter, map.colorSpace]), [
    [R, M, L, LM, 'srgb'], [M, C, L, L, 'srgb'], [C, C, N, N, 'srgb'], [C, R, L, LM, 'srgb'], [R, R, L, LM, 'srgb'], [R, R, L, L, 'srgb'],
  ]);
  assert.equal(meshes[6].material.map, null);
});

test('3MF: a pid that names a texture group, base materials and a colour group is the texture group, as getResourceType looks', async () => {
  const resources = '<colorgroup id="6"><color color="#00FF00"/></colorgroup><basematerials id="6"><base name="clay" displaycolor="#CC4D33"/></basematerials>'
    + '<texture2d id="5" path="/3D/Texture/secret-texture.png" contenttype="image/png"/><texture2dgroup id="6" texid="5"><tex2coord u="0" v="1"/></texture2dgroup>';
  const model = fixtures.ringsModel(resources, [{ props: () => ' pid="6" p1="0" p2="0" p3="0"' }]);
  const meshes = meshesOf(await streamsAsThree('texture-first.3mf', fixtures.threeMfPackage(model, fixtures.textureParts())));
  assert.ok(meshes.length === 1 && meshes[0].material.map);
});

test('3MF: textures: the image is found through the LAST model relationships part, as ThreeMFLoader finds it', async () => {
  const resources = '<texture2d id="5" path="/3D/Texture/two.png" contenttype="image/png"/><texture2dgroup id="6" texid="5"><tex2coord u="0" v="1"/></texture2dgroup>';
  const model = fixtures.ringsModel(resources, [{ props: () => ' pid="6" p1="0" p2="0" p3="0"' }]);
  const parts = (first, last) => ({
    '3D/_rels/a.model.rels': fixtures.modelRels(first),
    '3D/Texture/one.png': fixtures.pngBytes(),
    '3D/Texture/two.png': fixtures.pngBytes(),
    '3D/_rels/b.model.rels': fixtures.modelRels(last),
    '3D/_rels/c.rels': fixtures.modelRels('/3D/Texture/one.png'), // not a model relationships part: ignored, though last
  });
  await streamsAsThree('rels-last.3mf', fixtures.threeMfPackage(model, parts('/3D/Texture/one.png', '/3D/Texture/two.png')));
  // Named only by the first: the loader finds no image, and would make a texture of the text "undefined".
  const path = declines('rels-first.3mf', fixtures.threeMfPackage(model, parts('/3D/Texture/two.png', '/3D/Texture/one.png')), 'a texture whose image is not in the package');
  assert.ok((await readMesh(path, '3mf')).root, 'ThreeMFLoader still reads it, as before');
});

test('3MF: textures: declined where ThreeMFLoader throws or misreads: no image, a Relationship with no Target, a texid like a built-in', async () => {
  const resources = (texid = '5') => `<texture2d id="5" path="/3D/Texture/secret-texture.png" contenttype="image/png"/><texture2dgroup id="6" texid="${texid}"><tex2coord u="0" v="1"/></texture2dgroup>`;
  const ring = (texid) => fixtures.ringsModel(resources(texid), [{ props: () => ' pid="6" p1="0" p2="0" p3="0"' }]);
  declines('no-image.3mf', fixtures.threeMfPackage(ring(), { '3D/_rels/3dmodel.model.rels': fixtures.modelRels('/3D/Texture/secret-texture.png') }), 'a texture whose image is not in the package');
  const noTarget = declines('no-target.3mf', fixtures.threeMfPackage(ring(), { ...fixtures.textureParts(), '3D/_rels/3dmodel.model.rels': fixtures.modelRels(null, '/3D/Texture/secret-texture.png') }),
    'a model relationship with no Target');
  assert.throws(() => withLocalNames(() => new ThreeMFLoader().parse(bytes(noTarget))), 'ThreeMFLoader throws on it');
  declines('texid-builtin.3mf', fixtures.threeMfPackage(ring('constructor'), fixtures.textureParts()), 'a resource name that is also a built-in property name');
});

test('3MF: one object mixing default, colour, texture and material triangles, every element under the m: prefix', async () => {
  const coords = Array.from({ length: 36 }, (_, k) => `<m:tex2coord u="${(k % 7) / 7}" v="${(k % 5) / 5}"/>`).join('');
  const resources = '<m:colorgroup id="7"><m:color color="#FF0000"/><m:color color="#00FF00"/></m:colorgroup>'
    + `<m:texture2d id="5" path="/3D/Texture/secret-texture.png" contenttype="image/png" filter="nearest"/><m:texture2dgroup id="6" texid="5">${coords}</m:texture2dgroup>`
    + '<m:pbmetallicdisplayproperties id="8"><m:pbmetallic name="steel" metallicness="0.875" roughness="0.25"/></m:pbmetallicdisplayproperties>'
    + '<m:basematerials id="9"><m:base name="steel" displaycolor="#808080" displaypropertiesid="8"/><m:base name="clay" displaycolor="#CC4D33"/></m:basematerials>';
  const kinds = (a, b, c, i) => ['', ` pid="7" p1="${a % 2}" p2="${b % 2}"`, ` pid="6" p1="${a}" p2="${b}" p3="${c}"`, ' pid="9" p1="0"', ' pid="9" p1="1"'][i % 5];
  const model = fixtures.ringsModel(resources, [
    { props: kinds }, // 'default' first named, yet made after 6, 7 and 9; its mesh draws all 48 triangles
    { attrs: ' pid="9" pindex="1"', props: (a, b, c, i) => (i % 3 ? kinds(a, b, c, i) : '') }, // the object's pid: base 1
  ]);
  const root = await streamsAsThree('mixed.3mf', fixtures.threeMfPackage(model, fixtures.textureParts()));
  const kind = (m) => (m.material.map ? 'texture' : m.material.vertexColors ? 'colour' : m.geometry.index ? `default ${m.geometry.index.count / 3}` : m.material.name);
  assert.deepEqual(root.children.map((group) => group.children.map(kind)), [
    ['texture', 'colour', 'steel', 'clay', 'default 48'],
    ['texture', 'colour', 'steel', 'clay'],
  ]);
});

test('3MF: textures: a path and a Target with references find the image a browser finds', async () => {
  // Judged by what a browser's parser gives, not by ThreeMFLoader under linkedom, which decodes nothing (so
  // finds no image here).
  const model = fixtures.ringsModel('<texture2d id="5" path="/3D/Texture/a&amp;b&#32;c.png" contenttype="image/png"/>'
    + `<texture2dgroup id="6" texid="5">${'<tex2coord u="0.25" v="0.75"/>'.repeat(4)}</texture2dgroup>`,
  [{ props: (a, b, c) => ` pid="6" p1="${a % 4}" p2="${b % 4}" p3="${c % 4}"` }]);
  const parts = { '3D/_rels/3dmodel.model.rels': fixtures.modelRels('/3D/Texture/a&amp;b&#x20;c.png'), '3D/Texture/a&b c.png': fixtures.pngBytes() };
  const path = join(dir, 'texture-entities.3mf');
  writeFileSync(path, fixtures.threeMfPackage(model, parts));
  const { root, unsupported } = read3mf(path);
  assert.ok(root, `the streaming reader covers it: ${unsupported}`);
  await tick();
  const meshes = meshesOf(root);
  assert.equal(meshes.length, 1);
  assert.deepEqual(await textureBytes(meshes[0].material.map), new Uint8Array(fixtures.pngBytes()));
  // A reference a browser cannot parse in the model's relationships declines the file.
  declines('model-rels-entity.3mf', fixtures.threeMfPackage(fixtures.ringsModel('', [{}]), {
    ...fixtures.textureParts(), '3D/_rels/3dmodel.model.rels': fixtures.modelRels('/3D/Texture/secret-texture.png&bogus;'),
  }), 'an undefined or malformed entity reference');
});

test('DAE: a texture next to the file (here a .tga) fails to load, as in the browser, and the file still reads', async () => {
  const r = await readMesh(files['o.dae'], 'dae');
  const maps = [];
  r.root.traverse((o) => [o.material].flat().forEach((m) => m?.map && maps.push(m.map)));
  assert.equal(maps.length, 1);
  assert.ok(maps[0].isDataTexture, 'TGALoader’s texture');
  await same(r.root, new ColladaLoader().parse(text('o.dae'), '').scene);
});

test('OBJ: memory follows the file, not the number of objects; the scene is still OBJLoader’s', async () => {
  const lines = [];
  for (let i = 0; i < 10000; i++) lines.push(`o part${i}`, `v ${i} 0 0`, `v ${i} 1 0`, `v ${i} 0 1`, 'f -3 -2 -1');
  const obj = lines.join('\n') + '\n';
  writeFileSync(join(dir, 'many.obj'), obj);
  const ours = (await readMesh(join(dir, 'many.obj'), 'obj')).root;
  const three = new OBJLoader().parse(obj);
  const held = (root) => {
    let total = 0;
    root.traverse((o) => { for (const a of Object.values(o.geometry?.attributes ?? {})) total += a.array.buffer.byteLength; });
    return total;
  };
  assert.ok(held(ours) <= 4 * held(three), `${held(ours)} bytes held against three's ${held(three)}`);
  assert.deepEqual(await sceneSummary(ours), await sceneSummary(three));
});

test('OBJ: an index past the end reads as OBJLoader reads it (NaN), not as 0', async () => {
  const obj = ['v 0 0 0', 'v 1 0 0', 'v 0 1 0', 'vt 0 0', 'vt 1 0', 'vt 0 1', 'f 1/1 2/2 4/4', 'f 1/1 5/5 3/9', 'f 1 2 100000', 'f -1 -2 -9'].join('\n') + '\n';
  writeFileSync(join(dir, 'past.obj'), obj);
  await same((await readMesh(join(dir, 'past.obj'), 'obj')).root, new OBJLoader().parse(obj));
});
