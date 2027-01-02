"use strict";

const { isMongoConfigured, tryMongoCollection } = require("./mongo-client");
const { invalidateCachePrefix } = require("./ttl-cache");
const { logger } = require("./structured-logger");

function toMillisSafe(value) {
  if (!value) return 0;
  if (typeof value?.toMillis === "function") return value.toMillis();
  if (typeof value?.toDate === "function") return value.toDate().getTime();
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? 0 : value.getTime();
  if (typeof value === "object" && typeof value.seconds === "number") return value.seconds * 1000;
  if (typeof value === "object" && typeof value._seconds === "number") return value._seconds * 1000;
  if (typeof value === "string" || typeof value === "number") {
    const ms = new Date(value).getTime();
    return Number.isNaN(ms) ? 0 : ms;
  }
  return 0;
}

function canonicalTxKey(docId, data = {}) {
  const id = String(docId || "");
  if (id.startsWith("lead_purchase_")) return `lead:${id.slice("lead_purchase_".length)}`;
  if (id.startsWith("lead_")) return `lead:${id.slice("lead_".length)}`;
  if (id.startsWith("topup_")) return `topup:${id.slice("topup_".length)}`;
  if (id.startsWith("order_")) return `topup:${id.slice("order_".length)}`;
  if (data.type === "lead_purchase" && data.leadId) return `lead:${data.leadId}`;
  if (data.type === "topup" && data.orderId) return `topup:${data.orderId}`;
  return `doc:${id || Date.now()}`;
}

async function loadMongoWalletAccount(uid) {
  if (!uid || !isMongoConfigured()) return null;
  const col = await tryMongoCollection("wallet_accounts");
  if (!col) return null;
  return col.findOne({ _id: uid }).catch(() => null);
}

async function getPhoneVerificationWalletAccountsCollection() {
  if (!isMongoConfigured()) return null;
  const col = await tryMongoCollection("wallet_accounts");
  if (!col) {
    const error = new Error("Unable to check verified phone number uniqueness.");
    error.status = 503;
    error.code = "MONGODB_UNAVAILABLE";
    throw error;
  }
  return col;
}

async function loadMongoWalletAccountForPhoneVerification(uid) {
  if (!uid) return null;
  const col = await getPhoneVerificationWalletAccountsCollection();
  if (!col) return null;
  return col.findOne({ _id: uid }).catch((error) => {
    logger.warn("wallet.mongo_phone_verification_lookup_failed", { error });
    throw error;
  });
}

async function findMongoWalletAccountByPhone(phoneE164, excludeUid) {
  if (!phoneE164) return null;
  const col = await getPhoneVerificationWalletAccountsCollection();
  if (!col) return null;
  const verifiedOwnership = [
    { verifiedPhone: phoneE164 },
    { phoneVerified: true, phoneE164 },
  ];
  const query = excludeUid
    ? { $or: verifiedOwnership, _id: { $ne: excludeUid }, uid: { $ne: excludeUid } }
    : { $or: verifiedOwnership };
  return col.findOne(query).catch((error) => {
    logger.warn("wallet.mongo_phone_verification_lookup_failed", { error });
    throw error;
  });
}

async function syncWalletAccountToMongo(uid, fields = {}, now = new Date()) {
  if (!uid || !isMongoConfigured()) return false;
  const col = await tryMongoCollection("wallet_accounts");
  if (!col) return false;
  const cleanFields = { ...fields };
  delete cleanFields._id;
  delete cleanFields.createdAt;
  try {
    await col.updateOne(
      { _id: uid },
      {
        $set: {
          uid,
          ...cleanFields,
          updatedAt: now,
        },
        $setOnInsert: {
          createdAt: now,
        },
      },
      { upsert: true },
    );
    invalidateCachePrefix("admin:");
    return true;
  } catch (error) {
    logger.warn("wallet.mongo_account_sync_failed", { error });
    return false;
  }
}

async function recordWalletTransactionToMongo(uid, docId, entry = {}, now = new Date()) {
  if (!uid || !isMongoConfigured()) return false;
  const col = await tryMongoCollection("wallet_transactions");
  if (!col) return false;

  const createdDate = toMillisSafe(entry.createdAt) > 0 ? new Date(toMillisSafe(entry.createdAt)) : now;
  const createdAtMs = createdDate.getTime();
  const canonicalKey = canonicalTxKey(docId, entry);
  const type = String(entry.type || "topup");
  const rawAmountPaise = Number.isSafeInteger(entry.amountPaise)
    ? entry.amountPaise
    : Math.round(Number(entry.amount ?? 0) * 100);
  const amountPaise = (type === "lead_purchase" || type === "discovery_search") && rawAmountPaise > 0
    ? -rawAmountPaise
    : rawAmountPaise;
  const balanceAfter = Number.isSafeInteger(entry.balanceAfterPaise)
    ? entry.balanceAfterPaise / 100
    : entry.balanceAfter ?? null;

  try {
    await col.updateOne(
      { uid, canonicalKey },
      {
        $set: {
          uid,
          id: String(docId || canonicalKey),
          canonicalKey,
          type,
          amount: amountPaise / 100,
          amountPaise,
          balanceAfter,
          balanceAfterPaise: Number.isSafeInteger(entry.balanceAfterPaise) ? entry.balanceAfterPaise : null,
          leadId: entry.leadId || null,
          leadName: entry.leadName || null,
          note: entry.note || null,
          coupon: entry.couponCode || entry.coupon || null,
          orderId: entry.orderId || null,
          paymentId: entry.paymentId || null,
          paymentMethod: entry.paymentMethod || null,
          createdAt: createdDate,
          createdAtIso: createdDate.toISOString(),
          createdAtMs,
          updatedAt: now,
        },
        $setOnInsert: {
          insertedAt: now,
        },
      },
      { upsert: true },
    );
    invalidateCachePrefix("admin:");
    return true;
  } catch (error) {
    logger.warn("wallet.mongo_tx_write_failed", { error });
    return false;
  }
}

