type CacheEntry<T> = {
  value: T;
  storedAtMs: number;
};

const inflightMap = new Map<string, Promise<unknown>>();
const shortCache = new Map<string, CacheEntry<unknown>>();

/**
 * Coalesces simultaneous requests with the same key so parallel components
 * ask the server once instead of firing duplicate HTTP calls.
 */
export function dedupeRequest<T>(
  key: string,
  loader: () => Promise<T>,
  options?: { ttlMs?: number; bypass?: boolean },
): Promise<T> {
  const ttlMs = Math.max(0, Number(options?.ttlMs ?? 1200));
  const now = Date.now();

  if (!options?.bypass) {
    if (ttlMs > 0) {
      const cached = shortCache.get(key) as CacheEntry<T> | undefined;
      if (cached && now - cached.storedAtMs <= ttlMs) {
        return Promise.resolve(cached.value);
      }
    }
    const existing = inflightMap.get(key) as Promise<T> | undefined;
    if (existing) {
      return existing;
    }
  }

  const promise = Promise.resolve()
    .then(() => loader())
    .then((result) => {
      if (ttlMs > 0) {
        shortCache.set(key, { value: result, storedAtMs: Date.now() });
      }
      return result;
    })
    .finally(() => {
      if (inflightMap.get(key) === promise) {
        inflightMap.delete(key);
      }
    });

  inflightMap.set(key, promise);
  return promise;
}

export function invalidateDedupedRequests(prefix?: string) {
  if (!prefix) {
    inflightMap.clear();
    shortCache.clear();
    return;
  }
  for (const k of inflightMap.keys()) {
    if (k.startsWith(prefix)) inflightMap.delete(k);
  }
  for (const k of shortCache.keys()) {
    if (k.startsWith(prefix)) shortCache.delete(k);
  }
}
