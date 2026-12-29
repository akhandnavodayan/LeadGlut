"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const Module = require("node:module");
const path = require("node:path");
const test = require("node:test");
const ts = require("typescript");
const { NextRequest } = require("next/server.js");

const { MAX_LIST_PAGE_SIZE, paginateItems, parsePaginationParams } = require("../lib/pagination");
const { FakeFirestore } = require("./fake-firestore.cjs");
const { clearCache } = require("../lib/ttl-cache");

const PROJECT_ROOT = path.resolve(__dirname, "..");

function createTsHarness(overrides = {}) {
  const cache = new Map();

  function resolveTarget(request, fromDir) {
    if (Object.prototype.hasOwnProperty.call(overrides, request)) {
      return { virtual: request };
    }
    if (request === "next/server") {
      return { real: require.resolve("next/server.js", { paths: [PROJECT_ROOT] }) };
    }
    if (request.startsWith(".") || request.startsWith("/")) {
      const base = path.resolve(fromDir, request);
      for (const candidate of [
        base,
        `${base}.ts`,
        `${base}.tsx`,
        `${base}.js`,
        `${base}.cjs`,
      ]) {
        if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
          if (candidate.endsWith("lib/firebase-admin.ts") && overrides["@/firebase-admin"]) {
            return { virtual: "@/firebase-admin" };
          }
          if (candidate.endsWith("lib/mongo-client.js") && overrides["lib/mongo-client"]) {
            return { virtual: "lib/mongo-client" };
          }
          if (candidate.endsWith("lib/two-factor.js")) return { real: candidate };
          if (candidate.endsWith(".ts") || candidate.endsWith(".tsx")) return { tsFile: candidate };
          return { real: candidate };
        }
      }
    }
    return { real: require.resolve(request, { paths: [fromDir, PROJECT_ROOT] }) };
  }

  function loadModule(filePath) {
    const resolvedPath = path.resolve(PROJECT_ROOT, filePath);
    if (cache.has(resolvedPath)) return cache.get(resolvedPath).exports;

    const source = fs.readFileSync(resolvedPath, "utf8");
    const { outputText } = ts.transpileModule(source, {
      fileName: resolvedPath,
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2022,
        esModuleInterop: true,
        isolatedModules: true,
      },
    });
    const mod = new Module(resolvedPath);
    cache.set(resolvedPath, mod);
    mod.filename = resolvedPath;
    mod.paths = Module._nodeModulePaths(path.dirname(resolvedPath));

    const localRequire = (specifier) => {
      const resolved = resolveTarget(specifier, path.dirname(resolvedPath));
      if (resolved.virtual) return overrides[resolved.virtual];
      if (resolved.tsFile) return loadModule(resolved.tsFile);
      return require(resolved.real);
    };

    const fn = new Function("exports", "require", "module", "__filename", "__dirname", outputText);
    fn(mod.exports, localRequire, mod, resolvedPath, path.dirname(resolvedPath));
    return mod.exports;
  }

  return { loadModule };
}

test("parsePaginationParams and paginateItems clamp oversized limits cleanly at server MAX_LIST_PAGE_SIZE", () => {
  assert.equal(MAX_LIST_PAGE_SIZE, 100);
  const parsed = parsePaginationParams(new URLSearchParams("page=2&limit=99999&q=dental"), {
    defaultLimit: 50,
    maxLimit: 100,
  });
  assert.equal(parsed.page, 2);
  assert.equal(parsed.limit, 100);
  assert.equal(parsed.offset, 100);
  assert.equal(parsed.q, "dental");

  const rows = Array.from({ length: 135 }, (_, i) => ({ id: `row-${i + 1}` }));
  const page1 = paginateItems(rows, { page: 1, limit: 99999, maxLimit: 100 });
  assert.equal(page1.items.length, 100);
  assert.equal(page1.pagination.total, 135);
  assert.equal(page1.pagination.totalPages, 2);
  assert.equal(page1.pagination.hasMore, true);

  const page2 = paginateItems(rows, { page: 2, limit: 100, maxLimit: 100 });
  assert.equal(page2.items.length, 35);
  assert.equal(page2.pagination.hasMore, false);
});

