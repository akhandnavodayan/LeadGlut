"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const Module = require("node:module");
const path = require("node:path");
const test = require("node:test");
const ts = require("typescript");
const { NextRequest } = require("next/server.js");
const { FakeFirestore } = require("./fake-firestore.cjs");
const { getManualUpiConfig, getPaymentsProvider } = require("../lib/payment-provider");
const {
  decideManualUpiRequest,
  listAdminManualUpiRequests,
  listUserManualUpiRequests,
  normalizeManualUtr,
  submitManualUpiRequest,
} = require("../lib/manual-upi-store");

const PROJECT_ROOT = path.resolve(__dirname, "..");

function createFakeMongoHarness() {
  const collections = new Map();

  function colMap(name) {
    if (!collections.has(name)) collections.set(name, new Map());
    return collections.get(name);
  }

  function matches(doc, filter = {}) {
    if (!doc) return false;
    for (const [key, cond] of Object.entries(filter || {})) {
      if (key === "$and") {
        if (!Array.isArray(cond) || !cond.every((sub) => matches(doc, sub))) return false;
        continue;
      }
      if (key === "$or") {
        if (!Array.isArray(cond) || !cond.some((sub) => matches(doc, sub))) return false;
        continue;
      }
      const val = doc[key];
      if (cond instanceof RegExp) {
        if (!cond.test(String(val || ""))) return false;
      } else if (cond && typeof cond === "object" && !Array.isArray(cond) && !(cond instanceof Date)) {
        if ("$ne" in cond && val === cond.$ne) return false;
        if ("$exists" in cond && Boolean(val !== undefined) !== cond.$exists) return false;
        if ("$in" in cond && !cond.$in.includes(val)) return false;
      } else if (val !== cond) {
        return false;
      }
    }
    return true;
  }

  function applyUpdate(doc, update = {}) {
    const next = structuredClone(doc);
    if (update.$inc) {
      for (const [k, delta] of Object.entries(update.$inc)) {
        next[k] = Number(next[k] ?? 0) + Number(delta);
      }
    }
    if (update.$set) {
      Object.assign(next, structuredClone(update.$set));
    }
    if (update.$unset) {
      for (const k of Object.keys(update.$unset)) delete next[k];
    }
    return next;
  }

  function getCollection(name) {
    const map = colMap(name);
    return {
      async findOne(filter = {}) {
        for (const doc of map.values()) {
          if (matches(doc, filter)) return structuredClone(doc);
        }
        return null;
      },
      async countDocuments(filter = {}) {
        let count = 0;
        for (const doc of map.values()) {
          if (matches(doc, filter)) count += 1;
        }
        return count;
      },
      async insertOne(doc) {
        const id = String(doc._id || doc.id);
        if (map.has(id)) {
          const err = new Error("E11000 duplicate _id");
          err.code = 11000;
          throw err;
        }
        if (name === "manual_upi_requests") {
          for (const existing of map.values()) {
            if (existing.utr === doc.utr) {
              const err = new Error("E11000 duplicate utr");
              err.code = 11000;
              throw err;
            }
          }
        }
        map.set(id, structuredClone({ ...doc, _id: id }));
        return { insertedId: id };
      },
      async updateOne(filter, update, opts = {}) {
        for (const [id, doc] of map.entries()) {
          if (matches(doc, filter)) {
            map.set(id, applyUpdate(doc, update));
            return { matchedCount: 1, modifiedCount: 1 };
          }
        }
        if (opts.upsert) {
          const id = String(filter._id || `${filter.uid || "u"}:${filter.canonicalKey || Date.now()}`);
          const seed = { _id: id, ...(update.$setOnInsert || {}) };
          map.set(id, applyUpdate(seed, update));
          return { matchedCount: 0, modifiedCount: 0, upsertedCount: 1 };
        }
        return { matchedCount: 0, modifiedCount: 0 };
      },
      async findOneAndUpdate(filter, update, opts = {}) {
        for (const [id, doc] of map.entries()) {
          if (matches(doc, filter)) {
            const before = structuredClone(doc);
            const after = applyUpdate(doc, update);
            map.set(id, after);
            return opts.returnDocument === "before" ? before : structuredClone(after);
          }
        }
        return null;
      },
      async deleteOne(filter) {
        for (const [id, doc] of map.entries()) {
          if (matches(doc, filter)) {
            map.delete(id);
            return { deletedCount: 1 };
          }
        }
        return { deletedCount: 0 };
      },
      find(filter = {}) {
        let items = [];
        for (const doc of map.values()) {
          if (matches(doc, filter)) items.push(structuredClone(doc));
        }
        return {
          sort(spec = {}) {
            const [k, dir] = Object.entries(spec)[0] || [];
            if (k) {
              items.sort((a, b) => {
                const va = a[k] instanceof Date ? a[k].getTime() : new Date(a[k] || 0).getTime() || Number(a[k] || 0);
                const vb = b[k] instanceof Date ? b[k].getTime() : new Date(b[k] || 0).getTime() || Number(b[k] || 0);
                return dir < 0 ? vb - va : va - vb;
              });
            }
            return this;
          },
          limit(n) {
            items = items.slice(0, n);
            return this;
          },
          async toArray() {
            return items;
          },
        };
      },
    };
  }

  return { collections, colMap, getCollection };
}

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
        path.join(base, "index.ts"),
        path.join(base, "index.js"),
      ]) {
        if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
          if (candidate.endsWith("lib/firebase-admin.ts") && overrides["@/firebase-admin"]) {
            return { virtual: "@/firebase-admin" };
          }
          if (candidate.endsWith("lib/mongo-client.js") && overrides["lib/mongo-client"]) {
            return { virtual: "lib/mongo-client" };
          }
          if (candidate.endsWith(".ts") || candidate.endsWith(".tsx")) {
            return { tsFile: candidate };
          }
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
    const compiled = new Function("exports", "require", "module", "__filename", "__dirname", outputText);
    compiled(mod.exports, localRequire, mod, resolvedPath, path.dirname(resolvedPath));
    return mod.exports;
  }

  return { loadModule };
}

