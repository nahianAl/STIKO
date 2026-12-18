// Inputs for optimizeGlb's byte-for-byte test (scripts/tests/optimizeGlbBytes.test.mjs): every shape the
// tests in optimizeGlb.test.mjs build, plus the ones the linear dedup and unshareAccessors must get right
// (accessors, images and materials to merge; one index accessor shared by many primitives; points sharing
// a position accessor with triangles; animation samplers; sparse accessors). Each is a function, so
// every call builds a fresh document.
import { Document, Primitive } from '@gltf-transform/core';
import { PART_MARKER } from '../../../lib/model/partTree.ts';

/** A 1 × 1 PNG: real image bytes for the texture fixtures. */
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');

function start() {
  const doc = new Document();
  return { doc, buffer: doc.createBuffer(), scene: doc.createScene() };
}

const vec3 = (doc, buffer, values) => doc.createAccessor().setType('VEC3').setArray(new Float32Array(values)).setBuffer(buffer);

/** fragmentedGlb in optimizeGlb.test.mjs: one unnamed node, mesh and triangle per primitive. */
function fragments(primitiveCount, materialCount) {
  const { doc, buffer, scene } = start();
  const materials = Array.from({ length: materialCount }, (_, m) => doc.createMaterial().setBaseColorFactor([m / materialCount, 0.5, 0.5, 1]));
  for (let i = 0; i < primitiveCount; i++) {
    const prim = doc.createPrimitive().setAttribute('POSITION', vec3(doc, buffer, [i, 0, 0, i + 1, 0, 0, i, 1, 0])).setMaterial(materials[i % materialCount]);
    scene.addChild(doc.createNode().setMesh(doc.createMesh().addPrimitive(prim)));
  }
  return doc;
}

/** fragmentedLineGlb: unnamed LINE_STRIP polylines. */
function lineStrips(stripCount, materialCount) {
  const { doc, buffer, scene } = start();
  const materials = Array.from({ length: materialCount }, (_, m) => doc.createMaterial().setBaseColorFactor([m / materialCount, 0.2, 0.8, 1]));
  for (let i = 0; i < stripCount; i++) {
    const x = i * 10;
    const prim = doc.createPrimitive().setMode(Primitive.Mode.LINE_STRIP)
      .setAttribute('POSITION', vec3(doc, buffer, [x, 0, 0, x + 1, 0, 0, x + 1, 1, 0, x + 2, 1, 0])).setMaterial(materials[i % materialCount]);
    scene.addChild(doc.createNode().setMesh(doc.createMesh().addPrimitive(prim)));
  }
  return doc;
}

/** fragmentedParts: named parts, already stamped, each in fragments. */
function namedParts(partCount, fragmentsPerPart, materialCount) {
  const { doc, buffer, scene } = start();
  const materials = Array.from({ length: materialCount }, (_, m) => doc.createMaterial(`mat_${m}`).setBaseColorFactor([m / materialCount, 0.5, 0.5, 1]));
  for (let p = 0; p < partCount; p++) {
    const mesh = doc.createMesh(`part_${p}`);
    for (let f = 0; f < fragmentsPerPart; f++) {
      mesh.addPrimitive(doc.createPrimitive().setAttribute('POSITION', vec3(doc, buffer, [f, p, 0, f + 1, p, 0, f, p + 1, 0])).setMaterial(materials[f % materialCount]));
    }
    scene.addChild(doc.createNode(`part_${p}`).setMesh(mesh).setExtras({ [PART_MARKER]: true }));
  }
  return doc;
}

/** Two sibling nodes both named "Rim" (one per material) and a "Tire". */
function sameNamedSiblings() {
  const { doc, buffer, scene } = start();
  const materials = [doc.createMaterial('Steel').setBaseColorFactor([0.6, 0.6, 0.62, 1]), doc.createMaterial('Chrome').setBaseColorFactor([0.9, 0.9, 0.92, 1])];
  [['Rim', 0], ['Rim', 1], ['Tire', 0]].forEach(([name, m], i) => {
    const prim = doc.createPrimitive().setAttribute('POSITION', vec3(doc, buffer, [i, 0, 0, i + 1, 0, 0, i, 1, 0])).setMaterial(materials[m]);
    scene.addChild(doc.createNode(name).setMesh(doc.createMesh(name).addPrimitive(prim)));
  });
  return doc;
}

/** One named ancestor over unnamed fragments: one part, so the unsegmented path. */
function namedAncestor() {
  const { doc, buffer, scene } = start();
  const material = doc.createMaterial('Steel').setBaseColorFactor([0.6, 0.6, 0.62, 1]);
  const root = doc.createNode('RootNode');
  for (let i = 0; i < 5; i++) {
    const prim = doc.createPrimitive().setAttribute('POSITION', vec3(doc, buffer, [i, 0, 0, i + 1, 0, 0, i, 1, 0])).setMaterial(material);
    root.addChild(doc.createNode('').setMesh(doc.createMesh('').addPrimitive(prim)));
  }
  scene.addChild(root);
  return doc;
}

