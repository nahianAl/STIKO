// Opens a copy GLB in Node the way the viewer opens it (GLTFLoader + meshopt decoder + the copy plugin),
// for tests and the fidelity gate. No pixels are decoded: each texture keeps its image bytes in
// userData.stikoBytes, so a copy's textures can be compared with the original's.
import { THREE } from './three_env.mjs';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';
import { meshCopyPlugin } from '../../lib/model/meshCopy.ts';

export const nodeTexture = (record, bytes) => {
  const texture = record.type === 'DataTexture' ? new THREE.DataTexture() : new THREE.Texture();
  texture.userData.stikoBytes = bytes;
  return texture;
};

export function loadCopy(glb) {
  const loader = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder).register(meshCopyPlugin(nodeTexture));
  const data = glb.buffer.slice(glb.byteOffset, glb.byteOffset + glb.byteLength);
  return new Promise((resolve, reject) => loader.parse(data, '', resolve, reject));
}
