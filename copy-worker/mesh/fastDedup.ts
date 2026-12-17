import { createHash } from 'node:crypto';
import { PropertyType, type Accessor, type Document, type Mesh, type Transform } from '@gltf-transform/core';
import { dedup } from '@gltf-transform/functions';

/**
 * The copy worker's dedup(): a LINEAR accessor pass, then glTF Transform's own dedup for meshes and skins.
 *
 * glTF Transform 4.4's dedupAccessors buckets accessors by count/type and then compares every
 * pair inside a bucket byte by byte — quadratic. A CAD or architectural export has thousands of
 * small parts with identical vertex counts, so one bucket holds thousands of accessors: 32 s on a
 * 20 MB file with 12k primitives, hours at 1 GB. Hashing the bytes makes it one pass. A hash
 * match is confirmed with a byte compare before anything is merged, so the result is exactly
 * dedup()'s: same survivors (the first seen), same swaps. Meshes and skins are then glTF
 * Transform's own dedup.
 *
 * Node-only (node:crypto): this is for the server copy, not the browser worker.
 *
 * Textures and materials are never merged: a mesh copy keeps one glTF material per source
 * material record and per hidden flag, and its images are referenced from extras
 * (lib/model/meshCopy.ts), which dedup cannot see.
 */
export function fastDedup(): Transform {
  return async (document: Document) => {
    dedupAccessorsByHash(document);
    await document.transform(
      dedup({ propertyTypes: [PropertyType.MESH, PropertyType.SKIN] })
    );
  };
}

function bytesOf(a: Accessor): Uint8Array {
  const arr = a.getArray()!;
  return new Uint8Array(arr.buffer, arr.byteOffset, arr.byteLength);
}

function dedupAccessorsByHash(document: Document): void {
  const keep = new Map<string, Accessor[]>();
  const duplicates = new Map<Accessor, Accessor>();
  const consider = (a: Accessor | null, role: string) => {
    if (!a || duplicates.has(a) || a.getSparse()) return;
    const bytes = bytesOf(a);
    const key = [role, a.getCount(), a.getType(), a.getComponentType(), a.getNormalized(),
      createHash('sha1').update(bytes).digest('base64')].join(':');
    const seen = keep.get(key);
    if (!seen) { keep.set(key, [a]); return; }
    if (seen.includes(a)) return;
    const twin = seen.find((s) => Buffer.compare(bytesOf(s), bytes) === 0);
    if (twin) duplicates.set(a, twin);
    else seen.push(a);
  };
  const meshes = document.getRoot().listMeshes();
  // Same grouping as dedupAccessors: attributes and indices never merge with each other.
  meshes.forEach((mesh) => mesh.listPrimitives().forEach((p) => {
    p.listAttributes().forEach((a) => consider(a, 'attr'));
    consider(p.getIndices(), 'index');
  }));
  for (const anim of document.getRoot().listAnimations()) for (const s of anim.listSamplers()) {
    consider(s.getInput(), 'in'); consider(s.getOutput(), 'out');
  }
  meshes.forEach((mesh) => mesh.listPrimitives().forEach((p) => {
    p.listAttributes().forEach((a) => { const t = duplicates.get(a); if (t) p.swap(a, t); });
    const i = p.getIndices(); const t = i && duplicates.get(i); if (i && t) p.swap(i, t);
  }));
  for (const anim of document.getRoot().listAnimations()) for (const s of anim.listSamplers()) {
    const i = s.getInput(), o = s.getOutput();
    const ti = i && duplicates.get(i); if (i && ti) s.swap(i, ti);
    const to = o && duplicates.get(o); if (o && to) s.swap(o, to);
  }
  duplicates.forEach((_, a) => a.dispose());
}

/**
 * Run right before weld(). weld() compacts each primitive with
 * compactPrimitive(), which asks every source accessor for listParents() to decide whether to
 * dispose it. After dedup one index accessor can be shared by hundreds of thousands of
 * primitives (every box has the same indices), so that check costs O(parents) per primitive:
 * quadratic — 72 s at 40k primitives, hours at 400k (a 600 MB 3DS file).
 *
 * weld() gives every primitive fresh compacted accessors anyway, so a private accessor per
 * primitive first changes nothing in the output. The copy SHARES the typed array (no memory
 * cost): weld only reads it, and POINTS primitives — which weld skips, and join may transform
 * in place — are left alone.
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
          if (first === undefined) { owner.set(a, prim); return a; }
          if (first === prim) return a;
          let copy = mine.get(a);
          if (!copy) {
            copy = document.createAccessor(a.getName()).setType(a.getType()).setArray(a.getArray())
              .setNormalized(a.getNormalized()).setBuffer(a.getBuffer()).setExtras({ ...a.getExtras() });
            mine.set(a, copy);
          }
          return copy;
        };
        for (const semantic of prim.listSemantics()) {
          const a = prim.getAttribute(semantic)!;
          const b = own(a); if (b !== a) prim.setAttribute(semantic, b);
        }
        const idx = prim.getIndices();
        if (idx) { const b = own(idx); if (b !== idx) prim.setIndices(b); }
        for (const target of prim.listTargets()) for (const semantic of target.listSemantics()) {
          const a = target.getAttribute(semantic)!;
          const b = own(a); if (b !== a) target.setAttribute(semantic, b);
        }
      }
    }
  };
}

/**
 * Run right before join(). After dedup, every copy of one part (a model's bolts, a 3MF plate's
 * repeated objects) is a node drawing the same Mesh. join() asks that mesh for listParents()
 * once per node, and each of its primitives for listParents() once per copy, to decide what to
 * clone: quadratic — 10 s at 20k copies, 45 s at 40k, past the worker's time limit long before
 * a few hundred thousand.
 *
 * join() compacts every primitive it joins into new arrays before moving it, so a mesh and
 * primitives of their own per node change nothing that is drawn: the scene's node order and
 * every draw stay the same. They can change the order of the meshes in the written GLB, because
 * meshes are listed in the order they were created and these copies are created in between the
 * others. Their accessors SHARE the typed arrays, as unshareAccessors' copies do: join only
 * reads them.
 */
export function unshareMeshes(): Transform {
  return (document: Document) => {
    const own = (a: Accessor): Accessor => document.createAccessor(a.getName()).setType(a.getType()).setArray(a.getArray())
      .setNormalized(a.getNormalized()).setBuffer(a.getBuffer()).setExtras({ ...a.getExtras() });
    const seen = new Set<Mesh>();
    for (const node of document.getRoot().listNodes()) {
      const mesh = node.getMesh();
      if (!mesh) continue;
      if (!seen.has(mesh)) { seen.add(mesh); continue; }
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