/** Four named bolts with byte-identical local geometry: dedup gives them one mesh. */
function repeatedBolts() {
  const { doc, buffer, scene } = start();
  const material = doc.createMaterial('Steel').setBaseColorFactor([0.6, 0.6, 0.62, 1]);
  for (let i = 0; i < 4; i++) {
    const prim = doc.createPrimitive().setAttribute('POSITION', vec3(doc, buffer, [0, 0, 0, 1, 0, 0, 0, 1, 0])).setMaterial(material);
    scene.addChild(doc.createNode(`Bolt_${i}`).setTranslation([i * 10, 0, 0]).setMesh(doc.createMesh(`Bolt_${i}`).addPrimitive(prim)).setExtras({ [PART_MARKER]: true }));
  }
  return doc;
}

/** A named part with LINES and TRIANGLES under one material, and a decoy part. */
function linesAndTriangles() {
  const { doc, buffer, scene } = start();
  const material = doc.createMaterial('Steel').setBaseColorFactor([0.6, 0.6, 0.62, 1]);
  const mesh = doc.createMesh('Frame');
  for (let i = 0; i < 2; i++) {
    mesh.addPrimitive(doc.createPrimitive().setAttribute('POSITION', vec3(doc, buffer, [i, 0, 0, i + 1, 0, 0, i, 1, 0])).setMaterial(material));
    const x = 100 + i * 10;
    mesh.addPrimitive(doc.createPrimitive().setMode(Primitive.Mode.LINES).setAttribute('POSITION', vec3(doc, buffer, [x, 0, 0, x + 1, 0, 0])).setMaterial(material));
  }
  scene.addChild(doc.createNode('Frame').setMesh(mesh).setExtras({ [PART_MARKER]: true }));
  const decoy = doc.createPrimitive().setAttribute('POSITION', vec3(doc, buffer, [50, 0, 0, 51, 0, 0, 50, 1, 0])).setMaterial(material);
  scene.addChild(doc.createNode('Decoy').setMesh(doc.createMesh('Decoy').addPrimitive(decoy)).setExtras({ [PART_MARKER]: true }));
  return doc;
}

/**
 * `count` named quads, indexed, with normals and UVs. Every quad's index array is the same bytes, so dedup
 * leaves ONE index accessor drawn by every primitive (what unshareAccessors is for). Two textures hold the
 * same PNG and two materials are equal, so dedup merges images and materials too. Every third quad has a
 * second, unnamed fragment under the same node.
 */
function indexedNamedQuads(count) {
  const { doc, buffer, scene } = start();
  const textures = [0, 1].map((k) => doc.createTexture(`tex_${k}`).setImage(new Uint8Array(PNG)).setMimeType('image/png'));
  const materials = [0, 1].map((k) => doc.createMaterial(`paint_${k}`).setBaseColorTexture(textures[k]).setRoughnessFactor(0.5));
  for (let q = 0; q < count; q++) {
    const mesh = doc.createMesh(`quad_${q}`);
    const pieces = q % 3 === 0 ? 2 : 1;
    for (let f = 0; f < pieces; f++) {
      const x = q * 3;
      const z = f;
      const prim = doc.createPrimitive()
        .setAttribute('POSITION', vec3(doc, buffer, [x, 0, z, x + 1, 0, z, x + 1, 1, z, x, 1, z]))
        .setAttribute('NORMAL', vec3(doc, buffer, [0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1]))
        .setAttribute('TEXCOORD_0', doc.createAccessor().setType('VEC2').setArray(new Float32Array([0, 0, 1, 0, 1, 1, 0, 1])).setBuffer(buffer))
        .setIndices(doc.createAccessor().setType('SCALAR').setArray(new Uint16Array([0, 1, 2, 0, 2, 3])).setBuffer(buffer))
        .setMaterial(materials[q % 2]);
      mesh.addPrimitive(prim);
    }
    scene.addChild(doc.createNode(`quad_${q}`).setMesh(mesh));
  }
  return doc;
}

