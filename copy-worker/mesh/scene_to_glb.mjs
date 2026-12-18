// The copy writer: the scene three's loader built → a GLB in copy layout v1 (lib/model/meshCopy.ts).
//   exact  (up to EDGE_MAX_TRIANGLES): one glTF node per object and one primitive per drawable, with all
//          its attributes, its index and its groups, in the loader's own order. Nothing is merged or
//          reordered, so Stiko's crease edges and clicks see exactly what they see on the original.
//   merged (above): one primitive per drawn group, then dedup, flatten, weld and join (the steps of
//          optimizeGlb's unsegmented mode, kept linear by fastDedup, unshareAccessors and unshareMeshes),
//          then reorder; then the corners of the box the viewer centres on, where weld and join dropped
//          the vertices that held it (keepCentringBox).
//          Line strips and loops are written as segments: joined strips would need primitive restart,
//          which GLTFLoader refuses. Hidden flags travel on placeholder materials, as join merges nodes.
//          A part drawn sheared (turned under an unevenly scaled parent) or flattened (a scale of 0) is
//          written in world orientation and scale on a node of its own that holds its world translation:
//          a glTF node holds only translation, rotation and scale, so flatten would drop the shear or
//          make a NaN rotation. The translation stays on the node, so far-away parts keep their float32 precision.
// Both are compressed losslessly: EXT_meshopt_compression on the original floats, no quantization.
// Every node's translation, rotation and scale are written exactly as the document holds them (exactNodeTransforms).
// Images are the original bytes. Names stay in the copy (it is the customer's own file); none are logged.
import { createHash } from 'node:crypto';
import { BufferUtils, Document, Format, NodeIO, PropertyType } from '@gltf-transform/core';
import { EXTMeshoptCompression } from '@gltf-transform/extensions';
import { flatten, join, prune, reorder, weld } from '@gltf-transform/functions';
import { MeshoptEncoder } from 'meshoptimizer';
import { THREE, imageBytes } from './three_env.mjs';
import { fastDedup, unshareAccessors, unshareMeshes } from '../../lib/model/fastDedup.ts';
import { EDGE_MAX_TRIANGLES } from '../../lib/model/buildEdges.ts';
import { Z_UP_TO_Y_UP_X_ROTATION } from '../../lib/model/upAxis.ts';
import {
  MESH_COPY_VERSION, OBJECT_SKIP, encodeGroups, isRecordedObject, recordMaterial, recordObject, recordProps, recordTexture,
} from '../../lib/model/meshCopy.ts';

const SEMANTICS = {
  position: 'POSITION', normal: 'NORMAL', tangent: 'TANGENT', color: 'COLOR_0',
  uv: 'TEXCOORD_0', uv1: 'TEXCOORD_1', uv2: 'TEXCOORD_2', uv3: 'TEXCOORD_3',
};
const TYPES = { 1: 'SCALAR', 2: 'VEC2', 3: 'VEC3', 4: 'VEC4' };
// [flag, glTF mode, the class GLTFLoader builds for it]. Order matters: a LineSegments is also a Line.
const KINDS = [
  ['isLineSegments', 1, THREE.LineSegments],
  ['isLineLoop', 2, THREE.LineLoop],
  ['isLine', 3, THREE.Line],
  ['isPoints', 0, THREE.Points],
  ['isMesh', 4, THREE.Mesh],
];

/** [flag, mode, class] for an object that draws something, else null. */
export function drawableKind(object) {
  if (!object.geometry?.attributes?.position?.count) return null;
  return KINDS.find(([flag]) => object[flag]) ?? null;
}

export function drawableCount(root) {
  let n = 0;
  root.traverse((o) => { if (drawableKind(o)) n++; });
  return n;
}

const trianglesOf = (o) => (o.geometry.index ? o.geometry.index.count : o.geometry.attributes.position.count) / 3;

/**
 * The triangles the viewer would draw edges for: meshes whose object and parents are all visible, as
 * collectEdgeSourcesForObject (lib/model/buildEdges.ts) counts them against EDGE_MAX_TRIANGLES. A copy
 * is exact up to that budget, so a copy whose original gets crease edges keeps the loader's structure.
 */
