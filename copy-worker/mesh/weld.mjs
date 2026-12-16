// Exact weld: corners whose every attribute component has the same bits become one vertex. For STL,
// whose triangles each carry their own three corners: welded, the copy holds each point once (about a
// third of the bytes) and the triangles, in their order, are unchanged. Linear: an open-addressing table
// on the bits. -0 and 0 have different bits and stay apart, so no coordinate changes.
import { THREE } from './three_env.mjs';

export function weldExact(geometry) {
  const names = Object.keys(geometry.attributes);
  const attributes = names.map((name) => geometry.attributes[name]);
  const count = attributes[0].count;
  const width = attributes.reduce((sum, a) => sum + a.itemSize, 0);
  const floats = new Float32Array(count * width);
  for (let i = 0, k = 0; i < count; i++) {
    for (const a of attributes) for (let c = 0; c < a.itemSize; c++) floats[k++] = a.getComponent(i, c);
  }
  const bits = new Uint32Array(floats.buffer);
  let capacity = 1;
  while (capacity < count * 2) capacity *= 2;
  const mask = capacity - 1;
  const table = new Int32Array(capacity).fill(-1);
  const remap = new Uint32Array(count);
  const firsts = new Uint32Array(count);
  let unique = 0;
  for (let i = 0; i < count; i++) {
    let h = 0x811c9dc5;
    for (let w = i * width, end = w + width; w < end; w++) h = Math.imul(h ^ bits[w], 0x01000193);
    for (let slot = h & mask; ; slot = (slot + 1) & mask) {
      const j = table[slot];
      if (j < 0) {
        table[slot] = i;
        remap[i] = unique;
        firsts[unique++] = i;
        break;
      }
      if (sameRow(bits, i, j, width)) {
        remap[i] = remap[j];
        break;
      }
    }
  }
  const welded = new THREE.BufferGeometry();
  let offset = 0;
  attributes.forEach((a, n) => {
    const size = a.itemSize;
    const out = new Float32Array(unique * size);
    for (let u = 0; u < unique; u++) for (let c = 0; c < size; c++) out[u * size + c] = floats[firsts[u] * width + offset + c];
    welded.setAttribute(names[n], new THREE.BufferAttribute(out, size));
    offset += size;
  });
  const index = geometry.index ? Uint32Array.from(geometry.index.array, (i) => remap[i]) : remap;
  welded.setIndex(new THREE.BufferAttribute(index, 1));
  for (const g of geometry.groups) welded.addGroup(g.start, g.count, g.materialIndex);
  return welded;
}

function sameRow(bits, i, j, width) {
  for (let a = i * width, b = j * width, end = a + width; a < end; a++, b++) if (bits[a] !== bits[b]) return false;
  return true;
}
