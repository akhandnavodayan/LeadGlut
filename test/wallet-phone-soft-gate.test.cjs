"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const Module = require("node:module");
const path = require("node:path");
const test = require("node:test");
const ts = require("typescript");
const { FakeFirestore } = require("./fake-firestore.cjs");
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

  const panels = fs.readFileSync(
    path.join(root, "components/dashboard/TeamAndBillingPanels.tsx"),
    "utf8",
  );
  assert.match(panels, /first ₹100\+ wallet recharge/);
  assert.doesNotMatch(panels, /on their first Razorpay recharge/);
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
  assert.doesNotMatch(dashboard, /to unlock wallet recharges/i);
  assert.match(dashboard, /Phone verification is optional/);
});

test("settleReferralOnFirstTopup skips sub-₹100 recharges and credits ₹100+ referral bonus once", async () => {
  const claims = new Map([
    [
      "referee-1",
      {
        _id: "referee-1",
        refereeUid: "referee-1",
        refereeEmail: "friend@example.com",
        referrerUid: "referrer-1",
        referrerEmail: "owner@example.com",
        code: "LGFRIEND",
        rewardPaise: 2500,
        status: "pending_topup",
      },
    ],
  ]);
  const wallets = new Map([
    ["referee-1", { _id: "referee-1", uid: "referee-1", walletBalancePaise: 5000, walletBalance: 50 }],
    ["referrer-1", { _id: "referrer-1", uid: "referrer-1", walletBalancePaise: 1000, walletBalance: 10 }],
  ]);
  const txLogs = [];

  const mockMongo = {
    isMongoConfigured: () => true,
    tryMongoCollection: async (name) => {
      if (name === "referral_claims") {
        return {
          async findOneAndUpdate(filter, update) {
            const doc = claims.get(filter._id);
            if (!doc || doc.status !== filter.status) return null;
            const next = { ...doc, ...(update.$set || {}) };
            claims.set(filter._id, next);
            return next;
          },
        };
      }
      if (name === "wallet_accounts") {
        return {
          async findOneAndUpdate(filter) {
            const doc = wallets.get(filter._id);
            if (!doc) return null;
            const nextBalancePaise = Number(doc.walletBalancePaise || 0) + 2500;
            const next = { ...doc, walletBalancePaise: nextBalancePaise, walletBalance: nextBalancePaise / 100 };
            wallets.set(filter._id, next);
            return next;
          },
        };
      }
      return null;
    },
  };
  const mockWalletMongo = {
    recordWalletTransactionToMongo: async (uid, txId, entry) => {
      txLogs.push({ uid, txId, entry });
      return true;
    },
    syncWalletAccountToMongo: async () => true,
  };

  const referralStorePath = path.join(root, "lib/referral-store.ts");
  const { outputText } = ts.transpileModule(fs.readFileSync(referralStorePath, "utf8"), {
    fileName: referralStorePath,
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
  });
  const mod = new Module(referralStorePath);
  const compiled = new Function("exports", "require", "module", "__filename", "__dirname", outputText);
  const localRequire = (spec) => {
    if (spec === "./mongo-client") return mockMongo;
    if (spec === "./wallet-mongo") return mockWalletMongo;
    if (spec === "./firebase-admin") return { adminServices: () => ({ db: null }) };
    if (spec === "./api-errors") {
      return {
        isFirestoreQuotaOpen: () => false,
        runFirestoreWithGuard: async (fn) => fn(),
      };
    }
    if (spec.startsWith(".")) return require(path.resolve(path.dirname(referralStorePath), spec));
    return require(spec);
  };
  compiled(mod.exports, localRequire, mod, referralStorePath, path.dirname(referralStorePath));

  const db = new FakeFirestore();
  // 1. Sub-₹100 top-up does not settle and preserves pending_topup
  const under = await mod.exports.settleReferralOnFirstTopup(db, "referee-1", 5_000);
  assert.deepEqual(under, { settled: false });
  assert.equal(claims.get("referee-1").status, "pending_topup");
  assert.equal(txLogs.length, 0);

  // 2. ₹100+ top-up settles once across both accounts
  const valid = await mod.exports.settleReferralOnFirstTopup(db, "referee-1", 10_000);
  assert.deepEqual(valid, { settled: true, rewardRupees: 25 });
  assert.equal(claims.get("referee-1").status, "credited");
  assert.equal(wallets.get("referee-1").walletBalancePaise, 7500);
  assert.equal(wallets.get("referrer-1").walletBalancePaise, 3500);
  assert.equal(txLogs.length, 2);

  // 3. Subsequent ₹100+ top-up never double-credits
  const second = await mod.exports.settleReferralOnFirstTopup(db, "referee-1", 20_000);
  assert.deepEqual(second, { settled: false });
  assert.equal(txLogs.length, 2);
});
