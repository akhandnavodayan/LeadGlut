"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const Module = require("node:module");
const path = require("node:path");
const test = require("node:test");
const ts = require("typescript");
const { clearCache, invalidateCachePrefix, setRedisClientForTest } = require("../lib/ttl-cache");
const { FakeFirestore } = require("./fake-firestore.cjs");

const PROJECT_ROOT = path.resolve(__dirname, "..");

function makeReq(url) {
  return {
    url,
    method: "GET",
    nextUrl: new URL(url),
    headers: new Headers(),
  };
}

function loadTsRoute(relPath, overrides = {}) {
  const cache = new Map();
  function resolveTarget(request, fromDir) {
    if (Object.prototype.hasOwnProperty.call(overrides, request)) return { virtual: request };
    if (request.startsWith(".") || request.startsWith("/")) {
      const base = path.resolve(fromDir, request);
      for (const candidate of [base, `${base}.ts`, `${base}.js`, `${base}.cjs`]) {
        if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
          if (candidate.endsWith("lib/firebase-admin.ts") && overrides["@/firebase-admin"]) {
            return { virtual: "@/firebase-admin" };
          }
          if (candidate.endsWith("lib/mongo-client.js") && overrides["lib/mongo-client"]) {
            return { virtual: "lib/mongo-client" };
          }
          if (candidate.endsWith("lib/api-auth.ts") && overrides["lib/api-auth"]) {
            return { virtual: "lib/api-auth" };
          }
          if (candidate.endsWith(".ts")) return { tsFile: candidate };
          return { real: candidate };
        }
      }
    }
    return { real: require.resolve(request, { paths: [fromDir, PROJECT_ROOT] }) };
  }
  function load(filePath) {
    const abs = path.resolve(PROJECT_ROOT, filePath);
    if (cache.has(abs)) return cache.get(abs).exports;
    const src = fs.readFileSync(abs, "utf8");
    const { outputText } = ts.transpileModule(src, {
      fileName: abs,
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
    });
    const mod = new Module(abs);
    cache.set(abs, mod);
    mod.filename = abs;
    mod.paths = Module._nodeModulePaths(path.dirname(abs));
    new Function("exports", "require", "module", "__filename", "__dirname", outputText)(
      mod.exports,
      (s) => {
        const r = resolveTarget(s, path.dirname(abs));
        if (r.virtual) return overrides[r.virtual];
        if (r.tsFile) return load(r.tsFile);
        return require(r.real);
      },
      mod,
      abs,
      path.dirname(abs),
    );
    return mod.exports;
  }
  return load(relPath);
}

