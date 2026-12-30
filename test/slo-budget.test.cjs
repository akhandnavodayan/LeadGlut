"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");

const {
  SLO_MONTHLY_DOWNTIME_BUDGET_MIN,
  TARGET_SLO_AVAILABILITY,
  getSloSnapshot,
  recordSloSample,
  resetSloMetricsForTest,
} = require("../lib/slo-monitor");

test("99.9% SLO error budget stays healthy up to 0.1% errors and triggers deploy-freeze advisory when exhausted", () => {
  resetSloMetricsForTest();
  assert.equal(TARGET_SLO_AVAILABILITY, 0.999);
  assert.equal(SLO_MONTHLY_DOWNTIME_BUDGET_MIN, 43.2);

  const now = Date.now();
  // 999 healthy 200/4xx requests + 1 5xx error => exact 99.9% compliance (allowedError = 1.0)
  for (let i = 0; i < 999; i += 1) {
    recordSloSample(i % 20 === 0 ? 400 : 200, 35, now);
  }
  recordSloSample(503, 120, now);

  const healthySnap = getSloSnapshot(now);
  assert.equal(healthySnap.totalRequests, 1000);
  assert.equal(healthySnap.serverErrors, 1);
  assert.equal(healthySnap.observedAvailabilityPct, 99.9);
  assert.equal(healthySnap.budgetExhausted, false);
  assert.equal(healthySnap.recommendedAction, "normal");

  // One more 5xx error exhausts the 0.1% budget (2 > 1.001)
  recordSloSample(500, 400, now);
  const exhaustedSnap = getSloSnapshot(now);
  assert.equal(exhaustedSnap.serverErrors, 2);
  assert.equal(exhaustedSnap.budgetExhausted, true);
  assert.ok(exhaustedSnap.errorBudgetRemainingPct < 0);
  assert.equal(exhaustedSnap.recommendedAction, "freeze_non_essential_deploys");
  assert.equal(exhaustedSnap.rtoMinutesTarget, 60);
  assert.equal(exhaustedSnap.rpoHoursTarget, 24);
});

test("SLO/RTO/RPO policy doc matches configured budget thresholds", () => {
  const doc = fs.readFileSync(path.join(__dirname, "../docs/SLO-RTO-RPO-POLICY.md"), "utf8");
  assert.match(doc, /99\.9%/);
  assert.match(doc, /43\.2 minutes/);
  assert.match(doc, /RTO.*1 hour/);
  assert.match(doc, /RPO.*24 hours/);
});
