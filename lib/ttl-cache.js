"use strict";

const { logger } = require("./structured-logger");

const MAX_CACHE_ENTRIES = 500;
const REDIS_MAX_ENTRY_BYTES = 1_048_576;
const REDIS_DOWN_COOLDOWN_MS = 15_000;
const MIN_TTL_MS = 1000;
const MAX_TTL_MS = 60 * 60 * 1000;

// Checklist security guardrail: never cache permissions, checkout prices, orders, coupons, or wallets.
const FORBIDDEN_CACHE_PREFIXES = [
  "workspace:",
  "permission:",
  "permissions:",
  "rbac:",
  "price:",
  "pricing:",
  "checkout:",
  "order:",
  "wallet:",
  "coupon:",
  "billing:",
  "settings:app",
];

function getGlobalCacheState() {
  if (!globalThis.__leadglutCacheState) {
    globalThis.__leadglutCacheState = {
      store: new Map(),
      staleStore: new Map(),
      inFlight: new Map(),
      redisClient: null,
      redisConnectPromise: null,
      redisUrl: "",
      redisDownUntil: 0,
      testRedisClient: null,
      versions: new Map(),
    };
  }
  return globalThis.__leadglutCacheState;
}

function isForbiddenCacheKey(key) {
  const normalized = String(key || "").trim().toLowerCase();
  if (!normalized) return true;
  return FORBIDDEN_CACHE_PREFIXES.some(
    (prefix) => normalized === prefix.replace(/:$/, "") || normalized.startsWith(prefix),
  );
}

function clampTtlMs(ttlMs) {
  const numeric = Number(ttlMs);
  if (!Number.isFinite(numeric) || numeric <= 0) return 30_000;
  return Math.max(MIN_TTL_MS, Math.min(MAX_TTL_MS, Math.round(numeric)));
}

function parseScopes(key) {
  const parts = String(key || "").split(":").filter(Boolean);
  const root = parts[0] || "default";
  const prefix =
    parts.length >= 3 &&
    ((parts[0] === "leads" && parts[1] === "saved") ||
      (parts[0] === "discover" && (parts[1] === "job" || parts[1] === "latest")) ||
      (parts[0] === "outreach" && parts[1] === "queue") ||
      (parts[0] === "sequences" && parts[1] === "list"))
      ? parts.slice(0, 3).join(":")
      : parts.slice(0, 2).join(":") || root;
  return { root, prefix };
}

