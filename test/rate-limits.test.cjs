"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");

test("every 429 response across app/api sets a Retry-After header and covers public/admin/mutation routes", () => {
  const root = path.resolve(__dirname, "..");
  const apiDir = path.join(root, "app/api");

  const walk = (dir) => {
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    let files = [];
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) files = files.concat(walk(full));
      else if (entry.name === "route.ts") files.push(full);
    }
    return files;
  };

  const routes = walk(apiDir);
  assert.ok(routes.length >= 40);

  for (const file of routes) {
    const rel = path.relative(root, file);
    const src = fs.readFileSync(file, "utf8");
    const has429 = /status:\s*429\b/.test(src);
    if (has429) {
      assert.match(src, /Retry-After/, `Route ${rel} returns 429 without Retry-After header`);
    }
    if (rel !== "app/api/health/route.ts" && rel !== "app/api/auth/logout/route.ts") {
      assert.match(
        src,
        /enforceRateLimit|enforceCompositeRateLimit|enforceFirestoreRateLimit/,
        `Route ${rel} is missing rate limiting`,
      );
    }
  }

  const orderRoute = fs.readFileSync(path.join(apiDir, "razorpay/order/route.ts"), "utf8");
  assert.match(orderRoute, /PAYMENT_ORDER_RATE_LIMITED/);
  assert.match(orderRoute, /Retry-After/);
  const plansRoute = fs.readFileSync(path.join(apiDir, "billing/plans/route.ts"), "utf8");
  assert.match(plansRoute, /BILLING_PLANS_RATE_LIMITED/);
  assert.match(plansRoute, /BILLING_PLAN_RATE_LIMITED/);
});
