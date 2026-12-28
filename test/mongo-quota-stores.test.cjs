"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const {
  isFirestoreQuotaOpen,
  isQuotaExceededError,
  resetFirestoreQuotaCircuitForTest,
  resolveApiError,
  runFirestoreWithGuard,
} = require("../lib/api-errors");
const { formatPhoneAuthError } = require("../lib/phone-identity");
const {
  MongoStoreError,
  isMongoConfigured,
  isMongoUnavailableError,
  mongoCollection,
  resetMongoClientCache,
  tryMongoCollection,
} = require("../lib/mongo-client");
const {
  clearCache,
  getOrLoadCached,
  invalidateCachePrefix,
} = require("../lib/ttl-cache");
const {
  creditVerifiedWalletOrder,
  getWalletTransactionHistory,
  initializeWallet,
  redeemLead100Coupon,
  reserveDiscoverySearch,
} = require("../lib/wallet-ledger");

test("getOrLoadCached deduplicates concurrent reads and honors invalidation", async () => {
  clearCache();
  let calls = 0;
  const loader = async () => {
    calls += 1;
    await new Promise((r) => setTimeout(r, 10));
    return { count: calls };
  };

  const [a, b, c] = await Promise.all([
    getOrLoadCached("leads:available", 30_000, loader),
    getOrLoadCached("leads:available", 30_000, loader),
    getOrLoadCached("leads:available", 30_000, loader),
  ]);
  assert.equal(calls, 1);
  assert.deepEqual(a, { count: 1 });
  assert.deepEqual(b, { count: 1 });
  assert.deepEqual(c, { count: 1 });

  invalidateCachePrefix("leads:");
  const d = await getOrLoadCached("leads:available", 30_000, loader);
  assert.equal(calls, 2);
  assert.deepEqual(d, { count: 2 });
});

test("missing MONGODB_URI triggers clean non-crashing error handling and tryMongoCollection returns null", async () => {
  const prevUri = process.env.MONGODB_URI;
  delete process.env.MONGODB_URI;
  resetMongoClientCache();
  try {
    assert.equal(isMongoConfigured(), false);
    assert.equal(await tryMongoCollection("leads"), null);

    await assert.rejects(
      () => mongoCollection("leads"),
      (err) => err instanceof MongoStoreError && err.code === "MONGODB_NOT_CONFIGURED" && err.status === 503,
    );

    const err = new MongoStoreError("MongoDB is not configured (MONGODB_URI is missing).", 503, "MONGODB_NOT_CONFIGURED");
    assert.equal(isMongoUnavailableError(err), true);
    const resolved = resolveApiError(err, "Fallback");
    assert.equal(resolved.status, 503);
    assert.equal(resolved.code, "MONGODB_NOT_CONFIGURED");
  } finally {
    if (prevUri !== undefined) process.env.MONGODB_URI = prevUri;
    else delete process.env.MONGODB_URI;
    resetMongoClientCache();
  }
});

test("getWalletTransactionHistory degrades cleanly on Firestore RESOURCE_EXHAUSTED", async () => {
  const quotaError = Object.assign(new Error("8 RESOURCE_EXHAUSTED: Quota exceeded."), { code: 8 });
  const failingDb = {
    collection() {
      return {
        doc() {
          return {
            collection() {
              return {
                limit() {
                  return {
                    async get() {
                      throw quotaError;
                    },
                  };
                },
              };
            },
          };
        },
      };
    },
  };

  const history = await getWalletTransactionHistory(failingDb, "user-123", 25);
  assert.deepEqual(history, []);
});

test("resolveApiError and formatPhoneAuthError sanitize daily usage limit and quota errors", () => {
  const dailyLimitErr = new Error("You have exceeded your daily usage limits.");
  assert.equal(isQuotaExceededError(dailyLimitErr), true);
  const resolvedDaily = resolveApiError(dailyLimitErr, "Request failed");
  assert.equal(resolvedDaily.status, 503);
  assert.equal(resolvedDaily.code, "QUOTA_EXCEEDED");
  assert.equal(/RESOURCE_EXHAUSTED|daily usage limit/i.test(resolvedDaily.error), false);

  const phoneQuotaMsg = formatPhoneAuthError(new Error("You have exceeded your daily usage limits."));
  assert.equal(/RESOURCE_EXHAUSTED|daily usage limit/i.test(phoneQuotaMsg), false);
});

