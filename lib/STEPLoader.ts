import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { runStepConvert, STEP_VIEWER_TIMEOUT_MS } from './model/runStepConvert';
import { offerViewerCopy } from './model/viewerCopy';
import { occtFormatOf } from './storageKeys';

/**
 * Loads a STEP, IGES or BREP file by tessellating it to GLB in a worker, then parsing that GLB.
 *
 * It used to call occt.ReadStepFile directly, synchronously, on the main thread, with null
 * params. That combination froze the tab for the entire tessellation — which on a heavy
 * Rhino export never finished — while the viewport's CSS loading animation kept running on
 * the compositor thread, so it looked like progress. See
 * docs/superpowers/specs/2026-09-02-step-viewing-design.md.
 *
 * Since upload-time conversion was switched off (2026-09-03) every STEP, IGES and BREP file comes
 * through here until it has a stored copy. The first successful conversion in the uploader's
 * viewer becomes that copy (offerViewerCopy below, lib/model/viewerCopy.ts); after that the file
 * opens as a GLB and never reaches this loader again.
 */
export class STEPLoader extends THREE.Loader {
  load(
    url: string,
    onLoad: (group: THREE.Group) => void,
    onProgress?: (event: ProgressEvent) => void,
    onError?: (event: unknown) => void,
  ): void {
    this.loadAsync(url, onProgress)
      .then(onLoad)
      .catch(onError);
  }

  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  async loadAsync(url: string, onProgress?: (event: ProgressEvent) => void): Promise<THREE.Group> {
    const response = await fetch(url);
    if (!response.ok) {
      throw new Error(`STEPLoader: Failed to fetch ${url} (${response.status})`);
    }
    const bytes = await response.arrayBuffer();

    // The presigned URL's pathname still ends in the original extension (uploadStorageKey
    // keeps it), so it names the reader. STEP is the default for anything unrecognised, which
    // is what this loader did before it knew other formats existed.
    const format = occtFormatOf(new URL(url, 'http://local').pathname) ?? 'step';
    const glb = await runStepConvert(bytes, { timeoutMs: STEP_VIEWER_TIMEOUT_MS, format });
    if (!glb) {
      // Throwing is what surfaces the message. ModelErrorBoundary catches it and releases
      // the viewport indicator; returning an empty Group would show a blank viewport with
      // no explanation, which is the behaviour this change exists to remove.
      throw new Error('STEPLoader: could not tessellate this file in the browser');
    }

    const gltf = await new GLTFLoader().parseAsync(glb, '');
    // Only a GLB that parsed into something visible is worth keeping. An empty one would freeze
    // today's "nothing to show" as the file's permanent answer.
    if (hasGeometry(gltf.scene)) offerViewerCopy(url, glb);
    return gltf.scene;
  }
}

function hasGeometry(root: THREE.Object3D): boolean {
  let found = false;
  root.traverse((node) => {
    if ((node as THREE.Mesh).isMesh || (node as THREE.Line).isLine || (node as THREE.Points).isPoints) {
      found = true;
    }
  });
  return found;
}