test("discovery status GET caches job lookups in Redis/TTL without invalidating leads:available globally", async () => {
  clearCache();
  const store = new Map();
  const counters = new Map();
  setRedisClientForTest({
    status: "ready",
    async ping() { return "PONG"; },
    async mget(...keys) { return keys.map((k) => (counters.has(k) ? String(counters.get(k)) : null)); },
    async get(k) { return store.has(k) ? store.get(k) : null; },
    async set(k, v) { store.set(k, v); return "OK"; },
    async del(k) { store.delete(k); return 1; },
    async incr(k) { const n = (counters.get(k) || 0) + 1; counters.set(k, n); return n; },
  });

  try {
    const db = new FakeFirestore();
    let findOneCalls = 0;
    const fakeJobId = "a".repeat(64);
    const jobsCol = {
      async findOne(filter) {
        findOneCalls += 1;
        if (filter._id === fakeJobId) {
          return {
            _id: fakeJobId,
            userId: "user-cache-1",
            status: "complete",
            category: "dental",
            city: "Delhi",
            target: 20,
            found: 15,
            saved: 15,
          };
        }
        return null;
      },
    };
    const route = loadTsRoute("app/api/leads/discover/route.ts", {
      "lib/api-auth": { requireUser: async () => ({ uid: "user-cache-1", email: "c@test.com", emailVerified: true }) },
      "@/firebase-admin": { adminServices: () => ({ db }) },
      "lib/mongo-client": {
        isMongoConfigured: () => true,
        tryMongoCollection: async (name) => (name === "discovery_jobs" ? jobsCol : null),
      },
    });

    // Seed unrelated available leads cache entry to confirm GET /api/leads/discover no longer nukes leads:* globally
    const { getOrLoadCached } = require("../lib/ttl-cache");
    let availableLoads = 0;
    await getOrLoadCached("leads:available", 15_000, async () => {
      availableLoads += 1;
      return { leads: [] };
    });

    const req1 = makeReq(`http://localhost/api/leads/discover?jobId=${fakeJobId}`);
    const req2 = makeReq(`http://localhost/api/leads/discover?jobId=${fakeJobId}`);
    const res1 = await route.GET(req1);
    const res2 = await route.GET(req2);
    assert.equal(res1.status, 200);
    assert.equal(res2.status, 200);
    assert.equal(findOneCalls, 1, "repeated poll inside TTL must hit cache rather than Mongo");

    // Verify leads:available remained cached!
    await getOrLoadCached("leads:available", 15_000, async () => {
      availableLoads += 1;
      return { leads: [] };
    });
    assert.equal(availableLoads, 1, "GET /api/leads/discover must not globally wipe leads:available");

    // Invalidation busts cached job immediately
    invalidateCachePrefix("discover:job:user-cache-1");
    await route.GET(makeReq(`http://localhost/api/leads/discover?jobId=${fakeJobId}`));
    assert.equal(findOneCalls, 2);
  } finally {
    setRedisClientForTest(null);
    clearCache();
  }
});

test("outreach queue summary & sequence counts cache repeated countDocuments calls inside short TTL", async () => {
  clearCache();
  const db = new FakeFirestore();
  let waCountCalls = 0;
  let seqCountCalls = 0;

  const makeCountCol = (kind) => ({
    async findOne() { return null; },
    async countDocuments() {
      if (kind === "wa") waCountCalls += 1;
      else seqCountCalls += 1;
      return 3;
    },
    find() {
      return {
        sort() { return this; },
        skip() { return this; },
        limit() { return this; },
        async toArray() { return []; },
      };
    },
  });

  const queueRoute = loadTsRoute("app/api/outreach/queue/route.ts", {
    "lib/api-auth": { requireUser: async () => ({ uid: "user-q-1", email: "q@test.com", emailVerified: true }) },
    "@/firebase-admin": { adminServices: () => ({ db }) },
    "lib/mongo-client": {
      isMongoConfigured: () => true,
      tryMongoCollection: async (name) => makeCountCol(name === "whatsapp_send_jobs" ? "wa" : "other"),
    },
  });

  const seqRoute = loadTsRoute("app/api/sequences/route.ts", {
    "lib/api-auth": { requireUser: async () => ({ uid: "user-q-1", email: "q@test.com", emailVerified: true }) },
    "@/firebase-admin": { adminServices: () => ({ db }) },
    "lib/mongo-client": {
      isMongoConfigured: () => true,
      tryMongoCollection: async () => makeCountCol("seq"),
    },
  });

  const r1 = await queueRoute.GET(makeReq("http://localhost/api/outreach/queue"));
  const r2 = await queueRoute.GET(makeReq("http://localhost/api/outreach/queue"));
  assert.equal(r1.status, 200);
  assert.equal(r2.status, 200);
  assert.equal(waCountCalls, 1, "outreach/queue repeats must coalesce via 4s TTL cache");

  seqCountCalls = 0;
  const s1 = await seqRoute.GET(makeReq("http://localhost/api/sequences"));
  const s2 = await seqRoute.GET(makeReq("http://localhost/api/sequences"));
  assert.equal(s1.status, 200);
  assert.equal(s2.status, 200);
  assert.equal(seqCountCalls, 3, "sequences 3 countDocuments run once across repeated GETs");

  clearCache();
});
