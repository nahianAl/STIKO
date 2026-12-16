import * as THREE from 'three';
import type { GLTF, GLTFLoaderPlugin, GLTFParser } from 'three/examples/jsm/loaders/GLTFLoader.js';

/**
 * Server viewing copies of big OBJ, FBX, 3MF, STL, PLY, DAE, 3DS and Rhino files: copy layout v1
 * (spec docs/superpowers/specs/2026-12-15-large-mesh-copies-design.md).
 *
 * The copy worker (copy-worker/mesh/scene_to_glb.mjs) writes the scene three's own loader built into a
 * GLB. glTF cannot hold a Phong material, a texture's wrap and flip, a hidden object or a spot light's
 * aim, so the GLB's extras record them, and the viewer's GLTFLoader rebuilds the loader's scene from
 * them (meshCopyPlugin). Both sides read and write the layout only through this file.
 *
 *   scene extras     stikoCopy          { version, of, materials: MaterialRecord[], textures: TextureRecord[] }
 *   mesh extras      stikoMaterials     material record per slot (null: an empty slot)
 *                    stikoMaterialArray the object had an array of materials
 *                    stikoGroups        the geometry's groups, [start, count | null, materialIndex]
 *   node extras      stikoHidden        the object was not visible
 *                    stikoProps         castShadow, renderOrder, … where not the default
 *                    stikoObject        a light or camera (ObjectRecord); the node is replaced by it
 *                    stikoId            a node a light points at
 *   material extras  stikoMaterial      merged copies: the record for every primitive with this material
 *                    stikoHidden        merged copies: those primitives were hidden
 *
 * Images are the original bytes, stored in the GLB but used by no glTF material; a texture record names
 * its image by index in the GLB's images. Relative imports only: the worker runs this file under Node.
 */

export const MESH_COPY_VERSION = 1;
/** The formats a copy can be of: MESH_COPY_FORMATS in lib/serverCopy.ts (a test keeps them equal). */
export const MESH_COPY_SOURCES = ['obj', 'fbx', '3mf', 'stl', 'ply', 'dae', '3ds', '3dm'] as const;
export type MeshCopySource = (typeof MESH_COPY_SOURCES)[number];

/** A plain value, a Color's r, g, b, or a Vector's components. */
export type RecordValue = number | boolean | string | { color: number[] } | { vector: number[] };
export type RecordProps = Record<string, RecordValue>;

export interface MaterialRecord {
  /** The three.js class, e.g. 'MeshPhongMaterial'. */
  type: string;
  props: RecordProps;
  /** Texture-valued properties ('map', 'normalMap', …) → index into MeshCopyInfo.textures. */
  maps: Record<string, number>;
}

export interface TextureRecord {
  type: 'Texture' | 'DataTexture';
  /** 'image': encoded bytes (PNG, JPEG, …); 'data': a DataTexture's raw pixels; 'none': the loader got no pixels. */
  kind: 'image' | 'data' | 'none';
  /** Index into the GLB's images; null for 'none'. */
  image: number | null;
  mime: string;
  props: RecordProps;
  width?: number;
  height?: number;
}

export interface ObjectRecord {
  /** A key of OBJECT_TYPES: a light or a camera. */
  type: string;
  props: RecordProps;
  /** Where a directional or spot light points: a node of the copy (its stikoId), or, for a target outside the scene, its own world matrix. */
  target?: { node: number } | { matrixWorld: number[] };
}

export interface MeshCopyInfo {
  version: number;
  of: MeshCopySource;
  /** How the writer laid the copy out (copy-worker/mesh/scene_to_glb.mjs). Read only by the fidelity gate. */
  mode?: 'exact' | 'merged';
  materials: MaterialRecord[];
  textures: TextureRecord[];
}

/** Makes the texture for one record from its image bytes (null when it has none). */
export type MakeTexture = (record: TextureRecord, bytes: Uint8Array | null) => THREE.Texture | Promise<THREE.Texture>;

