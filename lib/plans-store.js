"use strict";

const { createHash } = require("node:crypto");
const { isFirestoreQuotaOpen } = require("./api-errors");
const { isMongoConfigured, tryMongoCollection } = require("./mongo-client");
const { invalidateCachePrefix } = require("./ttl-cache");
const { runWithTimeout } = require("./timeout");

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
      "Top up wallet anytime from ₹1",
      "Includes 'Powered by LeadGlut' WhatsApp footer",
      "WhatsApp Web, SMS & Email outreach",
    ],
  },
  {
    id: "starter",
    name: "Starter Growth",
    priceInr: 1,
    creditsInr: 1,
    seatLimit: 2,
    webhookLimit: 3,
    removeWhatsappBranding: true,
    badge: "Popular",
    features: [
      "₹1 wallet credit included monthly",
      "No 'Powered by LeadGlut' WhatsApp footer",
      "Up to 2 team seats · 3 Outbound webhooks",
    ],
  },
  {
    id: "pro",
    name: "Agency Pro",
    priceInr: 2,
    creditsInr: 2,
    seatLimit: 5,
    webhookLimit: 5,
    removeWhatsappBranding: true,
    badge: "Best Value",
    features: [
      "₹2 wallet credits included monthly",
      "No 'Powered by LeadGlut' WhatsApp footer",
      "Up to 5 team seats · 5 webhooks + priority queues",
    ],
  },
  {
    id: "agency",
    name: "Scale Agency",
    priceInr: 3,
    creditsInr: 3,
    seatLimit: 15,
    webhookLimit: 10,
    removeWhatsappBranding: true,
    badge: "Scale",
    features: [
      "₹3 wallet credits included monthly",
      "No 'Powered by LeadGlut' WhatsApp footer",
      "Up to 15 team seats · 10 webhooks + agency scale",
    ],
  },
]);

const PLAN_MAP = new Map(PLAN_CATALOG.map((p) => [p.id, p]));

function formatInrText(amount) {
  return `₹${Number(amount || 0).toLocaleString("en-IN")}`;
}

function buildDynamicPlanEntry(basePlan, pricingSettings = null) {
  const minRechargeInr = Number(pricingSettings?.minRechargeInr ?? 1) || 1;
  if (basePlan.id === "payg") {
    return {
      ...basePlan,
      features: [
        `Top up wallet anytime from ${formatInrText(minRechargeInr)}`,
        "Includes 'Powered by LeadGlut' WhatsApp footer",
        "WhatsApp Web, SMS & Email outreach",
      ],
    };
  }
  const tierPricing = pricingSettings?.planPricing?.[basePlan.id];
  const priceInr = Number.isInteger(tierPricing?.priceInr) ? tierPricing.priceInr : basePlan.priceInr;
  const creditsInr = Number.isInteger(tierPricing?.creditsInr) ? tierPricing.creditsInr : basePlan.creditsInr;
  const suffixFeature = basePlan.id === "starter"
    ? `Up to ${basePlan.seatLimit} team seats · ${basePlan.webhookLimit} Outbound webhooks`
    : basePlan.id === "pro"
      ? `Up to ${basePlan.seatLimit} team seats · ${basePlan.webhookLimit} webhooks + priority queues`
      : `Up to ${basePlan.seatLimit} team seats · ${basePlan.webhookLimit} webhooks + agency scale`;
  return {
    ...basePlan,
    priceInr,
    creditsInr,
    features: [
      `${formatInrText(creditsInr)} wallet credit${creditsInr === 1 ? "" : "s"} included monthly`,
      "No 'Powered by LeadGlut' WhatsApp footer",
      suffixFeature,
    ],
  };
}

function buildPlanCatalog(pricingSettings = null) {
  return PLAN_CATALOG.map((plan) => buildDynamicPlanEntry(plan, pricingSettings));
}

function getPlanDefinition(planId, pricingSettings = null) {
  const clean = typeof planId === "string" ? planId.trim().toLowerCase() : "payg";
  const base = PLAN_MAP.get(clean) || PLAN_MAP.get("payg");
  return pricingSettings ? buildDynamicPlanEntry(base, pricingSettings) : base;
}

function toIsoNullable(value) {
  if (!value) return null;
  const resolved = value?.toDate ? value.toDate() : new Date(value);
  return Number.isNaN(resolved.getTime()) ? null : resolved.toISOString();
}

