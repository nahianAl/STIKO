// A scene as plain data: for checking the worker's readers against three's own loaders, and a copy
// against its original (tests and the fidelity gate). Async: a texture's bytes come from three_env's
// image records, or from a loaded copy's userData (load_copy.mjs).
import { createHash } from 'node:crypto';
import { imageBytes } from './three_env.mjs';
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
