// A scene with everything a loader can hand the copy writer, built from code: shared geometry and
// materials, groups and an array of materials, an image texture, a clone sharing its image, a data
// texture, vertex colours, lines, a strip, points, a hidden group, a spot light aimed at a node, a sun
// aimed outside the scene, a camera, and a skinned mesh posed after binding.
import { THREE } from '../three_env.mjs';
import { pngDataUrl } from './fixtures.mjs';

function skinned() {
  const geometry = new THREE.BoxGeometry(0.5, 2, 0.5, 1, 2, 1);
  const position = geometry.attributes.position;
  const skinIndex = [];
  const skinWeight = [];
  for (let i = 0; i < position.count; i++) {
    skinIndex.push(position.getY(i) > 0 ? 1 : 0, 0, 0, 0);
    skinWeight.push(1, 0, 0, 0);
  }
  geometry.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(skinIndex, 4));
  geometry.setAttribute('skinWeight', new THREE.Float32BufferAttribute(skinWeight, 4));
  const base = new THREE.Bone();
  const tip = new THREE.Bone();
  tip.position.y = 1;
  base.add(tip);
  const mesh = new THREE.SkinnedMesh(geometry, new THREE.MeshStandardMaterial({ color: 0x888888 }));
  mesh.name = 'skinned';
  mesh.add(base);
  mesh.bind(new THREE.Skeleton([base, tip]));
  tip.rotation.z = 0.5; // posed after binding: the copy must show this pose
  mesh.position.set(6, 0, 0);
  return mesh;
}

export function richScene() {
  const root = new THREE.Group();
  root.name = 'root';
  const texture = new THREE.TextureLoader().load(pngDataUrl());
  texture.wrapS = THREE.RepeatWrapping;
  texture.name = 'secret-texture-name';
  const again = texture.clone(); // shares texture.source: one image in the copy
  again.flipY = false;
  const pixels = new THREE.DataTexture(new Uint8Array([255, 0, 0, 255, 0, 255, 0, 255]), 2, 1);
  pixels.needsUpdate = true;
  const phong = new THREE.MeshPhongMaterial({ color: 0xcc3333, shininess: 12, map: texture, name: 'secret-material-name' });
  const lambert = new THREE.MeshLambertMaterial({ color: 0x3333cc, side: THREE.DoubleSide, map: again, emissiveMap: pixels });
  const box = new THREE.BoxGeometry(2, 1, 0.5);
  const a = new THREE.Mesh(box, [phong, lambert, phong, lambert, phong, lambert]);
  a.name = 'secret-part-name';
  a.position.set(1, 2, 3);
  a.castShadow = true;
  const b = new THREE.Mesh(box, phong);
  b.position.set(-4, 0, 0);
  b.rotation.set(0, Math.PI / 2, 0);
  b.scale.set(-1, 1, 1); // mirrored: three flips its front faces, and a merged copy must keep the same facing
  const hidden = new THREE.Group();
  hidden.visible = false;
  const torus = new THREE.TorusGeometry(1, 0.25, 6, 12).toNonIndexed();
  const colors = new Float32Array(torus.attributes.position.count * 3).map((_, i) => (i % 7) / 8);
  torus.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  hidden.add(new THREE.Mesh(torus, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.25 })));
  const path = new THREE.BufferGeometry().setFromPoints([
    new THREE.Vector3(0, 0, 0), new THREE.Vector3(1, 0, 0), new THREE.Vector3(1, 1, 0), new THREE.Vector3(0, 1, 0),
  ]);
  const lines = new THREE.LineSegments(path, new THREE.LineBasicMaterial({ color: 0x00ff00 }));
  const strip = new THREE.Line(path, new THREE.LineBasicMaterial({ color: 0x0000ff }));
  const points = new THREE.Points(path, new THREE.PointsMaterial({ size: 3, sizeAttenuation: false }));
  points.position.set(0, 0, 2);
  const aim = new THREE.Object3D();
  aim.position.set(0, -1, 0);
  const spot = new THREE.SpotLight(0xffeedd, 5, 0, 0.5);
  spot.position.set(0, 5, 0);
  spot.target = aim;
  const sun = new THREE.DirectionalLight(0xffffff, 2);
  sun.target.position.set(1, 0, 1);
  sun.target.updateMatrixWorld();
  const camera = new THREE.PerspectiveCamera(40, 1.5, 0.5, 900);
  root.add(a, b, hidden, lines, strip, points, aim, spot, sun, camera, skinned());
  return root;
}

/** The unit cube's 8 corners and its 12 triangles, as indices. */
export const CUBE = [[0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0], [0, 0, 1], [1, 0, 1], [1, 1, 1], [0, 1, 1]];
export const CUBE_TRIANGLES = [0, 2, 1, 0, 3, 2, 4, 5, 6, 4, 6, 7, 0, 1, 5, 0, 5, 4, 2, 3, 7, 2, 7, 6, 1, 2, 6, 1, 6, 5, 3, 0, 4, 3, 4, 7];

/**
 * A parent turned and moved to `position`, holding a cube and a vertex nothing draws, at `far` (in the
 * parent's frame).
 */
export function cubeWithOrphan(position, far) {
  const parent = new THREE.Group();
  parent.position.set(...position);
  parent.rotation.set(0.3, 0.5, 0.1);
  const cube = new THREE.BufferGeometry();
  cube.setAttribute('position', new THREE.Float32BufferAttribute([...CUBE, far].flat(), 3));
  cube.setIndex(CUBE_TRIANGLES);
  parent.add(new THREE.Mesh(cube, new THREE.MeshStandardMaterial({ color: 0x3366cc })));
  return parent;
}

/**
 * A cube under a turned, moved parent, with a vertex nothing draws at `far` (in the parent's frame), and a
 * second turned box of the same material: a merged copy's join puts both in one turned frame, where the
 * corner the writer keeps for the orphan is stored as float32 at the orphan's distance.
 */
export function farOrphanScene(far) {
  const root = new THREE.Group();
  root.add(cubeWithOrphan([5.3, -2.7, 1.1], far));
  const box = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial({ color: 0x3366cc }));
  box.position.set(-0.7, 0.4, 0.9);
  box.rotation.set(0.2, 1.1, 0.4);
  root.add(box);
  return root;
}

/** Orphans far off in a turned frame: near, as the first tests had it, and the two that broke the gate. */
export const FAR_ORPHANS = [[40, 3, -7], [400.37, 3.1, -7.3], [4000.37, 31.1, -70.3]];