function evictExpiredAndOverflow(now = Date.now()) {
  const { store } = getGlobalCacheState();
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

function getRedisClient() {
  const state = getGlobalCacheState();
  if (state.testRedisClient) return state.testRedisClient;

  const url = typeof process.env.REDIS_URL === "string" ? process.env.REDIS_URL.trim() : "";
  if (!url) return null;
  if (state.redisDownUntil && Date.now() < state.redisDownUntil) return null;

  if (state.redisClient && state.redisUrl !== url) {
    try {
      state.redisClient.disconnect();
    } catch {
      // Ignore cleanup errors
    }
    state.redisClient = null;
  }

  if (!state.redisClient) {
    let RedisCtor;
    try {
      RedisCtor = require("ioredis");
    } catch {
      return null;
    }
    state.redisUrl = url;
    const client = new RedisCtor(url, {
      lazyConnect: true,
      connectTimeout: 500,
      commandTimeout: 400,
      maxRetriesPerRequest: 1,
      enableOfflineQueue: false,
      retryStrategy: () => null,
    });
    client.on("error", (err) => {
      const now = Date.now();
      if (!state.redisDownUntil || now >= state.redisDownUntil) {
        logger.warn("cache.redis_unavailable", { error: err?.message || "Redis error" });
      }
      state.redisDownUntil = now + REDIS_DOWN_COOLDOWN_MS;
    });
    client.on("ready", () => {
      state.redisDownUntil = 0;
    });
    state.redisConnectPromise = null;
    state.redisClient = client;
  }

  return state.redisClient;
}

async function ensureRedisConnected(client) {
  if (!client) return false;
  if (typeof client.connect !== "function") return true;
  if (client.status === "ready" || client.status === "connect") return true;
  const state = getGlobalCacheState();
  if (state.redisDownUntil && Date.now() < state.redisDownUntil) return false;

  if (!state.redisConnectPromise) {
    state.redisConnectPromise = (async () => {
      try {
        if (client.status === "wait") {
          await client.connect();
        }
        const ok = client.status === "ready" || client.status === "connect";
        if (ok) state.redisDownUntil = 0;
        return ok;
      } catch (err) {
        state.redisDownUntil = Date.now() + REDIS_DOWN_COOLDOWN_MS;
        if (state.redisClient === client) {
          try {
            client.disconnect();
          } catch {
            // Ignore cleanup errors
          }
          state.redisClient = null;
        }
        throw err;
      } finally {
        state.redisConnectPromise = null;
      }
    })();
  }
  return state.redisConnectPromise;
}

async function resolveRedisPhysicalKey(client, key) {
  const { root, prefix } = parseScopes(key);
  const verKeys = root === prefix ? [`leadglut:v:${root}`] : [`leadglut:v:${root}`, `leadglut:v:${prefix}`];
  const values = await client.mget(...verKeys);
  const v0 = values?.[0] || "0";
  const v1 = values?.[1] || "0";
  return `leadglut:d:${v0}:${v1}:${key}`;
}

function getCachedValue(key, now = Date.now()) {
  if (isForbiddenCacheKey(key)) return undefined;
  const { store } = getGlobalCacheState();
  const entry = store.get(key);
  if (!entry) return undefined;
  if (entry.expiresAt <= now) {
    store.delete(key);
    return undefined;
  }
  return entry.value;
}

function setCachedValue(key, value, ttlMs = 30_000, now = Date.now()) {
  if (isForbiddenCacheKey(key)) return value;
  const boundedTtl = clampTtlMs(ttlMs);
  const { store } = getGlobalCacheState();
  store.set(key, { value, expiresAt: now + boundedTtl });
  if (store.size > MAX_CACHE_ENTRIES) {
    evictExpiredAndOverflow(now);
  }
  return value;
}

async function getOrLoadCached(key, ttlMs, loader, options = {}) {
  if (isForbiddenCacheKey(key)) {
    return loader();
  }

  const boundedTtl = clampTtlMs(ttlMs);
  const staleFallbackMs = Math.max(0, Math.min(24 * 60 * 60 * 1000, Number(options?.staleWhileErrorMs || 0)));
  const localHit = getCachedValue(key);
  if (localHit !== undefined) {
    return localHit;
  }

  const state = getGlobalCacheState();
  const staleStore = state.staleStore || (state.staleStore = new Map());
  const { inFlight } = state;
  const pending = inFlight.get(key);
  if (pending) {
    return pending;
  }

  const promise = (async () => {
    const client = getRedisClient();
    let physicalKey = null;

    if (client) {
      try {
        if (await ensureRedisConnected(client)) {
          physicalKey = await resolveRedisPhysicalKey(client, key);
          const raw = await client.get(physicalKey);
          if (typeof raw === "string") {
            const parsed = JSON.parse(raw);
            setCachedValue(key, parsed, boundedTtl);
            if (staleFallbackMs > 0) {
              staleStore.set(key, { value: parsed, expiresAt: Date.now() + staleFallbackMs });
            }
            return parsed;
          }
        }
      } catch (err) {
        getGlobalCacheState().redisDownUntil = Date.now() + REDIS_DOWN_COOLDOWN_MS;
        logger.warn("cache.redis_read_fallback", { error: err?.message || "Redis read failed" });
        physicalKey = null;
      }
    }

    let result;
    try {
      result = await loader();
    } catch (loadError) {
      if (staleFallbackMs > 0) {
        const staleEntry = staleStore.get(key);
        if (staleEntry && staleEntry.expiresAt > Date.now()) {
          setCachedValue(key, staleEntry.value, Math.min(boundedTtl, 5_000));
          return staleEntry.value;
        }
        if (client) {
          try {
            if (await ensureRedisConnected(client)) {
              const staleRedisKey = `${physicalKey || (await resolveRedisPhysicalKey(client, key))}:stale`;
              const rawStale = await client.get(staleRedisKey);
              if (typeof rawStale === "string") {
                const parsedStale = JSON.parse(rawStale);
                setCachedValue(key, parsedStale, Math.min(boundedTtl, 5_000));
                return parsedStale;
              }
            }
          } catch {
            // Fall through and rethrow original error
          }
        }
      }
      throw loadError;
    }

    setCachedValue(key, result, boundedTtl);
    if (staleFallbackMs > 0 && result !== undefined) {
      staleStore.set(key, { value: result, expiresAt: Date.now() + staleFallbackMs });
      while (staleStore.size > MAX_CACHE_ENTRIES) {
        const oldestKey = staleStore.keys().next().value;
        if (!oldestKey) break;
        staleStore.delete(oldestKey);
      }
    }

    if (client && result !== undefined) {
      try {
        if (await ensureRedisConnected(client)) {
          const writeKey = physicalKey || (await resolveRedisPhysicalKey(client, key));
          const encoded = JSON.stringify(result);
          if (encoded !== undefined && encoded.length <= REDIS_MAX_ENTRY_BYTES) {
            await client.set(writeKey, encoded, "PX", boundedTtl);
            if (staleFallbackMs > boundedTtl) {
              await client.set(`${writeKey}:stale`, encoded, "PX", staleFallbackMs);
            }
          }
        }
      } catch {
        // Best-effort cache populate; never fail caller
      }
    }

    return result;
  })().finally(() => {
    inFlight.delete(key);
  });

  inFlight.set(key, promise);
  return promise;
}

function bumpRedisNamespaceAsync(namespace) {
  const client = getRedisClient();
  if (!client || !namespace) return;
  const verKey = `leadglut:v:${namespace}`;
  void ensureRedisConnected(client)
    .then((ready) => (ready ? client.incr(verKey) : undefined))
    .catch(() => undefined);
}

function invalidateCacheKey(key) {
  const { store, staleStore } = getGlobalCacheState();
  store.delete(key);
  staleStore?.delete(key);
  const client = getRedisClient();
  if (client) {
    void ensureRedisConnected(client)
      .then((ready) => (ready ? resolveRedisPhysicalKey(client, key).then((physicalKey) => client.del(physicalKey)) : undefined))
      .catch(() => undefined);
  }
}

function invalidateCachePrefix(prefix) {
  const { store, staleStore } = getGlobalCacheState();
  const normalizedPrefix = String(prefix || "");
  const prefixesToClear = [normalizedPrefix];
  if (normalizedPrefix.startsWith("leads:saved:")) {
    const uidPart = normalizedPrefix.slice("leads:saved:".length).replace(/:+$/, "");
    if (uidPart) {
      prefixesToClear.push(`analytics-view:${uidPart}`, `alerts-view:${uidPart}`);
    }
  }
  for (const activePrefix of prefixesToClear) {
    for (const key of store.keys()) {
      if (key.startsWith(activePrefix)) {
        store.delete(key);
      }
    }
    if (staleStore) {
      for (const key of staleStore.keys()) {
        if (key.startsWith(activePrefix)) {
          staleStore.delete(key);
        }
      }
    }
    const cleanNs = activePrefix.replace(/:+$/, "");
    if (cleanNs) {
      bumpRedisNamespaceAsync(cleanNs);
    }
  }
}

function clearCache() {
  const state = getGlobalCacheState();
  state.store.clear();
  state.staleStore?.clear();
  state.inFlight.clear();
  state.redisDownUntil = 0;
}

async function pingRedisHealth() {
  const state = getGlobalCacheState();
  const url = typeof process.env.REDIS_URL === "string" ? process.env.REDIS_URL.trim() : "";
  if (!url && !state.testRedisClient) {
    return { configured: false, ok: false, mode: "memory" };
  }
  const client = getRedisClient();
  if (!client) {
    return { configured: true, ok: false, mode: "memory-fallback" };
  }
  const startedAt = Date.now();
  try {
    const ready = await ensureRedisConnected(client);
    if (!ready) {
      return {
        configured: true,
        ok: false,
        mode: "memory-fallback",
        latencyMs: Date.now() - startedAt,
        error: "Redis client is not connected",
      };
    }
    const pong = await client.ping();
    return {
      configured: true,
      ok: String(pong).toUpperCase() === "PONG",
      mode: "redis",
      latencyMs: Date.now() - startedAt,
    };
  } catch (err) {
    return {
      configured: true,
      ok: false,
      mode: "memory-fallback",
      latencyMs: Date.now() - startedAt,
      error: err?.message || "Redis ping failed",
    };
  }
}

function setRedisClientForTest(client) {
  const state = getGlobalCacheState();
  state.testRedisClient = client || null;
  state.redisConnectPromise = null;
  state.redisDownUntil = 0;
}

module.exports = {
  clearCache,
  getCachedValue,
  getOrLoadCached,
  invalidateCacheKey,
  invalidateCachePrefix,
  isForbiddenCacheKey,
  pingRedisHealth,
  setCachedValue,
  setRedisClientForTest,
};
