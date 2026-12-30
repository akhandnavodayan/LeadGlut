"use strict";

const DEFAULT_WHATSAPP_LIMIT = 20;
const DEFAULT_SMS_LIMIT = 100;

/**
 * Gradual warm-up limit for newly paired WhatsApp / Google Messages sessions to
 * minimize Meta / carrier spam flags during Days 1-5, while keeping pre-existing
 * or explicit warmupBypass sessions at full capacity.
 */
function computeChannelWarmupLimit({
  channel = "whatsapp",
  linkedAt = null,
  warmupEnabled = true,
  fullLimit = null,
  now = new Date(),
} = {}) {
  const defaultMax = channel === "sms" ? DEFAULT_SMS_LIMIT : DEFAULT_WHATSAPP_LIMIT;
  const resolvedFull = Math.max(1, Number(fullLimit) || defaultMax);
  if (!warmupEnabled || !linkedAt) {
    return {
      active: false,
      channel,
      dayAge: null,
      effectiveLimit: resolvedFull,
      fullLimit: resolvedFull,
      stageLabel: warmupEnabled === false ? "Warm-up bypassed (aged number)" : "Full capacity",
    };
  }

  const linkedDate = linkedAt instanceof Date ? linkedAt : new Date(linkedAt);
  if (Number.isNaN(linkedDate.getTime())) {
    return {
      active: false,
      channel,
      dayAge: null,
      effectiveLimit: resolvedFull,
      fullLimit: resolvedFull,
      stageLabel: "Full capacity",
    };
  }

  const elapsedMs = Math.max(0, now.getTime() - linkedDate.getTime());
  const dayAge = Math.floor(elapsedMs / (24 * 60 * 60 * 1000));

  let rampLimit = resolvedFull;
  let stageLabel = "Warm-up complete";
  if (channel === "sms") {
    if (dayAge < 2) {
      rampLimit = Math.min(resolvedFull, 25);
      stageLabel = `SIM Warm-up Day ${dayAge + 1} (${rampLimit}/day)`;
    } else if (dayAge < 5) {
      rampLimit = Math.min(resolvedFull, 55);
      stageLabel = `SIM Warm-up Day ${dayAge + 1} (${rampLimit}/day)`;
    }
  } else {
    if (dayAge < 2) {
      rampLimit = Math.min(resolvedFull, 8);
      stageLabel = `Warm-up Day ${dayAge + 1} (${rampLimit}/day)`;
    } else if (dayAge < 5) {
      rampLimit = Math.min(resolvedFull, 14);
      stageLabel = `Warm-up Day ${dayAge + 1} (${rampLimit}/day)`;
    }
  }

  return {
    active: rampLimit < resolvedFull,
    channel,
    dayAge,
    effectiveLimit: rampLimit,
    fullLimit: resolvedFull,
    stageLabel,
  };
}

module.exports = {
  DEFAULT_SMS_LIMIT,
  DEFAULT_WHATSAPP_LIMIT,
  computeChannelWarmupLimit,
};