function resolveEnvPlanId(planId) {
  const clean = typeof planId === "string" ? planId.trim().toUpperCase() : "";
  if (!clean || clean === "PAYG") return "";
  const val = process.env[`RAZORPAY_PLAN_ID_${clean}`];
  return typeof val === "string" ? val.trim() : "";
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
    billingMode: null,
    subscriptionId: null,
    autopayEnabled: false,
    autopayStatus: null,
    nextBillingAt: null,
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
  const subscriptionId = typeof doc.subscriptionId === "string" && doc.subscriptionId.trim() ? doc.subscriptionId.trim() : null;
  const autopayStatus = typeof doc.autopayStatus === "string" && doc.autopayStatus.trim() ? doc.autopayStatus.trim() : null;
  const autopayEnabled = Boolean(!expired && doc.autopayEnabled === true && subscriptionId);

  return {
    planId: effectiveDef.id,
    status: expired ? "expired" : String(doc.status || "active"),
    expiresAt: expDate ? expDate.toISOString() : null,
    activatedAt: toIsoNullable(doc.activatedAt),
    seatLimit: effectiveDef.seatLimit,
    webhookLimit: effectiveDef.webhookLimit,
    creditsGrantedInr: Number(doc.creditsGrantedInr ?? 0),
    removeWhatsappBranding: Boolean(effectiveDef.removeWhatsappBranding),
    billingMode: doc.billingMode === "autopay" ? "autopay" : effectiveDef.id === "payg" ? null : "one_time",
    subscriptionId,
    autopayEnabled,
    autopayStatus,
    nextBillingAt: toIsoNullable(doc.nextBillingAt),
  };
}

async function activateWorkspacePlan({
  db = null,
  mongoDb = null,
  userId,
  planId,
  orderId = null,
  paymentId = null,
  subscriptionId = null,
  billingMode = null,
  autopayEnabled = null,
  autopayStatus = null,
  nextBillingAt = null,
  durationDays = 30,
  now = new Date(),
  pricingSettings = null,
} = {}) {
  const cleanUid = typeof userId === "string" ? userId.trim() : "";
  const def = getPlanDefinition(planId, pricingSettings);
  const expiresAt = def.id === "payg"
    ? null
    : new Date(now.getTime() + Math.max(1, Number(durationDays) || 30) * 24 * 60 * 60 * 1000);
  const nextBillingDate = nextBillingAt ? new Date(nextBillingAt) : null;
  const validNextBillingDate =
    nextBillingDate && !Number.isNaN(nextBillingDate.getTime()) ? nextBillingDate : null;
  const resolvedMode = def.id === "payg"
    ? null
    : billingMode === "autopay" || subscriptionId
      ? "autopay"
      : "one_time";
  const resolvedAutopay = def.id === "payg"
    ? false
    : typeof autopayEnabled === "boolean"
      ? autopayEnabled
      : Boolean(subscriptionId);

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
    billingMode: resolvedMode,
    autopayEnabled: resolvedAutopay,
    ...(subscriptionId ? { subscriptionId: String(subscriptionId).trim() } : def.id === "payg" ? { subscriptionId: null } : {}),
    ...(autopayStatus ? { autopayStatus: String(autopayStatus).trim() } : def.id === "payg" ? { autopayStatus: null } : {}),
    ...(validNextBillingDate ? { nextBillingAt: validNextBillingDate } : def.id === "payg" ? { nextBillingAt: null } : {}),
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
    billingMode: resolvedMode,
    subscriptionId: record.subscriptionId ?? null,
    autopayEnabled: resolvedAutopay,
    autopayStatus: record.autopayStatus ?? null,
    nextBillingAt: validNextBillingDate ? validNextBillingDate.toISOString() : null,
  };
}

async function updateWorkspaceAutopayState({
  db = null,
  mongoDb = null,
  userId,
  subscriptionId,
  autopayEnabled = false,
  autopayStatus = "cancelled",
  nextBillingAt = null,
  now = new Date(),
} = {}) {
  const cleanUid = typeof userId === "string" ? userId.trim() : "";
  if (!cleanUid) return null;

  const nextBillingDate = nextBillingAt ? new Date(nextBillingAt) : null;
  const validNextBillingDate =
    nextBillingDate && !Number.isNaN(nextBillingDate.getTime()) ? nextBillingDate : null;

  const patch = {
    autopayEnabled: Boolean(autopayEnabled),
    autopayStatus: String(autopayStatus || "cancelled"),
    ...(subscriptionId ? { subscriptionId: String(subscriptionId).trim() } : {}),
    ...(validNextBillingDate ? { nextBillingAt: validNextBillingDate } : !autopayEnabled ? { nextBillingAt: null } : {}),
    updatedAt: now,
  };

  const plansCol = mongoDb
    ? mongoDb.collection("workspace_plans")
    : isMongoConfigured()
      ? await tryMongoCollection("workspace_plans")
      : null;
  const subsCol = mongoDb
    ? mongoDb.collection("workspace_subscriptions")
    : isMongoConfigured()
      ? await tryMongoCollection("workspace_subscriptions")
      : null;

  await Promise.all([
    plansCol
      ? plansCol.updateOne({ _id: cleanUid }, { $set: patch }).catch(() => undefined)
      : Promise.resolve(),
    subsCol && subscriptionId
      ? subsCol
          .updateOne(
            { _id: String(subscriptionId).trim() },
            {
              $set: {
                status: String(autopayStatus || "cancelled"),
                autopayEnabled: Boolean(autopayEnabled),
                updatedAt: now,
                ...(validNextBillingDate ? { nextBillingAt: validNextBillingDate } : {}),
              },
            },
          )
          .catch(() => undefined)
      : Promise.resolve(),
    db && !isFirestoreQuotaOpen()
      ? db
          .collection("users")
          .doc(cleanUid)
          .collection("billing")
          .doc("plan")
          .set(patch, { merge: true })
          .catch(() => undefined)
      : Promise.resolve(),
  ]);

  invalidateCachePrefix(`plans:${cleanUid}`);
  return loadWorkspacePlan({ db, mongoDb, userId: cleanUid, now });
}

