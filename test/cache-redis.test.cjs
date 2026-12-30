"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");

const {
  clearCache,
  getOrLoadCached,
  invalidateCachePrefix,
  isForbiddenCacheKey,
  pingRedisHealth,
  setRedisClientForTest,
} = require("../lib/ttl-cache");

function createFakeRedis() {
  const store = new Map();
  const counters = new Map();
  let nowOffset = 0;

  return {
    advanceTime(ms) {
      nowOffset += ms;
    },
    dumpKeys() {
      return [...store.keys()];
    },
    async ping() {
      return "PONG";
    },
    async mget(...keys) {
      return keys.map((k) => {
        const v = counters.get(k);
        return v !== undefined ? String(v) : null;
      });
    },
    async get(key) {
      const entry = store.get(key);
      if (!entry) return null;
      if (Date.now() + nowOffset >= entry.expiresAt) {
        store.delete(key);
        return null;
      }
      return entry.val;
    },
    async set(key, val, mode, ttlMs) {
      assert.equal(mode, "PX");
      assert.ok(ttlMs >= 1000);
      store.set(key, { val, expiresAt: Date.now() + nowOffset + ttlMs });
      return "OK";
    },
    async del(key) {
      store.delete(key);
      return 1;
    },
    async incr(key) {
      const next = (counters.get(key) || 0) + 1;
      counters.set(key, next);
      return next;
    },
  };
}

test("Redis cache refuses permissions, checkout prices, orders, coupons, and wallets", async () => {
  clearCache();
  const redis = createFakeRedis();
  setRedisClientForTest(redis);

  try {
    assert.equal(isForbiddenCacheKey("workspace:u1:a@b.com"), true);
    assert.equal(isForbiddenCacheKey("settings:app"), true);
    assert.equal(isForbiddenCacheKey("price:lead"), true);
    assert.equal(isForbiddenCacheKey("permission:admin"), true);
    assert.equal(isForbiddenCacheKey("checkout:order1"), true);
    assert.equal(isForbiddenCacheKey("leads:saved:u1"), false);

    let priceCalls = 0;
    const p1 = await getOrLoadCached("price:checkout", 30_000, async () => {
      priceCalls += 1;
      return { price: 100 };
    });
    const p2 = await getOrLoadCached("price:checkout", 30_000, async () => {
      priceCalls += 1;
      return { price: 200 };
    });
    assert.equal(priceCalls, 2);
    assert.equal(p1.price, 100);
    assert.equal(p2.price, 200);

    let rbacCalls = 0;
    await getOrLoadCached("workspace:u1:a@b.com", 20_000, async () => (++rbacCalls));
    await getOrLoadCached("workspace:u1:a@b.com", 20_000, async () => (++rbacCalls));
    assert.equal(rbacCalls, 2);
    assert.equal(redis.dumpKeys().length, 0);
  } finally {
    setRedisClientForTest(null);
    clearCache();
  }
});

test("Redis cache sets PX expiration, isolates users, clears stale entries on invalidation, and falls back when down", async () => {
  clearCache();
  const redis = createFakeRedis();
  setRedisClientForTest(redis);

  try {
    // 1. User A writes; Redis holds serialized entry while User B keeps separate namespace
    let loadA = 0;
    let loadB = 0;
    const a1 = await getOrLoadCached("leads:saved:userA", 10_000, async () => ({
      owner: "userA",
      calls: ++loadA,
    }));
    const b1 = await getOrLoadCached("leads:saved:userB", 10_000, async () => ({
      owner: "userB",
      calls: ++loadB,
    }));
    assert.equal(a1.owner, "userA");
    assert.equal(b1.owner, "userB");

    // Simulate another Node worker clearing ONLY L1 memory; Redis should still serve User A cleanly
    clearCache();
    const aFromRedis = await getOrLoadCached("leads:saved:userA", 10_000, async () => ({
      owner: "userA",
      calls: ++loadA,
    }));
    assert.equal(aFromRedis.calls, 1);

    // 2. Prefix invalidation clears User A without evicting User B
    invalidateCachePrefix("leads:saved:userA");
    await new Promise((r) => setTimeout(r, 10));
    clearCache();
    const aFresh = await getOrLoadCached("leads:saved:userA", 10_000, async () => ({
      owner: "userA",
      calls: ++loadA,
    }));
    const bStillCached = await getOrLoadCached("leads:saved:userB", 10_000, async () => ({
      owner: "userB",
      calls: ++loadB,
    }));
    assert.equal(aFresh.calls, 2);
    assert.equal(bStillCached.calls, 1);

    // 3. TTL expiration triggers clean reload
    redis.advanceTime(15_000);
    clearCache();
    const aExpired = await getOrLoadCached("leads:saved:userA", 10_000, async () => ({
      owner: "userA",
      calls: ++loadA,
    }));
    assert.equal(aExpired.calls, 3);

    const healthOk = await pingRedisHealth();
    assert.equal(healthOk.ok, true);
    assert.equal(healthOk.mode, "redis");

    // 4. Redis connection errors fall back smoothly to memory + loader
    clearCache();
    setRedisClientForTest({
      async ping() { throw new Error("ECONNREFUSED"); },
      async mget() { throw new Error("ECONNREFUSED"); },
      async get() { throw new Error("ECONNREFUSED"); },
      async set() { throw new Error("ECONNREFUSED"); },
      async incr() { throw new Error("ECONNREFUSED"); },
    });
    const fallbackVal = await getOrLoadCached("leads:available", 5000, async () => ["lead-1"]);
    assert.deepEqual(fallbackVal, ["lead-1"]);
    const healthDown = await pingRedisHealth();
    assert.equal(healthDown.ok, false);
    assert.equal(healthDown.mode, "memory-fallback");

    // 5. Lazy ioredis client starting in status="wait" must await connect() before mget/get/set/ping
    clearCache();
    let connectCalls = 0;
    const lazyRedis = {
      status: "wait",
      async connect() {
        connectCalls += 1;
        this.status = "ready";
      },
      async ping() {
        if (this.status !== "ready") throw new Error("Stream isn't writeable and enableOfflineQueue options is false");
        return "PONG";
      },
      async mget(...keys) {
        if (this.status !== "ready") throw new Error("Stream isn't writeable and enableOfflineQueue options is false");
        return keys.map(() => null);
      },
      async get() {
        if (this.status !== "ready") throw new Error("Stream isn't writeable and enableOfflineQueue options is false");
        return null;
      },
      async set() {
        if (this.status !== "ready") throw new Error("Stream isn't writeable and enableOfflineQueue options is false");
        return "OK";
      },
      async incr() {
        if (this.status !== "ready") throw new Error("Stream isn't writeable and enableOfflineQueue options is false");
        return 1;
      },
    };
    setRedisClientForTest(lazyRedis);
    const lazyHealth = await pingRedisHealth();
    assert.equal(lazyHealth.ok, true);
    assert.equal(lazyHealth.mode, "redis");
    assert.equal(connectCalls, 1);
    const lazyVal = await getOrLoadCached("flags:public", 10_000, async () => ({ flags: { ok: true } }));
    assert.deepEqual(lazyVal, { flags: { ok: true } });
    assert.equal(connectCalls, 1, "already ready after initial lazy connect");
  } finally {
    setRedisClientForTest(null);
    clearCache();
  }
});
