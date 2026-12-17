import type * as THREE from 'three';
import type { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';
import { meshCopyGeometry, meshCopyPlugin, meshCopySource, type MeshCopySource } from './meshCopy.ts';
import { browserTexture } from './meshCopyTextures.ts';

const configured = new WeakSet<GLTFLoader>();

/**
 * Lets a GLTFLoader open the server copies of big mesh files (lib/model/meshCopy.ts). Their geometry is
 * meshopt-compressed, and the copy plugin rebuilds the original's scene before onLoad. An ordinary GLB
 * passes through untouched, and one that is meshopt-compressed now opens too. Once per loader:
 * react-three-fiber's useLoader keeps one loader per class and calls its extensions callback on every
 * load, and a second register() would run the plugin twice.
 */
export function configureCopyLoader(loader: GLTFLoader): void {
  if (configured.has(loader)) return;
  configured.add(loader);
  loader.setMeshoptDecoder(MeshoptDecoder);
  loader.register(meshCopyPlugin(browserTexture));
}

/**
 * What the viewer draws from a load. For an STL or PLY copy, that is its one geometry, drawn the way
 * those originals are. Anything else is the load itself (a copy of another format arrives already
 * restored). An STL or PLY marker on a scene with no mesh (only a crafted GLB has one) has nothing for
 * that branch to draw, which would throw a TypeError on it, so it is shown as the plain GLB it is.
 */
export function openedModel(loaded: unknown): { copyOf: MeshCopySource | null; data: unknown } {
  const copyOf = meshCopySource(loaded);
  if (copyOf === 'stl' || copyOf === 'ply') {
    const geometry = meshCopyGeometry((loaded as { scene: THREE.Object3D }).scene);
    return geometry ? { copyOf, data: geometry } : { copyOf: null, data: loaded };
  }
  return { copyOf, data: loaded };
}