export function visibleTriangles(root) {
  let n = 0;
  root.traverseVisible((o) => {
    const kind = drawableKind(o);
    if (kind && kind[1] === 4) n += trianglesOf(o);
  });
  return n;
}

/**
 * A skinned mesh becomes a plain mesh in the pose it is drawn in: positions through three's own
 * applyBoneTransform, normals through the same skin matrix's linear part (as the shader's skinnormal
 * does; normalized, which the shader does after). Bones stay as plain nodes.
 */
function bakeSkinnedMeshes(root) {
  const skinned = [];
  root.traverse((o) => { if (o.isSkinnedMesh) skinned.push(o); });
  const v = new THREE.Vector3();
  const n = new THREE.Vector3();
  const sum = new THREE.Vector3();
  const m = new THREE.Matrix4();
  const skinIndex = new THREE.Vector4();
  const skinWeight = new THREE.Vector4();
  for (const s of skinned) {
    const src = s.geometry;
    const g = src.clone();
    g.deleteAttribute('skinIndex');
    g.deleteAttribute('skinWeight');
    g.morphAttributes = {};
    const position = g.attributes.position;
    for (let i = 0; i < position.count; i++) {
      s.applyBoneTransform(i, v.fromBufferAttribute(src.attributes.position, i));
      position.setXYZ(i, v.x, v.y, v.z);
    }
    const normal = g.attributes.normal;
    if (normal) {
      const bind = new THREE.Matrix3().setFromMatrix4(s.bindMatrix);
      const unbind = new THREE.Matrix3().setFromMatrix4(s.bindMatrixInverse);
      const bones = s.skeleton.bones.map((bone, k) => new THREE.Matrix3().setFromMatrix4(m.multiplyMatrices(bone.matrixWorld, s.skeleton.boneInverses[k])));
      for (let i = 0; i < normal.count; i++) {
        skinIndex.fromBufferAttribute(src.attributes.skinIndex, i);
        skinWeight.fromBufferAttribute(src.attributes.skinWeight, i);
        const base = v.fromBufferAttribute(src.attributes.normal, i).applyMatrix3(bind);
        sum.set(0, 0, 0);
        for (let k = 0; k < 4; k++) {
          const w = skinWeight.getComponent(k);
          if (w !== 0) sum.addScaledVector(n.copy(base).applyMatrix3(bones[skinIndex.getComponent(k)]), w);
        }
        sum.applyMatrix3(unbind).normalize();
        normal.setXYZ(i, sum.x, sum.y, sum.z);
      }
    }
    const mesh = new THREE.Mesh(g, s.material);
    for (const key of ['name', 'visible', 'castShadow', 'receiveShadow', 'frustumCulled', 'renderOrder', 'matrixAutoUpdate']) mesh[key] = s[key];
    mesh.position.copy(s.position);
    mesh.quaternion.copy(s.quaternion);
    mesh.scale.copy(s.scale);
    mesh.matrix.copy(s.matrix);
    mesh.userData = s.userData;
    const parent = s.parent;
    if (parent) {
      parent.children[parent.children.indexOf(s)] = mesh;
      mesh.parent = parent;
      s.parent = null;
    }
    for (const child of [...s.children]) mesh.add(child);
  }
}

/** Is `object` inside the tree under `root`? */
function inTree(object, root) {
  for (let p = object; p; p = p.parent) if (p === root) return true;
  return false;
}

// Axes this close to right angles (cosine of the angle between them) count as unsheared: the shear a
// translation, rotation and scale would drop is then far under the copy's 1e-6 × size tolerance.
const SHEAR_TOLERANCE = 1e-9;

/**
 * Can a glTF node's translation, rotation and scale hold this matrix: are its axes at right angles, and
 * has each one a length? A flattened axis (a scale of 0) has no direction: flatten would decompose the
 * matrix into a NaN rotation, so such a part is written in world space as well.
 */
function holdsAsTRS(matrix) {
  const e = matrix.elements;
  const axes = [[e[0], e[1], e[2]], [e[4], e[5], e[6]], [e[8], e[9], e[10]]];
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  if (axes.some((a) => dot(a, a) === 0)) return false;
  for (const [i, j] of [[0, 1], [0, 2], [1, 2]]) {
    const limit = SHEAR_TOLERANCE * Math.sqrt(dot(axes[i], axes[i]) * dot(axes[j], axes[j]));
    if (Math.abs(dot(axes[i], axes[j])) > limit) return false;
  }
  return true;
}

