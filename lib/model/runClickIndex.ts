import type * as THREE from 'three';
import { attachChunkIndex, type ChunkIndexData } from './clickIndexBuild.ts';
import {
  CHUNK_TRIANGLES,
  MIN_INDEX_TRIANGLES,
  chunkSource,
  getClickIndex,
  planChunks,
  registerClickIndex,
  type ClickIndexChunk,
} from './clickIndex.ts';

/**
 * Builds click indexes (clickIndex.ts) in one worker, one chunk at a time, bigger geometries first,
 * attaching each chunk the moment it arrives so clicks speed up piece by piece. Follows runEdges.ts:
 * never rejects, and every failure degrades to three's own raycast for the chunks it touched.
 * Registered geometries keep their entry (a model reopened from modelCache keeps its index); a later
 * job builds only chunks still pending.
 */

export type ChunkReply = ({ ok: true } & ChunkIndexData) | { ok: false; error: string };

export interface ClickIndexWorker {
  postMessage(message: unknown, transfer: Transferable[]): void;
  onmessage: ((event: { data: ChunkReply }) => void) | null;
  onerror: ((event: { message?: string }) => void) | null;
  onmessageerror: (() => void) | null;
  terminate(): void;
}

function createBrowserWorker(): ClickIndexWorker | null {
  if (typeof Worker === 'undefined') return null;
  try {
    return new Worker(new URL('./clickIndexWorker.ts', import.meta.url)) as unknown as ClickIndexWorker;
  } catch {
    return null;
  }
}

interface QueueItem {
  geometry: THREE.BufferGeometry;
  chunk: ClickIndexChunk;
  triangles: number;
}

export function buildClickIndex(
  geometries: THREE.BufferGeometry[],
  options: {
    createWorker?: () => ClickIndexWorker | null;
    minTriangles?: number;
    chunkTriangles?: number;
  } = {},
): { promise: Promise<void>; cancel(): void } {
  const createWorker = options.createWorker ?? createBrowserWorker;
  const queue: QueueItem[] = [];
  for (const geometry of geometries) {
    try {
      let entry = getClickIndex(geometry);
      if (!entry) {
        const ranges = planChunks(geometry, options.minTriangles ?? MIN_INDEX_TRIANGLES, options.chunkTriangles ?? CHUNK_TRIANGLES);
        if (!ranges) continue;
        entry = registerClickIndex(geometry, ranges);
      }
      for (const chunk of entry.chunks) {
        if (chunk.state === 'pending') queue.push({ geometry, chunk, triangles: entry.triangles });
      }
    } catch (error) {
      console.warn('[click-index] could not plan a model:', error);
      continue;
    }
  }
  // Stable: chunks of one geometry stay in triangle order.
  queue.sort((a, b) => b.triangles - a.triangles);

  const idle = { promise: Promise.resolve(), cancel() {} };
  if (queue.length === 0) return idle;
  const worker = createWorker();
  if (!worker) {
    console.warn('[click-index] no worker; clicks use the plain raycast');
    return idle;
  }

  let current: ClickIndexChunk | null = null;
  let finished = false;
  let resolveDone: () => void = () => {};
  const promise = new Promise<void>((resolve) => {
    resolveDone = resolve;
  });

  const finish = () => {
    if (finished) return;
    finished = true;
    if (current && current.state === 'building') current.state = 'pending';
    current = null;
    worker.terminate();
    resolveDone();
  };

  const next = (): void => {
    if (finished) return;
    let item = queue.shift();
    while (item && item.chunk.state !== 'pending') item = queue.shift(); // another job took it
    if (!item) {
      finish();
      return;
    }
    const chunk = item.chunk;
    chunk.state = 'building';
    current = chunk;
    try {
      const source = chunkSource(item.geometry, chunk);
      const transfer: Transferable[] = [source.positions.buffer];
      if (source.index) transfer.push(source.index.buffer);
      worker.postMessage(source, transfer);
    } catch (error) {
      console.warn('[click-index] could not send a chunk:', error);
      chunk.state = 'failed';
      current = null;
      next();
    }
  };

  worker.onmessage = (event) => {
    const chunk = current;
    if (finished || !chunk) return;
    current = null;
    const reply = event.data;
    if (reply.ok) {
      try {
        chunk.bvh = attachChunkIndex(chunk.view, reply);
        chunk.state = 'built';
      } catch (error) {
        console.warn('[click-index] could not attach a chunk:', error);
        chunk.state = 'failed';
      }
    } else {
      console.warn('[click-index] a chunk failed:', reply.error);
      chunk.state = 'failed';
    }
    next();
  };
  worker.onerror = (event) => {
    console.warn('[click-index] worker died:', event.message);
    finish();
  };
  worker.onmessageerror = () => {
    console.warn('[click-index] worker message error');
    finish();
  };

  next();
  return { promise, cancel: finish };
}