async function ensureRazorpayPlanId({
  razorpay,
  plan,
  credentialEpoch = "default",
  db = null,
  mongoDb = null,
  now = new Date(),
} = {}) {
  if (!plan || plan.id === "payg" || plan.priceInr <= 0) {
    throw new Error("A paid workspace plan is required for Autopay.");
  }

  const basePlan = PLAN_MAP.get(plan.id);
  const matchesBaselinePrice = Boolean(basePlan && Number(basePlan.priceInr) === Number(plan.priceInr));
  const fromEnv = matchesBaselinePrice ? resolveEnvPlanId(plan.id) : "";
  if (fromEnv) return fromEnv;

  const payablePaise = plan.priceInr * 100;
  const catalogId = createHash("sha256")
    .update(`${credentialEpoch}:${plan.id}:${payablePaise}:monthly:1`)
    .digest("hex")
    .slice(0, 32);

  const catalogCol = mongoDb
    ? mongoDb.collection("razorpay_plan_catalog")
    : isMongoConfigured()
      ? await tryMongoCollection("razorpay_plan_catalog")
      : null;

  if (catalogCol) {
    const existing = await catalogCol.findOne({ _id: catalogId }).catch(() => null);
    if (existing && typeof existing.rzpPlanId === "string" && existing.rzpPlanId.startsWith("plan_")) {
      return existing.rzpPlanId;
    }
  }

  if (db && !isFirestoreQuotaOpen()) {
    const fsDoc = await db.collection("razorpay_plan_catalog").doc(catalogId).get().catch(() => null);
    const fsPlanId = fsDoc?.exists ? fsDoc.get("rzpPlanId") : null;
    if (typeof fsPlanId === "string" && fsPlanId.startsWith("plan_")) {
      return fsPlanId;
    }
  }

  const created = await runWithTimeout(
    () =>
      razorpay.plans.create({
        period: "monthly",
        interval: 1,
        item: {
          name: `LeadGlut ${plan.name} (Monthly Autopay)`,
          amount: payablePaise,
          currency: "INR",
          description: `Monthly subscription (${plan.creditsInr} INR monthly credits + White-Label WhatsApp)`,
        },
        notes: {
          app: "leadglut",
          planId: plan.id,
          priceInr: String(plan.priceInr),
        },
      }),
    10_000,
    "Payment gateway timed out while registering monthly subscription plan.",
  );

  const rzpPlanId = typeof created?.id === "string" ? created.id.trim() : "";
  if (!rzpPlanId) {
    throw new Error("Razorpay returned an invalid subscription plan response.");
  }

  const docRecord = {
    _id: catalogId,
    rzpPlanId,
    planId: plan.id,
    amountPaise: payablePaise,
    period: "monthly",
    interval: 1,
    credentialEpoch,
    updatedAt: now,
  };

  if (catalogCol) {
    await catalogCol
      .updateOne(
        { _id: catalogId },
        { $set: docRecord, $setOnInsert: { createdAt: now } },
        { upsert: true },
      )
      .catch(() => undefined);
  }
  if (db && !isFirestoreQuotaOpen()) {
    await db
      .collection("razorpay_plan_catalog")
      .doc(catalogId)
      .set(docRecord, { merge: true })
      .catch(() => undefined);
  }

  return rzpPlanId;
}

module.exports = {
  PLAN_CATALOG,
  activateWorkspacePlan,
  buildPlanCatalog,
  ensureRazorpayPlanId,
  getPlanDefinition,
  loadWorkspacePlan,
  updateWorkspaceAutopayState,
};