/** A drawable's world matrix without its translation: what goes into its geometry (the node carries the translation). */
function worldShape(object) {
  return object.matrixWorld.clone().setPosition(0, 0, 0);
}

/**
 * A copy of a drawable's geometry in world orientation and scale, as three draws it: three's own
 * applyMatrix4 (positions through the matrix, normals through its normal matrix, tangents as directions),
 * with the world translation left out. Float32 positions round at the size of their own values, so a part
 * kept around its own origin stays exact however far from the origin it sits; its node holds the
 * translation. Three turns a mirrored mesh's front faces; here its triangles are wound the other way
 * instead, as join does.
 */
function worldGeometry(object) {
  const g = object.geometry.clone();
  g.applyMatrix4(worldShape(object));
  if (object.isMesh && object.matrixWorld.determinant() < 0) {
    const count = g.index ? g.index.count : g.attributes.position.count;
    const index = new Uint32Array(count);
    for (let k = 0; k < count; k++) index[k] = g.index ? g.index.getX(k) : k;
    for (let k = 0; k + 2 < count; k += 3) [index[k + 1], index[k + 2]] = [index[k + 2], index[k + 1]];
    g.setIndex(new THREE.BufferAttribute(index, 1));
  }
  return g;
}

const DEFAULT_TRS = [['translation', 'getTranslation', [0, 0, 0]], ['rotation', 'getRotation', [0, 0, 0, 1]], ['scale', 'getScale', [1, 1, 1]]];

/**
 * glTF Transform's writer leaves out a node's translation, rotation or scale when every component is
 * within 1e-5 of the default (MathUtils.eq's tolerance, @gltf-transform/core 4.4.2). A Blender FBX carries
 * a turn of about 3.8e-8 rad on its models, and a small model can be moved by less than 1e-5: dropped,
 * they move what is drawn, and grazing ray hits by more than the gate allows. So every value that is not
 * exactly the default goes back into the written JSON. A value with a NaN (flatten's split of a node under
 * a parent scaled to nothing) stays as the writer left it, left out: JSON has no NaN, only null, which
 * glTF forbids. The writer lists the nodes in root.listNodes() order (GLTFWriter: json.nodes =
 * root.listNodes().map(...)); a different count or name stops the copy.
 */
function exactNodeTransforms(doc, json) {
  const nodes = doc.getRoot().listNodes();
  const defs = json.nodes ?? [];
  if (defs.length !== nodes.length) throw new Error('copy nodes out of step with the writer');
  nodes.forEach((node, i) => {
    if ((defs[i].name ?? '') !== node.getName()) throw new Error('copy nodes out of step with the writer');
    for (const [key, get, unit] of DEFAULT_TRS) {
      const value = node[get]();
      if (value.every(Number.isFinite) && value.some((x, k) => x !== unit[k])) defs[i][key] = Array.from(value);
    }
  });
}

/**
 * What the viewer centres a document on, as [primitive, world matrix] in the order GLTFLoader's scene holds
 * them: every primitive with a POSITION under the default scene (the first scene when none is the default,
 * as GLTFLoader picks), its nodes composed as three composes them; for STL and PLY (`single`) only the one
 * geometry the viewer draws, meshCopyGeometry, untransformed.
 */
function centringParts(doc, single) {
  const parts = [];
  const value = (v, unit) => (v.every(Number.isFinite) ? v : unit); // exactNodeTransforms leaves a NaN out
  const visit = (node, parent) => {
    const world = new THREE.Matrix4().compose(
      new THREE.Vector3().fromArray(value(node.getTranslation(), [0, 0, 0])),
      new THREE.Quaternion().fromArray(value(node.getRotation(), [0, 0, 0, 1])),
      new THREE.Vector3().fromArray(value(node.getScale(), [1, 1, 1])),
    ).premultiply(parent);
    for (const primitive of node.getMesh()?.listPrimitives() ?? []) if (primitive.getAttribute('POSITION')) parts.push([primitive, world, node]);
    for (const child of node.listChildren()) visit(child, world);
  };
  const scene = doc.getRoot().getDefaultScene() ?? doc.getRoot().listScenes()[0];
  for (const node of scene?.listChildren() ?? []) visit(node, new THREE.Matrix4());
  // GLTFLoader makes a Mesh of a TRIANGLES, TRIANGLE_STRIP or TRIANGLE_FAN primitive.
  return single ? parts.filter(([p]) => p.getMode() >= 4).slice(0, 1).map(([p, , node]) => [p, new THREE.Matrix4(), node]) : parts;
}