export const MATERIAL_SKIP: ReadonlySet<string> = new Set(['uuid', 'id', 'type', 'version', 'userData']);
// Not 'type': on a texture it is the pixel data type, which a DataTexture needs back.
export const TEXTURE_SKIP: ReadonlySet<string> = new Set(['uuid', 'id', 'version', 'pmremVersion', 'userData', 'image', 'source', 'mipmaps', 'matrix']);
// The transform travels as the glTF node's own, so it is never a prop.
export const OBJECT_SKIP: ReadonlySet<string> = new Set([
  'uuid', 'id', 'type', 'name', 'userData', 'visible', 'position', 'scale', 'up',
  'matrixAutoUpdate', 'matrixWorldAutoUpdate', 'matrixWorldNeedsUpdate',
]);

type Ctor<T> = new () => T;
const MATERIAL_TYPES: Record<string, Ctor<THREE.Material>> = {
  LineBasicMaterial: THREE.LineBasicMaterial,
  LineDashedMaterial: THREE.LineDashedMaterial,
  MeshBasicMaterial: THREE.MeshBasicMaterial,
  MeshDepthMaterial: THREE.MeshDepthMaterial,
  MeshDistanceMaterial: THREE.MeshDistanceMaterial,
  MeshLambertMaterial: THREE.MeshLambertMaterial,
  MeshMatcapMaterial: THREE.MeshMatcapMaterial,
  MeshNormalMaterial: THREE.MeshNormalMaterial,
  MeshPhongMaterial: THREE.MeshPhongMaterial,
  MeshPhysicalMaterial: THREE.MeshPhysicalMaterial,
  MeshStandardMaterial: THREE.MeshStandardMaterial,
  MeshToonMaterial: THREE.MeshToonMaterial,
  PointsMaterial: THREE.PointsMaterial,
  ShadowMaterial: THREE.ShadowMaterial,
  SpriteMaterial: THREE.SpriteMaterial,
};
const OBJECT_TYPES: Record<string, Ctor<THREE.Object3D>> = {
  AmbientLight: THREE.AmbientLight,
  DirectionalLight: THREE.DirectionalLight,
  HemisphereLight: THREE.HemisphereLight,
  PointLight: THREE.PointLight,
  RectAreaLight: THREE.RectAreaLight,
  SpotLight: THREE.SpotLight,
  PerspectiveCamera: THREE.PerspectiveCamera,
  OrthographicCamera: THREE.OrthographicCamera,
};

function recordValue(value: unknown): RecordValue | undefined {
  if (typeof value === 'number') return Number.isFinite(value) ? value : undefined;
  if (typeof value === 'boolean' || typeof value === 'string') return value;
  const v = value as { isColor?: boolean; isVector2?: boolean; isVector3?: boolean; isVector4?: boolean } | null;
  if (v?.isColor) {
    const c = value as THREE.Color;
    return { color: [c.r, c.g, c.b] };
  }
  if (v?.isVector2 || v?.isVector3 || v?.isVector4) return { vector: (value as THREE.Vector3).toArray() };
  return undefined;
}

/**
 * Every own plain, Color or Vector property of `instance` that differs from `fresh` (a new instance of
 * the same class). A private field counts only behind its public accessor (Material's _alphaTest is
 * alphaTest), so restoring goes through the setter. Type flags (isMesh, …) and non-finite numbers never.
 */
export function recordProps(instance: object, fresh: object, skip: ReadonlySet<string>): RecordProps {
  const own = instance as Record<string, unknown>;
  const base = fresh as Record<string, unknown>;
  const props: RecordProps = {};
  for (const key of Object.keys(own)) {
    const name = key.startsWith('_') ? key.slice(1) : key;
    if (skip.has(name) || /^is[A-Z]/.test(name) || (name !== key && !(name in own))) continue;
    const value = recordValue(own[key]);
    if (value === undefined || JSON.stringify(value) === JSON.stringify(recordValue(base[key]))) continue;
    props[name] = value;
  }
  return props;
}