async function listMongoWalletTransactions(uid, limitCount = 50) {
  if (!uid || !isMongoConfigured()) return null;
  const col = await tryMongoCollection("wallet_transactions");
  if (!col) return null;
  try {
    const docs = await col
      .find({ uid })
      .sort({ createdAtMs: -1, id: -1 })
      .limit(Math.max(1, limitCount))
      .toArray();
    return docs.map((doc) => ({
      id: String(doc.id || doc._id || ""),
      type: String(doc.type || "topup"),
      amount: Number(doc.amount ?? 0),
      amountPaise: Number(doc.amountPaise ?? 0),
      balanceAfter: doc.balanceAfter ?? null,
      leadName: doc.leadName || null,
      note: doc.note || null,
      coupon: doc.coupon || null,
      orderId: doc.orderId || null,
      paymentId: doc.paymentId || null,
      paymentMethod: doc.paymentMethod || null,
      createdAtIso: doc.createdAtIso || null,
      createdAt: doc.createdAtMs
        ? {
            seconds: Math.floor(doc.createdAtMs / 1000),
            _seconds: Math.floor(doc.createdAtMs / 1000),
          }
        : null,
    }));
  } catch (error) {
    logger.warn("wallet.mongo_tx_read_failed", { error });
    return null;
  }
}

async function syncLeadPurchaseToMongo(
  uid,
  leadId,
  purchasedLead,
  updatedBalancePaise,
  ledgerEntry,
  now = new Date(),
) {
  if (!uid || !leadId || !isMongoConfigured()) return;
  const [leadsCol, savedCol] = await Promise.all([
    tryMongoCollection("leads"),
    tryMongoCollection("saved_leads"),
  ]);

  const tasks = [
    syncWalletAccountToMongo(uid, {
      walletBalancePaise: updatedBalancePaise,
      walletBalance: updatedBalancePaise / 100,
    }, now),
    recordWalletTransactionToMongo(uid, `lead_purchase_${leadId}`, ledgerEntry, now),
  ];

  if (leadsCol) {
    tasks.push(
      leadsCol.updateOne(
        { _id: leadId },
        {
          $set: {
            id: leadId,
            businessName: purchasedLead.name,
            name: purchasedLead.name,
            phone: purchasedLead.phone,
            work: purchasedLead.work,
            city: purchasedLead.location,
            website: purchasedLead.website || null,
            email: purchasedLead.email || null,
            instagram: purchasedLead.instagram || null,
            status: "purchased",
            buyerUid: uid,
            purchasedBy: uid,
            buyerId: uid,
            isSold: true,
            pricePaise: 100,
            price: 1,
            purchasedAt: purchasedLead.purchasedAt || now,
            updatedAt: now,
          },
          $setOnInsert: { createdAt: now },
        },
        { upsert: true },
      ).catch(() => undefined),
    );
  }

  if (savedCol) {
    tasks.push(
      savedCol.updateOne(
        { _id: `${uid}:${leadId}` },
        {
          $set: {
            ...purchasedLead,
            id: leadId,
            userId: uid,
            leadId,
            status: "purchased",
            purchasedAt: purchasedLead.purchasedAt || now,
            updatedAt: now,
          },
          $setOnInsert: { createdAt: now },
        },
        { upsert: true },
      ).catch(() => undefined),
    );
  }

  await Promise.all(tasks);
  invalidateCachePrefix("leads:");
  invalidateCachePrefix("admin:");
}

async function recordFirstTouchAttributionToMongo(uid, attribution, now = new Date()) {
  if (!uid || !attribution || !isMongoConfigured()) return false;
  const col = await tryMongoCollection("wallet_accounts");
  if (!col) return false;
  const source = typeof attribution.source === "string" ? attribution.source.trim().slice(0, 40) : "";
  if (!source) return false;
  try {
    const res = await col.updateOne(
      {
        _id: uid,
        $or: [
          { acquisitionSource: { $exists: false } },
          { acquisitionSource: null },
          { acquisitionSource: "" },
        ],
      },
      {
        $set: {
          acquisitionSource: source,
          acquisitionMedium: typeof attribution.medium === "string" ? attribution.medium.slice(0, 40) : "",
          acquisitionCampaign: typeof attribution.campaign === "string" ? attribution.campaign.slice(0, 48) : "",
          acquisitionContent: typeof attribution.content === "string" ? attribution.content.slice(0, 48) : "",
          acquisitionLandingPath: typeof attribution.landingPath === "string" ? attribution.landingPath.slice(0, 80) : "/",
          acquisitionReferrerHost: typeof attribution.referrerHost === "string" ? attribution.referrerHost.slice(0, 60) : "",
          acquisitionCapturedAt: now,
        },
      },
    );
    if (res.modifiedCount > 0) invalidateCachePrefix("admin:");
    return res.modifiedCount > 0;
  } catch (error) {
    logger.warn("wallet.mongo_attribution_sync_failed", { error });
    return false;
  }
}

module.exports = {
  canonicalTxKey,
  findMongoWalletAccountByPhone,
  listMongoWalletTransactions,
  loadMongoWalletAccount,
  loadMongoWalletAccountForPhoneVerification,
  recordFirstTouchAttributionToMongo,
  recordWalletTransactionToMongo,
  syncLeadPurchaseToMongo,
  syncWalletAccountToMongo,
};
