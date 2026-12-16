import * as THREE from 'three';
import type { MakeTexture } from './meshCopy.ts';

/** The typed array a DataTexture of each pixel type holds. */
const ARRAYS: Record<number, { new (buffer: ArrayBuffer): ArrayBufferView }> = {
  [THREE.UnsignedByteType]: Uint8Array,
  [THREE.ByteType]: Int8Array,
  [THREE.UnsignedShortType]: Uint16Array,
  [THREE.ShortType]: Int16Array,
  [THREE.UnsignedIntType]: Uint32Array,
  [THREE.IntType]: Int32Array,
  [THREE.FloatType]: Float32Array,
  [THREE.HalfFloatType]: Uint16Array,
};

/**
 * The browser's textures for a mesh copy (lib/model/meshCopy.ts). An image goes through TextureLoader,
 * as the original loaders' images did, so it decodes the same way; raw pixels become a DataTexture; a
 * texture whose pixels the original loader never got is an empty texture of the same class, which draws
 * the same as the original's.
 */
export const browserTexture: MakeTexture = async (record, bytes) => {
  if (record.kind === 'data' && bytes) {
    const Pixels = ARRAYS[(record.props.type as number | undefined) ?? THREE.UnsignedByteType] ?? Uint8Array;
    const own = bytes.slice(); // aligned, and not a view into the GLB
    const texture = new THREE.DataTexture(new Pixels(own.buffer) as THREE.TypedArray, record.width, record.height);
    texture.needsUpdate = true;
    return texture;
  }
  if (record.kind === 'image' && bytes) {
    const url = URL.createObjectURL(new Blob([bytes as BlobPart], { type: record.mime }));
    try {
      return await new THREE.TextureLoader().loadAsync(url);
    } catch (error) {
      // One bad image must not stop the model opening: it draws as an empty texture, and the console says why.
      console.warn('mesh copy: an image could not be decoded', record.mime, error);
      return new THREE.Texture();
    } finally {
      URL.revokeObjectURL(url);
    }
  }
  return record.type === 'DataTexture' ? new THREE.DataTexture() : new THREE.Texture();
};