/** Keys a recorded prop must never name: a crafted GLB's extras could use them to change the target's prototype. */
const UNSAFE_KEYS: ReadonlySet<string> = new Set(['__proto__', 'constructor', 'prototype']);

/**
 * The props three leaves null until they are set, that take a plain value, and its kind. Every other null
 * on a fresh instance is a slot for an object, a callback or a texture (parent, clippingPlanes, onUpdate,
 * view, the maps), which a record never fills.
 */
const NULLABLE: Readonly<Record<string, 'number' | 'string'>> = {
  blendSrcAlpha: 'number', blendDstAlpha: 'number', blendEquationAlpha: 'number', shadowSide: 'number',
  precision: 'string', internalFormat: 'string',
};

/**
 * The keys the writer records that a fresh instance lacks, and their kind: FBXLoader's numeric ID on objects
 * and textures, and OBJLoader's flatShading on line and point materials, which have none of their own. Any
 * other key a fresh instance lacks (geometry or material on a Group, boundingSphere, skeleton or
 * morphTargetInfluences on a Mesh, …) is structure three reads, and a record never sets it.
 */
const ABSENT: Readonly<Record<string, 'number' | 'boolean'>> = { ID: 'number', flatShading: 'boolean' };

/** How many numbers a Vector2, 3 or 4 holds; 0 for anything else. */
function vectorSize(value: unknown): number {
  const v = value as { isVector2?: boolean; isVector3?: boolean; isVector4?: boolean } | null | undefined;
  return v?.isVector2 ? 2 : v?.isVector3 ? 3 : v?.isVector4 ? 4 : 0;
}

const finiteNumbers = (a: unknown, n: number): a is number[] =>
  Array.isArray(a) && a.length === n && a.every((x) => typeof x === 'number' && Number.isFinite(x));

/**
 * Sets recorded props back, accepting only what recordProps writes, so a crafted GLB's extras can set
 * nothing else: never a key of `skip` (the writer's), a type flag (isMesh, …) or a prototype key; a colour
 * or vector only into the Color or Vector the target already holds there, with as many finite numbers; a
 * number, boolean or string only where the target holds the same kind, or a null that takes that kind
 * (NULLABLE); and under a key the target lacks, only the two the writer records there, each of its kind
 * (ABSENT). So never into a method, an object, a callback slot, the parent or a key three reads as
 * structure, and never shader code.
 */
export function applyProps(target: object, props: RecordProps, skip: ReadonlySet<string>): void {
  if (!props || typeof props !== 'object') return;
  const t = target as Record<string, unknown>;
  for (const [key, value] of Object.entries(props as Record<string, unknown>)) {
    if (UNSAFE_KEYS.has(key) || skip.has(key) || /^is[A-Z]/.test(key)) continue;
    const current = t[key];
    if (value !== null && typeof value === 'object') {
      const { color, vector } = value as { color?: unknown; vector?: unknown };
      if ((current as THREE.Color | null | undefined)?.isColor) {
        if (finiteNumbers(color, 3)) (current as THREE.Color).fromArray(color);
      } else if (vectorSize(current) && finiteNumbers(vector, vectorSize(current))) {
        (current as THREE.Vector4).fromArray(vector);
      }
      continue;
    }
    const kind = typeof value;
    if (kind !== 'number' && kind !== 'boolean' && kind !== 'string') continue;
    const fits = typeof current === kind
      || (current === null && Object.hasOwn(NULLABLE, key) && NULLABLE[key] === kind)
      || (current === undefined && !(key in t) && Object.hasOwn(ABSENT, key) && ABSENT[key] === kind);
    if (fits) t[key] = value;
  }
}

/**
 * A material's texture slots, as three r169 names them: map, matcap and every key ending in Map (normalMap,
 * envMap, …). The writer records a texture only under one (recordMaterial), and buildMaterial sets one only
 * there. Every other null on a fresh material takes no texture: clippingPlanes (an array of planes, which the
 * viewer clips with), precision, blendSrcAlpha, blendDstAlpha, blendEquationAlpha and shadowSide.
 */
