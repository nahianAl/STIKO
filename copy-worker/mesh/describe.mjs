// A scene as plain data: for checking the worker's readers against three's own loaders, and a copy
// against its original (tests and the fidelity gate). Async: a texture's bytes come from three_env's
// image records, or from a loaded copy's userData (load_copy.mjs).
import { createHash } from 'node:crypto';
import { THREE, imageBytes } from './three_env.mjs';
import { recordMaterial, recordObject, recordTexture } from '../../lib/model/meshCopy.ts';

/** Every component of an attribute, in order, as plain numbers. */
export function components(attribute) {
  const out = new Array(attribute.count * attribute.itemSize);
  for (let i = 0, k = 0; i < attribute.count; i++) for (let c = 0; c < attribute.itemSize; c++) out[k++] = attribute.getComponent(i, c);
  return out;
}

/** Positions corner by corner, in drawing order: what an indexed and an unindexed geometry share. */
export function expandedPositions(geometry) {
  const p = geometry.attributes.position;
  const order = geometry.index ? Array.from(geometry.index.array) : Array.from({ length: p.count }, (_, i) => i);
  return order.flatMap((i) => [p.getX(i), p.getY(i), p.getZ(i)]);
}

export async function textureBytes(texture) {
  if (texture.userData?.stikoBytes !== undefined) return texture.userData.stikoBytes;
  if (texture.isDataTexture) {
    const d = texture.image?.data;
    return d ? new Uint8Array(d.buffer, d.byteOffset, d.byteLength) : null;
  }
  return (await imageBytes(texture.image))?.bytes ?? null;
}

const sha1 = (bytes) => (bytes ? createHash('sha1').update(bytes).digest('hex') : null);

/** A material as data: its record, each texture replaced by its class, its props and its pixels' hash. */
export async function materialSummary(material) {
  const textures = [];
  const record = recordMaterial(material, (t) => textures.push(t) - 1);
  const maps = {};
  for (const [key, i] of Object.entries(record.maps)) {
    const t = textures[i];
    maps[key] = { type: t.isDataTexture ? 'DataTexture' : 'Texture', props: recordTexture(t, 'none', '').props, pixels: sha1(await textureBytes(t)) };
  }
  return { type: record.type, props: record.props, maps };
}

export function drawableType(o) {
  if (o.isLineSegments) return 'LineSegments';
  if (o.isLineLoop) return 'LineLoop';
  if (o.isLine) return 'Line';
  if (o.isPoints) return 'Points';
  return o.isMesh ? 'Mesh' : null;
}

/** Each triangle's corners rotated to start at its smallest index: meshopt's codec may rotate them; winding stays. */
function canonicalTriangles(index) {
  const out = [];
  for (let i = 0; i + 2 < index.length; i += 3) {
    const t = [index[i], index[i + 1], index[i + 2]];
    const r = t.indexOf(Math.min(...t));
    out.push(t[r], t[(r + 1) % 3], t[(r + 2) % 3]);
  }
  return out;
}

/**
 * Every object, in traversal order. Groups, bones and other empties are 'Object3D': a copy rebuilds them
 * as plain nodes, which draw and measure the same.
 */
export async function sceneSummary(root) {
  root.updateMatrixWorld(true);
  const objects = [];
  root.traverse((o) => objects.push(o));
  const out = [];
  for (const o of objects) {
    const kind = drawableType(o);
    const entry = { type: kind ?? (o.isLight || o.isCamera ? o.type : 'Object3D'), name: o.name, visible: o.visible, matrixWorld: o.matrixWorld.toArray() };
    if (kind && o.geometry?.attributes?.position) {
      const g = o.geometry;
      entry.attributes = Object.fromEntries(Object.keys(g.attributes).sort().map((k) => [k, components(g.attributes[k])]));
      entry.index = g.index ? (kind === 'Mesh' ? canonicalTriangles(Array.from(g.index.array)) : Array.from(g.index.array)) : null;
      entry.groups = g.groups.map(({ start, count, materialIndex }) => ({ start, count, materialIndex }));
      entry.materialArray = Array.isArray(o.material);
      entry.materials = await Promise.all([o.material].flat().map((m) => (m ? materialSummary(m) : null)));
      entry.props = { castShadow: o.castShadow, receiveShadow: o.receiveShadow, frustumCulled: o.frustumCulled, renderOrder: o.renderOrder };
    }
    if (o.isLight || o.isCamera) {
      entry.props = recordObject(o, () => null).props;
      entry.target = o.target?.isObject3D ? o.target.matrixWorld.toArray() : null;
    }
    out.push(entry);
  }
  return out;
}

