"use strict";

const { logger } = require("./structured-logger");
const { trackErrorEvent } = require("./error-tracker");

const DEFAULT_WINDOW_MS = 5 * 60 * 1000;
const DEFAULT_SUSTAINED_MS = Math.max(
  10_000,
  Number(process.env.LATENCY_SUSTAINED_MS || DEFAULT_WINDOW_MS),
);
const DEFAULT_THRESHOLD_MS = Math.max(
  50,
  Number(process.env.LATENCY_ALERT_THRESHOLD_MS || 1500),
);
const DEFAULT_MIN_SAMPLES = Math.max(
  1,
  Number(process.env.LATENCY_MIN_SAMPLES || 5),
);
const DEFAULT_COOLDOWN_MS = Math.max(
  10_000,
  Number(process.env.LATENCY_ALERT_COOLDOWN_MS || 15 * 60 * 1000),
);
const MAX_SAMPLES_PER_ROUTE = 2000;
const MAX_TRACKED_ROUTES = 200;

function getStore() {
  if (!globalThis.__leadglutLatencyStore) {
    globalThis.__leadglutLatencyStore = {
      routes: new Map(),
      recentAlerts: [],
    };
  }
  return globalThis.__leadglutLatencyStore;
}

function computePercentile(sortedValues, percentile) {
  if (!Array.isArray(sortedValues) || sortedValues.length === 0) return 0;
  const idx = Math.min(
    sortedValues.length - 1,
    Math.max(0, Math.ceil((percentile / 100) * sortedValues.length) - 1),
  );
  return Number(sortedValues[idx].toFixed(2));
}

function pruneBucketSamples(bucket, nowMs, windowMs) {
  const cutoff = nowMs - windowMs;
  while (bucket.samples.length > 0 && bucket.samples[0].t < cutoff) {
    bucket.samples.shift();
  }
  if (bucket.samples.length > MAX_SAMPLES_PER_ROUTE) {
    bucket.samples.splice(0, bucket.samples.length - MAX_SAMPLES_PER_ROUTE);
  }
}

function summarizeBucket(bucket, nowMs, windowMs, thresholdMs) {
  pruneBucketSamples(bucket, nowMs, windowMs);
  if (bucket.samples.length === 0) {
    return null;
  }
  const durations = bucket.samples.map((s) => s.ms).sort((a, b) => a - b);
  const errorCount = bucket.samples.filter((s) => s.s >= 500).length;
  const sum = durations.reduce((acc, v) => acc + v, 0);
  const p95Ms = computePercentile(durations, 95);
  const sustainedMs = bucket.breachStartedAt ? Math.max(0, nowMs - bucket.breachStartedAt) : 0;

  return {
    route: bucket.route,
    method: bucket.method,
    count: durations.length,
    errorCount,
    p50Ms: computePercentile(durations, 50),
    p95Ms,
    p99Ms: computePercentile(durations, 99),
    maxMs: Number(durations[durations.length - 1].toFixed(2)),
    avgMs: Number((sum / durations.length).toFixed(2)),
    thresholdMs,
    breachingNow: p95Ms >= thresholdMs,
    breachStartedAt: bucket.breachStartedAt ? new Date(bucket.breachStartedAt).toISOString() : null,
    sustainedMs,
    alertActive: Boolean(bucket.lastAlertedAt && bucket.breachStartedAt),
  };
}

/**
 * Records a completed HTTP route latency sample and evaluates rolling 5-minute p95 alerting.
 */