test("payment-provider config switches cleanly and never hardcodes personal UPI IDs", () => {
  assert.equal(getPaymentsProvider({}), "manual_upi");
  assert.equal(getPaymentsProvider({ PAYMENTS_PROVIDER: "razorpay" }), "razorpay");
  assert.equal(getPaymentsProvider({ PAYMENTS_PROVIDER: "cashfree_test" }), "cashfree_test");
  assert.equal(getPaymentsProvider({ PAYMENTS_PROVIDER: "cashfree_prod" }), "cashfree_prod");
  assert.equal(getPaymentsProvider({ PAYMENTS_PROVIDER: "manual_upi" }), "manual_upi");
  assert.equal(getPaymentsProvider({ NEXT_PUBLIC_MANUAL_UPI_ENABLED: "true" }), "manual_upi");

  const missingUpi = getManualUpiConfig({ PAYMENTS_PROVIDER: "manual_upi" });
  assert.equal(missingUpi.enabled, true);
  assert.equal(missingUpi.configured, false);
  assert.equal(missingUpi.upiId, "");

  const configured = getManualUpiConfig({
    PAYMENTS_PROVIDER: "manual_upi",
    NEXT_PUBLIC_MANUAL_UPI_ID: "merchant@ybl",
    NEXT_PUBLIC_MANUAL_UPI_NAME: "LeadGlut",
  });
  assert.equal(configured.enabled, true);
  assert.equal(configured.configured, true);
  assert.equal(configured.upiId, "merchant@ybl");
  assert.equal(configured.payeeName, "LeadGlut");

  assert.throws(() => normalizeManualUtr("12345"), /12 numeric digits/i);
  assert.throws(() => normalizeManualUtr("41234567890A"), /12 numeric digits/i);
  assert.throws(() => normalizeManualUtr("4123 4567 8901"), /12 numeric digits/i);
  assert.equal(normalizeManualUtr(" 412345678901 "), "412345678901");
});