/** The diagonal of the scene's bounding box: tolerances are fractions of it. */
export function worldSize(root) {
  root.updateMatrixWorld(true);
  return new THREE.Box3().setFromObject(root).getSize(new THREE.Vector3()).length();
}

const FNV = 0x811c9dc5;
const mix = (h, x) => Math.imul(h ^ x, 0x01000193) >>> 0;
const f32 = new Float32Array(1);
const u32 = new Uint32Array(f32.buffer);
const bitsOf = (x) => { f32[0] = x; return u32[0]; };
const hashString = (s) => { let h = FNV; for (let i = 0; i < s.length; i++) h = mix(h, s.charCodeAt(i)); return h; };

// The per-corner attributes an item's hash holds, every component of each (a colour's alpha too: ColladaLoader
// makes RGBA colours from a four-value source). The second to fourth UV sets are drawn by an aoMap or lightMap.
const HASHED = ['uv', 'uv1', 'uv2', 'uv3', 'color'];

/** [start, end, material] for each range three draws with a material. */
function drawnRanges(o) {
  const g = o.geometry;
  const total = g.index ? g.index.count : g.attributes.position.count;
  return Array.isArray(o.material)
    ? g.groups.map((r) => [Math.max(r.start, 0), Math.min(r.start + r.count, total), o.material[r.materialIndex]])
    : [[0, total, o.material]];
}

/**
 * Which of the geometry's vertices does this object draw: a Uint8Array with a 1 for every vertex some drawn
 * item has as a corner, or null when every vertex is drawn. A vertex no drawn item uses (an orphan: real PLY,
 * 3DS and 3MF files have them; also a range with no material, or the corners left over after the last whole
 * item) is not drawn, and a copy that welds drops it. Agrees with drawnItems: same ranges, same corners
 * (itemCount, cornerLists). Only for an object with a drawable type and a position attribute.
 */
export function drawnVertices(o) {
  const kind = drawableType(o);
  const g = o.geometry;
  const mask = new Uint8Array(g.attributes.position.count);
  for (const [start, end, material] of drawnRanges(o)) {
    if (!material) continue;
    const n = Math.max(end - start, 0);
    // The corners an item uses end where the last whole item does (see itemCount).
    const last = kind === 'Mesh' ? start + 3 * Math.floor(n / 3)
      : kind === 'LineSegments' ? start + 2 * Math.floor(n / 2)
        : kind === 'Line' ? (n >= 2 ? start + n : start)
          : start + n; // Points, LineLoop
    if (g.index) for (let k = start; k < last; k++) mask[g.index.array[k]] = 1;
    else mask.fill(1, start, last);
  }
  return mask.includes(0) ? mask : null;
}

/** [items, corners] a range draws; must agree with cornerLists. */
function itemCount(kind, start, end) {
  const n = Math.max(end - start, 0);
  if (kind === 'Mesh') return [Math.floor(n / 3), 3 * Math.floor(n / 3)];
  if (kind === 'Points') return [n, n];
  if (kind === 'LineSegments') return [Math.floor(n / 2), 2 * Math.floor(n / 2)];
  if (kind === 'Line') return [Math.max(n - 1, 0), 2 * Math.max(n - 1, 0)];
  return [n, 2 * n]; // LineLoop
}

/**
 * The vertex indices of each item a range draws. A mirrored object's triangles are read in reverse: three
 * flips its front face, and baking the mirror into the vertices (join) reverses the winding instead.
 */