test("GET /api/leads enforces server max page size (100) and supports search/category filtering", async () => {
  const prevMongo = process.env.MONGODB_URI;
  delete process.env.MONGODB_URI;
  clearCache();

  try {
    const db = new FakeFirestore();
    for (let i = 1; i <= 125; i += 1) {
      db.seed(`leads/lead-${i}`, {
        status: "available",
        businessName: i <= 60 ? `Dental Clinic ${i}` : `Salon Studio ${i}`,
        category: i <= 60 ? "Dentist" : "Salon",
        city: "Lucknow",
        phone: `+919800000${String(i).padStart(3, "0")}`,
      });
    }

    const auth = {
      async verifyIdToken() {
        return {
          uid: "user-1",
          email: "user1@example.com",
          email_verified: true,
          name: "User One",
        };
      },
      async getUser() {
        return { uid: "user-1", email: "user1@example.com", disabled: false };
      },
    };

    const harness = createTsHarness({
      "@/firebase-admin": { adminServices: () => ({ db, auth }) },
    });
    const leadsRoute = harness.loadModule("app/api/leads/route.ts");

    const res1 = await leadsRoute.GET(
      new NextRequest("http://localhost/api/leads?page=1&limit=5000", {
        headers: { authorization: "Bearer tok" },
      }),
    );
    assert.equal(res1.status, 200);
    const body1 = await res1.json();
    assert.equal(body1.leads.length, 100);
    assert.equal(body1.pagination.limit, 100);
    assert.equal(body1.pagination.total, 125);
    assert.equal(body1.pagination.hasMore, true);

    const resFiltered = await leadsRoute.GET(
      new NextRequest("http://localhost/api/leads?category=dentist&limit=25&page=1", {
        headers: { authorization: "Bearer tok" },
      }),
    );
    const filteredBody = await resFiltered.json();
    assert.equal(filteredBody.leads.length, 25);
    assert.equal(filteredBody.pagination.total, 60);
    assert.equal(filteredBody.pagination.totalPages, 3);
  } finally {
    if (prevMongo !== undefined) process.env.MONGODB_URI = prevMongo;
    else delete process.env.MONGODB_URI;
  }
});