test("manual UPI routes enforce invalid UTR 400, duplicate UTR 409, owner scoping, admin 403, concurrent single-credit, and rejection audit", async () => {
  const prevProvider = process.env.PAYMENTS_PROVIDER;
  const prevUpiId = process.env.NEXT_PUBLIC_MANUAL_UPI_ID;
  const prevUpiName = process.env.NEXT_PUBLIC_MANUAL_UPI_NAME;
  const prevAdminEmails = process.env.ADMIN_EMAILS;
  const prevMongoUri = process.env.MONGODB_URI;

  process.env.PAYMENTS_PROVIDER = "manual_upi";
  process.env.NEXT_PUBLIC_MANUAL_UPI_ID = "merchant@ybl";
  process.env.NEXT_PUBLIC_MANUAL_UPI_NAME = "LeadGlut Test";
  process.env.ADMIN_EMAILS = "admin@example.com";
  delete process.env.MONGODB_URI;

  const db = new FakeFirestore();
  await db.collection("users").doc("alice").set({
    uid: "alice",
    email: "alice@example.com",
    canonicalEmail: "alice@example.com",
    emailVerified: true,
    phoneVerified: true,
    phoneE164: "+919811110001",
    walletBalance: 0,
    walletBalancePaise: 0,
  });
  await db.collection("users").doc("bob").set({
    uid: "bob",
    email: "bob@example.com",
    canonicalEmail: "bob@example.com",
    emailVerified: true,
    phoneVerified: true,
    phoneE164: "+919811110002",
    walletBalance: 0,
    walletBalancePaise: 0,
  });

  const authTokens = {
    "token-alice": {
      uid: "alice",
      email: "alice@example.com",
      email_verified: true,
      name: "Alice",
    },
    "token-bob": {
      uid: "bob",
      email: "bob@example.com",
      email_verified: true,
      name: "Bob",
    },
    "token-admin": {
      uid: "admin-1",
      email: "admin@example.com",
      email_verified: true,
      name: "Admin",
    },
  };

  const auth = {
    async verifyIdToken(token) {
      const user = authTokens[token];
      if (!user) throw new Error("Unauthorized");
      return user;
    },
    async getUser(uid) {
      return { uid, disabled: false };
    },
  };

  const harness = createTsHarness({
    "@/firebase-admin": { adminServices: () => ({ db, auth }) },
  });

  const submitRoute = harness.loadModule("app/api/wallet/manual-upi/submit/route.ts");
  const myRequestsRoute = harness.loadModule("app/api/wallet/manual-upi/my-requests/route.ts");
  const adminListRoute = harness.loadModule("app/api/admin/manual-upi/route.ts");
  const adminDecisionRoute = harness.loadModule("app/api/admin/manual-upi/[id]/decision/route.ts");
  const rzpOrderRoute = harness.loadModule("app/api/razorpay/order/route.ts");
  const initRoute = harness.loadModule("app/api/wallet/initialize/route.ts");

  try {
    // Razorpay order is feature-flagged off while Manual UPI is active
    const rzpBlocked = await rzpOrderRoute.POST(
      new NextRequest("http://localhost/api/razorpay/order", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: "Bearer token-alice",
        },
        body: JSON.stringify({ amount: 100 }),
      }),
    );
    assert.equal(rzpBlocked.status, 409);
    const rzpBlockedBody = await rzpBlocked.json();
    assert.equal(rzpBlockedBody.code, "MANUAL_UPI_ACTIVE");

    // Wallet initialize exposes manual UPI runtime config cleanly
    const initRes = await initRoute.GET(
      new NextRequest("http://localhost/api/wallet/initialize", {
        headers: { authorization: "Bearer token-alice" },
      }),
    );
    assert.equal(initRes.status, 200);
    const initBody = await initRes.json();
    assert.equal(initBody.paymentConfig?.enabled, true);
    assert.equal(initBody.paymentConfig?.upiId, "merchant@ybl");

    // Invalid UTR rejected with 400
    for (const badUtr of ["12345", "4123 4567 8901", "41234567890A", "1234567890123"]) {
      const badRes = await submitRoute.POST(
        new NextRequest("http://localhost/api/wallet/manual-upi/submit", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: "Bearer token-alice",
            "x-forwarded-for": "203.0.113.10",
          },
          body: JSON.stringify({ amountInr: 150, utr: badUtr }),
        }),
      );
      assert.equal(badRes.status, 400);
    }

    // Valid UTR submission for ₹150 succeeds (201)
    const submitRes = await submitRoute.POST(
      new NextRequest("http://localhost/api/wallet/manual-upi/submit", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: "Bearer token-alice",
          "x-forwarded-for": "203.0.113.10",
        },
        body: JSON.stringify({ amountInr: 150, utr: "412345678901" }),
      }),
    );
    assert.equal(submitRes.status, 201);
    const submitted = await submitRes.json();
    assert.equal(submitted.request.status, "pending");
    assert.equal(submitted.request.utr, "412345678901");
    assert.equal(submitted.request.amountInr, 150);

    // Duplicate UTR rejected (409) for both same user and different user
    for (const tok of ["token-alice", "token-bob"]) {
      const dupRes = await submitRoute.POST(
        new NextRequest("http://localhost/api/wallet/manual-upi/submit", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: `Bearer ${tok}`,
            "x-forwarded-for": "203.0.113.11",
          },
          body: JSON.stringify({ amountInr: 200, utr: "412345678901" }),
        }),
      );
      assert.equal(dupRes.status, 409);
      const dupBody = await dupRes.json();
      assert.equal(dupBody.error, "This UTR has already been submitted.");
    }

    // Non-admin calling admin endpoints receives 403
    const nonAdminGet = await adminListRoute.GET(
      new NextRequest("http://localhost/api/admin/manual-upi", {
        headers: { authorization: "Bearer token-alice" },
      }),
    );
    assert.equal(nonAdminGet.status, 403);

    const nonAdminPost = await adminDecisionRoute.POST(
      new NextRequest(`http://localhost/api/admin/manual-upi/${submitted.request.id}/decision`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: "Bearer token-alice",
        },
        body: JSON.stringify({ action: "approve" }),
      }),
      { params: Promise.resolve({ id: submitted.request.id }) },
    );
    assert.equal(nonAdminPost.status, 403);

    // Concurrent/double admin approve credits Alice's wallet EXACTLY ONCE (₹150 + ₹10 first-recharge bonus = ₹160)
    const [d1, d2] = await Promise.all([
      adminDecisionRoute.POST(
        new NextRequest(`http://localhost/api/admin/manual-upi/${submitted.request.id}/decision`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: "Bearer token-admin",
          },
          body: JSON.stringify({ action: "approve" }),
        }),
        { params: Promise.resolve({ id: submitted.request.id }) },
      ),
      adminDecisionRoute.POST(
        new NextRequest(`http://localhost/api/admin/manual-upi/${submitted.request.id}/decision`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: "Bearer token-admin",
          },
          body: JSON.stringify({ action: "approve" }),
        }),
        { params: Promise.resolve({ id: submitted.request.id }) },
      ),
    ]);
    const decisionStatuses = [d1.status, d2.status].sort();
    assert.deepEqual(decisionStatuses, [200, 409]);
    const aliceDoc = db.read("users/alice");
    assert.equal(aliceDoc.walletBalancePaise, 16_000);
    assert.equal(aliceDoc.firstRechargeBonusClaimed, true);

    // Bob submits a request, Admin rejects it -> Bob's balance stays 0, UTR stays blocked, audit entry recorded
    const bobSubmitRes = await submitRoute.POST(
      new NextRequest("http://localhost/api/wallet/manual-upi/submit", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: "Bearer token-bob",
          "x-forwarded-for": "203.0.113.12",
        },
        body: JSON.stringify({ amountInr: 250, utr: "998877665544" }),
      }),
    );
    assert.equal(bobSubmitRes.status, 201);
    const bobReq = await bobSubmitRes.json();

    const rejectRes = await adminDecisionRoute.POST(
      new NextRequest(`http://localhost/api/admin/manual-upi/${bobReq.request.id}/decision`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: "Bearer token-admin",
        },
        body: JSON.stringify({
          action: "reject",
          rejectionReason: "UTR not matched in PhonePe statement.",
        }),
      }),
      { params: Promise.resolve({ id: bobReq.request.id }) },
    );
    assert.equal(rejectRes.status, 200);
    const rejectBody = await rejectRes.json();
    assert.equal(rejectBody.credited, false);
    assert.equal(rejectBody.request.status, "rejected");
    assert.equal(rejectBody.request.rejectionReason, "UTR not matched in PhonePe statement.");
    assert.equal(db.read("users/bob").walletBalancePaise, 0);

    // Rejected UTR cannot be re-submitted (unique across ALL requests)
    const retryRejectedUtr = await submitRoute.POST(
      new NextRequest("http://localhost/api/wallet/manual-upi/submit", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: "Bearer token-bob",
          "x-forwarded-for": "203.0.113.13",
        },
        body: JSON.stringify({ amountInr: 250, utr: "998877665544" }),
      }),
    );
    assert.equal(retryRejectedUtr.status, 409);

    // Owner isolation on /api/wallet/manual-upi/my-requests
    const aliceListRes = await myRequestsRoute.GET(
      new NextRequest("http://localhost/api/wallet/manual-upi/my-requests", {
        headers: { authorization: "Bearer token-alice" },
      }),
    );
    assert.equal(aliceListRes.status, 200);
    const aliceListBody = await aliceListRes.json();
    assert.equal(aliceListBody.requests.length, 1);
    assert.equal(aliceListBody.requests[0].utr, "412345678901");
  } finally {
    if (prevProvider === undefined) delete process.env.PAYMENTS_PROVIDER;
    else process.env.PAYMENTS_PROVIDER = prevProvider;
    if (prevUpiId === undefined) delete process.env.NEXT_PUBLIC_MANUAL_UPI_ID;
    else process.env.NEXT_PUBLIC_MANUAL_UPI_ID = prevUpiId;
    if (prevUpiName === undefined) delete process.env.NEXT_PUBLIC_MANUAL_UPI_NAME;
    else process.env.NEXT_PUBLIC_MANUAL_UPI_NAME = prevUpiName;
    if (prevAdminEmails === undefined) delete process.env.ADMIN_EMAILS;
    else process.env.ADMIN_EMAILS = prevAdminEmails;
    if (prevMongoUri === undefined) delete process.env.MONGODB_URI;
    else process.env.MONGODB_URI = prevMongoUri;
  }
});