function* cornerLists(kind, start, end, at, mirrored) {
  if (kind === 'Mesh') for (let k = start; k + 2 < end; k += 3) yield mirrored ? [at(k), at(k + 2), at(k + 1)] : [at(k), at(k + 1), at(k + 2)];
  else if (kind === 'Points') for (let k = start; k < end; k++) yield [at(k)];
  else if (kind === 'LineSegments') for (let k = start; k + 1 < end; k += 2) yield [at(k), at(k + 1)];
  else if (kind === 'Line') for (let k = start; k + 1 < end; k++) yield [at(k), at(k + 1)];
  else for (let k = start; k < end; k++) yield [at(k), at(k + 1 < end ? k + 1 : start)];
}

/**
 * Everything the scene draws, one item per triangle, segment and point, in flat typed arrays: each item's
 * corner count and first corner; each corner's world position (a skinned mesh's in its drawn pose), its
 * world normal, unit length (NaN where the geometry has none; Infinity, "not compared", for a skinned
 * mesh, whose normals the GPU skins: no gate file has skins), and one hash of the bits of every component
 * of its UVs and colour (HASHED); and each item's key, what
 * must match exactly: its material (materialSummary), whether it is hidden (the object or a parent),
 * triangle/segment/point (strips, loops and segment lists all draw segments), and its corners' attribute
 * hashes as a set. `materials` is how many material objects are drawn with, and `kinds` the distinct material
 * summaries among them, as sorted hashes. `{ normals: false }` leaves normals out (`nrm` is null).
 * `{ materialNames: false }` leaves the material's and its textures' names out of the summary: a GLB copy's
 * dedup merges equal materials and textures whatever their names (lib/model/optimizeGlb.ts).
 * `{ mappedUvs: true }` hashes only the UV sets a map of the item's material reads: a GLB copy's prune drops
 * the others, which nothing draws (a copy that renumbers its UV sets still fails: the maps' channels are
 * in the material summary).
 */
export async function drawnItems(root, { normals = true, materialNames = true, mappedUvs = false } = {}) {
  root.updateMatrixWorld(true);
  const drawables = [];
  root.traverse((o) => { if (drawableType(o) && o.geometry?.attributes?.position?.count) drawables.push(o); });
  let n = 0;
  let cornersTotal = 0;
  for (const o of drawables) {
    for (const [start, end, material] of drawnRanges(o)) {
      if (!material) continue;
      const [items, corners] = itemCount(drawableType(o), start, end);
      n += items;
      cornersTotal += corners;
    }
  }
  const out = {
    n,
    corners: new Uint8Array(n),
    first: new Uint32Array(n),
    key: new Uint32Array(n),
    pos: new Float64Array(cornersTotal * 3),
    attr: new Uint32Array(cornersTotal),
    nrm: normals ? new Float32Array(cornersTotal * 3) : null,
  };
  const materialHashes = new Map();
  const v = new THREE.Vector3();
  const nv = new THREE.Vector3();
  const normalMatrix = new THREE.Matrix3();
  let i = 0;
  let c = 0;
  for (const o of drawables) {
    let hidden = 0;
    for (let p = o; p; p = p.parent) if (!p.visible) hidden = 1;
    const kind = drawableType(o);
    const code = kind === 'Mesh' ? 1 : kind === 'Points' ? 2 : 3;
    const mirrored = o.matrixWorld.determinant() < 0;
    const g = o.geometry;
    const { position, normal } = g.attributes;
    normalMatrix.getNormalMatrix(o.matrixWorld);
    const at = (k) => (g.index ? g.index.getX(k) : k);
    for (const [start, end, material] of drawnRanges(o)) {
      if (!material) continue;
      const read = mappedUvs ? mappedUvNames(material) : null;
      const hashed = HASHED.map((name, slot) => [slot, g.attributes[name]])
        .filter(([slot, attribute]) => attribute && (!read || HASHED[slot] === 'color' || read.has(HASHED[slot])));
      const attrOf = (vi) => {
        let h = FNV;
        for (const [slot, attribute] of hashed) {
          h = mix(h, slot + 1);
          for (let k = 0; k < attribute.itemSize; k++) h = mix(h, bitsOf(attribute.getComponent(vi, k)));
        }
        return h;
      };
      if (!materialHashes.has(material)) {
        const summary = await materialSummary(material);
        materialHashes.set(material, hashString(JSON.stringify(materialNames ? summary : withoutNames(summary))));
      }
      const base = mix(mix(materialHashes.get(material), hidden), code);
      for (const list of cornerLists(kind, start, end, at, mirrored)) {
        out.corners[i] = list.length;
        out.first[i] = c;
        const hashes = [];
        for (const vi of list) {
          v.fromBufferAttribute(position, vi);
          if (o.isSkinnedMesh) o.applyBoneTransform(vi, v); // drawn posed, as the GPU skins it
          v.applyMatrix4(o.matrixWorld);
          out.pos[c * 3] = v.x;
          out.pos[c * 3 + 1] = v.y;
          out.pos[c * 3 + 2] = v.z;
          if (out.nrm && normal && !o.isSkinnedMesh) {
            nv.fromBufferAttribute(normal, vi).applyMatrix3(normalMatrix).normalize();
            out.nrm.set([nv.x, nv.y, nv.z], c * 3);
          } else if (out.nrm) {
            out.nrm.fill(normal && o.isSkinnedMesh ? Infinity : NaN, c * 3, c * 3 + 3);
          }
          out.attr[c] = attrOf(vi);
          hashes.push(out.attr[c]);
          c++;
        }
        out.key[i] = hashes.sort((x, y) => x - y).reduce(mix, base);
        i++;
      }
    }
  }
  if (i !== n || c !== cornersTotal) throw new Error('drawnItems: count mismatch');
  out.materials = materialHashes.size;
  out.kinds = [...new Set(materialHashes.values())].sort((x, y) => x - y);
  return out;
}

