"use strict";

const DEFAULT_MAX_STRIKES = 3;
const BASE_PENALTY_SEC = 30;
const MAX_PENALTY_SEC = 900;

function getStrikeMap() {
  if (!globalThis.__leadglutBotStrikes) {
    globalThis.__leadglutBotStrikes = new Map();
  }
  return globalThis.__leadglutBotStrikes;
}

function resetBotStrikesForTest() {
  getStrikeMap().clear();
}

function recordBotStrike(ip, routeKey = "global", nowMs = Date.now()) {
  const cleanIp = String(ip || "unknown").trim() || "unknown";
  const key = `${routeKey}:${cleanIp}`;
  const store = getStrikeMap();
  const prev = store.get(key) || { count: 0, blockedUntilMs: 0, updatedAtMs: nowMs };

  // Reset strike memory after 2 hours of clean behavior
  const decayedCount = nowMs - prev.updatedAtMs > 2 * 60 * 60 * 1000 ? 0 : prev.count;
  const count = decayedCount + 1;
  let blockedUntilMs = prev.blockedUntilMs;
  if (count >= DEFAULT_MAX_STRIKES) {
    const exponent = Math.min(5, count - DEFAULT_MAX_STRIKES);
    const penaltySec = Math.min(MAX_PENALTY_SEC, BASE_PENALTY_SEC * Math.pow(2, exponent));
    blockedUntilMs = Math.max(blockedUntilMs, nowMs + penaltySec * 1000);
  }
  store.set(key, { count, blockedUntilMs, updatedAtMs: nowMs });
  return { count, blockedUntilMs };
}

function assessBotRequest({
  ip = "unknown",
  routeKey = "public",
  honeypot = "",
  formLoadedAt,
  minHumanElapsedMs = 800,
  nowMs = Date.now(),
} = {}) {
  const cleanIp = String(ip || "unknown").trim() || "unknown";
  const key = `${routeKey}:${cleanIp}`;
  const existing = getStrikeMap().get(key);

  if (existing && existing.blockedUntilMs > nowMs) {
    const retryAfter = Math.max(1, Math.ceil((existing.blockedUntilMs - nowMs) / 1000));
    return {
      allowed: false,
      status: 429,
      retryAfter,
      reason: "progressive_cooldown",
      message: "Too many rapid automated requests. Please wait a moment and try again.",
    };
  }

  if (typeof honeypot === "string" && honeypot.trim().length > 0) {
    recordBotStrike(cleanIp, routeKey, nowMs);
    return {
      allowed: false,
      status: 400,
      retryAfter: 60,
      reason: "honeypot_filled",
      message: "Submission could not be verified. Please refresh and try again.",
    };
  }

  if (typeof formLoadedAt === "number" && Number.isFinite(formLoadedAt) && formLoadedAt > 0) {
    const elapsed = nowMs - formLoadedAt;
    if (elapsed >= 0 && elapsed < minHumanElapsedMs) {
      const strike = recordBotStrike(cleanIp, routeKey, nowMs);
      const retryAfter = strike.blockedUntilMs > nowMs
        ? Math.max(1, Math.ceil((strike.blockedUntilMs - nowMs) / 1000))
        : 15;
      return {
        allowed: false,
        status: strike.blockedUntilMs > nowMs ? 429 : 400,
        retryAfter,
        reason: "submitted_too_fast",
        message: "Submission was sent too quickly. Please review your details and submit again.",
      };
    }
  }

  return { allowed: true, status: 200, retryAfter: 0, reason: null, message: "" };
}

module.exports = {
  assessBotRequest,
  recordBotStrike,
  resetBotStrikesForTest,
};
