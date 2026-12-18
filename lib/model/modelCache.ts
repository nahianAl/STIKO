/**
 * A bounded LRU over the models useLoader has parsed.
 *
 * Why this exists at all: useLoader caches parsed models through suspend-react with
 * NO lifespan, and this repo never called useLoader.clear() — see the note in
 * lib/model/partTree.ts. Combined with a presigned URL that changed on every call,
 * that produced the worst of both worlds: a cache that never hit, and never freed.
 * Every model opened stayed fully resident — geometries, materials, textures, GPU
 * buffers — for the life of the tab.
 *
 * Task 3 made the cache hit. This makes it bounded. Doing only the first would turn
 * a leak bounded by "files opened" into an unbounded one.
 */

/** Retained source bytes above which the coldest models are dropped. */
export const BUDGET_BYTES = 300 * 1024 * 1024;

/**
 * Never retain fewer than this, whatever the budget says. Two is the floor because
 * A -> B -> A is the exact journey this whole change exists to make instant.
 */
export const MIN_RETAINED = 2;

export interface CacheEntry {
  url: string;
  bytes: number;
  lastUsed: number;
}

/**
 * Decide which entries to evict, most-recently-used first.
 *
 * Eviction is strictly ordered: once the running total exceeds the budget, every
 * colder entry goes too. The alternative — keep any entry that still happens to fit —
 * makes survival depend on file size rather than recency, so a small model opened
 * once long ago outlives a large one opened moments before.
 */
export function selectEvictions(
  entries: CacheEntry[],
  activeUrl: string,
  budgetBytes: number = BUDGET_BYTES,
  minRetained: number = MIN_RETAINED
): string[] {
  const ordered = [...entries].sort((a, b) => {
    // The active model sorts first unconditionally. It is normally the most recently
    // used anyway; pinning it here means a caller that registers out of order, or a
    // clock that has not advanced, still cannot destroy what is on screen.
    if (a.url === activeUrl) return -1;
    if (b.url === activeUrl) return 1;
    return b.lastUsed - a.lastUsed;
  });

  const evict: string[] = [];
  let retained = 0;
  let overBudget = false;

  ordered.forEach((entry, index) => {
    // Coerce defensively: file_size is a Postgres BIGINT, and pg-types parses int8 as
    // a JS STRING (no default numeric parser for OID 20, unlike int4/int2). If a raw
    // DB value ever reaches this function uncoerced, `retained += entry.bytes` would
    // silently become string concatenation — "01048576010485760..." — and the
    // `retained + entry.bytes > budgetBytes` comparison would be true for every entry
    // past minRetained, collapsing the whole budget to ~2 survivors. The real fix is
    // coercing at the API boundary (see app/api/files/route.ts); this is belt-and-braces
    // so a future caller that skips that boundary cannot silently disable the budget.
    const bytes = Number(entry.bytes);
    if (index < minRetained) {
      retained += bytes;
      return;
    }
    if (overBudget || retained + bytes > budgetBytes) {
      overBudget = true;
      evict.push(entry.url);
      return;
    }
    retained += bytes;
  });

  return evict;
}

/** Minimal shape of what a loader hands back. Avoids importing three here. */
interface DisposableNode {
  geometry?: { dispose?: () => void };
  material?: unknown;
}

interface TraversableRoot {
  traverse?: (visit: (node: DisposableNode) => void) => void;
  dispose?: () => void;
}

/**
 * Release the GPU resources held by a loaded model.
 *
 * useLoader.clear() alone is not enough: it drops the suspend-react entry so the
 * JS objects can be collected, but geometries, materials and textures hold GPU
 * allocations that only dispose() frees.
 *
 * Three shapes arrive here, and the dispatch below handles each:
 *   - OBJLoader returns an Object3D, which has traverse()
 *   - STL and PLY return a bare BufferGeometry: dispose(), but no traverse()
 *   - GLTF and Collada return a plain wrapper with NEITHER, so it must be unwrapped
 *     to .scene first. Missing that case frees nothing for GLB, which is the format
 *     every optimized variant is written as.
 */
export function disposeTree(root: unknown): void {
  const node = root as TraversableRoot;

  // Three shapes reach here, and the middle one is easy to miss:
  //   - OBJLoader        -> an Object3D, which has traverse()
  //   - STL / PLY        -> a bare BufferGeometry: dispose() but no traverse()
  //   - GLTF / Collada   -> a plain WRAPPER, { scene, scenes, animations, ... },
  //                         which has NEITHER traverse() NOR dispose()
  //
  // Without the unwrap below, the wrapper takes the early return, calls a dispose()
  // that does not exist, and frees NOTHING — for GLB, which is the format every
  // optimized variant is written as. ModelViewerInner already unwraps `.scene` the
  // same way when it derives the renderable root.
  const wrapped = (node as { scene?: TraversableRoot })?.scene;
  const target = typeof node?.traverse === 'function' ? node : (wrapped ?? node);

  if (typeof target?.traverse !== 'function') {
    target?.dispose?.();
    return;
  }
  target.traverse((child) => {
    child.geometry?.dispose?.();
    const materials = Array.isArray(child.material) ? child.material : [child.material];
    for (const material of materials) {
      if (!material) continue;
      const m = material as Record<string, unknown> & { dispose?: () => void };
      // Textures are separate GPU allocations and are not freed by the material.
      for (const value of Object.values(m)) {
        const maybeTexture = value as { isTexture?: boolean; dispose?: () => void };
        if (maybeTexture?.isTexture) maybeTexture.dispose?.();
      }
      m.dispose?.();
    }
  });
}