/** The box of every POSITION vertex of `parts` (centringParts), drawn or not, in world space. */
function boxOfParts(parts) {
  const box = new THREE.Box3();
  const point = new THREE.Vector3();
  const element = [0, 0, 0];
  for (const [primitive, world] of parts) {
    const position = primitive.getAttribute('POSITION');
    for (let i = 0, n = position.getCount(); i < n; i++) box.expandByPoint(point.fromArray(position.getElement(i, element)).applyMatrix4(world));
  }
  return box;
}

/**
 * The box the viewer centres a document on (keepCentringBox): every POSITION vertex of centringParts, drawn
 * or not, in world space. Empty when there is none.
 */
export function centringBoxOf(doc, single = false) {
  return boxOfParts(centringParts(doc, single));
}

/**
 * The viewer centres a model on the box of EVERY vertex, drawn or not, hidden or not: <Center precise> in
 * ModelViewerInner is three's Box3#setFromObject(…, true). Pins, measurements and markup are stored around
 * that centre. A merged copy's weld and join keep only the vertices something draws, so an orphan (real PLY,
 * 3MF and 3DS files have them) or a range no material draws is dropped, and the box can shrink.
 *
 * This measures the copy's box as the viewer will (GLTFLoader's nodes, composed as three composes them; for
 * STL and PLY only the one geometry it draws, meshCopyGeometry, untransformed), and where it falls short of
 * `box`, the original's, appends the missing corner (box.min, box.max, or both) to one indexed primitive as
 * a vertex its index never names, so nothing draws it. Its other attributes repeat the primitive's first
 * vertex: valid values, used by nothing; its morph targets' deltas are 0. Returns how many vertices it appended.
 * The corner is float32 in that primitive's frame, so past the drawn part it keeps float32 precision at its
 * own distance (about 1e-5 at 400 units off); the gate allows exactly that (compare_copy.mjs
 * centringAllowance).
 * Also run on a GLB copy (copy-worker/gltf/gltf_copy.mjs), with the original's box from centringBoxOf.
 */
