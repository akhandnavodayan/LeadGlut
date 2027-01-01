"use strict";

const { isFirestoreQuotaOpen, isQuotaExceededError, runFirestoreWithGuard } = require("./api-errors");
const { isMongoConfigured, tryMongoCollection } = require("./mongo-client");
const shared = require("./pricing-config-shared");

function validatePricingSettingsUpdate(input) {
  const src = input && typeof input === "object" ? input : {};
  const minRecharge = Number(src.minRechargeInr ?? shared.DEFAULT_MIN_RECHARGE_INR);
  if (
    !Number.isInteger(minRecharge) ||
    minRecharge < shared.MIN_ALLOWED_RECHARGE_INR ||
    minRecharge > shared.MAX_ALLOWED_RECHARGE_INR
  ) {
    throw new Error(
      `Minimum recharge limit must be a whole rupee amount between ₹${shared.MIN_ALLOWED_RECHARGE_INR} and ₹${shared.MAX_ALLOWED_RECHARGE_INR}.`,
    );
  }

  const rawPlanPricing = src.planPricing && typeof src.planPricing === "object" ? src.planPricing : null;
  const planPricing = {};
  for (const tierKey of ["starter", "pro", "agency"]) {
    const fallback = shared.DEFAULT_PLAN_PRICING[tierKey];
    const rawTier = rawPlanPricing && typeof rawPlanPricing[tierKey] === "object" ? rawPlanPricing[tierKey] : null;
    const priceInr = rawTier && rawTier.priceInr !== undefined ? Number(rawTier.priceInr) : fallback.priceInr;
    const creditsInr = rawTier && rawTier.creditsInr !== undefined ? Number(rawTier.creditsInr) : fallback.creditsInr;
    if (
      !Number.isInteger(priceInr) ||
      priceInr < shared.MIN_PAID_PLAN_PRICE_INR ||
      priceInr > shared.MAX_PAID_PLAN_PRICE_INR
    ) {
      throw new Error(
        `${tierKey.toUpperCase()} monthly price must be a whole rupee amount between ₹${shared.MIN_PAID_PLAN_PRICE_INR} and ₹${shared.MAX_PAID_PLAN_PRICE_INR}.`,
      );
    }
    if (
      !Number.isInteger(creditsInr) ||
      creditsInr < shared.MIN_PAID_PLAN_CREDITS_INR ||
      creditsInr > shared.MAX_PAID_PLAN_CREDITS_INR
    ) {
      throw new Error(
        `${tierKey.toUpperCase()} monthly credits must be a whole rupee amount between ₹${shared.MIN_PAID_PLAN_CREDITS_INR} and ₹${shared.MAX_PAID_PLAN_CREDITS_INR}.`,
      );
    }
    planPricing[tierKey] = { priceInr, creditsInr };
  }

  return {
    welcomeBonus: shared.DEFAULT_WELCOME_BONUS_INR,
    leadPrice: shared.DEFAULT_LEAD_PRICE_INR,
    minRechargeInr: minRecharge,
    planPricing,
  };
}

async function loadAppPricingSettings({ db = null, mongoDb = null } = {}) {
  try {
    let rawDoc = null;
    if (mongoDb) {
      rawDoc = await mongoDb.collection("app_settings").findOne({ _id: "app" }).catch(() => null);
    } else if (isMongoConfigured()) {
      const col = await tryMongoCollection("app_settings").catch(() => null);
      if (col) {
        rawDoc = await col.findOne({ _id: "app" }).catch(() => null);
      }
    }

    if (!rawDoc && db && !isFirestoreQuotaOpen()) {
      try {
        const snap = await runFirestoreWithGuard(() => db.collection("settings").doc("app").get(), 2500);
        if (snap?.exists) rawDoc = snap.data() || null;
      } catch (err) {
        if (!isQuotaExceededError(err)) {
          return shared.normalizeAppPricingSettings(null);
        }
      }
    }

    return shared.normalizeAppPricingSettings(rawDoc);
  } catch {
    return shared.normalizeAppPricingSettings(null);
  }
}

module.exports = {
  ...shared,
  loadAppPricingSettings,
  validatePricingSettingsUpdate,
};
