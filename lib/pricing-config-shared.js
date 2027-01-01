"use strict";

const DEFAULT_WELCOME_BONUS_INR = 10;
const DEFAULT_LEAD_PRICE_INR = 1;
const DEFAULT_MIN_RECHARGE_INR = 1;
const MIN_ALLOWED_RECHARGE_INR = 1;
const MAX_ALLOWED_RECHARGE_INR = 5000;
const MIN_PAID_PLAN_PRICE_INR = 1;
const MAX_PAID_PLAN_PRICE_INR = 50000;
const MIN_PAID_PLAN_CREDITS_INR = 0;
const MAX_PAID_PLAN_CREDITS_INR = 50000;

const DEFAULT_PLAN_PRICING = Object.freeze({
  starter: Object.freeze({ priceInr: 1, creditsInr: 1 }),
  pro: Object.freeze({ priceInr: 2, creditsInr: 2 }),
  agency: Object.freeze({ priceInr: 3, creditsInr: 3 }),
});

const DEFAULT_APP_PRICING = Object.freeze({
  welcomeBonus: DEFAULT_WELCOME_BONUS_INR,
  leadPrice: DEFAULT_LEAD_PRICE_INR,
  minRechargeInr: DEFAULT_MIN_RECHARGE_INR,
  planPricing: DEFAULT_PLAN_PRICING,
});

function clampInt(value, fallback, min, max) {
  const num = Number(value);
  if (!Number.isFinite(num)) return fallback;
  const rounded = Math.round(num);
  if (rounded < min) return min;
  if (rounded > max) return max;
  return rounded;
}

function normalizePlanTierPricing(rawTier, fallback) {
  const tier = rawTier && typeof rawTier === "object" ? rawTier : {};
  return {
    priceInr: clampInt(tier.priceInr, fallback.priceInr, MIN_PAID_PLAN_PRICE_INR, MAX_PAID_PLAN_PRICE_INR),
    creditsInr: clampInt(
      tier.creditsInr,
      fallback.creditsInr,
      MIN_PAID_PLAN_CREDITS_INR,
      MAX_PAID_PLAN_CREDITS_INR,
    ),
  };
}

function normalizeAppPricingSettings(raw) {
  const src = raw && typeof raw === "object" ? raw : {};
  const rawPlanPricing = src.planPricing && typeof src.planPricing === "object" ? src.planPricing : {};
  return {
    welcomeBonus: DEFAULT_WELCOME_BONUS_INR,
    leadPrice: DEFAULT_LEAD_PRICE_INR,
    minRechargeInr: clampInt(
      src.minRechargeInr,
      DEFAULT_MIN_RECHARGE_INR,
      MIN_ALLOWED_RECHARGE_INR,
      MAX_ALLOWED_RECHARGE_INR,
    ),
    planPricing: {
      starter: normalizePlanTierPricing(rawPlanPricing.starter, DEFAULT_PLAN_PRICING.starter),
      pro: normalizePlanTierPricing(rawPlanPricing.pro, DEFAULT_PLAN_PRICING.pro),
      agency: normalizePlanTierPricing(rawPlanPricing.agency, DEFAULT_PLAN_PRICING.agency),
    },
  };
}

function buildQuickRechargePresets(minRechargeInr = DEFAULT_MIN_RECHARGE_INR) {
  const minAmt = clampInt(
    minRechargeInr,
    DEFAULT_MIN_RECHARGE_INR,
    MIN_ALLOWED_RECHARGE_INR,
    MAX_ALLOWED_RECHARGE_INR,
  );
  const candidates = [minAmt, 10, 50, 100, 500, 1000, 2000, 5000];
  const unique = [];
  for (const val of candidates) {
    if (val >= minAmt && !unique.includes(val)) {
      unique.push(val);
    }
    if (unique.length >= 6) break;
  }
  return unique;
}

module.exports = {
  DEFAULT_APP_PRICING,
  DEFAULT_LEAD_PRICE_INR,
  DEFAULT_MIN_RECHARGE_INR,
  DEFAULT_PLAN_PRICING,
  DEFAULT_WELCOME_BONUS_INR,
  MAX_ALLOWED_RECHARGE_INR,
  MAX_PAID_PLAN_CREDITS_INR,
  MAX_PAID_PLAN_PRICE_INR,
  MIN_ALLOWED_RECHARGE_INR,
  MIN_PAID_PLAN_CREDITS_INR,
  MIN_PAID_PLAN_PRICE_INR,
  buildQuickRechargePresets,
  normalizeAppPricingSettings,
};
