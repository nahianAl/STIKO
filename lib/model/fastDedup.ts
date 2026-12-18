import {
  PropertyType, type Accessor, type Document, type Mesh, type Node, type Transform,
} from '@gltf-transform/core';
import { dedup } from '@gltf-transform/functions';

/**
 * Linear stand-ins for two quadratic steps of glTF Transform 4.4.2, which give the same output.
 * Browser-safe (no Node built-ins): optimizeGlb uses them in the browser's worker (lib/model/optimizeWorker.ts)
 * and on the copy worker (copy-worker/gltf/build_gltf.mjs), and the mesh copies use them too
 * (copy-worker/mesh/scene_to_glb.mjs).
 *
 * Measured in the 2026-12-13 tests: dedup() took 48 s on 12,000 primitives; weld() after it is
 * quadratic too, when dedup leaves one index accessor shared by every primitive.
 */

/** What glTF Transform's dedup() merges after accessors, by default. */
const DEDUP_AFTER_ACCESSORS: readonly string[] = [PropertyType.MESH, PropertyType.TEXTURE, PropertyType.MATERIAL, PropertyType.SKIN];

/**
 * dedup(), with its accessor step made linear: `fastDedup()` merges what `dedup()` merges, and
 * `fastDedup([PropertyType.MESH, PropertyType.SKIN])` what `dedup({ propertyTypes: [ACCESSOR, MESH, SKIN] })`
 * merges. Accessors are always merged.
 *
 * glTF Transform's dedupAccessors puts accessors in groups by role (vertex attributes, indices, animation
 * inputs, animation outputs) and by count, type, component type, normalized and sparse, then compares
 * every pair inside a group byte by byte. A CAD export has thousands of small parts with the same vertex
 * count, so one group holds thousands of accessors. Here each group is split again by a hash of the
 * bytes, and a hash match is confirmed byte by byte, so the same accessor survives (the first in the
 * group) and the same ones are swapped for it. The other types are glTF Transform's own dedup.
 */
export function fastDedup(propertyTypes: readonly string[] = DEDUP_AFTER_ACCESSORS): Transform {
  // ACCESSOR is dropped from the list: the linear pass already merged accessors, and dedup() would run its quadratic step again.
  const others = propertyTypes.filter((type) => type !== PropertyType.ACCESSOR);
  return async (document: Document) => {
    dedupAccessorsLinear(document);
    if (others.length > 0) await document.transform(dedup({ propertyTypes: others }));
  };
}

function bytesOf(a: Accessor): Uint8Array {
  const array = a.getArray()!;
  return new Uint8Array(array.buffer, array.byteOffset, array.byteLength);
}

const LITTLE_ENDIAN = new Uint8Array(new Uint32Array([1]).buffer)[0] === 1;

/**
 * FNV-1a over the 32-bit words of the bytes, then the 0 to 3 bytes left over. A view that does not start on a
 * 4-byte boundary (a Uint8Array, or a Uint16Array at byteOffset 2 mod 4) reads the same words with a DataView,
 * so equal bytes hash alike wherever the view starts. Only ever compared within one run.
 */
export function hashBytes(bytes: Uint8Array): number {
  let h = 0x811c9dc5 ^ bytes.byteLength;
  const words = bytes.byteLength >>> 2;
  if (bytes.byteOffset % 4 === 0) {
    const view = new Uint32Array(bytes.buffer, bytes.byteOffset, words);
    for (let i = 0; i < words; i++) h = Math.imul(h ^ view[i], 0x01000193);
  } else {
    const view = new DataView(bytes.buffer, bytes.byteOffset, words * 4);
    for (let i = 0; i < words; i++) h = Math.imul(h ^ view.getUint32(i * 4, LITTLE_ENDIAN), 0x01000193);
  }
  for (let i = words * 4; i < bytes.byteLength; i++) h = Math.imul(h ^ bytes[i], 0x01000193);
  return h >>> 0;
}

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.byteLength !== b.byteLength) return false;
  for (let i = 0; i < a.byteLength; i++) if (a[i] !== b[i]) return false;
  return true;
}

