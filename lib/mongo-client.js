"use strict";

const { MongoClient } = require("mongodb");
const {
  DEFAULT_MONGO_MAX_TIME_MS,
  runWithTimeout,
  wrapCollectionWithTimeout,
} = require("./timeout");
const { logger } = require("./structured-logger");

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
    const maxPoolSize = Math.max(8, Math.min(100, Number(process.env.MONGODB_MAX_POOL_SIZE || 30)));
    const minPoolSize = Math.max(2, Math.min(maxPoolSize, Number(process.env.MONGODB_MIN_POOL_SIZE || 4)));
    const client = new MongoClient(uri, {
      maxPoolSize,
      minPoolSize,
      maxConnecting: 6,
      maxIdleTimeMS: 45_000,
      waitQueueTimeoutMS: 5_000,
      serverSelectionTimeoutMS: 3000,
      connectTimeoutMS: 3000,
      socketTimeoutMS: 10000,
      retryWrites: true,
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
        db.collection("leads").createIndex({ purchasedBy: 1 }, { sparse: true }),
        db.collection("leads").createIndex({ buyerId: 1 }, { sparse: true }),
        db.collection("leads").createIndex({ category: 1, city: 1, isSold: 1 }),
        db.collection("leads").createIndex({ phone: 1 }, { sparse: true }),
        db.collection("leads").createIndex({ legacyId: 1 }, { sparse: true }),
        db.collection("saved_leads").createIndex({ userId: 1, purchasedAt: -1 }),
        db.collection("saved_leads").createIndex({ userId: 1, crmStage: 1 }),
        db.collection("saved_leads").createIndex({ userId: 1, followUpAt: 1 }),
        db.collection("saved_leads").createIndex({ userId: 1, assignedToUid: 1 }),
        db.collection("saved_leads_trash").createIndex({ userId: 1, deletedAt: -1 }),
        db.collection("saved_leads_trash").createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 }),
        db.collection("wallet_accounts").createIndex({ uid: 1 }, { sparse: true }),
        db.collection("wallet_accounts").createIndex({ canonicalEmail: 1 }, { sparse: true }),
        db.collection("wallet_accounts").createIndex({ phoneE164: 1 }, { sparse: true }),
        db.collection("wallet_accounts").createIndex({ updatedAt: -1 }),
        db.collection("user_profiles").createIndex({ uid: 1 }, { unique: true, sparse: true }),
        db.collection("user_integrations").createIndex({ uid: 1 }, { unique: true, sparse: true }),
        db.collection("outreach_templates").createIndex({ userId: 1, channel: 1, updatedAt: -1 }),
        db.collection("outreach_sequences").createIndex({ status: 1, nextRunAt: 1 }),
        db.collection("outreach_sequences").createIndex({ userId: 1, leadId: 1 }),
        db.collection("team_members").createIndex({ ownerUid: 1, status: 1 }),
        db.collection("team_members").createIndex({ memberUid: 1 }),
        db.collection("team_members").createIndex({ memberEmail: 1 }),
        db.collection("team_memberships").createIndex({ ownerUid: 1, status: 1, createdAt: -1 }),
        db.collection("team_memberships").createIndex({ memberEmail: 1, status: 1 }),
        db.collection("team_memberships").createIndex({ memberUid: 1, status: 1 }),
        db.collection("whatsapp_sessions").createIndex({ linked: 1, lastConnectedAt: -1 }),
        db.collection("google_messages_sessions").createIndex({ linked: 1, lastConnectedAt: -1 }),
        db.collection("instagram_sessions").createIndex({ uid: 1 }, { unique: true, sparse: true }),
        db.collection("discovery_jobs").createIndex({ status: 1, nextAttemptAt: 1 }),
        db.collection("discovery_jobs").createIndex({ userId: 1, createdAtMs: -1, createdAt: -1 }),
        db.collection("discovery_job_results").createIndex({ jobId: 1, leadKey: 1 }, { unique: true }),
        db.collection("wallet_orders").createIndex({ uid: 1, createdAt: -1 }),
        db.collection("wallet_payment_claims").createIndex({ paymentId: 1 }, { unique: true }),
        db.collection("manual_upi_requests").createIndex({ utr: 1 }, { unique: true }),
        db.collection("manual_upi_requests").createIndex({ uid: 1, createdAt: -1 }),
        db.collection("manual_upi_requests").createIndex({ status: 1, createdAt: -1 }),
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
        db.collection("error_events").createIndex({ fingerprint: 1 }, { unique: true }),
        db.collection("error_events").createIndex({ resolved: 1, lastSeenAt: -1 }),
        db.collection("error_events").createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 }),
        db.collection("user_two_factor").createIndex({ uid: 1 }, { unique: true }),
        db.collection("two_factor_challenges").createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 }),
        db.collection("two_factor_sessions").createIndex({ uid: 1, revokedAt: 1 }),
        db.collection("two_factor_sessions").createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 }),
        db.collection("nightly_reports").createIndex({ workspaceOwnerUid: 1, dateKey: -1 }, { unique: true }),
        db.collection("dead_letter_jobs").createIndex({ status: 1, updatedAt: -1 }),
        db.collection("audit_logs").createIndex({ createdAt: -1 }),
        db.collection("audit_logs").createIndex({ seq: -1 }),
        db.collection("audit_logs").createIndex({ actorUid: 1, createdAt: -1 }),
        db.collection("user_passkeys").createIndex({ credentialId: 1 }, { unique: true }),
        db.collection("user_passkeys").createIndex({ uid: 1, createdAt: -1 }),
        db.collection("webauthn_challenges").createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 }),
        db.collection("email_otp_verifications").createIndex({ uid: 1, usedAt: 1, createdAt: -1 }),
        db.collection("email_otp_verifications").createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 }),
        db.collection("app_config").createIndex({ updatedAt: -1 }),
        db.collection("phone_verification_otps").createIndex({ uid: 1, usedAt: 1, createdAt: -1 }),
        db.collection("phone_verification_otps").createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 }),
        db.collection("outreach_history_archive").createIndex({ userId: 1, archivedAt: -1 }),
        db.collection("outreach_history_archive").createIndex({ userId: 1, createdAt: -1 }),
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
  return wrapCollectionWithTimeout(db.collection(name), DEFAULT_MONGO_MAX_TIME_MS);
}