export const isTextureSlot = (key: string): boolean => key === 'map' || key === 'matcap' || key.endsWith('Map');

export function recordMaterial(material: THREE.Material, textureIndex: (texture: THREE.Texture) => number): MaterialRecord {
  const Known = Object.hasOwn(MATERIAL_TYPES, material.type) ? MATERIAL_TYPES[material.type] : undefined;
  const fresh = Known ? new Known() : new (material.constructor as Ctor<THREE.Material>)();
  const maps: Record<string, number> = {};
  for (const [key, value] of Object.entries(material)) {
    const name = key.startsWith('_') ? key.slice(1) : key;
    if ((value as THREE.Texture | null)?.isTexture && isTextureSlot(name)) maps[name] = textureIndex(value as THREE.Texture);
  }
  return { type: material.type, props: recordProps(material, fresh, MATERIAL_SKIP), maps };
}

/** Is `index` a position in `list`: an integer from 0 to its length − 1? */
const inRange = (index: unknown, list: readonly unknown[]): index is number =>
  Number.isInteger(index) && (index as number) >= 0 && (index as number) < list.length;

/**
 * A map goes only into a texture slot (isTextureSlot, the writer's rule) that holds a texture, or the null of
 * an empty one, and only from an index of `textures`.
 */
export function buildMaterial(record: MaterialRecord, textures: readonly THREE.Texture[]): THREE.Material {
  const Known = Object.hasOwn(MATERIAL_TYPES, record.type) ? MATERIAL_TYPES[record.type] : THREE.MeshStandardMaterial;
  const material = new Known();
  applyProps(material, record.props, MATERIAL_SKIP);
  const m = material as unknown as Record<string, unknown>;
  const maps = record.maps && typeof record.maps === 'object' ? record.maps : {};
  for (const [key, index] of Object.entries(maps)) {
    if (UNSAFE_KEYS.has(key) || !isTextureSlot(key)) continue;
    const slot = m[key] as THREE.Texture | null | undefined;
    if ((slot === null || slot?.isTexture === true) && inRange(index, textures)) m[key] = textures[index];
  }
  return material;
}

export function recordTexture(texture: THREE.Texture, kind: TextureRecord['kind'], mime: string): TextureRecord {
  const data = !!(texture as THREE.DataTexture).isDataTexture;
  const image = texture.image as { width?: number; height?: number } | null | undefined;
  const record: TextureRecord = {
    type: data ? 'DataTexture' : 'Texture',
    kind,
    image: null,
    mime,
    props: recordProps(texture, data ? new THREE.DataTexture() : new THREE.Texture(), TEXTURE_SKIP),
  };
  if (kind === 'data' && image) {
    record.width = image.width;
    record.height = image.height;
  }
  return record;
}

export function isRecordedObject(object: THREE.Object3D): boolean {
  return Object.prototype.hasOwnProperty.call(OBJECT_TYPES, object.type);
}

/** Callers check isRecordedObject first: only a light or camera has a record. */
export function recordObject(object: THREE.Object3D, targetId: (target: THREE.Object3D) => number | null): ObjectRecord {
  const record: ObjectRecord = { type: object.type, props: recordProps(object, new OBJECT_TYPES[object.type](), OBJECT_SKIP) };
  const target = (object as THREE.DirectionalLight).target as THREE.Object3D | undefined;
  if (target?.isObject3D) {
    const id = targetId(target);
    record.target = id === null ? { matrixWorld: target.matrixWorld.toArray() } : { node: id };
  }
  return record;
}

/** A geometry's groups for the extras; JSON has no Infinity, so an endless count is null. */
export function encodeGroups(groups: readonly { start: number; count: number; materialIndex?: number }[]): (number | null)[][] {
  return groups.map((g) => [g.start, Number.isFinite(g.count) ? g.count : null, g.materialIndex ?? 0]);
}