test("Admin GET dashboard and push broadcast eliminate N+1 loops (constant query count vs user count)", async () => {
  const prevMongo = process.env.MONGODB_URI;
  const prevAdminEmails = process.env.ADMIN_EMAILS;
  delete process.env.MONGODB_URI;
  process.env.ADMIN_EMAILS = "admin@example.com";
  clearCache();

  try {
    const db = new FakeFirestore();
    const userCount = 35;
    for (let i = 1; i <= userCount; i += 1) {
      db.seed(`users/u-${i}`, {
        uid: `u-${i}`,
        email: `u${i}@example.com`,
        walletBalance: 50,
        walletBalancePaise: 5000,
      });
      db.seed(`users/u-${i}/transactions/tx-${i}`, {
        uid: `u-${i}`,
        type: "topup",
        amount: 100,
        createdAt: new Date(),
      });
      db.seed(`users/u-${i}/ledger/led-${i}`, {
        uid: `u-${i}`,
        type: "lead_purchase",
        amount: -1,
        amountPaise: -100,
        createdAt: new Date(),
      });
      db.seed(`users/u-${i}/pushTokens/tok-${i}`, {
        token: `fcm-tok-${i}`,
      });
    }

    let queryCalls = 0;
    let collectionGroupCalls = 0;
    const countedDb = new Proxy(db, {
      get(target, prop) {
        if (prop === "collection") {
          return (name) => {
            queryCalls += 1;
            return target.collection(name);
          };
        }
        if (prop === "collectionGroup") {
          return (subName) => {
            collectionGroupCalls += 1;
            return {
              limit(max) {
                return {
                  async get() {
                    const docs = [];
                    const needle = `/${subName}/`;
                    for (const [docPath, data] of target.records.entries()) {
                      if (docPath.includes(needle)) {
                        docs.push({
                          id: docPath.split("/").at(-1),
                          ref: { path: docPath },
                          data: () => structuredClone(data),
                          get: (field) => data?.[field],
                        });
                      }
                    }
                    return { docs: docs.slice(0, max), size: docs.length, empty: docs.length === 0 };
                  },
                };
              },
            };
          };
        }
        const orig = Reflect.get(target, prop);
        return typeof orig === "function" ? orig.bind(target) : orig;
      },
    });

    let pushTokensSentCount = 0;
    const auth = {
      async verifyIdToken() {
        return {
          uid: "admin-1",
          email: "admin@example.com",
          email_verified: true,
          name: "Admin",
        };
      },
      async getUser() {
        return { uid: "admin-1", email: "admin@example.com", disabled: false };
      },
      async listUsers() {
        return { users: [] };
      },
    };
    const messaging = {
      async sendEachForMulticast(payload) {
        pushTokensSentCount = payload.tokens.length;
        return { successCount: payload.tokens.length, failureCount: 0 };
      },
    };

    const harness = createTsHarness({
      "@/firebase-admin": { adminServices: () => ({ db: countedDb, auth, messaging }) },
    });
    const adminRoute = harness.loadModule("app/api/admin/route.ts");

    // 1. Admin GET across 35 users stays strictly O(1) queries (no 2*N = 70 per-user ledger/tx queries)
    const getRes = await adminRoute.GET(
      new NextRequest("http://localhost/api/admin?limit=20&page=1", {
        headers: { authorization: "Bearer admintok" },
      }),
    );
    assert.equal(getRes.status, 200);
    const getBody = await getRes.json();
    assert.equal(getBody.users.length, 20);
    assert.equal(getBody.pagination.users.total, userCount);
    assert.ok(queryCalls < 15, `Expected constant query count, got ${queryCalls} queries for ${userCount} users`);
    assert.equal(collectionGroupCalls, 2);

    // 2. Push notification broadcast across 35 users uses 1 collectionGroup query instead of 1+35=36 queries
    queryCalls = 0;
    collectionGroupCalls = 0;
    const pushRes = await adminRoute.POST(
      new NextRequest("http://localhost/api/admin", {
        method: "POST",
        headers: {
          authorization: "Bearer admintok",
          "content-type": "application/json",
        },
        body: JSON.stringify({
          action: "sendPushNotification",
          title: "New Leads",
          body: "Fresh leads ready",
        }),
      }),
    );
    assert.equal(pushRes.status, 200);
    assert.equal(pushTokensSentCount, userCount);
    assert.equal(collectionGroupCalls, 1);
    assert.equal(queryCalls, 0);
  } finally {
    if (prevMongo !== undefined) process.env.MONGODB_URI = prevMongo;
    else delete process.env.MONGODB_URI;
    if (prevAdminEmails !== undefined) process.env.ADMIN_EMAILS = prevAdminEmails;
    else delete process.env.ADMIN_EMAILS;
  }
});

test("every list API endpoint imports and applies server-side pagination caps", () => {
  for (const relPath of [
    "app/api/leads/route.ts",
    "app/api/admin/route.ts",
    "app/api/errors/route.ts",
    "app/api/templates/route.ts",
    "app/api/sequences/route.ts",
    "app/api/team/route.ts",
    "app/api/outreach/queue/route.ts",
    "app/api/wallet/initialize/route.ts",
  ]) {
    const src = fs.readFileSync(path.join(PROJECT_ROOT, relPath), "utf8");
    assert.match(src, /parsePaginationParams\(/, `${relPath} must enforce server-side pagination caps`);
  }
});