async function tryMongoCollection(name) {
  if (!isMongoConfigured()) return null;
  try {
    return await mongoCollection(name);
  } catch (error) {
    logger.warn("db.mongo_collection_unavailable", { collection: name, error });
    return null;
  }
}

async function pingMongoHealth() {
  if (!isMongoConfigured()) {
    return { ok: false, configured: false, latencyMs: null, maxPoolSize: 0 };
  }
  const startedAt = Date.now();
  try {
    const db = await mongoDb();
    await runWithTimeout(
      () => db.command({ ping: 1 }, { maxTimeMS: 4000 }),
      4500,
      "Database health check timed out.",
    );
    const maxPoolSize = Math.max(5, Math.min(100, Number(process.env.MONGODB_MAX_POOL_SIZE || 20)));
    return { ok: true, configured: true, latencyMs: Date.now() - startedAt, maxPoolSize };
  } catch (error) {
    return {
      ok: false,
      configured: true,
      latencyMs: Date.now() - startedAt,
      error: error?.message || "MongoDB ping failed",
    };
  }
}

async function closeMongoClient() {
  const promise = globalThis.__leadglutMongoClientPromise;
  resetMongoClientCache();
  if (!promise) return;
  try {
    const client = await promise;
    await client?.close?.();
  } catch {
    // Ignore close errors during shutdown
  }
}

module.exports = {
  MongoStoreError,
  closeMongoClient,
  ensureMongoIndexes,
  isMongoConfigured,
  isMongoUnavailableError,
  mongoCollection,
  mongoDb,
  pingMongoHealth,
  resetMongoClientCache,
  tryMongoCollection,
};