export function meshCopyInfo(scene: THREE.Object3D | null | undefined): MeshCopyInfo | null {
  const info = scene?.userData?.stikoCopy as MeshCopyInfo | undefined;
  if (!info || info.version !== MESH_COPY_VERSION || !Array.isArray(info.materials) || !Array.isArray(info.textures)) return null;
  return (MESH_COPY_SOURCES as readonly string[]).includes(info.of) ? info : null;
}

/** What a loaded model is a copy of, or null. `loaded` is whatever useLoader returned. */
export function meshCopySource(loaded: unknown): MeshCopySource | null {
  return meshCopyInfo((loaded as { scene?: THREE.Object3D } | null)?.scene)?.of ?? null;
}

/** The one geometry of an STL or PLY copy: the viewer draws it the way it draws those originals. */
export function meshCopyGeometry(scene: THREE.Object3D): THREE.BufferGeometry | null {
  const mesh = scene.getObjectByProperty('isMesh', true) as THREE.Mesh | undefined;
  return mesh?.geometry ?? null;
}

function setGroups(drawable: THREE.Mesh, groups: (number | null)[][]): void {
  const wanted = groups.map(([start, count, materialIndex]) => ({ start: start ?? 0, count: count ?? Infinity, materialIndex: materialIndex ?? 0 }));
  let geometry = drawable.geometry;
  const same = geometry.groups.length === wanted.length
    && geometry.groups.every((g, i) => g.start === wanted[i].start && g.count === wanted[i].count && g.materialIndex === wanted[i].materialIndex);
  if (same) return;
  if (geometry.groups.length) {
    // GLTFLoader shares one geometry between primitives with the same accessors; give this object its own,
    // sharing the attributes, so the other keeps its groups.
    const own = new THREE.BufferGeometry();
    own.setIndex(geometry.index);
    for (const [name, attribute] of Object.entries(geometry.attributes)) own.setAttribute(name, attribute);
    own.boundingBox = geometry.boundingBox;
    own.boundingSphere = geometry.boundingSphere;
    own.userData = geometry.userData;
    geometry = drawable.geometry = own;
  }
  for (const g of wanted) geometry.addGroup(g.start, g.count, g.materialIndex);
}

function buildObject(record: ObjectRecord, byId: ReadonlyMap<number, THREE.Object3D>): THREE.Object3D {
  const Known = Object.hasOwn(OBJECT_TYPES, record.type) ? OBJECT_TYPES[record.type] : THREE.Object3D;
  const object = new Known();
  applyProps(object, record.props, OBJECT_SKIP);
  const light = object as THREE.DirectionalLight;
  if (record.target && light.target) {
    if ('node' in record.target) {
      const target = byId.get(record.target.node);
      if (target) light.target = target;
    } else {
      const t = light.target;
      t.matrixWorld.fromArray(record.target.matrixWorld);
      t.matrixWorld.decompose(t.position, t.quaternion, t.scale);
      t.matrix.copy(t.matrixWorld);
    }
  }
  (object as THREE.PerspectiveCamera).updateProjectionMatrix?.();
  return object;
}

/** `object` takes `node`'s place: same parent slot, transform, visibility, userData and children. */
function swapIn(node: THREE.Object3D, object: THREE.Object3D): void {
  object.name = node.name;
  object.position.copy(node.position);
  object.quaternion.copy(node.quaternion);
  object.scale.copy(node.scale);
  object.visible = node.visible;
  object.userData = node.userData;
  const parent = node.parent;
  if (parent) {
    parent.children[parent.children.indexOf(node)] = object;
    object.parent = parent;
    node.parent = null;
  }
  for (const child of [...node.children]) object.add(child);
}

/**
 * Turns the scene GLTFLoader built from a copy back into the scene the original loader built. Each
 * material record is built once and shared, as the loaders share their materials. Idempotent: a model
 * reopened from modelCache is not restored twice. False when `scene` is not a copy.
 */
