// File → the scene the browser's own loader builds from it (three 0.169.0), for the copy writer.
// OBJ and DAE go through streaming versions of three's loaders, and PLY through a version that keeps its
// arrays typed (a big scan has more indices than a JS array holds); all three are derived mechanically
// from three's own code by gen/. A 3MF goes through a hand-written stream reader (threemf_stream.mjs),
// colours, textures and materials included; a 3MF it declines (several model parts, an image it cannot
// find, ...) through three's loader. read_mesh.test.mjs checks each builds the same scene as three's own
// loader. STL, FBX and 3DS go through three's loaders unchanged. Only what the viewer itself adds is added:
// PLY gets computeVertexNormals(); STL drops its per-face normals and is welded (weld.mjs). Limits: an ASCII
// STL, an ASCII FBX, or a 3MF the stream reader declines whose text passes V8's ~512 MiB string limit is
// rejected, as the browser would reject it.
import { readFileSync } from 'node:fs';
import { THREE, withLocalNames } from './three_env.mjs';
import { STLLoader } from 'three/examples/jsm/loaders/STLLoader.js';
import { TDSLoader } from 'three/examples/jsm/loaders/TDSLoader.js';
import { FBXLoader } from 'three/examples/jsm/loaders/FBXLoader.js';
import { ThreeMFLoader } from 'three/examples/jsm/loaders/3MFLoader.js';
import { OBJLoaderStream } from './OBJLoaderStream.mjs';
import { PLYLoaderStream } from './PLYLoaderStream.mjs';
import { ColladaLoaderStream } from './ColladaLoaderStream.mjs';
import { fileLines } from './lines.mjs';
import { streamDae } from './dae_stream.mjs';
import { read3mf } from './threemf_stream.mjs';
import { weldExact } from './weld.mjs';

/** The whole file as an ArrayBuffer, without a second copy when Node already gave it its own. */
function fileBuffer(path) {
  const b = readFileSync(path);
  return b.byteOffset === 0 && b.byteLength === b.buffer.byteLength ? b.buffer : b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength);
}

/**
 * zUp: the viewer stands this format upright (3MF; Rhino later). defaultMaterial: the viewer draws it with
 * its own material (STL, PLY), so the copy records none. Throws when the loader rejects the file.
 */
export async function readMesh(path, format) {
  let root;
  let zUp = false;
  let defaultMaterial = false;
  switch (format) {
    case 'stl': {
      const geometry = new STLLoader().parse(fileBuffer(path));
      geometry.deleteAttribute('normal');
      root = new THREE.Mesh(weldExact(geometry), new THREE.MeshStandardMaterial());
      defaultMaterial = true;
      break;
    }
    case 'ply': {
      const geometry = new PLYLoaderStream().parse(fileBuffer(path));
      geometry.computeVertexNormals(); // what ModelViewerInner does to a PLY on load
      root = new THREE.Mesh(geometry, new THREE.MeshStandardMaterial());
      defaultMaterial = true;
      break;
    }
    case 'obj':
      root = new OBJLoaderStream().parseLines(fileLines(path));
      break;
    case '3ds':
      root = new TDSLoader().parse(fileBuffer(path), '');
      break;
    case 'fbx':
      root = new FBXLoader().parse(fileBuffer(path), '');
      break;
    case 'dae': {
      const { skeleton, arrays } = streamDae(path);
      globalThis.__stikoArrays = arrays;
      try {
        root = new ColladaLoaderStream().parse(skeleton, '').scene;
      } finally {
        globalThis.__stikoArrays = undefined;
      }
      break;
    }
    case '3mf': {
      // The streaming reader declines what it does not cover (odd packages, and what ThreeMFLoader would throw
      // on or misread); three's own loader then reads the file, as long as its XML fits in one string, or
      // rejects it. It matches the model's elements by local name, as in a browser (three_env.mjs).
      const streamed = read3mf(path);
      root = streamed.root ?? withLocalNames(() => new ThreeMFLoader().parse(fileBuffer(path)));
      zUp = true;
      break;
    }
    default:
      throw new Error(`no reader for ${format}`);
  }
  // Images arrive a task later: three_env's ImageLoader answers in a microtask.
  await new Promise((resolve) => setTimeout(resolve, 0));
  return { root, zUp, defaultMaterial };
}