export function keepCentringBox(doc, box, single) {
  if (box.isEmpty()) return 0;
  const measured = centringParts(doc, single);
  const have = boxOfParts(measured);
  const point = new THREE.Vector3();
  const axes = ['x', 'y', 'z'];
  const corners = [];
  if (axes.some((k) => have.min[k] > box.min[k])) corners.push(box.min);
  if (axes.some((k) => have.max[k] < box.max[k])) corners.push(box.max);
  // join compacts, and so indexes, every primitive, points too (compactPrimitive, glTF Transform 4.4.2).
  const usable = ([p, m]) => p.getIndices() && m.determinant() !== 0 && p.getAttribute('POSITION').getCount() > 0;
  // Better on a primitive with no morph targets and no skin joints: three would skin the corner with vertex
  // 0's joints, and a target needs a delta for it (below). A mesh copy has neither.
  const plain = ([p]) => p.listTargets().length === 0 && !p.getAttribute('JOINTS_0');
  let [primitive, world, node] = measured.find((e) => usable(e) && plain(e)) ?? measured.find(usable) ?? [];
  if (!corners.length || !primitive) return 0;
  // A mesh several nodes draw would draw the corner at each of them, past the box: its node gets a mesh of
  // its own first. optimizeGlb's dedup shares equal meshes (and join leaves them shared); a mesh copy's never
  // are (unshareMeshes).
  const mesh = node.getMesh();
  if (mesh.listParents().filter((p) => p.propertyType === PropertyType.NODE).length > 1) {
    const own = mesh.clone();
    for (const prim of own.listPrimitives()) {
      const mine = prim.clone();
      own.removePrimitive(prim).addPrimitive(mine);
      if (prim === primitive) primitive = mine;
    }
    node.setMesh(own);
  }
  const count = primitive.getAttribute('POSITION').getCount();
  const local = world.clone().invert();
  // What anything else also holds (another primitive, a morph target, a skin) is copied before it grows.
  const heldElsewhere = (property, holder) => property.listParents().some((p) => p !== holder && p.propertyType !== PropertyType.ROOT);
  for (const semantic of primitive.listSemantics()) {
    let accessor = primitive.getAttribute(semantic);
    if (heldElsewhere(accessor, primitive)) {
      accessor = accessor.clone();
      primitive.setAttribute(semantic, accessor);
    }
    const size = accessor.getElementSize();
    const first = accessor.getElement(0, new Array(size));
    const old = accessor.getArray();
    const array = new old.constructor(old.length + corners.length * size);
    array.set(old);
    accessor.setArray(array);
    corners.forEach((corner, k) => {
      accessor.setElement(count + k, semantic === 'POSITION' ? point.copy(corner).applyMatrix4(local).toArray() : first);
    });
  }
  // Each morph target gets a delta of 0 for each corner: the corner stays put under any weight, and every
  // target keeps POSITION's count, as glTF requires (three would read past its end: a NaN box).
  const targets = primitive.listTargets();
  const ownTargets = targets.map((target) => (heldElsewhere(target, primitive) ? target.clone() : target));
  if (ownTargets.some((target, i) => target !== targets[i])) {
    // Removed and added in turn, so the targets keep their order: weights are matched by position.
    for (const target of targets) primitive.removeTarget(target);
    for (const target of ownTargets) primitive.addTarget(target);
  }
  for (const target of ownTargets) {
    for (const semantic of target.listSemantics()) {
      let accessor = target.getAttribute(semantic);
      if (heldElsewhere(accessor, target)) {
        accessor = accessor.clone();
        target.setAttribute(semantic, accessor);
      }
      const old = accessor.getArray();
      const array = new old.constructor(old.length + corners.length * accessor.getElementSize()); // the new deltas are 0
      array.set(old);
      accessor.setArray(array);
    }
  }
  return corners.length;
}

/** The GLB of the writer's JSON and its one buffer, assembled as NodeIO.writeBinary assembles it. */
function glbOf(json, resources) {
  const jsonData = BufferUtils.pad(BufferUtils.encodeText(JSON.stringify(json)), 0x20);
  const chunks = [BufferUtils.toView(new Uint32Array([jsonData.byteLength, 0x4e4f534a])), jsonData]; // 'JSON'
  const bin = Object.values(resources)[0];
  if (bin && bin.byteLength) {
    const binData = BufferUtils.pad(bin, 0);
    chunks.push(BufferUtils.toView(new Uint32Array([binData.byteLength, 0x004e4942])), binData); // 'BIN\0'
  }
  const length = 12 + chunks.reduce((n, c) => n + c.byteLength, 0);
  return BufferUtils.concat([BufferUtils.toView(new Uint32Array([0x46546c67, 2, length])), ...chunks]); // 'glTF', version 2
}