/** The UV attributes a material's maps read ('uv' for channel 0, 'uv1' to 'uv3' for the others). */
function mappedUvNames(material) {
  const names = new Set();
  for (const value of Object.values(material)) if (value?.isTexture) names.add(value.channel ? `uv${value.channel}` : 'uv');
  return names;
}

/** A material summary without the material's own name and its textures' names. */
function withoutNames(summary) {
  const { name: _material, ...props } = summary.props;
  const maps = {};
  for (const [key, map] of Object.entries(summary.maps)) {
    const { name: _texture, ...textureProps } = map.props;
    maps[key] = { ...map, props: textureProps };
  }
  return { ...summary, props, maps };
}

/** Unit normals agree to 32-bit rounding after a transform: about 8 float32 steps at 1.0. */
export const NORMAL_TOLERANCE = 1e-6;

/**
 * x and y are the same number, or within tol. A NaN is near only a NaN: `Math.abs(x - y) > tol` is false
 * for a NaN on either side, so a copy with a NaN where the original has a number would pass that test.
 */
export const near = (x, y, tol) => Object.is(x, y) || Math.abs(x - y) <= tol;

/**
 * Corner `ci` of item `i` in `a` and corner `cj` of item `j` in `b`: same attribute hash, within `tol` on
 * each axis, and, when both sides record normals, both without one or both within NORMAL_TOLERANCE.
 * A skinned corner's normal (Infinity) is not compared.
 */
function closeCorner(a, i, ci, b, j, cj, tol) {
  const p = a.first[i] + ci;
  const q = b.first[j] + cj;
  if (a.attr[p] !== b.attr[q]) return false;
  for (let axis = 0; axis < 3; axis++) if (!near(a.pos[p * 3 + axis], b.pos[q * 3 + axis], tol)) return false;
  if (a.nrm && b.nrm && a.nrm[p * 3] !== Infinity && b.nrm[q * 3] !== Infinity) {
    const none = Number.isNaN(a.nrm[p * 3]);
    if (none !== Number.isNaN(b.nrm[q * 3])) return false;
    if (!none) for (let axis = 0; axis < 3; axis++) if (!near(a.nrm[p * 3 + axis], b.nrm[q * 3 + axis], NORMAL_TOLERANCE)) return false;
  }
  return true;
}

