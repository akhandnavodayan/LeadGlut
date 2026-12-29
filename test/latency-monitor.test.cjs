"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");

const {
  computePercentile,
  getLatencySummary,
  recordRouteLatency,
  resetLatencyMonitorForTest,
} = require("../lib/latency-monitor");

test("computePercentile and getLatencySummary compute p50/p95/p99 and prune expired window samples", () => {
  resetLatencyMonitorForTest();
  assert.equal(computePercentile([10, 20, 30, 40, 100], 95), 100);
  assert.equal(computePercentile([10, 20, 30, 40, 50, 60, 70, 80, 90, 100], 50), 50);

  const t0 = 1_700_000_000_000;
  // Seed an old slow sample outside the 5-minute window
  recordRouteLatency("/api/leads", "GET", 4500, 200, t0);
  // Seed fast samples 6 minutes later
  const tLater = t0 + 6 * 60 * 1000;
  for (let i = 0; i < 19; i += 1) {
    recordRouteLatency("/api/leads", "GET", 100 + i * 5, 200, tLater + i);
  }
  recordRouteLatency("/api/leads", "GET", 280, 200, tLater + 20);

  const report = getLatencySummary(tLater + 25);
  assert.equal(report.trackedRoutes, 1);
  const routeReport = report.routes[0];
  assert.equal(routeReport.count, 20);
  assert.equal(routeReport.maxMs, 280);
  assert.equal(routeReport.p95Ms, 190);
  assert.equal(routeReport.breachingNow, false);
});

test("sustained 5-minute p95 breach triggers alert once per cooldown and resets when latency recovers", () => {
  resetLatencyMonitorForTest();
  const alerts = [];
  const baseMs = 1_700_100_000_000;
  const opts = {
    thresholdMs: 1500,
    sustainedMs: 5 * 60 * 1000,
    minSamples: 5,
    cooldownMs: 15 * 60 * 1000,
    onAlert: (payload) => alerts.push(payload),
  };

  // Continuous slow traffic every 60s across 5 minutes (keeping >= 5 samples inside sliding window)
  for (let i = 0; i < 5; i += 1) {
    const res = recordRouteLatency("/api/leads/discover", "POST", 1800, 200, baseMs + i * 60_000, opts);
    assert.equal(res.alerted, false);
  }

  // Still slow at t=4m30s -> not yet 5 minutes since breach onset at t=4m (5th sample reached minSamples=5)
  const at4m30 = recordRouteLatency("/api/leads/discover", "POST", 2100, 200, baseMs + 4.5 * 60_000, opts);
  assert.equal(at4m30.alerted, false);
  assert.equal(alerts.length, 0);

  // Breach onset began when minSamples=5 was reached at baseMs + 4*60_000; test sustained through baseMs + 9m05s
  for (let m = 5; m <= 8; m += 1) {
    const mid = recordRouteLatency("/api/leads/discover", "POST", 1950, 200, baseMs + m * 60_000, opts);
    assert.equal(mid.alerted, false);
  }

  const atBreach5m = recordRouteLatency("/api/leads/discover", "POST", 2200, 200, baseMs + 9 * 60_000 + 5000, opts);
  assert.equal(atBreach5m.alerted, true);
  assert.equal(alerts.length, 1);
  assert.equal(alerts[0].route, "/api/leads/discover");
  assert.ok(alerts[0].p95Ms >= 1500);
  assert.ok(alerts[0].sustainedMs >= 5 * 60 * 1000);

  // Repeat slow sample inside cooldown does not double-page
  const inCooldown = recordRouteLatency("/api/leads/discover", "POST", 2300, 200, baseMs + 9.5 * 60_000, opts);
  assert.equal(inCooldown.alerted, false);
  assert.equal(alerts.length, 1);

  // Latency drops cleanly when fast samples dominate after old window ages out
  const tRecovered = baseMs + 16 * 60_000;
  for (let i = 0; i < 6; i += 1) {
    recordRouteLatency("/api/leads/discover", "POST", 120, 200, tRecovered + i * 100, opts);
  }
  const summaryAfterRecovery = getLatencySummary(tRecovered + 700, opts);
  assert.equal(summaryAfterRecovery.activeBreachCount, 0);
});

test("API route wrapper, health endpoint, admin API, and whatsapp-server record route latencies", () => {
  const root = path.resolve(__dirname, "..");
  assert.match(fs.readFileSync(path.join(root, "lib/api-route.ts"), "utf8"), /recordRouteLatency\(/);
  assert.match(fs.readFileSync(path.join(root, "app/api/admin/route.ts"), "utf8"), /getLatencySummary\(/);
  assert.match(fs.readFileSync(path.join(root, "app/api/health/route.ts"), "utf8"), /getLatencySummary\(/);
  assert.match(fs.readFileSync(path.join(root, "whatsapp-server/server.js"), "utf8"), /recordRouteLatency\(/);
});