export async function sceneToCopy(root, { of, zUp = false, defaultMaterial = false, maxExactTriangles = EDGE_MAX_TRIANGLES } = {}) {
  await MeshoptEncoder.ready;
  // What the viewer does before drawing, in its order: stand a Z-up original upright, then draw skins posed.
  if (zUp) root.rotation.x = Z_UP_TO_Y_UP_X_ROTATION;
  root.updateMatrixWorld(true);
  // The box the viewer centres the original on (keepCentringBox), skins posed as drawn. It draws an STL or
  // PLY as its one geometry, which the root is.
  const single = of === 'stl' || of === 'ply';
  const centring = single ? new THREE.Box3().setFromBufferAttribute(root.geometry.attributes.position) : new THREE.Box3().setFromObject(root, true);
  bakeSkinnedMeshes(root);
  root.updateMatrixWorld(true);

  let triangles = 0;
  let objects = 0;
  let morphed = 0;
  root.traverse((o) => {
    const kind = drawableKind(o);
    if (!kind) return;
    objects++;
    if (kind[1] === 4) triangles += trianglesOf(o);
    if (o.morphTargetInfluences?.some((x) => x !== 0)) morphed++;
  });
  const mode = visibleTriangles(root) <= maxExactTriangles ? 'exact' : 'merged';

  const doc = new Document();
  const buffer = doc.createBuffer();
  const stats = { missingImages: 0, droppedAttributes: 0, centringVertices: 0 };

  // ---- Records: every material once, in traversal order, then its textures. ----
  const materials = [];
  const materialIndex = new Map();
  const textureObjects = [];
  const textureIndex = new Map();
  const indexOfTexture = (t) => {
    if (!textureIndex.has(t)) {
      textureIndex.set(t, textureObjects.length);
      textureObjects.push(t);
    }
    return textureIndex.get(t);
  };
  const indexOfMaterial = (m) => {
    if (!m) return null;
    if (!materialIndex.has(m)) {
      materialIndex.set(m, materials.length);
      materials.push(recordMaterial(m, indexOfTexture));
    }
    return materialIndex.get(m);
  };
  if (!defaultMaterial) root.traverse((o) => { if (drawableKind(o)) for (const m of [o.material].flat()) indexOfMaterial(m); });

  // One glTF image per pixel source: textures that share an image (clones) store it once. So do sources
  // of the same bytes: FBXLoader makes a source per FBX Texture node, so two materials that use one
  // embedded image would otherwise store it twice (a 40 MB image, twice, in the gate's textured.fbx).
  const textures = [];
  const imageOfRecord = [];
  const images = new Map();
  const imageOfBytes = new Map();
  const storedImage = ({ bytes, mime }) => {
    const key = `${mime} ${createHash('sha256').update(bytes).digest('hex')}`;
    if (!imageOfBytes.has(key)) imageOfBytes.set(key, doc.createTexture('').setImage(bytes).setMimeType(mime));
    return imageOfBytes.get(key);
  };
  for (const t of textureObjects) {
    const source = t.source ?? t;
    if (!images.has(source)) {
      let entry = { kind: 'none', mime: '', image: null };
      if (t.isDataTexture) {
        const data = t.image?.data;
        if (data) {
          const bytes = new Uint8Array(data.buffer, data.byteOffset, data.byteLength).slice();
          entry = { kind: 'data', mime: 'application/octet-stream', image: doc.createTexture('').setImage(bytes).setMimeType('application/octet-stream') };
        }
      } else {
        const found = await imageBytes(t.image);
        if (found) entry = { kind: 'image', mime: found.mime, image: storedImage(found) };
      }
      if (entry.kind === 'none') stats.missingImages++;
      images.set(source, entry);
    }
    const { kind, mime, image } = images.get(source);
    textures.push(recordTexture(t, kind, mime));
    imageOfRecord.push(image);
  }

  // ---- Geometry ----
  const accessors = new Map(); // a BufferAttribute or index → its accessor: shared data is stored once
  function attributeAccessor(attribute, start = 0, count = attribute.count) {
    const whole = start === 0 && count === attribute.count;
    if (whole && accessors.has(attribute)) return accessors.get(attribute);
    const size = attribute.itemSize;
    let array = attribute.array;
    if (!whole || attribute.isInterleavedBufferAttribute || !(array instanceof Float32Array) || attribute.normalized || array.length !== count * size) {
      array = new Float32Array(count * size);
      for (let i = 0; i < count; i++) for (let c = 0; c < size; c++) array[i * size + c] = attribute.getComponent(start + i, c);
    }
    const accessor = doc.createAccessor('').setType(TYPES[size]).setArray(array).setBuffer(buffer);
    if (whole) accessors.set(attribute, accessor);
    return accessor;
  }
  function indexAccessor(index, start = 0, count = index.count) {
    const whole = start === 0 && count === index.count;
    if (whole && accessors.has(index)) return accessors.get(index);
    const src = index.array;
    const typed = src instanceof Uint32Array || src instanceof Uint16Array;
    const array = whole && typed && src.length === count ? src : typed ? src.slice(start, start + count) : Uint32Array.from(src.subarray(start, start + count));
    const accessor = doc.createAccessor('').setType('SCALAR').setArray(array).setBuffer(buffer);
    if (whole) accessors.set(index, accessor);
    return accessor;
  }
  function setAttributes(primitive, geometry, start, count) {
    for (const [name, attribute] of Object.entries(geometry.attributes)) {
      const semantic = SEMANTICS[name];
      if (!semantic) {
        stats.droppedAttributes++;
        continue;
      }
      primitive.setAttribute(semantic, attributeAccessor(attribute, start, count));
    }
  }

  function exactMesh(object, kind) {
    const g = object.geometry;
    const primitive = doc.createPrimitive().setMode(kind[1]);
    setAttributes(primitive, g);
    if (g.index) primitive.setIndices(indexAccessor(g.index));
    const mesh = doc.createMesh('').addPrimitive(primitive);
    if (!defaultMaterial) {
      const extras = { stikoMaterials: [object.material].flat().map(indexOfMaterial) };
      if (Array.isArray(object.material)) extras.stikoMaterialArray = true;
      if (g.groups.length) extras.stikoGroups = encodeGroups(g.groups);
      mesh.setExtras(extras);
    }
    return mesh;
  }

  const placeholders = new Map(); // `${record}:${hidden}` → its glTF material (merged copies)
  function placeholder(record, hidden) {
    const key = `${record}:${hidden}`;
    if (!placeholders.has(key)) {
      placeholders.set(key, doc.createMaterial('').setExtras(hidden ? { stikoMaterial: record, stikoHidden: true } : { stikoMaterial: record }));
    }
    return placeholders.get(key);
  }
  /** A strip's or loop's range as LINES pairs: what three draws, without primitive restart. */
  function segmentPairs(g, start, end, loop) {
    const at = (k) => (g.index ? g.index.getX(k) : k);
    const pairs = [];
    const last = loop ? end : end - 1;
    for (let k = start; k < last; k++) pairs.push(at(k), at(k + 1 < end ? k + 1 : start));
    return Uint32Array.from(pairs);
  }
  /**
   * One primitive per drawn range of `g` (the object's geometry, or its world-space copy): three draws
   * each group with its own material only when the material is an array.
   */
  function mergedMesh(object, g, kind, hidden) {
    const total = g.index ? g.index.count : g.attributes.position.count;
    const array = Array.isArray(object.material);
    const ranges = array ? g.groups : [{ start: 0, count: total, materialIndex: 0 }];
    const strip = kind[1] === 2 || kind[1] === 3; // LINE_LOOP or LINE_STRIP
    const mesh = doc.createMesh('');
    for (const range of ranges) {
      const start = Math.max(range.start, 0);
      const end = Math.min(range.start + range.count, total);
      const material = array ? object.material[range.materialIndex ?? 0] : object.material;
      if (end <= start || (array && !material)) continue;
      const primitive = doc.createPrimitive().setMode(strip ? 1 : kind[1]);
      if (strip) {
        setAttributes(primitive, g);
        primitive.setIndices(doc.createAccessor('').setType('SCALAR').setArray(segmentPairs(g, start, end, kind[1] === 2)).setBuffer(buffer));
      } else if (g.index) {
        setAttributes(primitive, g);
        primitive.setIndices(indexAccessor(g.index, start, end - start));
      } else {
        setAttributes(primitive, g, start, end - start);
      }
      if (!defaultMaterial) primitive.setMaterial(placeholder(indexOfMaterial(material), hidden));
      mesh.addPrimitive(primitive);
    }
    return mesh.listPrimitives().length ? mesh : null;
  }

  // ---- Nodes ----
  const targetIds = new Map(); // a light's target inside the scene → its stikoId
  root.traverse((o) => {
    if (isRecordedObject(o) && o.target?.isObject3D && inTree(o.target, root) && !targetIds.has(o.target)) targetIds.set(o.target, targetIds.size);
  });
  const fresh = new Map(); // class → a new instance, for recordProps
  const freshOf = (Class) => fresh.get(Class) ?? fresh.set(Class, new Class()).get(Class);
  const worldNodes = []; // merged copies: sheared or flattened parts, in world orientation and scale, for the top of the scene

  function node(object, hiddenAbove) {
    const hidden = hiddenAbove || !object.visible;
    const kind = drawableKind(object);
    const n = doc.createNode(object.name || '');
    if (object.matrixAutoUpdate) {
      n.setTranslation(object.position.toArray()).setRotation(object.quaternion.toArray()).setScale(object.scale.toArray());
    } else {
      n.setMatrix(object.matrix.toArray());
    }
    const extras = {};
    if (mode === 'exact') {
      if (!object.visible) extras.stikoHidden = true;
      if (isRecordedObject(object)) extras.stikoObject = recordObject(object, (t) => targetIds.get(t) ?? null);
      else {
        const props = recordProps(object, freshOf(kind ? kind[2] : THREE.Object3D), OBJECT_SKIP);
        if (Object.keys(props).length) extras.stikoProps = props;
      }
    } else if (isRecordedObject(object)) {
      // A merged copy flattens the tree, so a parent's hidden flag must be on the light itself. Drawables
      // carry theirs on the material (placeholder); groups and their props go, as nothing is under them.
      extras.stikoObject = recordObject(object, (t) => targetIds.get(t) ?? null);
      if (hidden) extras.stikoHidden = true;
    }
    if (targetIds.has(object)) extras.stikoId = targetIds.get(object);
    if (kind && mode === 'exact') {
      n.setMesh(exactMesh(object, kind));
    } else if (kind && holdsAsTRS(object.matrixWorld)) {
      const mesh = mergedMesh(object, object.geometry, kind, hidden);
      if (mesh) n.setMesh(mesh);
    } else if (kind) {
      // Drawn sheared or flattened: flatten would set this node's world matrix as a translation, rotation
      // and scale, dropping the shear or making a NaN rotation. The part goes in world orientation and scale
      // on a node of its own, which holds the world translation; n still holds its children.
      const mesh = mergedMesh(object, worldGeometry(object), kind, hidden);
      if (mesh) {
        worldNodes.push(doc.createNode(object.name || '').setTranslation(new THREE.Vector3().setFromMatrixPosition(object.matrixWorld).toArray()).setMesh(mesh));
      }
    }
    if (Object.keys(extras).length) n.setExtras(extras);
    for (const child of object.children) n.addChild(node(child, hidden));
    return n;
  }

  const scene = doc.createScene('');
  scene.addChild(node(root, false));
  for (const n of worldNodes) scene.addChild(n);
  doc.getRoot().setDefaultScene(scene);

  if (mode === 'merged') {
    // Accessors, meshes and skins only: a copy's materials and images are its own records (lib/model/meshCopy.ts),
    // which dedup cannot see, so they are never merged.
    const dedupTypes = [PropertyType.MESH, PropertyType.SKIN];
    await doc.transform(
      fastDedup(dedupTypes),
      // cleanup: false on flatten and join: their own prune drops every empty node, extras or not, and
      // lights and light targets are empty nodes with extras. The prune below keeps them.
      flatten({ cleanup: false }),
      fastDedup(dedupTypes),
      unshareAccessors(),
      weld(),
      unshareMeshes(),
      join({ keepNamed: false, cleanup: false }),
      // Only geometry is pruned: the images are used by no glTF material. keepIndices: an index is never
      // dropped, so what is drawn is never re-derived.
      prune({
        propertyTypes: [PropertyType.NODE, PropertyType.MESH, PropertyType.PRIMITIVE, PropertyType.ACCESSOR],
        keepAttributes: true, keepIndices: true, keepExtras: true,
      }),
      reorder({ encoder: MeshoptEncoder, target: 'size' }),
    );
    stats.centringVertices = keepCentringBox(doc, centring, single);
  }

  // Image indexes are only final now.
  const list = doc.getRoot().listTextures();
  textures.forEach((record, i) => {
    record.image = imageOfRecord[i] ? list.indexOf(imageOfRecord[i]) : null;
    if (record.image === -1) throw new Error('a copy image was dropped');
  });
  scene.setExtras({ stikoCopy: { version: MESH_COPY_VERSION, of, mode, materials, textures } });

  doc.createExtension(EXTMeshoptCompression).setRequired(true).setEncoderOptions({ method: EXTMeshoptCompression.EncoderMethod.QUANTIZE });
  const io = new NodeIO().registerExtensions([EXTMeshoptCompression]).registerDependencies({ 'meshopt.encoder': MeshoptEncoder });
  const { json, resources } = await io.writeJSON(doc, { format: Format.GLB });
  exactNodeTransforms(doc, json);
  const glb = glbOf(json, resources);
  return { glb, mode, triangles, objects, materials: materials.length, textures: textures.length, morphed, ...stats };
}