/**
 * Item `i` of `a` and item `j` of `b` draw the same thing: same key and corner count, and some rotation
 * of the corners (winding kept; a segment either way round) puts every corner within `tol`.
 */
export function sameItem(a, i, b, j, tol) {
  if (a.key[i] !== b.key[j] || a.corners[i] !== b.corners[j]) return false;
  const close = (ci, cj) => closeCorner(a, i, ci, b, j, cj, tol);
  const n = a.corners[i];
  if (n === 1) return close(0, 0);
  if (n === 2) return (close(0, 0) && close(1, 1)) || (close(0, 1) && close(1, 0));
  for (let r = 0; r < 3; r++) if (close(0, r) && close(1, (r + 1) % 3) && close(2, (r + 2) % 3)) return true;
  return false;
}

const NEAR = [[0, 0, 0]];
for (const dx of [-1, 0, 1]) for (const dy of [-1, 0, 1]) for (const dz of [-1, 0, 1]) if (dx || dy || dz) NEAR.push([dx, dy, dz]);

/**
 * How many items of `a` have no partner in `b`, and of `b` none in `a`. Partners are sameItem; each item
 * is used once. Candidates come
 * from a hash table of centroid cells 16·tol wide: a partner's centroid is within tol, so it is in the
 * item's own cell or, rarely, a neighbouring one, which is searched only then.
 */
export function unmatchedItems(a, b, tol) {
  const cell = 16 * tol;
  const size = 2 ** Math.max(1, Math.ceil(Math.log2(2 * b.n + 1)));
  const mask = size - 1;
  const heads = new Int32Array(size).fill(-1);
  const next = new Int32Array(b.n);
  const used = new Uint8Array(b.n);
  const centroidCell = (items, i, axis) => {
    let s = 0;
    for (let k = 0; k < items.corners[i]; k++) s += items.pos[(items.first[i] + k) * 3 + axis];
    return Math.floor(s / items.corners[i] / cell);
  };
  const bucket = (key, x, y, z) => mix(mix(mix(key, x), y), z) & mask;
  for (let j = 0; j < b.n; j++) {
    const h = bucket(b.key[j], centroidCell(b, j, 0), centroidCell(b, j, 1), centroidCell(b, j, 2));
    next[j] = heads[h];
    heads[h] = j;
  }
  let original = 0;
  for (let i = 0; i < a.n; i++) {
    const x = centroidCell(a, i, 0);
    const y = centroidCell(a, i, 1);
    const z = centroidCell(a, i, 2);
    let found = false;
    for (const [dx, dy, dz] of NEAR) {
      for (let j = heads[bucket(a.key[i], x + dx, y + dy, z + dz)]; j !== -1 && !found; j = next[j]) {
        if (!used[j] && sameItem(a, i, b, j, tol)) {
          used[j] = 1;
          found = true;
        }
      }
      if (found) break;
    }
    if (!found) original++;
  }
  let copy = 0;
  for (let j = 0; j < b.n; j++) if (!used[j]) copy++;
  return { original, copy };
}

/** { original: 0, copy: 0 } when the copy draws exactly the original's items, within `tol`. */
export async function primitiveMismatches(original, copy, tol, options = {}) {
  return unmatchedItems(await drawnItems(original, options), await drawnItems(copy, options), tol);
}

/** Items that differ place by place: an exact copy keeps the original's order (corners may be rotated). */
export function orderedMismatches(a, b, tol) {
  const n = Math.min(a.n, b.n);
  let differ = 0;
  for (let i = 0; i < n; i++) if (!sameItem(a, i, b, i, tol)) differ++;
  return { original: differ + (a.n - n), copy: differ + (b.n - n) };
}

/** Segments, six numbers each, as items with no material or attributes: for comparing crease edges. */
export function segmentItems(pos) {
  const n = pos.length / 6;
  return {
    n,
    corners: new Uint8Array(n).fill(2),
    first: Uint32Array.from({ length: n }, (_, i) => 2 * i),
    key: new Uint32Array(n),
    pos,
    attr: new Uint32Array(2 * n),
    nrm: null,
    materials: 0,
  };
}
