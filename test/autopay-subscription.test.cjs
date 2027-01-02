"use strict";

const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const Module = require("node:module");
const path = require("node:path");
const test = require("node:test");
const ts = require("typescript");
const { NextRequest } = require("next/server.js");
const { FakeFirestore } = require("./fake-firestore.cjs");
const { loadWorkspacePlan } = require("../lib/plans-store");

const PROJECT_ROOT = path.resolve(__dirname, "..");

function createTsHarness(overrides = {}) {
  const cache = new Map();

  function resolveTarget(request, fromDir) {
    if (Object.prototype.hasOwnProperty.call(overrides, request)) {
      return { virtual: request };
    }
    if (request === "next/server") {
      return { real: require.resolve("next/server.js", { paths: [PROJECT_ROOT] }) };
    }
    if (request.startsWith(".") || request.startsWith("/")) {
      const base = path.resolve(fromDir, request);
      for (const candidate of [
        base,
        `${base}.ts`,
        `${base}.tsx`,
        `${base}.js`,
        `${base}.cjs`,
        path.join(base, "index.ts"),
        path.join(base, "index.js"),
      ]) {
        if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
          if (candidate.endsWith("lib/firebase-admin.ts") && overrides["@/firebase-admin"]) {
            return { virtual: "@/firebase-admin" };
          }
          if (candidate.endsWith("lib/mongo-client.js") && overrides["lib/mongo-client"]) {
            return { virtual: "lib/mongo-client" };
          }
          if (candidate.endsWith(".ts") || candidate.endsWith(".tsx")) {
            return { tsFile: candidate };
          }
          return { real: candidate };
        }
      }
    }
    return { real: require.resolve(request, { paths: [fromDir, PROJECT_ROOT] }) };
  }

  function loadModule(filePath) {
    const resolvedPath = path.resolve(PROJECT_ROOT, filePath);
    if (cache.has(resolvedPath)) return cache.get(resolvedPath).exports;

    const source = fs.readFileSync(resolvedPath, "utf8");
    const { outputText } = ts.transpileModule(source, {
      fileName: resolvedPath,
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2022,
        esModuleInterop: true,
        isolatedModules: true,
      },
    });

    const mod = new Module(resolvedPath);
    cache.set(resolvedPath, mod);
    mod.filename = resolvedPath;
    mod.paths = Module._nodeModulePaths(path.dirname(resolvedPath));

    const localRequire = (specifier) => {
      const resolved = resolveTarget(specifier, path.dirname(resolvedPath));
      if (resolved.virtual) return overrides[resolved.virtual];
      if (resolved.tsFile) return loadModule(resolved.tsFile);
      return require(resolved.real);
    };

    const compiled = new Function(
      "exports",
      "require",
      "module",
      "__filename",
      "__dirname",
      outputText,
    );
    compiled(mod.exports, localRequire, mod, resolvedPath, path.dirname(resolvedPath));
    return mod.exports;
  }

  return { loadModule };
}