function dedupAccessorsLinear(document: Document): void {
  const root = document.getRoot();
  // dedupAccessors' four groups, in its order, each keyed as it keys them.
  const attributes = new Map<string, Set<Accessor>>();
  const indices = new Map<string, Set<Accessor>>();
  const inputs = new Map<string, Set<Accessor>>();
  const outputs = new Map<string, Set<Accessor>>();
  const add = (group: Map<string, Set<Accessor>>, a: Accessor | null) => {
    if (!a) return;
    const key = [a.getCount(), a.getType(), a.getComponentType(), a.getNormalized(), a.getSparse()].join(':');
    let set = group.get(key);
    if (!set) group.set(key, (set = new Set<Accessor>()));
    set.add(a);
  };
  const meshes = root.listMeshes();
  meshes.forEach((mesh) => mesh.listPrimitives().forEach((primitive) => {
    primitive.listAttributes().forEach((a) => add(attributes, a));
    add(indices, primitive.getIndices());
  }));
  for (const animation of root.listAnimations()) {
    for (const sampler of animation.listSamplers()) {
      add(inputs, sampler.getInput());
      add(outputs, sampler.getOutput());
    }
  }

  // In each group, the first accessor with some bytes is kept and every later one with the same bytes
  // becomes its duplicate: the pairs dedupAccessors' all-pairs comparison finds. An accessor already
  // a duplicate (from an earlier group) is skipped, as there.
  const duplicates = new Map<Accessor, Accessor>();
  for (const group of [attributes, indices, inputs, outputs]) {
    group.forEach((set) => {
      const kept = new Map<number, Accessor[]>();
      set.forEach((a) => {
        if (duplicates.has(a)) return;
        const bytes = bytesOf(a);
        const hash = hashBytes(bytes);
        const same = kept.get(hash);
        const twin = same?.find((k) => sameBytes(bytesOf(k), bytes));
        if (twin) duplicates.set(a, twin);
        else if (same) same.push(a);
        else kept.set(hash, [a]);
      });
    });
  }

  // From here on, dedupAccessors' own steps.
  meshes.forEach((mesh) => mesh.listPrimitives().forEach((primitive) => {
    primitive.listAttributes().forEach((a) => {
      const twin = duplicates.get(a);
      if (twin) primitive.swap(a, twin);
    });
    const index = primitive.getIndices();
    const twin = index && duplicates.get(index);
    if (index && twin) primitive.swap(index, twin);
  }));
  for (const animation of root.listAnimations()) {
    for (const sampler of animation.listSamplers()) {
      const input = sampler.getInput();
      const output = sampler.getOutput();
      const inputTwin = input && duplicates.get(input);
      if (input && inputTwin) sampler.swap(input, inputTwin);
      const outputTwin = output && duplicates.get(output);
      if (output && outputTwin) sampler.swap(output, outputTwin);
    }
  }
  duplicates.forEach((_, a) => a.dispose());
}

/**
 * Run right before weld(). weld() compacts each primitive with compactPrimitive(), which asks every source
 * accessor for listParents() to decide whether to dispose it. After dedup one index accessor can be
 * shared by hundreds of thousands of primitives (every box has the same indices), so that check costs
 * O(parents) per primitive: quadratic, 72 s at 40k primitives, hours at 400k (a 600 MB 3DS file).
 *
 * weld() gives every primitive fresh compacted accessors anyway, so a private accessor per primitive
 * first changes nothing in the output, provided the copy has everything weld() carries over from its
 * source accessor: name, type, array, normalized, buffer and sparse (weld clones sparse accessors
 * sparse). The copy SHARES the typed array (no memory cost): weld only reads it. POINTS primitives,
 * which weld skips (and join may transform in place), are left alone.
 */