test("MongoDB-backed manual UPI store & decision route enforce unique UTR, atomic single-credit, rejection audit log, and no hardcoded personal UPI IDs", async () => {
  const fakeMongo = createFakeMongoHarness();
  const mongoClientPath = require.resolve("../lib/mongo-client");
  const manualUpiPath = require.resolve("../lib/manual-upi-store");
  const walletLedgerPath = require.resolve("../lib/wallet-ledger");
  const auditLogPath = require.resolve("../lib/audit-log");
  const origMongo = require.cache[mongoClientPath];
  const origManual = require.cache[manualUpiPath];
  const origLedger = require.cache[walletLedgerPath];
  const origAudit = require.cache[auditLogPath];

  const db = new FakeFirestore();
  await fakeMongo.getCollection("wallet_accounts").insertOne({
    _id: "u1",
    uid: "u1",
    email: "u1@example.com",
    canonicalEmail: "u1@example.com",
    emailVerified: true,
    phoneVerified: true,
    phoneE164: "+919811119999",
    walletBalance: 0,
    walletBalancePaise: 0,
  });

  const prevAdminEmails = process.env.ADMIN_EMAILS;
  process.env.ADMIN_EMAILS = "admin@example.com";

  try {
    require.cache[mongoClientPath] = {
      id: mongoClientPath,
      filename: mongoClientPath,
      loaded: true,
      exports: {
        ...(origMongo ? origMongo.exports : require(mongoClientPath)),
        isMongoConfigured: () => true,
        tryMongoCollection: async (name) => fakeMongo.getCollection(name),
      },
    };
    delete require.cache[walletLedgerPath];
    delete require.cache[auditLogPath];
    delete require.cache[manualUpiPath];

    const store = require(manualUpiPath);
    const created = await store.submitManualUpiRequest({
      db,
      user: { uid: "u1", email: "u1@example.com", email_verified: true, name: "User One" },
      amountInr: 120,
      minRechargeInr: 1,
      utr: "555566667777",
      upiIdSnapshot: "merchant@ybl",
    });

    await assert.rejects(
      () =>
        store.submitManualUpiRequest({
          db,
          user: { uid: "u2", email: "u2@example.com", email_verified: true },
          amountInr: 120,
          minRechargeInr: 1,
          utr: "555566667777",
          upiIdSnapshot: "merchant@ybl",
        }),
      (err) => err && err.status === 409 && err.message === "This UTR has already been submitted.",
    );

    const mongoHarness = createTsHarness({
      "@/firebase-admin": {
        adminServices: () => ({
          db,
          auth: {
            async verifyIdToken(token) {
              if (token === "token-admin") {
                return { uid: "admin-1", email: "admin@example.com", email_verified: true };
              }
              throw new Error("Unauthorized");
            },
            async getUser(uid) {
              return { uid, disabled: false };
            },
          },
        }),
      },
      "lib/mongo-client": require.cache[mongoClientPath].exports,
    });
    const adminDecisionRoute = mongoHarness.loadModule("app/api/admin/manual-upi/[id]/decision/route.ts");

    const [a, b] = await Promise.all([
      adminDecisionRoute.POST(
        new NextRequest(`http://localhost/api/admin/manual-upi/${created.id}/decision`, {
          method: "POST",
          headers: { "content-type": "application/json", authorization: "Bearer token-admin" },
          body: JSON.stringify({ action: "approve" }),
        }),
        { params: Promise.resolve({ id: created.id }) },
      ),
      adminDecisionRoute.POST(
        new NextRequest(`http://localhost/api/admin/manual-upi/${created.id}/decision`, {
          method: "POST",
          headers: { "content-type": "application/json", authorization: "Bearer token-admin" },
          body: JSON.stringify({ action: "approve" }),
        }),
        { params: Promise.resolve({ id: created.id }) },
      ),
    ]);

    assert.deepEqual([a.status, b.status].sort(), [200, 409]);

    const account = await fakeMongo.getCollection("wallet_accounts").findOne({ _id: "u1" });
    assert.equal(account.walletBalancePaise, 13_000); // ₹120 + ₹10 bonus
    const reqList = await store.listUserManualUpiRequests({ db, uid: "u1" });
    assert.equal(reqList.length, 1);
    assert.equal(reqList[0].status, "approved");

    // Submit & reject second request -> verify audit log + zero balance impact
    const rejCreated = await store.submitManualUpiRequest({
      db,
      user: { uid: "u2", email: "u2@example.com", email_verified: true, name: "User Two" },
      amountInr: 300,
      minRechargeInr: 1,
      utr: "666677778888",
      upiIdSnapshot: "merchant@ybl",
    });
    const rejectRes = await adminDecisionRoute.POST(
      new NextRequest(`http://localhost/api/admin/manual-upi/${rejCreated.id}/decision`, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: "Bearer token-admin" },
        body: JSON.stringify({ action: "reject", rejectionReason: "Mismatch in PhonePe log" }),
      }),
      { params: Promise.resolve({ id: rejCreated.id }) },
    );
    assert.equal(rejectRes.status, 200);
    const u2Account = await fakeMongo.getCollection("wallet_accounts").findOne({ _id: "u2" });
    assert.equal(u2Account, null);

    const auditDocs = [...fakeMongo.colMap("audit_logs").values()];
    assert.ok(auditDocs.some((d) => d.action === "admin.manual_upi_approved"));
    assert.ok(auditDocs.some((d) => d.action === "admin.manual_upi_rejected"));

    const adminList = await store.listAdminManualUpiRequests({ db, status: "approved", q: "55556666" });
    assert.equal(adminList.counts.approved, 1);
    assert.equal(adminList.requests[0].utr, "555566667777");

    // Guardrail check: payment-provider.js must read env dynamically and never hardcode a UPI VPA
    const providerSrc = fs.readFileSync(path.join(PROJECT_ROOT, "lib", "payment-provider.js"), "utf8");
    assert.doesNotMatch(providerSrc, /@(okaxis|okicici|ybl|paytm|ibl|axl)/i);

    // UI regression check: Razorpay-style modal with LeadGlut logo, QR, and 12-digit UTR flow
    const panelSrc = fs.readFileSync(
      path.join(PROJECT_ROOT, "components", "dashboard", "ManualUpiPanel.tsx"),
      "utf8",
    );
    assert.match(panelSrc, /rzp-upi-modal/);
    assert.match(panelSrc, /src="\/logo\.png"/);
    assert.match(panelSrc, /<QRCodeSVG/);
    assert.match(panelSrc, /Duplicate UTRs are blocked automatically/);
  } finally {
    if (prevAdminEmails === undefined) delete process.env.ADMIN_EMAILS;
    else process.env.ADMIN_EMAILS = prevAdminEmails;
    if (origMongo) require.cache[mongoClientPath] = origMongo;
    else delete require.cache[mongoClientPath];
    if (origLedger) require.cache[walletLedgerPath] = origLedger;
    else delete require.cache[walletLedgerPath];
    if (origAudit) require.cache[auditLogPath] = origAudit;
    else delete require.cache[auditLogPath];
    if (origManual) require.cache[manualUpiPath] = origManual;
    else delete require.cache[manualUpiPath];
  }
});