test("Autopay subscription lifecycle: create, verify HMAC idempotently, renew via webhook, and cancel cleanly", async () => {
  const prevProvider = process.env.PAYMENTS_PROVIDER;
  const prevId = process.env.RAZORPAY_KEY_ID;
  const prevSec = process.env.RAZORPAY_KEY_SECRET;
  const prevWh = process.env.RAZORPAY_WEBHOOK_SECRET;
  const prevMongo = process.env.MONGODB_URI;
  process.env.PAYMENTS_PROVIDER = "razorpay";
  delete process.env.MONGODB_URI;

  const keyId = ["rzp_", "live_", "AutopayPub11"].join("");
  const keySecret = ["autopay", "secret", "fixture", "999"].join("_");
  const webhookSecret = ["autopay", "whsec", "fixture", "777"].join("_");
  process.env.RAZORPAY_KEY_ID = keyId;
  process.env.RAZORPAY_KEY_SECRET = keySecret;
  process.env.RAZORPAY_WEBHOOK_SECRET = webhookSecret;

  const db = new FakeFirestore();
  await db.collection("users").doc("uid-auto").set({
    uid: "uid-auto",
    email: "owner@example.com",
    emailVerified: true,
    phoneVerified: true,
    phoneE164: "+919811112222",
    walletBalance: 10,
    walletBalancePaise: 1000,
  });

  const auth = {
    async verifyIdToken() {
      return { uid: "uid-auto", email: "owner@example.com", email_verified: true, name: "Auto Owner" };
    },
    async getUser(uid) {
      return { uid, disabled: false };
    },
  };

  let createdPlanCount = 0;
  let cancelCalledWith = null;
  const futureChargeAt = Math.floor((Date.now() + 30 * 24 * 60 * 60 * 1000) / 1000);

  class MockRazorpay {
    constructor() {
      this.plans = {
        create: async (params) => {
          createdPlanCount += 1;
          return { id: `plan_auto_${createdPlanCount}`, ...params };
        },
      };
      this.subscriptions = {
        create: async (params) => ({
          id: "sub_auto_101",
          plan_id: params.plan_id,
          status: "created",
          short_url: "https://rzp.io/i/mocksub",
          notes: params.notes,
        }),
        fetch: async (subId) => ({
          id: subId,
          status: "active",
          charge_at: futureChargeAt,
          notes: { firebaseUid: "uid-auto", purpose: "plan_autopay", planId: "pro" },
        }),
        cancel: async (subId, cancelAtCycleEnd) => {
          cancelCalledWith = { subId, cancelAtCycleEnd };
          return { id: subId, status: "cancelled" };
        },
      };
      this.payments = {
        fetch: async (payId) => ({
          id: payId,
          amount: 200,
          currency: "INR",
          status: "captured",
        }),
      };
    }
  }

  try {
    const harness = createTsHarness({
      "@/firebase-admin": { adminServices: () => ({ db, auth }) },
      razorpay: MockRazorpay,
    });
    const plansRoute = harness.loadModule("app/api/billing/plans/route.ts");
    const webhookRoute = harness.loadModule("app/api/razorpay/webhook/route.ts");

    // 1. Create Autopay subscription (pro = ₹2 -> 200 paise)
    const createRes = await plansRoute.POST(
      new NextRequest("https://www.webglut.me/api/billing/plans", {
        method: "POST",
        headers: {
          authorization: "Bearer tok",
          "content-type": "application/json",
          origin: "https://www.webglut.me",
        },
        body: JSON.stringify({ action: "create_plan_subscription", planId: "pro" }),
      }),
    );
    assert.equal(createRes.status, 200);
    const createdJson = await createRes.json();
    assert.equal(createdJson.mode, "autopay");
    assert.equal(createdJson.subscriptionId, "sub_auto_101");
    assert.equal(createdJson.rzpPlanId, "plan_auto_1");
    assert.equal(createdJson.amount, 200);

    // Second creation for same plan reuses cached plan_auto_1 instead of calling plans.create again
    const secondCreate = await plansRoute.POST(
      new NextRequest("https://www.webglut.me/api/billing/plans", {
        method: "POST",
        headers: {
          authorization: "Bearer tok",
          "content-type": "application/json",
          origin: "https://www.webglut.me",
        },
        body: JSON.stringify({ action: "create_plan_subscription", planId: "pro" }),
      }),
    );
    assert.equal(secondCreate.status, 200);
    assert.equal(createdPlanCount, 1);

    // 2. Reject invalid HMAC signature cleanly
    const badSigRes = await plansRoute.POST(
      new NextRequest("https://www.webglut.me/api/billing/plans", {
        method: "POST",
        headers: {
          authorization: "Bearer tok",
          "content-type": "application/json",
          origin: "https://www.webglut.me",
        },
        body: JSON.stringify({
          action: "verify_plan_subscription",
          planId: "pro",
          subscriptionId: "sub_auto_101",
          paymentId: "pay_sub_1",
          signature: "a".repeat(64),
        }),
      }),
    );
    assert.equal(badSigRes.status, 400);
    assert.equal((await badSigRes.json()).code, "INVALID_PAYMENT_SIGNATURE");

    // 3. Verify valid subscription checkout signature (`paymentId|subscriptionId`)
    const validSig = crypto
      .createHmac("sha256", keySecret)
      .update("pay_sub_1|sub_auto_101")
      .digest("hex");
    const verifyRes = await plansRoute.POST(
      new NextRequest("https://www.webglut.me/api/billing/plans", {
        method: "POST",
        headers: {
          authorization: "Bearer tok",
          "content-type": "application/json",
          origin: "https://www.webglut.me",
        },
        body: JSON.stringify({
          action: "verify_plan_subscription",
          planId: "pro",
          subscriptionId: "sub_auto_101",
          paymentId: "pay_sub_1",
          signature: validSig,
        }),
      }),
    );
    assert.equal(verifyRes.status, 200);
    const verifiedJson = await verifyRes.json();
    assert.equal(verifiedJson.ok, true);
    assert.equal(verifiedJson.credited, true);
    assert.equal(verifiedJson.balance, 12); // ₹10 + ₹2
    assert.equal(verifiedJson.activePlan.planId, "pro");
    assert.equal(verifiedJson.activePlan.autopayEnabled, true);
    assert.equal(verifiedJson.activePlan.subscriptionId, "sub_auto_101");

    // 4. Duplicate webhook `subscription.charged` for same `pay_sub_1` is idempotent (0 extra credit)
    const dupChargedBody = JSON.stringify({
      event: "subscription.charged",
      payload: {
        subscription: {
          entity: {
            id: "sub_auto_101",
            status: "active",
            charge_at: futureChargeAt,
            notes: { firebaseUid: "uid-auto", purpose: "plan_autopay", planId: "pro" },
          },
        },
        payment: {
          entity: {
            id: "pay_sub_1",
            amount: 200,
            currency: "INR",
            status: "captured",
          },
        },
      },
    });
    const dupSig = crypto.createHmac("sha256", webhookSecret).update(dupChargedBody).digest("hex");
    const dupWhRes = await webhookRoute.POST(
      new NextRequest("https://www.webglut.me/api/razorpay/webhook", {
        method: "POST",
        headers: { "x-razorpay-signature": dupSig },
        body: dupChargedBody,
      }),
    );
    assert.equal(dupWhRes.status, 200);
    assert.equal((await dupWhRes.json()).credited, false);

    // 5. Next billing cycle renewal webhook with new `pay_sub_2` credits ₹2 once
    const renewBody = dupChargedBody.replace("pay_sub_1", "pay_sub_2");
    const renewSig = crypto.createHmac("sha256", webhookSecret).update(renewBody).digest("hex");
    const renewWhRes = await webhookRoute.POST(
      new NextRequest("https://www.webglut.me/api/razorpay/webhook", {
        method: "POST",
        headers: { "x-razorpay-signature": renewSig },
        body: renewBody,
      }),
    );
    assert.equal(renewWhRes.status, 200);
    assert.equal((await renewWhRes.json()).credited, true);
    const updatedWallet = await db.collection("users").doc("uid-auto").get();
    assert.equal(updatedWallet.get("walletBalancePaise"), 1400); // ₹14 total

    // 6. Cancel Autopay keeps active plan until cycle end while disabling autopay
    const cancelRes = await plansRoute.POST(
      new NextRequest("https://www.webglut.me/api/billing/plans", {
        method: "POST",
        headers: {
          authorization: "Bearer tok",
          "content-type": "application/json",
          origin: "https://www.webglut.me",
        },
        body: JSON.stringify({ action: "cancel_autopay" }),
      }),
    );
    assert.equal(cancelRes.status, 200);
    const cancelJson = await cancelRes.json();
    assert.deepEqual(cancelCalledWith, { subId: "sub_auto_101", cancelAtCycleEnd: true });
    assert.equal(cancelJson.activePlan.planId, "pro");
    assert.equal(cancelJson.activePlan.autopayEnabled, false);
    assert.equal(cancelJson.activePlan.autopayStatus, "cancel_scheduled");

    const storedPlan = await loadWorkspacePlan({ db, userId: "uid-auto" });
    assert.equal(storedPlan.planId, "pro");
    assert.equal(storedPlan.autopayEnabled, false);
  } finally {
    if (prevProvider !== undefined) process.env.PAYMENTS_PROVIDER = prevProvider;
    else delete process.env.PAYMENTS_PROVIDER;
    if (prevId !== undefined) process.env.RAZORPAY_KEY_ID = prevId;
    else delete process.env.RAZORPAY_KEY_ID;
    if (prevSec !== undefined) process.env.RAZORPAY_KEY_SECRET = prevSec;
    else delete process.env.RAZORPAY_KEY_SECRET;
    if (prevWh !== undefined) process.env.RAZORPAY_WEBHOOK_SECRET = prevWh;
    else delete process.env.RAZORPAY_WEBHOOK_SECRET;
    if (prevMongo !== undefined) process.env.MONGODB_URI = prevMongo;
    else delete process.env.MONGODB_URI;
  }
});

test("UI exposes Autopay toggle, Cancel Autopay action, and Razorpay subscription_id checkout", () => {
  const panels = fs.readFileSync(
    path.join(PROJECT_ROOT, "components/dashboard/TeamAndBillingPanels.tsx"),
    "utf8",
  );
  const dash = fs.readFileSync(
    path.join(PROJECT_ROOT, "components/DashboardClient.tsx"),
    "utf8",
  );
  assert.match(panels, /create_plan_subscription/);
  assert.match(panels, /cancel_autopay/);
  assert.match(panels, /Autopay \(Auto-Renew Monthly\)/);
  assert.match(dash, /subscription_id:\s*order\.subscriptionId/);
  assert.match(dash, /verify_plan_subscription/);
});
