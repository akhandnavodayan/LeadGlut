"use strict";

const crypto = require("node:crypto");

const REFERRAL_CODE_PREFIX = "LG";
const REFERRAL_REWARD_PAISE = 2500;
const REFERRAL_MIN_TOPUP_PAISE = 10_000;

function isReferralTopupEligible(amountPaise) {
  return Number.isSafeInteger(amountPaise) && amountPaise >= REFERRAL_MIN_TOPUP_PAISE;
}

function generateReferralCode(uid) {
  const hash = crypto
    .createHash("sha256")
    .update(`leadglut:ref:${String(uid || "")}`)
    .digest("hex")
    .toUpperCase()
    .slice(0, 6);
  return `${REFERRAL_CODE_PREFIX}${hash}`;
}

function normalizeReferralCode(input) {
  if (typeof input !== "string") return "";
  const cleaned = input.trim().toUpperCase().replace(/[^A-Z0-9]/g, "");
  if (!cleaned.startsWith(REFERRAL_CODE_PREFIX) || cleaned.length < 6 || cleaned.length > 16) {
    return "";
  }
  return cleaned;
}

module.exports = {
  REFERRAL_REWARD_PAISE,
  REFERRAL_MIN_TOPUP_PAISE,
  generateReferralCode,
  isReferralTopupEligible,
  normalizeReferralCode,
};
