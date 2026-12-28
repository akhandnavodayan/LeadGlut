"use strict";

const MAX_CACHE_ENTRIES = 500;
const store = globalThis.__leadglutTtlCacheStore || new Map();
const inFlight = globalThis.__leadglutTtlCacheInFlight || new Map();
globalThis.__leadglutTtlCacheStore = store;
globalThis.__leadglutTtlCacheInFlight = inFlight;

function evictExpiredAndOverflow(now = Date.now()) {
  for (const [key, entry] of store.entries()) {
    if (entry.expiresAt <= now) {
      store.delete(key);
    }
  }
  while (store.size > MAX_CACHE_ENTRIES) {
    const oldestKey = store.keys().next().value;
    if (!oldestKey) break;
    store.delete(oldestKey);
  }
}

function getCachedValue(key, now = Date.now()) {
  const entry = store.get(key);
  if (!entry) return undefined;
  if (entry.expiresAt <= now) {
    store.delete(key);
    return undefined;
  }
  return entry.value;
}

function setCachedValue(key, value, ttlMs = 30_000, now = Date.now()) {
  if (!ttlMs || ttlMs <= 0) return value;
  store.set(key, { value, expiresAt: now + ttlMs });
  if (store.size > MAX_CACHE_ENTRIES) {
    evictExpiredAndOverflow(now);
  }
  return value;
}

async function getOrLoadCached(key, ttlMs, loader) {
  const cached = getCachedValue(key);
  if (cached !== undefined) {
    return cached;
  }

  const pending = inFlight.get(key);
  if (pending) {
    return pending;
  }

  const promise = Promise.resolve()
    .then(() => loader())
    .then((result) => {
      setCachedValue(key, result, ttlMs);
      return result;
    })
    .finally(() => {
      inFlight.delete(key);
    });

  inFlight.set(key, promise);
  return promise;
}

function invalidateCacheKey(key) {
  store.delete(key);
}

function invalidateCachePrefix(prefix) {
  for (const key of store.keys()) {
    if (key.startsWith(prefix)) {
      store.delete(key);
    }
  }
}

function clearCache() {
  store.clear();
  inFlight.clear();
}

module.exports = {
  clearCache,
  getCachedValue,
  getOrLoadCached,
  invalidateCacheKey,
  invalidateCachePrefix,
  setCachedValue,
};