/** Unnamed indexed triangles sharing index bytes, and a POINTS primitive drawing one of their position accessors. */
function unnamedIndexedWithPoints(count) {
  const { doc, buffer, scene } = start();
  const material = doc.createMaterial().setBaseColorFactor([0.3, 0.6, 0.9, 1]);
  const dots = doc.createMaterial().setBaseColorFactor([0.9, 0.1, 0.1, 1]);
  let shared = null;
  for (let i = 0; i < count; i++) {
    const position = vec3(doc, buffer, [i, 0, 0, i + 1, 0, 0, i, 1, 0]);
    shared ??= position;
    const prim = doc.createPrimitive().setAttribute('POSITION', position)
      .setIndices(doc.createAccessor().setType('SCALAR').setArray(new Uint32Array([0, 1, 2])).setBuffer(buffer)).setMaterial(material);
    scene.addChild(doc.createNode().setMesh(doc.createMesh().addPrimitive(prim)));
  }
  const points = doc.createPrimitive().setMode(Primitive.Mode.POINTS).setAttribute('POSITION', shared).setMaterial(dots);
  scene.addChild(doc.createNode().setMesh(doc.createMesh().addPrimitive(points)));
  return doc;
}

/** Named parts with sparse position accessors (two of them equal) and an animation whose samplers repeat. */
function animatedAndSparse() {
  const { doc, buffer, scene } = start();
  const material = doc.createMaterial('Steel').setBaseColorFactor([0.6, 0.6, 0.62, 1]);
  const nodes = [];
  for (let i = 0; i < 3; i++) {
    const values = i < 2 ? [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 0] : [0, 0, 0, 2, 0, 0, 0, 2, 0, 0, 0, 0];
    const position = vec3(doc, buffer, values).setSparse(true);
    const prim = doc.createPrimitive().setAttribute('POSITION', position)
      .setIndices(doc.createAccessor().setType('SCALAR').setArray(new Uint16Array([0, 1, 2])).setBuffer(buffer)).setMaterial(material);
    const node = doc.createNode(`Arm_${i}`).setTranslation([i * 5, 0, 0]).setMesh(doc.createMesh(`Arm_${i}`).addPrimitive(prim));
    scene.addChild(node);
    nodes.push(node);
  }
  const animation = doc.createAnimation('swing');
  for (const node of nodes) {
    const input = doc.createAccessor().setType('SCALAR').setArray(new Float32Array([0, 1, 2])).setBuffer(buffer);
    const output = doc.createAccessor().setType('VEC3').setArray(new Float32Array([0, 0, 0, 0, 1, 0, 0, 0, 0])).setBuffer(buffer);
    const sampler = doc.createAnimationSampler().setInput(input).setOutput(output).setInterpolation('LINEAR');
    animation.addSampler(sampler).addChannel(doc.createAnimationChannel().setTargetNode(node).setTargetPath('translation').setSampler(sampler));
  }
  return doc;
}

/**
 * Two named parts with different materials (so dedup keeps both meshes), equal sparse POSITIONs (dedup gives
 * both primitives one) and one sparse morph-target accessor that the file itself shares between them.
 * weld() clones each accessor a primitive draws with its sparse data, so what unshareAccessors hands each
 * primitive must be sparse too, or the output changes.
 */
function sparseSharedByParts() {
  const { doc, buffer, scene } = start();
  const materials = [doc.createMaterial('Steel').setBaseColorFactor([0.6, 0.6, 0.62, 1]), doc.createMaterial('Chrome').setBaseColorFactor([0.9, 0.9, 0.92, 1])];
  const morph = vec3(doc, buffer, [0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0]).setSparse(true);
  ['Left', 'Right'].forEach((name, i) => {
    const position = vec3(doc, buffer, [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 0]).setSparse(true);
    const prim = doc.createPrimitive().setAttribute('POSITION', position)
      .setIndices(doc.createAccessor().setType('SCALAR').setArray(new Uint16Array([0, 1, 2])).setBuffer(buffer))
      .addTarget(doc.createPrimitiveTarget().setAttribute('POSITION', morph)).setMaterial(materials[i]);
    scene.addChild(doc.createNode(name).setTranslation([i * 5, 0, 0]).setMesh(doc.createMesh(name).addPrimitive(prim)).setExtras({ [PART_MARKER]: true }));
  });
  return doc;
}

/** [name, build] for every input, in a fixed order. */
export const OPTIMIZE_FIXTURES = [
  ['unnamed fragments', () => fragments(600, 5)],
  ['one material', () => fragments(200, 1)],
  ['line strips', () => lineStrips(6, 2)],
  ['named parts', () => namedParts(6, 50, 2)],
  ['same-named siblings', sameNamedSiblings],
  ['named ancestor', namedAncestor],
  ['repeated bolts', repeatedBolts],
  ['lines and triangles in a part', linesAndTriangles],
  ['indexed named quads', () => indexedNamedQuads(40)],
  ['unnamed indexed with points', () => unnamedIndexedWithPoints(30)],
  ['animated and sparse', animatedAndSparse],
  ['sparse shared by parts', sparseSharedByParts],
];
