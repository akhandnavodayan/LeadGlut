"use strict";

const TARGET_SLO_AVAILABILITY = 0.999; // 99.9% monthly target
const SLO_WINDOW_DAYS = 30;
const SLO_MONTHLY_DOWNTIME_BUDGET_MIN = Number(((1 - TARGET_SLO_AVAILABILITY) * 30 * 24 * 60).toFixed(2)); // 43.2 min
const MIN_SAMPLES_FOR_EXHAUSTION = 100;

function getSloStore() {
  if (!globalThis.__leadglutSloStore) {
    globalThis.__leadglutSloStore = {
      dailyBuckets: new Map(), // "YYYY-MM-DD" -> { total: number, errors5xx: number, slowOver2s: number }
    };
  }
  return globalThis.__leadglutSloStore;
}

function resetSloMetricsForTest() {
  getSloStore().dailyBuckets.clear();
}

function dayKey(nowMs = Date.now()) {
  return new Date(nowMs).toISOString().slice(0, 10);
}

function pruneOldSloDays(store, nowMs = Date.now()) {
  const cutoffMs = nowMs - SLO_WINDOW_DAYS * 24 * 60 * 60 * 1000;
  const cutoffStr = new Date(cutoffMs).toISOString().slice(0, 10);
  for (const key of store.dailyBuckets.keys()) {
    if (key < cutoffStr) {
      store.dailyBuckets.delete(key);
    }
  }
}

function recordSloSample(statusCode, durationMs = 0, nowMs = Date.now()) {
  const store = getSloStore();
  pruneOldSloDays(store, nowMs);
  const key = dayKey(nowMs);
  let bucket = store.dailyBuckets.get(key);
  if (!bucket) {
    bucket = { total: 0, errors5xx: 0, slowOver2s: 0 };
    store.dailyBuckets.set(key, bucket);
  }
  bucket.total += 1;
  if (Number(statusCode) >= 500) {
    bucket.errors5xx += 1;
  }
  if (Number(durationMs) >= 2000) {
    bucket.slowOver2s += 1;
  }
}

function getSloSnapshot(nowMs = Date.now()) {
  const store = getSloStore();
  pruneOldSloDays(store, nowMs);

  let totalRequests = 0;
  let serverErrors = 0;
  let slowOver2s = 0;

  for (const bucket of store.dailyBuckets.values()) {
    totalRequests += bucket.total;
    serverErrors += bucket.errors5xx;
    slowOver2s += bucket.slowOver2s;
  }

  const allowedErrors = totalRequests * (1 - TARGET_SLO_AVAILABILITY);
  const observedAvailabilityPct = totalRequests > 0
    ? Number((((totalRequests - serverErrors) / totalRequests) * 100).toFixed(4))
    : 100;

  const rawRemainingPct = totalRequests > 0
    ? ((Math.max(1, allowedErrors) - serverErrors) / Math.max(1, allowedErrors)) * 100
    : 100;
  const errorBudgetRemainingPct = Number(
    Math.max(-100, Math.min(100, rawRemainingPct)).toFixed(2),
  );

  const budgetExhausted =
    totalRequests >= MIN_SAMPLES_FOR_EXHAUSTION && serverErrors > allowedErrors;

  return {
    targetAvailabilityPct: Number((TARGET_SLO_AVAILABILITY * 100).toFixed(2)),
    allowedErrorRatePct: Number(((1 - TARGET_SLO_AVAILABILITY) * 100).toFixed(2)),
    windowDays: SLO_WINDOW_DAYS,
    monthlyDowntimeBudgetMin: SLO_MONTHLY_DOWNTIME_BUDGET_MIN,
    totalRequests,
    serverErrors,
    slowOver2s,
    observedAvailabilityPct,
    errorBudgetRemainingPct,
    budgetExhausted,
    recommendedAction: budgetExhausted
      ? "freeze_non_essential_deploys"
      : "normal",
    rtoMinutesTarget: 60,
    rpoHoursTarget: 24,
  };
}

module.exports = {
  MIN_SAMPLES_FOR_EXHAUSTION,
  SLO_MONTHLY_DOWNTIME_BUDGET_MIN,
  SLO_WINDOW_DAYS,
  TARGET_SLO_AVAILABILITY,
  getSloSnapshot,
  recordSloSample,
  resetSloMetricsForTest,
};
