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

function vectorOf(a: number[]): THREE.Vector2 | THREE.Vector3 | THREE.Vector4 {
  if (a.length === 2) return new THREE.Vector2().fromArray(a);
  return a.length === 3 ? new THREE.Vector3().fromArray(a) : new THREE.Vector4().fromArray(a);
}

/** Keys a recorded prop must never name: a crafted GLB's extras could use them to change the target's prototype. */
const UNSAFE_KEYS: ReadonlySet<string> = new Set(['__proto__', 'constructor', 'prototype']);

/** Sets recorded props back. Colours and vectors are written into the target's own instances. */
export function applyProps(target: object, props: RecordProps): void {
  const t = target as Record<string, unknown>;
  for (const [key, value] of Object.entries(props)) {
    if (UNSAFE_KEYS.has(key)) continue;
    if (typeof value !== 'object') {
      t[key] = value;
      continue;
    }
    const array = 'color' in value ? value.color : value.vector;
    const current = t[key] as { fromArray?: (a: number[]) => unknown } | null | undefined;
    if (current && typeof current.fromArray === 'function') current.fromArray(array);
    else t[key] = 'color' in value ? new THREE.Color().fromArray(array) : vectorOf(array);
  }
}

export function recordMaterial(material: THREE.Material, textureIndex: (texture: THREE.Texture) => number): MaterialRecord {
  const Known = Object.hasOwn(MATERIAL_TYPES, material.type) ? MATERIAL_TYPES[material.type] : undefined;
  const fresh = Known ? new Known() : new (material.constructor as Ctor<THREE.Material>)();
  const maps: Record<string, number> = {};
  for (const [key, value] of Object.entries(material)) {
    if ((value as THREE.Texture | null)?.isTexture) maps[key.startsWith('_') ? key.slice(1) : key] = textureIndex(value as THREE.Texture);
  }
  return { type: material.type, props: recordProps(material, fresh, MATERIAL_SKIP), maps };
}

export function buildMaterial(record: MaterialRecord, textures: readonly THREE.Texture[]): THREE.Material {
  const Known = Object.hasOwn(MATERIAL_TYPES, record.type) ? MATERIAL_TYPES[record.type] : THREE.MeshStandardMaterial;
  const material = new Known();
  applyProps(material, record.props);
  for (const [key, index] of Object.entries(record.maps)) {
    (material as unknown as Record<string, unknown>)[key] = textures[index] ?? null;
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
  applyProps(object, record.props);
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
  const material = (index: number | null): THREE.Material | undefined => {
    if (index === null || !info.materials[index]) return undefined;
    let m = built.get(index);
    if (!m) built.set(index, (m = buildMaterial(info.materials[index], textures)));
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
    if (data.stikoProps) applyProps(object, data.stikoProps as RecordProps);
    if (data.stikoHidden) object.visible = false;
    if (data.stikoObject) swaps.push([object, data.stikoObject as ObjectRecord]);
    const drawable = object as THREE.Mesh;
    if (!drawable.isMesh && !(object as THREE.Line).isLine && !(object as THREE.Points).isPoints) return;
    if (Array.isArray(data.stikoMaterials)) {
      const slots = (data.stikoMaterials as (number | null)[]).map(material);
      drawable.material = (data.stikoMaterialArray ? slots : slots[0]) as THREE.Material | THREE.Material[];
      if (Array.isArray(data.stikoGroups)) setGroups(drawable, data.stikoGroups as (number | null)[][]);
      return;
    }
    const placeholder = drawable.material as THREE.Material;
    const index = placeholder?.userData?.stikoMaterial;
    if (typeof index === 'number') {
      drawable.material = material(index) as THREE.Material;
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
          applyProps(texture, record.props);
          return texture;
        })
      );
      restoreMeshCopy(result.scene, textures);
    },
  });
}
