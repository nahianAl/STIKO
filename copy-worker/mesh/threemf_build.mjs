// The scene ThreeMFLoader (three 0.169) builds, from what the streaming reader (threemf_stream.mjs) read:
// the same groups, meshes, names, geometries and materials, through the loader's own steps (buildObjects →
// buildObject → buildGroup: analyzeObject and buildMeshes → build). The triangles stay in typed arrays: an
// object's triangles are grouped by sorting their indices, never as one JS object or Map entry per
// triangle (the loader's own triangle objects are what run it out of memory on a big file).
import { THREE } from './three_env.mjs';
import { isArrayIndex, objectKeyOrder } from './object_keys.mjs';

/** Thrown while building where ThreeMFLoader would throw: read3mf then declines the file with its message. */
export class Decline extends Error {}

/**
 * The scene from read3mf's model, { objects, build, pids, resources, textures }:
 * - objects: Map id → { id, name, pid (its place in pids, or -1), pindex (the attribute's text, or
 *   undefined), mesh, components, hasComponents }. A mesh is { vertices (Float32Array), triangles (v1 v2 v3
 *   of each: Uint32Array, or Float64Array when one is not a uint32), flags, props, pids }: flags (Uint8Array,
 *   or null when no triangle has a p1, p2 or p3) has bits 1, 2 and 4 set where p1, p2 and p3 are present;
 *   props (Float64Array or null) holds their parseInt values, three a triangle; pids (Int32Array or null)
 *   holds each triangle's pid as its place in pids plus 1, or 0 where it has none;
 * - build: the build items, { objectId, transform (a Matrix4, or null) };
 * - pids: each distinct pid string, once;
 * - resources: Maps by id. colorgroup → { colors (Float32Array, r g b of each) }; basematerials →
 *   { bases: [{ name, displaycolor, displaypropertiesid, index }] }; pbmetallicdisplayproperties →
 *   { data: [{ metallicness, roughness }] }; texture2d → { path, contenttype, tilestyleu, tilestylev, filter };
 *   texture2dgroup → { texid, uvs (Float32Array, u v of each) };
 * - textures: Map from a model relationship's Target to its image's bytes.
 * Throws Decline where ThreeMFLoader would throw.
 * It changes the model it is given, as the loader's getBuild does: it writes `material` onto each used base
 * record (one material per base, shared by every mesh that uses it) and `texture` onto each used
 * texture2dgroup record (null when its texid names no texture2d). A second call with the same model would
 * reuse them, so the meshes it builds would share the first call's materials and textures.
 */
