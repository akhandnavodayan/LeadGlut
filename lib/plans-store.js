"use strict";

const { isFirestoreQuotaOpen } = require("./api-errors");
const { isMongoConfigured, tryMongoCollection } = require("./mongo-client");
const { invalidateCachePrefix } = require("./ttl-cache");

const PLAN_CATALOG = Object.freeze([
  {
    id: "payg",
    name: "Pay-As-You-Go",
    priceInr: 0,
    creditsInr: 0,
    seatLimit: 1,
    webhookLimit: 1,
    removeWhatsappBranding: false,
    badge: "Default",
    features: [
      "Top up wallet anytime from ₹100",
      "Includes 'Powered by LeadGlut' WhatsApp footer",
      "WhatsApp Web, SMS & Email outreach",
    ],
  },
  {
    id: "starter",
    name: "Starter Growth",
    priceInr: 499,
    creditsInr: 500,
    seatLimit: 2,
    webhookLimit: 3,
    removeWhatsappBranding: true,
    badge: "Popular",
    features: [
      "₹500 wallet credits included monthly",
      "No 'Powered by LeadGlut' WhatsApp footer",
      "Up to 2 team seats · 3 Outbound webhooks",
    ],
  },
  {
    id: "pro",
    name: "Agency Pro",
    priceInr: 1499,
    creditsInr: 1800,
    seatLimit: 5,
    webhookLimit: 5,
    removeWhatsappBranding: true,
    badge: "Best Value",
    features: [
      "₹1,800 wallet credits included (20% bonus)",
      "No 'Powered by LeadGlut' WhatsApp footer",
      "Up to 5 team seats · 5 webhooks + priority queues",
    ],
  },
  {
    id: "agency",
    name: "Scale Agency",
    priceInr: 3999,
    creditsInr: 5000,
    seatLimit: 15,
    webhookLimit: 10,
    removeWhatsappBranding: true,
    badge: "Scale",
    features: [
      "₹5,000 wallet credits included (25% bonus)",
      "No 'Powered by LeadGlut' WhatsApp footer",
      "Up to 15 team seats · 10 webhooks + agency scale",
    ],
  },
]);

const PLAN_MAP = new Map(PLAN_CATALOG.map((p) => [p.id, p]));

function getPlanDefinition(planId) {
  const clean = typeof planId === "string" ? planId.trim().toLowerCase() : "payg";
  return PLAN_MAP.get(clean) || PLAN_MAP.get("payg");
}

async function loadWorkspacePlan({ db = null, mongoDb = null, userId, now = new Date() } = {}) {
  const cleanUid = typeof userId === "string" ? userId.trim() : "";
  const fallback = {
    planId: "payg",
    status: "active",
    expiresAt: null,
    activatedAt: null,
    seatLimit: 1,
    webhookLimit: 1,
    creditsGrantedInr: 0,
    removeWhatsappBranding: false,
  };
  if (!cleanUid) return fallback;

  let doc = null;
  const plansCol = mongoDb
    ? mongoDb.collection("workspace_plans")
    : isMongoConfigured()
      ? await tryMongoCollection("workspace_plans")
      : null;
  if (plansCol) {
    doc = await plansCol.findOne({ _id: cleanUid, userId: cleanUid }).catch(() => null);
  }
  if (!doc && db && !isFirestoreQuotaOpen()) {
    const snap = await db.collection("users").doc(cleanUid).collection("billing").doc("plan").get().catch(() => null);
    if (snap?.exists) doc = snap.data() || null;
  }
  if (!doc) return fallback;

  const def = getPlanDefinition(doc.planId);
  const expDate = doc.expiresAt?.toDate ? doc.expiresAt.toDate() : doc.expiresAt ? new Date(doc.expiresAt) : null;
  const expired = Boolean(def.id !== "payg" && expDate && expDate.getTime() <= now.getTime());
  const effectiveDef = expired ? getPlanDefinition("payg") : def;

  return {
    planId: effectiveDef.id,
    status: expired ? "expired" : String(doc.status || "active"),
    expiresAt: expDate ? expDate.toISOString() : null,
    activatedAt: doc.activatedAt ? new Date(doc.activatedAt?.toDate ? doc.activatedAt.toDate() : doc.activatedAt).toISOString() : null,
    seatLimit: effectiveDef.seatLimit,
    webhookLimit: effectiveDef.webhookLimit,
    creditsGrantedInr: Number(doc.creditsGrantedInr ?? 0),
    removeWhatsappBranding: Boolean(effectiveDef.removeWhatsappBranding),
  };
}

async function activateWorkspacePlan({
  db = null,
  mongoDb = null,
  userId,
  planId,
  orderId = null,
  paymentId = null,
  durationDays = 30,
  now = new Date(),
} = {}) {
  const cleanUid = typeof userId === "string" ? userId.trim() : "";
  const def = getPlanDefinition(planId);
  const expiresAt = def.id === "payg"
    ? null
    : new Date(now.getTime() + Math.max(1, Number(durationDays) || 30) * 24 * 60 * 60 * 1000);

  const record = {
    _id: cleanUid,
    userId: cleanUid,
    planId: def.id,
    status: "active",
    priceInr: def.priceInr,
    creditsGrantedInr: def.creditsInr,
    seatLimit: def.seatLimit,
    webhookLimit: def.webhookLimit,
    removeWhatsappBranding: Boolean(def.removeWhatsappBranding),
    ...(orderId ? { lastOrderId: orderId } : {}),
    ...(paymentId ? { lastPaymentId: paymentId } : {}),
    activatedAt: now,
    expiresAt,
    updatedAt: now,
  };

  const plansCol = mongoDb
    ? mongoDb.collection("workspace_plans")
    : isMongoConfigured()
      ? await tryMongoCollection("workspace_plans")
      : null;
  if (plansCol) {
    await plansCol
      .updateOne(
        { _id: cleanUid },
        { $set: record, $setOnInsert: { createdAt: now } },
        { upsert: true },
      )
      .catch(() => undefined);
  }

  if (db && !isFirestoreQuotaOpen()) {
    await db
      .collection("users")
      .doc(cleanUid)
      .collection("billing")
      .doc("plan")
      .set(record, { merge: true })
      .catch(() => undefined);
  }

  invalidateCachePrefix(`plans:${cleanUid}`);
  return {
    planId: def.id,
    status: "active",
    expiresAt: expiresAt ? expiresAt.toISOString() : null,
    activatedAt: now.toISOString(),
    seatLimit: def.seatLimit,
    webhookLimit: def.webhookLimit,
    creditsGrantedInr: def.creditsInr,
    removeWhatsappBranding: Boolean(def.removeWhatsappBranding),
  };
}

module.exports = {
  PLAN_CATALOG,
  activateWorkspacePlan,
  getPlanDefinition,
  loadWorkspacePlan,
};
