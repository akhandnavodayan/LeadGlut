"use strict";

const RETRYABLE_STATUSES = new Set([408, 425, 429, 502, 503, 504]);
const RETRYABLE_ERROR_CODES = new Set([
  "ECONNRESET",
  "ECONNREFUSED",
  "ETIMEDOUT",
  "EPIPE",
  "EAI_AGAIN",
  "ENOTFOUND",
  "UND_ERR_CONNECT_TIMEOUT",
]);

function computeBackoffWithJitter({
  attempt = 1,
  baseMs = 1000,
  factor = 2,
  maxDelayMs = 60_000,
  jitterRatio = 0.25,
  random = Math.random,
} = {}) {
  const safeAttempt = Math.max(1, Math.floor(Number(attempt) || 1));
  const safeBase = Math.max(10, Number(baseMs) || 10);
  const safeFactor = Math.max(1, Number(factor) || 2);
  const safeMax = Math.max(50, Number(maxDelayMs) || 60_000);
  const raw = Math.min(safeMax, safeBase * (safeFactor ** (safeAttempt - 1)));
  const ratioInput = Number(jitterRatio);
  const ratio = Number.isFinite(ratioInput) ? Math.min(0.5, Math.max(0, ratioInput)) : 0.25;
  if (ratio === 0) return Math.min(safeMax, Math.max(50, Math.round(raw)));
  const r = typeof random === "function" ? Number(random()) : Math.random();
  const unit = Number.isFinite(r) ? Math.min(1, Math.max(0, r)) : 0.5;
  const spread = raw * ratio;
  const withJitter = raw + (unit * 2 - 1) * spread;
  return Math.max(50, Math.min(safeMax, Math.round(withJitter)));
}

function canRetryOperation({ method = "", isIdempotent = false, idempotencyKey = "" } = {}) {
  if (isIdempotent === true) return true;
  if (typeof idempotencyKey === "string" && idempotencyKey.trim().length > 0) return true;
  const upper = String(method || "").trim().toUpperCase();
  return upper === "GET" || upper === "HEAD" || upper === "OPTIONS";
}

function isRetryableTransientFailure(error) {
  if (!error || typeof error !== "object") return false;
  const status = Number(error.status || error.statusCode || 0);
  if (RETRYABLE_STATUSES.has(status)) return true;
  if (status >= 400 && status < 500) return false;
  const code = String(error.code || error?.cause?.code || "").toUpperCase();
  if (RETRYABLE_ERROR_CODES.has(code)) return true;
  const name = String(error.name || "");
  if (name === "AbortError" || name === "TimeoutError") return true;
  const message = String(error.message || "");
  return /fetch failed|network|socket hang up|ECONNRESET|ETIMEDOUT|temporarily unavailable/i.test(message);
}

async function retryIdempotent({
  fn,
  method = "",
  isIdempotent = false,
  idempotencyKey = "",
  maxAttempts = 4,
  baseMs = 300,
  factor = 2,
  maxDelayMs = 15_000,
  jitterRatio = 0.25,
  shouldRetry = isRetryableTransientFailure,
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  random = Math.random,
}) {
  if (typeof fn !== "function") {
    throw new TypeError("retryIdempotent requires a function `fn`.");
  }
  const allowedToRetry = canRetryOperation({ method, isIdempotent, idempotencyKey });
  const cappedAttempts = allowedToRetry
    ? Math.max(1, Math.min(8, Math.floor(Number(maxAttempts) || 1)))
    : 1;

  let lastError;
  for (let attempt = 1; attempt <= cappedAttempts; attempt += 1) {
    try {
      return await fn(attempt);
    } catch (error) {
      lastError = error;
      if (!allowedToRetry || attempt >= cappedAttempts || !shouldRetry(error, attempt)) {
        throw error;
      }
      const delayMs = computeBackoffWithJitter({
        attempt,
        baseMs,
        factor,
        maxDelayMs,
        jitterRatio,
        random,
      });
      await sleep(delayMs);
    }
  }
  throw lastError;
}

module.exports = {
  RETRYABLE_ERROR_CODES,
  RETRYABLE_STATUSES,
  canRetryOperation,
  computeBackoffWithJitter,
  isRetryableTransientFailure,
  retryIdempotent,
};