test("runFirestoreWithGuard opens quota circuit breaker and avoids slow retries", async () => {
  resetFirestoreQuotaCircuitForTest();
  try {
    assert.equal(isFirestoreQuotaOpen(), false);
    await assert.rejects(
      () =>
        runFirestoreWithGuard(async () => {
          throw Object.assign(new Error("8 RESOURCE_EXHAUSTED: Quota exceeded"), { code: 8 });
        }, 200),
      (err) => isQuotaExceededError(err),
    );
    assert.equal(isFirestoreQuotaOpen(), true);

    let invoked = false;
    await assert.rejects(
      () =>
        runFirestoreWithGuard(async () => {
          invoked = true;
          return "should-not-run";
        }, 200),
      (err) => err && err.code === "RESOURCE_EXHAUSTED",
    );
    assert.equal(invoked, false);

    resetFirestoreQuotaCircuitForTest();
    await assert.rejects(
      () =>
        runFirestoreWithGuard(
          () => new Promise((resolve) => setTimeout(() => resolve("late"), 500)),
          30,
        ),
      (err) => err && err.code === "DEADLINE_EXCEEDED",
    );
    assert.equal(isFirestoreQuotaOpen(), true);
  } finally {
    resetFirestoreQuotaCircuitForTest();
  }
});