export function restoreMeshCopy(scene: THREE.Object3D, textures: readonly THREE.Texture[]): boolean {
  const info = meshCopyInfo(scene);
  if (!info || scene.userData.stikoRestored) return false;
  scene.userData.stikoRestored = true;
  const built = new Map<number, THREE.Material>();
  // A material record by its index: an integer in range naming an object. Anything else (null for an empty
  // slot, or what a crafted GLB put there) is no material.
  const material = (index: unknown): THREE.Material | undefined => {
    if (!inRange(index, info.materials)) return undefined;
    const record = info.materials[index];
    if (!record || typeof record !== 'object') return undefined;
    let m = built.get(index);
    if (!m) built.set(index, (m = buildMaterial(record, textures)));
    return m;
  };
  const byId = new Map<number, THREE.Object3D>();
  const swaps: [THREE.Object3D, ObjectRecord][] = [];
  scene.traverse((object) => {
    const data = object.userData;
    if (typeof data.stikoId === 'number') byId.set(data.stikoId, object);
    if (object !== scene) {
      // GLTFLoader keeps a node's own name in userData.name and makes object names unique.
      object.name = typeof data.name === 'string' ? data.name : '';
      delete data.name;
    }
    if (data.stikoProps) applyProps(object, data.stikoProps as RecordProps, OBJECT_SKIP);
    if (data.stikoHidden) object.visible = false;
    if (data.stikoObject) swaps.push([object, data.stikoObject as ObjectRecord]);
    const drawable = object as THREE.Mesh;
    if (!drawable.isMesh && !(object as THREE.Line).isLine && !(object as THREE.Points).isPoints) return;
    // An array keeps its empty slots, where three draws nothing, as the original's array did. A single slot
    // with no material keeps the loader's, rather than leaving a mesh three cannot draw.
    if (Array.isArray(data.stikoMaterials)) {
      const slots = (data.stikoMaterials as unknown[]).map(material);
      if (data.stikoMaterialArray) drawable.material = slots as THREE.Material[];
      else if (slots[0]) drawable.material = slots[0];
      if (Array.isArray(data.stikoGroups)) setGroups(drawable, data.stikoGroups as (number | null)[][]);
      return;
    }
    const placeholder = drawable.material as THREE.Material;
    const index = placeholder?.userData?.stikoMaterial;
    if (typeof index === 'number') {
      const restored = material(index);
      if (restored) drawable.material = restored;
      if (placeholder.userData.stikoHidden) drawable.visible = false;
    }
  });
  for (const [node, record] of swaps) swapIn(node, buildObject(record, byId));
  return true;
}

/**
 * GLTFLoader plugin: for a copy, makes its textures from the image bytes in the GLB, then restores the
 * scene (restoreMeshCopy) before onLoad, so the viewer only ever sees the original's scene. Anything
 * that is not a copy passes untouched.
 */
export function meshCopyPlugin(makeTexture: MakeTexture): (parser: GLTFParser) => GLTFLoaderPlugin {
  return (parser) => ({
    name: 'STIKO_mesh_copy',
    async afterRoot(result: GLTF) {
      const info = meshCopyInfo(result.scene);
      if (!info) return;
      const images = (parser.json.images ?? []) as { bufferView?: number }[];
      // Read every image's bytes first, so makeTexture starts in record order however the reads finish.
      const bytes = await Promise.all(
        info.textures.map(async (record) => {
          const view = record.image === null ? undefined : images[record.image]?.bufferView;
          return view === undefined ? null : new Uint8Array((await parser.getDependency('bufferView', view)) as ArrayBuffer);
        })
      );
      const textures = await Promise.all(
        info.textures.map(async (record, i) => {
          const texture = await makeTexture(record, bytes[i]);
          applyProps(texture, record.props, TEXTURE_SKIP);
          return texture;
        })
      );
      restoreMeshCopy(result.scene, textures);
    },
  });
}
