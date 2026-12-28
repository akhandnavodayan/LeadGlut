"use strict";

const { MongoClient } = require("mongodb");

class MongoStoreError extends Error {
  constructor(message, status = 503, code = "MONGODB_UNAVAILABLE") {
    super(message);
    this.name = "MongoStoreError";
    this.status = status;
    this.code = code;
  }
}

function getMongoConfig() {
  const uri = typeof process.env.MONGODB_URI === "string" ? process.env.MONGODB_URI.trim() : "";
  const dbName = (typeof process.env.MONGODB_DB === "string" ? process.env.MONGODB_DB.trim() : "") || "leadglut";
  return { uri, dbName };
}

function isMongoConfigured() {
  return Boolean(getMongoConfig().uri);
}

function isMongoUnavailableError(error) {
  if (!error || typeof error !== "object") return false;
  if (error instanceof MongoStoreError) return true;
  const code = "code" in error ? String(error.code) : "";
  const name = "name" in error ? String(error.name) : "";
  const message = "message" in error ? String(error.message) : "";
  return (
    code === "MONGODB_NOT_CONFIGURED" ||
    code === "MONGODB_UNAVAILABLE" ||
    name === "MongoServerSelectionError" ||
    name === "MongoNetworkError" ||
    name === "MongoNotConnectedError" ||
    /MONGODB_URI is not configured|ECONNREFUSED|Server selection timed out|Topology is closed/i.test(message)
  );
}

function resetMongoClientCache() {
  globalThis.__leadglutMongoClientPromise = undefined;
  globalThis.__leadglutMongoClientUri = undefined;
  globalThis.__leadglutMongoIndexesReady = false;
  globalThis.__leadglutMongoIndexesPromise = undefined;
  globalThis.__leadglutMongoFailedUntil = 0;
}

async function getMongoClient() {
  const { uri } = getMongoConfig();
  if (!uri) {
    throw new MongoStoreError(
      "MongoDB is not configured (MONGODB_URI is missing).",
      503,
      "MONGODB_NOT_CONFIGURED",
    );
  }

  const failedUntil = Number(globalThis.__leadglutMongoFailedUntil || 0);
  if (failedUntil && Date.now() < failedUntil) {
    throw new MongoStoreError(
      "Database is temporarily unreachable. Please retry in a moment.",
      503,
      "MONGODB_UNAVAILABLE",
    );
  }

  if (
    globalThis.__leadglutMongoClientPromise &&
    globalThis.__leadglutMongoClientUri !== uri
  ) {
    const previous = globalThis.__leadglutMongoClientPromise;
    resetMongoClientCache();
    void previous.then((client) => client.close().catch(() => undefined)).catch(() => undefined);
  }

  if (!globalThis.__leadglutMongoClientPromise) {
    globalThis.__leadglutMongoClientUri = uri;
    const client = new MongoClient(uri, {
      maxPoolSize: 20,
      minPoolSize: 1,
      serverSelectionTimeoutMS: 3500,
      connectTimeoutMS: 3500,
      socketTimeoutMS: 12000,
    });
    globalThis.__leadglutMongoClientPromise = client.connect().catch(() => {
      resetMongoClientCache();
      globalThis.__leadglutMongoFailedUntil = Date.now() + 15_000;
      throw new MongoStoreError(
        "Database is temporarily unreachable. Please retry in a moment.",
        503,
        "MONGODB_UNAVAILABLE",
      );
    });
  }

  return globalThis.__leadglutMongoClientPromise;
}

async function ensureMongoIndexes(db) {
  if (globalThis.__leadglutMongoIndexesReady) return;
  if (globalThis.__leadglutMongoIndexesPromise) {
    return globalThis.__leadglutMongoIndexesPromise;
  }

  globalThis.__leadglutMongoIndexesPromise = (async () => {
    try {
      await Promise.all([
        db.collection("leads").createIndex({ status: 1, isSold: 1, updatedAt: -1 }),
        db.collection("leads").createIndex({ buyerUid: 1, purchasedAt: -1 }),
        db.collection("leads").createIndex({ legacyId: 1 }, { sparse: true }),
        db.collection("saved_leads").createIndex({ userId: 1, purchasedAt: -1 }),
        db.collection("discovery_jobs").createIndex({ status: 1, nextAttemptAt: 1 }),
        db.collection("discovery_jobs").createIndex({ userId: 1, createdAt: -1 }),
        db.collection("discovery_job_results").createIndex({ jobId: 1, leadKey: 1 }, { unique: true }),
        db.collection("wallet_orders").createIndex({ uid: 1, createdAt: -1 }),
        db.collection("wallet_payment_claims").createIndex({ paymentId: 1 }, { unique: true }),
        db.collection("coupon_redemptions").createIndex({ couponCode: 1, uid: 1 }),
        db.collection("coupon_redemptions").createIndex({ couponCode: 1, emailHash: 1 }),
        db.collection("wallet_transactions").createIndex({ uid: 1, createdAtMs: -1 }),
        db.collection("wallet_transactions").createIndex({ uid: 1, canonicalKey: 1 }, { unique: true, sparse: true }),
        db.collection("outreach_history").createIndex({ userId: 1, leadId: 1, createdAt: -1 }),
        db.collection("whatsapp_send_jobs").createIndex({ status: 1, nextAttemptAt: 1 }),
        db.collection("whatsapp_send_jobs").createIndex({ userId: 1, createdAt: -1 }),
        db.collection("instagram_follow_jobs").createIndex({ status: 1, nextAttemptAt: 1 }),
        db.collection("instagram_follow_jobs").createIndex({ userId: 1, createdAt: -1 }),
        db.collection("google_messages_jobs").createIndex({ status: 1, nextAttemptAt: 1 }),
        db.collection("google_messages_jobs").createIndex({ userId: 1, createdAt: -1 }),
        db.collection("coupons").createIndex({ code: 1 }, { unique: true, sparse: true }),
        db.collection("popups").createIndex({ active: 1, createdAt: -1 }),
        db.collection("popup_dismissals").createIndex({ userId: 1, popupId: 1 }, { unique: true }),
        db.collection("contact_messages").createIndex({ createdAt: -1 }),
      ]);
      globalThis.__leadglutMongoIndexesReady = true;
    } catch {
      // Index creation is best-effort; query operations continue without crashing.
    } finally {
      globalThis.__leadglutMongoIndexesPromise = undefined;
    }
  })();

  return globalThis.__leadglutMongoIndexesPromise;
}

async function mongoDb() {
  const { dbName } = getMongoConfig();
  const client = await getMongoClient();
  const db = client.db(dbName);
  void ensureMongoIndexes(db);
  return db;
}

async function mongoCollection(name) {
  const db = await mongoDb();
  return db.collection(name);
}

async function tryMongoCollection(name) {
  if (!isMongoConfigured()) return null;
  try {
    return await mongoCollection(name);
  } catch (error) {
    console.warn(`MongoDB collection "${name}" unavailable:`, error?.message || error);
    return null;
  }
}

module.exports = {
  MongoStoreError,
  ensureMongoIndexes,
  isMongoConfigured,
  isMongoUnavailableError,
  mongoCollection,
  mongoDb,
  resetMongoClientCache,
  tryMongoCollection,
};