test("MongoDB fallback handles discovery and prevents duplicate concurrent wallet credits", async () => {
  const { MongoClient } = require("mongodb");
  const origConnect = MongoClient.prototype.connect;
  const origUri = process.env.MONGODB_URI;
  const collections = new Map();

  function matchesFilter(doc, filter = {}) {
    if (!doc) return false;
    for (const [key, cond] of Object.entries(filter)) {
      if (key === "$or") {
        if (!cond.some((sub) => matchesFilter(doc, sub))) return false;
        continue;
      }
      const val = doc[key];
      if (cond && typeof cond === "object" && !(cond instanceof Date) && !Array.isArray(cond)) {
        if ("$ne" in cond && val === cond.$ne) return false;
        if ("$gte" in cond && !(Number(val ?? 0) >= cond.$gte)) return false;
        if ("$lt" in cond && !(Number(val ?? 0) < cond.$lt)) return false;
        if ("$gt" in cond && !(Number(val ?? 0) > cond.$gt)) return false;
        if ("$in" in cond && !cond.$in.includes(val)) return false;
        if ("$nin" in cond && cond.$nin.includes(val)) return false;
        if ("$exists" in cond && Boolean(key in doc) !== cond.$exists) return false;
      } else if (cond === null) {
        if (val !== null && val !== undefined) return false;
      } else if (val !== cond) {
        return false;
      }
    }
    return true;
  }

  function applyUpdate(doc, update) {
    const next = structuredClone(doc);
    if (update.$set) Object.assign(next, structuredClone(update.$set));
    if (update.$inc) {
      for (const [k, delta] of Object.entries(update.$inc)) {
        next[k] = Number(next[k] ?? 0) + delta;
      }
    }
    return next;
  }

  const fakeMongoDb = {
    collection(name) {
      if (!collections.has(name)) collections.set(name, new Map());
      const colMap = collections.get(name);
      return {
        async createIndex() { return "ok"; },
        async findOne(filter) {
          for (const doc of colMap.values()) {
            if (matchesFilter(doc, filter)) return structuredClone(doc);
          }
          return null;
        },
        async insertOne(doc) {
          const id = doc._id || doc.id || `${Date.now()}-${Math.random()}`;
          if (colMap.has(id)) {
            const err = new Error("Duplicate key");
            err.code = 11000;
            throw err;
          }
          colMap.set(id, structuredClone({ ...doc, _id: id }));
          return { insertedId: id };
        },
        async updateOne(filter, update, opts = {}) {
          let targetId = null;
          for (const [id, doc] of colMap.entries()) {
            if (matchesFilter(doc, filter)) {
              targetId = id;
              break;
            }
          }
          if (!targetId) {
            if (opts.upsert) {
              const id = filter._id || `${filter.uid}:${filter.canonicalKey}`;
              let base = { _id: id, ...(filter.uid ? { uid: filter.uid } : {}), ...(filter.canonicalKey ? { canonicalKey: filter.canonicalKey } : {}), ...(update.$setOnInsert || {}) };
              if (update.$set) Object.assign(base, structuredClone(update.$set));
              if (update.$inc) {
                for (const [k, d] of Object.entries(update.$inc)) base[k] = Number(base[k] ?? 0) + d;
              }
              colMap.set(id, structuredClone(base));
            }
            return { matchedCount: 0 };
          }
          colMap.set(targetId, applyUpdate(colMap.get(targetId), update));
          return { matchedCount: 1 };
        },
        async findOneAndUpdate(filter, update, opts = {}) {
          let targetId = null;
          for (const [id, doc] of colMap.entries()) {
            if (matchesFilter(doc, filter)) {
              targetId = id;
              break;
            }
          }
          if (!targetId) {
            if (opts.upsert) {
              const id = filter._id || `${filter.uid}:${filter.canonicalKey}`;
              const created = { _id: id, ...(update.$setOnInsert || {}), ...(update.$set || {}) };
              colMap.set(id, structuredClone(created));
              return opts.returnDocument === "before" ? null : structuredClone(created);
            }
            return null;
          }
          const prev = colMap.get(targetId);
          const next = applyUpdate(prev, update);
          colMap.set(targetId, next);
          return opts.returnDocument === "before" ? structuredClone(prev) : structuredClone(next);
        },
        async deleteOne(filter) {
          for (const [id, doc] of colMap.entries()) {
            if (matchesFilter(doc, filter)) {
              colMap.delete(id);
              return { deletedCount: 1 };
            }
          }
          return { deletedCount: 0 };
        },
        find(filter = {}) {
          const items = [];
          for (const doc of colMap.values()) {
            if (matchesFilter(doc, filter)) items.push(structuredClone(doc));
          }
          return {
            sort() { return this; },
            limit(n) { items.splice(n); return this; },
            async toArray() { return items; },
          };
        },
      };
    },
  };

  MongoClient.prototype.connect = async function connectStub() {
    return {
      db: () => fakeMongoDb,
      close: async () => undefined,
    };
  };
  process.env.MONGODB_URI = "mongodb://unit-test:27017/leadglut";
  resetMongoClientCache();
  resetFirestoreQuotaCircuitForTest();

  const quotaError = Object.assign(new Error("8 RESOURCE_EXHAUSTED: You have exceeded your daily usage limits."), { code: 8 });
  const failingFsDb = {
    collection() {
      return {
        doc() {
          return {
            async get() { throw quotaError; },
            async set() { throw quotaError; },
            collection() {
              return {
                doc() {
                  return {
                    async get() { throw quotaError; },
                    async set() { throw quotaError; },
                  };
                },
              };
            },
          };
        },
        where() {
          return {
            limit() {
              return {
                async get() { throw quotaError; },
              };
            },
          };
        },
      };
    },
    async runTransaction() {
      throw quotaError;
    },
  };

  try {
    const { claimNextDiscoveryJob, finishDiscoveryJob } = await import("../workers/discovery-queue.mjs");
    const { persistAvailableLead } = await import("../workers/discovery-runner.mjs");
    // Seed user account in MongoDB (logged in via Firebase Auth)
    await fakeMongoDb.collection("wallet_accounts").insertOne({
      _id: "uid-mongo-1",
      uid: "uid-mongo-1",
      email: "owner@webglut.me",
      canonicalEmail: "owner@webglut.me",
      emailVerified: true,
      walletBalancePaise: 500,
      walletBalance: 5,
    });

    // 1. LEAD100 credits ₹100 natively in MongoDB (+500 -> 10500 paise)
    const coupon = await redeemLead100Coupon(failingFsDb, { uid: "uid-mongo-1", email: "owner@webglut.me" });
    assert.equal(coupon.balancePaise, 10500);

    // 2. Find leads reserves 300 paise for 3 leads in MongoDB -> 10200 paise remaining
    const reserved = await reserveDiscoverySearch(failingFsDb, {
      uid: "uid-mongo-1",
      jobId: "mongo-job-1",
      requestedLeads: 3,
      payloadHash: "hash-1",
      idempotencyKey: "idem-key-1",
      jobPayload: { mode: "manual", category: "Clinics", city: "Delhi", autoSave: true },
    });
    assert.equal(reserved.balancePaise, 10200);
    assert.equal(reserved.job.storage, "mongodb");

    // 3. Worker claims, persists 1 found lead, finishes -> unused 2 leads (200 paise) refunded -> 10400 paise
    const claimed = await claimNextDiscoveryJob(failingFsDb, "worker-mongo");
    assert.equal(claimed.id, "mongo-job-1");
    assert.equal(claimed.storage, "mongodb");

    const persisted = await persistAvailableLead(failingFsDb, claimed, claimed.leaseId, {
      businessName: "City Dental Care",
      phone: "+919876543210",
      city: "Delhi",
      category: "Clinics",
    });
    assert.equal(persisted.saved, 1);
    assert.equal(persisted.newLead, true);

    assert.equal(
      await finishDiscoveryJob(failingFsDb, claimed.id, claimed.leaseId, { found: 1, saved: 1 }),
      true,
    );
    const finalWallet = await fakeMongoDb.collection("wallet_accounts").findOne({ _id: "uid-mongo-1" });
    assert.equal(finalWallet.walletBalancePaise, 10400);
    assert.equal(collections.get("saved_leads").size, 1);
    assert.equal(collections.get("available_leads")?.size || 0, 0);

    // 4. initializeWallet preserves phoneVerified + phoneE164 from Firebase Auth token on quota exhaustion
    const recoveredWallet = await initializeWallet(failingFsDb, {
      uid: "uid-mongo-2",
      email: "linked@webglut.me",
      email_verified: true,
      name: "Linked User",
      phone_number: "+919876543210",
    });
    assert.equal(recoveredWallet.phoneVerified, true);
    assert.equal(recoveredWallet.phoneE164, "+919876543210");

    await fakeMongoDb.collection("wallet_orders").insertOne({
      _id: "mongo-order-concurrent",
      uid: "uid-mongo-1",
      status: "created",
      topUpPaise: 1000,
      bonusPaise: 0,
      payableAmountPaise: 1000,
    });
    const payment = {
      uid: "uid-mongo-1",
      orderId: "mongo-order-concurrent",
      paymentId: "mongo-payment-concurrent",
      gatewayAmountPaise: 1000,
      gatewayCurrency: "INR",
    };
    const credits = await Promise.all([
      creditVerifiedWalletOrder(failingFsDb, payment),
      creditVerifiedWalletOrder(failingFsDb, payment),
    ]);
    assert.equal(credits.filter((result) => result.credited).length, 1);
    assert.equal(credits.filter((result) => !result.credited).length, 1);
    const creditedWallet = await fakeMongoDb.collection("wallet_accounts").findOne({ _id: "uid-mongo-1" });
    assert.equal(creditedWallet.walletBalancePaise, 11400);
  } finally {
    MongoClient.prototype.connect = origConnect;
    if (origUri !== undefined) process.env.MONGODB_URI = origUri;
    else delete process.env.MONGODB_URI;
    resetMongoClientCache();
    resetFirestoreQuotaCircuitForTest();
  }
});
