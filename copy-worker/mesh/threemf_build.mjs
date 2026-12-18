// The scene ThreeMFLoader (three 0.169) builds, from what the streaming reader (threemf_stream.mjs) read:
// the same groups, meshes, names, geometries and materials, through the loader's own steps (buildObjects →
// buildObject → buildGroup: analyzeObject and buildMeshes → build). The triangles stay in typed arrays: an
// object's triangles are grouped by sorting their indices, never as one JS object or Map entry per
// triangle (the loader's own triangle objects are what run it out of memory on a big file).
import { THREE } from './three_env.mjs';
import { objectKeyOrder } from './object_keys.mjs';

/**
 * The scene from read3mf's model, { objects, build, pids }:
 * - objects: Map id → { id, name, pid (its place in pids, or -1), pindex (the attribute's text, or
 *   undefined), mesh, components, hasComponents }. A mesh is { vertices (Float32Array), triangles (v1 v2 v3
 *   of each: Uint32Array, or Float64Array when one is not a uint32), flags, props, pids }: flags (Uint8Array,
 *   or null when no triangle has a p1, p2 or p3) has bits 1, 2 and 4 set where p1, p2 and p3 are present;
 *   props (Float64Array or null) holds their parseInt values, three a triangle; pids (Int32Array or null)
 *   holds each triangle's pid as its place in pids plus 1, or 0 where it has none;
 * - build: the build items, { objectId, transform (a Matrix4, or null) };
 * - pids: each distinct pid string, once.
 */
export function buildScene(model) {
  const { objects, build, pids } = model;
  // analyzeObject: a triangle's resource is its pid, else its object's, else 'default'. Here that is a
  // place in pids; 'default' is the place of a pid that spells it, or else one past the end.
  const named = pids.indexOf('default');
  const ctx = {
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
  const { slotOf } = ctx;
  const keys = []; // each group's resource, as a place in pids, in the order the triangles first name them
  for (let t = 0; t < count; t++) {
    const k = pids && pids[t] ? pids[t] - 1 : own;
    if (slotOf[k] < 0) slotOf[k] = keys.push(k) - 1;
  }
  for (const k of keys) slotOf[k] = -1;
  const meshes = [];
  for (const name of objectKeyOrder(keys.map(ctx.keyName))) {
    // getResourceType's order: texture2dgroup, basematerials, colorgroup, then 'default'. Any other
    // resource: the loader logs "Unsupported resource type." and makes no mesh.
    if (name === 'default') meshes.push(defaultMesh(o));
  }
  if (o.name) for (const mesh of meshes) mesh.name = o.name;
  return meshes;
}

/** buildDefaultMesh: ALL the object's triangles, indexed, whichever group asked for it. */
function defaultMesh(o) {
  const { vertices, triangles } = o.mesh;
  const g = new THREE.BufferGeometry();
  g.setIndex(new THREE.BufferAttribute(triangles instanceof Uint32Array ? triangles : new Uint32Array(triangles), 1));
  g.setAttribute('position', new THREE.BufferAttribute(vertices, 3));
  return new THREE.Mesh(g, new THREE.MeshPhongMaterial({ name: THREE.Loader.DEFAULT_MATERIAL_NAME, color: 0xffffff, flatShading: true }));
}
