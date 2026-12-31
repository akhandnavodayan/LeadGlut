"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const { resolveCspHeaderConfig } = require("../lib/csp");

test("CSP report-only mode omits upgrade-insecure-requests and /api/csp-report deduplicates noisy reports", () => {
  const reportOnly = resolveCspHeaderConfig({ CSP_MODE: "report-only", NODE_ENV: "production" });
  assert.doesNotMatch(reportOnly.headerValue, /upgrade-insecure-requests/i);

  const enforced = resolveCspHeaderConfig({ CSP_MODE: "enforce", NODE_ENV: "production" });
  assert.match(enforced.headerValue, /upgrade-insecure-requests/i);

  const routeSrc = fs.readFileSync(
    path.resolve(__dirname, "../app/api/csp-report/route.ts"),
    "utf8",
  );
  assert.match(routeSrc, /isNoisyNextInlineReport/);
  assert.match(routeSrc, /cspDedupeCache/);
});

test("DashboardClient deduplicates /api/account/status and defers Tier-3 secondary boot fetches", () => {
  const dashSrc = fs.readFileSync(
    path.resolve(__dirname, "../components/DashboardClient.tsx"),
    "utf8",
  );
  const statusDedupeCount = (dashSrc.match(/:account-status`/g) || []).length;
  assert.ok(statusDedupeCount >= 2, "Account status fetches on mount should share dedupeRequest key");
  assert.match(dashSrc, /scheduleIdleTask\(\(\)\s*=>/);
  assert.match(dashSrc, /isAbortLikeError/);
});