export interface RegisterArgs {
  url: string;
  loader: unknown;
  root: unknown;
  bytes: number;
  /**
   * How to drop the entry from useLoader's cache. Injected rather than imported so
   * this module never pulls in @react-three/fiber, which keeps it importable — and
   * therefore testable — under plain `node --test`.
   */
  clearLoaderCache: (loader: unknown, url: string) => void;
}

interface Registered {
  loader: unknown;
  root: unknown;
  bytes: number;
  lastUsed: number;
}

const registry = new Map<string, Registered>();

/**
 * The bytes each url's loader downloaded, from its progress events (noteDownloadedBytes). The viewer's
 * `bytes` is the FILE's size, which for a converted copy is the original's: a big GLB's copy can be a
 * fraction of it, and the budget would evict sooner than it needs to. Spec 2026-12-18-large-glb-copies.
 */
const downloaded = new Map<string, number>();

/** A loader progress event for `url` (ProgressEvent#loaded): keeps the largest byte count seen. */
export function noteDownloadedBytes(url: string, loaded: number): void {
  if (!Number.isFinite(loaded) || loaded <= 0) return;
  if (loaded > (downloaded.get(url) ?? 0)) downloaded.set(url, loaded);
}

/**
 * What the budget counts for `url`: the bytes its loader downloaded, or `fileSize` when it reported none (a
 * loader with no progress events). For an original the two are the same number.
 */
export function cacheBytesFor(url: string, fileSize: number): number {
  return downloaded.get(url) ?? Number(fileSize);
}

/**
 * A monotonic counter, not a clock. Two models registered in the same millisecond
 * must still order deterministically, and Date.now() cannot promise that.
 */
let useCounter = 0;

/**
 * Record a freshly loaded model and evict whatever no longer fits.
 *
 * Safe to call on every render: re-registering a url refreshes its recency in place
 * rather than adding a second entry, and the just-registered url is pinned against
 * eviction, so the model on screen is never disposed out from under itself.
 *
 * Note it DOES replace the stored root/bytes/loader for that url. That is harmless
 * only because the caller re-registers with useLoader's cached value for the same
 * url, which is the same object reference; a caller that passed a genuinely different
 * root would leak the old one's GPU memory.
 */
export function registerModel({ url, loader, root, bytes, clearLoaderCache }: RegisterArgs): void {
  // Coerce here too, not only in selectEvictions: file_size is a BIGINT and pg-types
  // parses it as a string, so a future caller that passes a raw DB value straight
  // through (skipping the Number(...) coercion at the API boundary) must not be able
  // to silently disable the budget by storing a string that concatenates instead of
  // summing.
  registry.set(url, { loader, root, bytes: Number(bytes), lastUsed: ++useCounter });

  const entries: CacheEntry[] = Array.from(registry.entries()).map(([entryUrl, entry]) => ({
    url: entryUrl,
    bytes: entry.bytes,
    lastUsed: entry.lastUsed,
  }));

  for (const victim of selectEvictions(entries, url)) {
    const entry = registry.get(victim);
    if (!entry) continue;
    // Order matters: dispose while we still hold the tree, then drop the cache entry.
    //
    // Disposing is only safe because the victim is never the active model, and
    // partTree's clones — which SHARE geometry with this root — die with the unmount
    // of the model that made them. A victim that was somehow still mounted would go
    // blank rather than error, which is why the active url is pinned in
    // selectEvictions rather than merely sorted to the front.
    disposeTree(entry.root);
    clearLoaderCache(entry.loader, victim);
    registry.delete(victim);
    downloaded.delete(victim);
  }
}

/**
 * Whether `url` loaded and is held here. A url that is NOT registered and still has a useLoader
 * entry holds a failure (or a model that threw before its first commit), which is the only kind
 * of entry the viewer may drop on its own — see forgetFailedModel in ModelViewerInner.
 */
export function isRegisteredModel(url: string): boolean {
  return registry.has(url);
}

/** Test seam. Module state would otherwise leak between test cases. */
export function resetModelCacheForTests(): void {
  registry.clear();
  downloaded.clear();
  useCounter = 0;
}