export function buildScene(model) {
  const { objects, build, pids, resources, textures } = model;
  // analyzeObject: a triangle's resource is its pid, else its object's, else 'default'. Here that is a
  // place in pids; 'default' is the place of a pid that spells it, or else one past the end.
  const named = pids.indexOf('default');
  const ctx = {
    resources,
    textures,
    textureLoader: new THREE.TextureLoader(), // ThreeMFLoader makes one per parse
    defaultKey: named >= 0 ? named : pids.length,
    keyName: (k) => (k < pids.length ? pids[k] : 'default'),
    slotOf: new Int32Array(pids.length + 1).fill(-1), // a resource's group in the object being built
  };
  const built = new Map();
  const buildObject = (id) => {
    if (built.has(id)) return built.get(id);
    const o = objects.get(id);
    let obj;
    if (o.mesh) {
      obj = new THREE.Group();
      for (const mesh of objectMeshes(ctx, o)) obj.add(mesh);
    } else {
      obj = new THREE.Group(); // buildComposite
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
  return root;
}

/**
 * buildGroup's meshes for an object with a mesh: its triangles grouped by resource (analyzeObject), the
 * groups in the order a plain object lists their names (objectKeyOrder), each built by its resource's type
 * (buildMeshes). An object with no triangles has no groups, so no meshes.
 */
function objectMeshes(ctx, o) {
  const { triangles, pids } = o.mesh;
  const count = triangles.length / 3;
  const own = o.pid >= 0 ? o.pid : ctx.defaultKey;
  const keyOf = (t) => (pids && pids[t] ? pids[t] - 1 : own);
  const { slotOf } = ctx;
  const keys = []; // each group's resource, as a place in pids, in the order the triangles first name them
  const sizes = [];
  for (let t = 0; t < count; t++) {
    const k = keyOf(t);
    if (slotOf[k] < 0) {
      slotOf[k] = keys.push(k) - 1;
      sizes.push(0);
    }
    sizes[slotOf[k]]++;
  }
  // Each group's triangles side by side, in file order: a stable counting sort by group.
  const starts = [];
  for (let s = 0, at = 0; s < keys.length; s++) {
    starts.push(at);
    at += sizes[s];
  }
  const next = starts.slice();
  const order = new Uint32Array(count);
  for (let t = 0; t < count; t++) order[next[slotOf[keyOf(t)]]++] = t;
  for (const k of keys) slotOf[k] = -1;

  const { texture2dgroup, basematerials, colorgroup } = ctx.resources;
  const slotByName = new Map(keys.map((k, s) => [ctx.keyName(k), s]));
  const meshes = [];
  for (const name of objectKeyOrder([...slotByName.keys()])) {
    const s = slotByName.get(name);
    const list = order.subarray(starts[s], starts[s] + sizes[s]);
    // getResourceType's order: texture2dgroup, basematerials, colorgroup, then 'default'. Any other
    // resource: the loader logs "Unsupported resource type." and makes no mesh.
    if (texture2dgroup.has(name)) meshes.push(texturedMesh(ctx, o, texture2dgroup.get(name), list));
    else if (basematerials.has(name)) for (const mesh of baseMeshes(ctx, o, basematerials.get(name), list)) meshes.push(mesh);
    else if (colorgroup.has(name)) meshes.push(colourMesh(o, colorgroup.get(name), list));
    else if (name === 'default') meshes.push(defaultMesh(o));
  }
  if (o.name) for (const mesh of meshes) mesh.name = o.name;
  return meshes;
}

/**
 * The corner positions of the listed triangles, as buildVertexColorMesh, buildTexturedMesh and
 * buildBasematerialsMeshes push vertices[(v * 3) + k]: an index past the end reads as NaN, as the loader's
 * undefined becomes NaN in its Float32BufferAttribute.
 */
function positionsOf(o, list) {
  const { vertices, triangles } = o.mesh;
  const attribute = new THREE.Float32BufferAttribute(list.length * 9, 3); // given a length: nothing copied
  const out = attribute.array;
  let j = 0;
  for (let i = 0; i < list.length; i++) {
    const t = list[i] * 3;
    for (let c = 0; c < 3; c++) {
      const v = triangles[t + c];
      out[j++] = vertices[(v * 3) + 0];
      out[j++] = vertices[(v * 3) + 1];
      out[j++] = vertices[(v * 3) + 2];
    }
  }
  return attribute;
}

/**
 * buildVertexColorMesh: corner colours from p1, else the object's pindex; p2 and p3, else that p1. The
 * loader multiplies the pindex text by 3 (so '0x1' is 1 and a missing one NaN), and reads colors[(p * 3) + k]
 * from a Float32Array: an index that is not a whole number in range reads undefined, which is NaN here as in
 * its Float32BufferAttribute. A new material for every mesh.
 */
function colourMesh(o, group, list) {
  const { flags, props } = o.mesh;
  const { colors } = group;
  const pindex = Number(o.pindex); // what (pindex * 3) makes of the text, or of undefined
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', positionsOf(o, list));
  const attribute = new THREE.Float32BufferAttribute(list.length * 9, 3);
  const out = attribute.array;
  let j = 0;
  for (let i = 0; i < list.length; i++) {
    const t = list[i];
    const has = flags ? flags[t] : 0;
    const p1 = has & 1 ? props[3 * t] : pindex;
    const p2 = has & 2 ? props[3 * t + 1] : p1;
    const p3 = has & 4 ? props[3 * t + 2] : p1;
    out[j++] = colors[(p1 * 3) + 0];
    out[j++] = colors[(p1 * 3) + 1];
    out[j++] = colors[(p1 * 3) + 2];
    out[j++] = colors[(p2 * 3) + 0];
    out[j++] = colors[(p2 * 3) + 1];
    out[j++] = colors[(p2 * 3) + 2];
    out[j++] = colors[(p3 * 3) + 0];
    out[j++] = colors[(p3 * 3) + 1];
    out[j++] = colors[(p3 * 3) + 2];
  }
  g.setAttribute('color', attribute);
  return new THREE.Mesh(g, new THREE.MeshPhongMaterial({ vertexColors: true, flatShading: true }));
}

/**
 * buildTexturedMesh: corner UVs from p1, p2 and p3, with no stand-ins: a missing one reads as undefined, so
 * NaN. The texture is built once per texture2dgroup (getBuild); the material is new for every mesh.
 */
function texturedMesh(ctx, o, group, list) {
  const { flags, props } = o.mesh;
  const { uvs } = group;
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', positionsOf(o, list));
  const attribute = new THREE.Float32BufferAttribute(list.length * 6, 2);
  const out = attribute.array;
  let j = 0;
  for (let i = 0; i < list.length; i++) {
    const t = list[i];
    const has = flags ? flags[t] : 0;
    const p1 = has & 1 ? props[3 * t] : NaN;
    const p2 = has & 2 ? props[3 * t + 1] : NaN;
    const p3 = has & 4 ? props[3 * t + 2] : NaN;
    out[j++] = uvs[(p1 * 2) + 0];
    out[j++] = uvs[(p1 * 2) + 1];
    out[j++] = uvs[(p2 * 2) + 0];
    out[j++] = uvs[(p2 * 2) + 1];
    out[j++] = uvs[(p3 * 2) + 0];
    out[j++] = uvs[(p3 * 2) + 1];
  }
  g.setAttribute('uv', attribute);
  if (group.texture === undefined) group.texture = buildTexture(ctx, group);
  return new THREE.Mesh(g, new THREE.MeshPhongMaterial({ map: group.texture, flatShading: true }));
}

/**
 * buildTexture, call for call: a Blob of the image bytes with the texture2d's contenttype, an object URL,
 * TextureLoader.load (the URL revoked once loaded), sRGB, and wrap and filter from the loader's own switch
 * tables. null when the texid names no texture2d. An image the package does not hold is declined: the loader
 * would make a texture of the 9-byte Blob "undefined".
 */
function buildTexture(ctx, group) {
  const texture2d = ctx.resources.texture2d.get(group.texid);
  if (!texture2d) return null;
  const data = ctx.textures.get(texture2d.path);
  if (data === undefined) throw new Decline('a texture whose image is not in the package');
  const sourceURI = URL.createObjectURL(new Blob([data], { type: texture2d.contenttype }));
  const texture = ctx.textureLoader.load(sourceURI, () => URL.revokeObjectURL(sourceURI));
  texture.colorSpace = THREE.SRGBColorSpace;
  switch (texture2d.tilestyleu) {
    case 'wrap': texture.wrapS = THREE.RepeatWrapping; break;
    case 'mirror': texture.wrapS = THREE.MirroredRepeatWrapping; break;
    case 'none': case 'clamp': texture.wrapS = THREE.ClampToEdgeWrapping; break;
    default: texture.wrapS = THREE.RepeatWrapping;
  }
  switch (texture2d.tilestylev) {
    case 'wrap': texture.wrapT = THREE.RepeatWrapping; break;
    case 'mirror': texture.wrapT = THREE.MirroredRepeatWrapping; break;
    case 'none': case 'clamp': texture.wrapT = THREE.ClampToEdgeWrapping; break;
    default: texture.wrapT = THREE.RepeatWrapping;
  }
  switch (texture2d.filter) {
    case 'auto': texture.magFilter = THREE.LinearFilter; texture.minFilter = THREE.LinearMipmapLinearFilter; break;
    case 'linear': texture.magFilter = THREE.LinearFilter; texture.minFilter = THREE.LinearFilter; break;
    case 'nearest': texture.magFilter = THREE.NearestFilter; texture.minFilter = THREE.NearestFilter; break;
    default: texture.magFilter = THREE.LinearFilter; texture.minFilter = THREE.LinearMipmapLinearFilter;
  }
  return texture;
}

/**
 * buildBasematerialsMeshes: the group's triangles split by material index (p1, else the object's pindex
 * text), one mesh of positions per base, in the order a plain object lists the indices: every index that
 * works names a base, so is an array index, so ascending. Any other index makes the loader throw.
 */
function baseMeshes(ctx, o, group, list) {
  const { bases } = group;
  const { flags, props } = o.mesh;
  const pindex = o.pindex !== undefined && isArrayIndex(o.pindex) ? Number(o.pindex) : -1;
  const index = new Uint32Array(list.length);
  const sizes = new Uint32Array(bases.length);
  for (let i = 0; i < list.length; i++) {
    const t = list[i];
    let b = pindex;
    if (flags && flags[t] & 1) {
      const p = props[3 * t]; // as a key, String(p): '0' for -0, never an index for NaN or a negative
      b = Number.isInteger(p) && p >= 0 ? p : -1;
    }
    if (b < 0 || b >= bases.length) throw new Decline('a basematerials index with no base');
    index[i] = b;
    sizes[b]++;
  }
  const starts = new Uint32Array(bases.length + 1);
  for (let b = 0; b < bases.length; b++) starts[b + 1] = starts[b] + sizes[b];
  const next = starts.slice(0, bases.length);
  const sorted = new Uint32Array(list.length);
  for (let i = 0; i < list.length; i++) sorted[next[index[i]]++] = list[i];
  const meshes = [];
  for (let b = 0; b < bases.length; b++) {
    if (!sizes[b]) continue;
    const base = bases[b];
    base.material ??= baseMaterial(ctx.resources, base); // getBuild: one material per base, shared
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', positionsOf(o, sorted.subarray(starts[b], starts[b + 1])));
    meshes.push(new THREE.Mesh(g, base.material));
  }
  return meshes;
}

/**
 * buildBasematerial: MeshStandardMaterial when the base's displaypropertiesid names metallic display
 * properties (their entry at the base's own index), else MeshPhongMaterial; then its name, its colour from
 * the displaycolor's first 7 characters, and an opacity from the two after them (transparent stays false).
 */
function baseMaterial(resources, base) {
  const { pbmetallicdisplayproperties } = resources;
  let material;
  if (base.displaypropertiesid !== null && pbmetallicdisplayproperties.has(base.displaypropertiesid)) {
    const metallic = pbmetallicdisplayproperties.get(base.displaypropertiesid).data[base.index];
    if (metallic === undefined) throw new Decline('metallic display properties with no entry for the base');
    material = new THREE.MeshStandardMaterial({ flatShading: true, roughness: metallic.roughness, metalness: metallic.metallicness });
  } else {
    material = new THREE.MeshPhongMaterial({ flatShading: true });
  }
  material.name = base.name;
  const { displaycolor } = base;
  if (displaycolor === null) throw new Decline('a base material with no displaycolor');
  material.color.setStyle(displaycolor.substring(0, 7), THREE.SRGBColorSpace);
  if (displaycolor.length === 9) material.opacity = parseInt(displaycolor.charAt(7) + displaycolor.charAt(8), 16) / 255;
  return material;
}

/** buildDefaultMesh: ALL the object's triangles, indexed, whichever group asked for it. */
function defaultMesh(o) {
  const { vertices, triangles } = o.mesh;
  const g = new THREE.BufferGeometry();
  g.setIndex(new THREE.BufferAttribute(triangles instanceof Uint32Array ? triangles : new Uint32Array(triangles), 1));
  g.setAttribute('position', new THREE.BufferAttribute(vertices, 3));
  return new THREE.Mesh(g, new THREE.MeshPhongMaterial({ name: THREE.Loader.DEFAULT_MATERIAL_NAME, color: 0xffffff, flatShading: true }));
}