export function unshareAccessors(): Transform {
  return (document: Document) => {
    const owner = new Map<Accessor, unknown>();
    for (const mesh of document.getRoot().listMeshes()) {
      for (const prim of mesh.listPrimitives()) {
        if (prim.getMode() === 0) continue; // POINTS: weld() skips these
        const mine = new Map<Accessor, Accessor>();
        const own = (a: Accessor): Accessor => {
          const first = owner.get(a);
          if (first === undefined) {
            owner.set(a, prim);
            return a;
          }
          if (first === prim) return a;
          let copy = mine.get(a);
          if (!copy) {
            copy = document.createAccessor(a.getName()).setType(a.getType()).setArray(a.getArray())
              .setNormalized(a.getNormalized()).setSparse(a.getSparse()).setBuffer(a.getBuffer()).setExtras({ ...a.getExtras() });
            mine.set(a, copy);
          }
          return copy;
        };
        for (const semantic of prim.listSemantics()) {
          const a = prim.getAttribute(semantic)!;
          const b = own(a);
          if (b !== a) prim.setAttribute(semantic, b);
        }
        const idx = prim.getIndices();
        if (idx) {
          const b = own(idx);
          if (b !== idx) prim.setIndices(b);
        }
        for (const target of prim.listTargets()) {
          for (const semantic of target.listSemantics()) {
            const a = target.getAttribute(semantic)!;
            const b = own(a);
            if (b !== a) target.setAttribute(semantic, b);
          }
        }
      }
    }
  };
}

/**
 * Run right before join(). After dedup, every copy of one part (a model's bolts, a 3MF plate's repeated
 * objects) is a node drawing the same Mesh. join() asks that mesh for listParents() once per node, and
 * each of its primitives for listParents() once per copy, to decide what to clone: quadratic, 10 s at 20k
 * copies, 45 s at 40k, past the worker's time limit long before a few hundred thousand.
 *
 * join() compacts every primitive it joins into new arrays before moving it, so a mesh and primitives of
 * their own per node change nothing that is drawn: the scene's node order and every draw stay the same.
 * They can change the order of the meshes in the written GLB, because meshes are listed in the order they
 * were created and these copies are created in between the others, so the browser's optimizeGlb never uses
 * it (its output must stay byte for byte what it was); optimizeGlb runs it only for the server copy, when a
 * part line is set. Their accessors SHARE the typed arrays, as unshareAccessors' copies do: join only reads
 * them.
 *
 * `joinableOnly` leaves alone a node whose mesh join() will not join (joinTakes, below). join() keeps such a
 * mesh shared, and gives it no quadratic cost; a mesh of its own per node would be written once per node,
 * its data copied into the file each time (a file of 200 nodes drawing one morph-target quad and 200 drawing
 * a plain one: 5.8 times the bytes). optimizeGlb asks for it; the mesh copies do not, so their bytes stay
 * what they were.
 */
export function unshareMeshes({ joinableOnly = false }: { joinableOnly?: boolean } = {}): Transform {
  return (document: Document) => {
    const own = (a: Accessor): Accessor => document.createAccessor(a.getName()).setType(a.getType()).setArray(a.getArray())
      .setNormalized(a.getNormalized()).setSparse(a.getSparse()).setBuffer(a.getBuffer()).setExtras({ ...a.getExtras() });
    const seen = new Set<Mesh>();
    for (const node of document.getRoot().listNodes()) {
      const mesh = node.getMesh();
      if (!mesh || (joinableOnly && !joinTakes(node, mesh))) continue;
      if (!seen.has(mesh)) {
        seen.add(mesh);
        continue;
      }
      const copy = mesh.clone();
      for (const prim of copy.listPrimitives()) {
        const mine = prim.clone();
        for (const semantic of mine.listSemantics()) mine.setAttribute(semantic, own(mine.getAttribute(semantic)!));
        const idx = mine.getIndices();
        if (idx) mine.setIndices(own(idx));
        // Removed and added in turn, so the primitives keep their order.
        copy.removePrimitive(prim).addPrimitive(mine);
      }
      node.setMesh(copy);
    }
  };
}

/**
 * Whether join() (glTF Transform 4.4.2, `_joinLevel`) takes every primitive this node draws: it leaves
 * alone an animated, skinned or GPU-instanced node, and a primitive with morph targets or a
 * KHR_materials_volume material.
 */
function joinTakes(node: Node, mesh: Mesh): boolean {
  if (node.getSkin() || node.getExtension('EXT_mesh_gpu_instancing')) return false;
  if (node.listParents().some((p) => p.propertyType === PropertyType.ANIMATION_CHANNEL)) return false;
  return mesh.listPrimitives().every((p) => p.listTargets().length === 0
    && !p.getMaterial()?.getExtension('KHR_materials_volume'));
}