function recordRouteLatency(route, method, durationMs, statusCode = 200, nowMs = Date.now(), options = {}) {
  const safeRoute = String(route || "/").slice(0, 120);
  const safeMethod = String(method || "GET").toUpperCase().slice(0, 10);
  const safeMs = Math.max(0, Number(durationMs) || 0);
  const windowMs = Math.max(1000, Number(options.windowMs ?? DEFAULT_WINDOW_MS));
  const thresholdMs = Math.max(1, Number(options.thresholdMs ?? DEFAULT_THRESHOLD_MS));
  const sustainedThresholdMs = Math.max(1000, Number(options.sustainedMs ?? DEFAULT_SUSTAINED_MS));
  const minSamples = Math.max(1, Number(options.minSamples ?? DEFAULT_MIN_SAMPLES));
  const cooldownMs = Math.max(1000, Number(options.cooldownMs ?? DEFAULT_COOLDOWN_MS));
  const onAlert = typeof options.onAlert === "function" ? options.onAlert : null;

  const store = getStore();
  const key = `${safeMethod} ${safeRoute}`;
  let bucket = store.routes.get(key);
  if (!bucket) {
    if (store.routes.size >= MAX_TRACKED_ROUTES) {
      const oldestKey = store.routes.keys().next().value;
      if (oldestKey) store.routes.delete(oldestKey);
    }
    bucket = {
      route: safeRoute,
      method: safeMethod,
      samples: [],
      breachStartedAt: null,
      lastAlertedAt: null,
    };
    store.routes.set(key, bucket);
  }

  bucket.samples.push({ t: nowMs, ms: safeMs, s: Number(statusCode || 200) });
  const summary = summarizeBucket(bucket, nowMs, windowMs, thresholdMs);
  if (!summary) return { alerted: false, summary: null };

  let alerted = false;
  if (summary.count >= minSamples && summary.p95Ms >= thresholdMs) {
    if (!bucket.breachStartedAt) {
      bucket.breachStartedAt = nowMs;
      summary.sustainedMs = 0;
      summary.breachStartedAt = new Date(nowMs).toISOString();
    } else {
      summary.sustainedMs = nowMs - bucket.breachStartedAt;
    }

    const cooldownReady = !bucket.lastAlertedAt || nowMs - bucket.lastAlertedAt >= cooldownMs;
    if (summary.sustainedMs >= sustainedThresholdMs && cooldownReady) {
      bucket.lastAlertedAt = nowMs;
      summary.alertActive = true;
      alerted = true;

      const alertPayload = {
        route: safeRoute,
        method: safeMethod,
        p95Ms: summary.p95Ms,
        p99Ms: summary.p99Ms,
        maxMs: summary.maxMs,
        thresholdMs,
        sustainedMs: summary.sustainedMs,
        sampleCount: summary.count,
        triggeredAt: new Date(nowMs).toISOString(),
      };
      store.recentAlerts.push(alertPayload);
      if (store.recentAlerts.length > 30) {
        store.recentAlerts.splice(0, store.recentAlerts.length - 30);
      }

      logger.warn("latency.p95_sustained_breach", alertPayload);
      if (onAlert) {
        onAlert(alertPayload);
      } else {
        void trackErrorEvent({
          source: "latency-monitor",
          severity: "warn",
          message: `Sustained high p95 latency (${summary.p95Ms}ms >= ${thresholdMs}ms) on ${safeMethod} ${safeRoute} for ${Math.round(summary.sustainedMs / 1000)}s`,
          route: safeRoute,
          statusCode: 200,
          meta: alertPayload,
        }).catch(() => undefined);
      }
    }
  } else {
    bucket.breachStartedAt = null;
    summary.breachStartedAt = null;
    summary.sustainedMs = 0;
    summary.alertActive = false;
  }

  return { alerted, summary };
}

function getLatencySummary(nowMs = Date.now(), options = {}) {
  const windowMs = Math.max(1000, Number(options.windowMs ?? DEFAULT_WINDOW_MS));
  const thresholdMs = Math.max(1, Number(options.thresholdMs ?? DEFAULT_THRESHOLD_MS));
  const store = getStore();
  const routes = [];

  for (const [key, bucket] of store.routes.entries()) {
    const summary = summarizeBucket(bucket, nowMs, windowMs, thresholdMs);
    if (!summary) {
      store.routes.delete(key);
      continue;
    }
    routes.push(summary);
  }

  routes.sort((a, b) => b.p95Ms - a.p95Ms || b.count - a.count);
  const activeBreaches = routes.filter((r) => r.alertActive || r.breachingNow);
  const worstP95Ms = routes.length > 0 ? routes[0].p95Ms : 0;

  return {
    windowMs,
    thresholdMs,
    sustainedThresholdMs: DEFAULT_SUSTAINED_MS,
    trackedRoutes: routes.length,
    activeBreachCount: activeBreaches.length,
    worstP95Ms,
    routes: routes.slice(0, 30),
    recentAlerts: store.recentAlerts.slice(-10).reverse(),
  };
}

function resetLatencyMonitorForTest() {
  const store = getStore();
  store.routes.clear();
  store.recentAlerts = [];
}

module.exports = {
  DEFAULT_THRESHOLD_MS,
  DEFAULT_SUSTAINED_MS,
  DEFAULT_WINDOW_MS,
  computePercentile,
  getLatencySummary,
  recordRouteLatency,
  resetLatencyMonitorForTest,
};
