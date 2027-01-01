"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const { isReferralTopupEligible } = require("../lib/referral");

const root = path.resolve(__dirname, "..");

test("referral rewards require a wallet top-up of at least ₹100", () => {
  assert.equal(isReferralTopupEligible(9_999), false);
  assert.equal(isReferralTopupEligible(10_000), true);
  assert.equal(isReferralTopupEligible(10_001), true);
  assert.equal(isReferralTopupEligible(10_000.5), false);
  assert.equal(isReferralTopupEligible(Number.MAX_SAFE_INTEGER + 1), false);

  const referralStore = fs.readFileSync(path.join(root, "lib/referral-store.ts"), "utf8");
  assert.match(referralStore, /isReferralTopupEligible\(topUpAmountPaise\)/);
});

test("unverified phone remains optional for both online and manual wallet recharge and plan checkout", () => {
  const files = [
    "app/api/razorpay/order/route.ts",
    "app/api/wallet/manual-upi/submit/route.ts",
    "app/api/billing/plans/route.ts",
  ];
  for (const relativePath of files) {
    const source = fs.readFileSync(path.join(root, relativePath), "utf8");
    assert.doesNotMatch(source, /phoneVerified\s*!==\s*true/);
    assert.doesNotMatch(source, /PHONE_VERIFICATION_REQUIRED/);
  }

  const dashboard = fs.readFileSync(path.join(root, "components/DashboardClient.tsx"), "utf8");
  assert.doesNotMatch(dashboard, /Verify your \+91 mobile number on this page before recharging/);
  assert.match(dashboard, /Phone verification is optional/);
});
