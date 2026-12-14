/// <reference lib="webworker" />
import { buildChunkIndex, type IndexArray } from './clickIndexBuild.ts';

/**
 * Worker entry for the click index (runClickIndex.ts): one chunk in, its serialised BVH out, with
 * every buffer transferred. Off the main thread because building took 1–7 s at 300 MB and up to
 * 53 s at 1 GB when done on the page.
 */
self.onmessage = (event: MessageEvent<{ positions: Float32Array; index: IndexArray | null }>) => {
  try {
    const { roots, indirectBuffer } = buildChunkIndex(event.data.positions, event.data.index);
    (self as unknown as Worker).postMessage({ ok: true, roots, indirectBuffer }, [...roots, indirectBuffer.buffer]);
  } catch (error) {
    self.postMessage({ ok: false, error: String(error) });
  }
};
