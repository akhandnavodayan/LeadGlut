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
const {
  assertCashfreeBaseUrl,
  assertSandboxBaseUrl,
  getCashfreePgConfig,
  getCashfreeSubscriptionsConfig,
  verifyCashfreeWebhookSignature,
} = require("../lib/cashfree");
const { renderGstInvoiceHtml } = require("../lib/invoice");
const {
  getManualUpiConfig,
  getPaymentsProvider,
  isCashfreeEnabled,
  isCashfreeProdEnabled,
  isCashfreeTestEnabled,
} = require("../lib/payment-provider");
const { loadWorkspacePlan } = require("../lib/plans-store");
const { getWalletBalancePaise } = require("../lib/wallet-ledger");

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
          if (candidate.endsWith("lib/team-store.ts") && overrides["lib/team-store"]) {
            return { virtual: "lib/team-store" };
          }
          if (candidate.endsWith("lib/referral-store.ts") && overrides["lib/referral-store"]) {
            return { virtual: "lib/referral-store" };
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

function buildReq(url, body, { token = "tok-owner", headers = {} } = {}) {
  return new NextRequest(url, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...headers,
    },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

function signCashfreeWebhook({ rawBody, timestamp, secret }) {
  return crypto.createHmac("sha256", secret).update(`${timestamp}${rawBody}`).digest("base64");
}

function withEnv(vars, fn) {
  const previous = {};
  for (const [k, v] of Object.entries(vars)) {
    previous[k] = process.env[k];
    if (v === undefined || v === null) delete process.env[k];
    else process.env[k] = v;
  }
  return Promise.resolve()
    .then(fn)
    .finally(() => {
      for (const [k, v] of Object.entries(previous)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    });
}

test("PAYMENTS_PROVIDER defaults to manual_upi and isolates cashfree_test / cashfree_prod cleanly", () => {
  assert.equal(getPaymentsProvider({}), "manual_upi");
  assert.equal(getPaymentsProvider({ PAYMENTS_PROVIDER: "manual_upi" }), "manual_upi");
  assert.equal(getPaymentsProvider({ PAYMENTS_PROVIDER: "razorpay" }), "razorpay");
  assert.equal(getPaymentsProvider({ NEXT_PUBLIC_MANUAL_UPI_ENABLED: "true" }), "manual_upi");
  assert.equal(getPaymentsProvider({ PAYMENTS_PROVIDER: "cashfree_test" }), "cashfree_test");
  assert.equal(getPaymentsProvider({ PAYMENTS_PROVIDER: "cashfree_prod" }), "cashfree_prod");
  assert.equal(isCashfreeTestEnabled({ PAYMENTS_PROVIDER: "cashfree_test" }), true);
  assert.equal(isCashfreeProdEnabled({ PAYMENTS_PROVIDER: "cashfree_prod" }), true);
  assert.equal(isCashfreeEnabled({ PAYMENTS_PROVIDER: "cashfree_prod" }), true);
  assert.equal(isCashfreeEnabled({ PAYMENTS_PROVIDER: "manual_upi" }), false);

  const manualUnderCashfree = getManualUpiConfig({
    PAYMENTS_PROVIDER: "cashfree_test",
    NEXT_PUBLIC_MANUAL_UPI_ID: "merchant@ybl",
  });
  assert.equal(manualUnderCashfree.provider, "cashfree_test");
  assert.equal(manualUnderCashfree.enabled, false);
  assert.equal(manualUnderCashfree.upiId, "merchant@ybl");
  assert.equal(manualUnderCashfree.configured, true);

  const pgConfig = getCashfreePgConfig({
    PAYMENTS_PROVIDER: "cashfree_test",
    CASHFREE_CLIENT_ID: "cf_test_pg_id_mock",
    CASHFREE_CLIENT_SECRET: "cf_test_pg_secret_placeholder",
  });
  assert.equal(pgConfig.active, true);
  assert.equal(pgConfig.environment, "sandbox");
  assert.equal(pgConfig.baseUrl, "https://sandbox.cashfree.com/pg");
  assert.equal(pgConfig.configured, true);

  const prodConfig = getCashfreePgConfig({
    PAYMENTS_PROVIDER: "cashfree_prod",
    CASHFREE_PROD_CLIENT_ID: "cf_prod_pg_id_mock",
    CASHFREE_PROD_CLIENT_SECRET: "cf_prod_pg_secret_placeholder",
  });
  assert.equal(prodConfig.active, true);
  assert.equal(prodConfig.environment, "production");
  assert.equal(prodConfig.baseUrl, "https://api.cashfree.com/pg");
  assert.equal(prodConfig.configured, true);

  assert.throws(
    () => assertSandboxBaseUrl("https://api.cashfree.com/pg"),
    (err) => err && err.code === "CASHFREE_SANDBOX_ONLY",
  );
  assert.throws(
    () => assertCashfreeBaseUrl("https://sandbox.cashfree.com/pg", "production"),
    (err) => err && err.code === "CASHFREE_PROD_ONLY",
  );
});

test("Cashfree Subscriptions sandbox scaffold uses dedicated credentials first and only falls back when explicitly documented", () => {
  const noFallback = getCashfreeSubscriptionsConfig({
    PAYMENTS_PROVIDER: "cashfree_test",
    CASHFREE_CLIENT_ID: "cf_test_pg_id_mock",
    CASHFREE_CLIENT_SECRET: "cf_test_pg_secret_placeholder",
  });
  assert.equal(noFallback.configured, false);
  assert.equal(noFallback.credentialSource, "unconfigured");
  assert.match(noFallback.missingReason || "", /CASHFREE_SUBSCRIPTIONS_ALLOW_PG_FALLBACK=true/);

  const explicitFallback = getCashfreeSubscriptionsConfig({
    PAYMENTS_PROVIDER: "cashfree_test",
    CASHFREE_CLIENT_ID: "cf_test_pg_id_mock",
    CASHFREE_CLIENT_SECRET: "cf_test_pg_secret_placeholder",
    CASHFREE_SUBSCRIPTIONS_ALLOW_PG_FALLBACK: "true",
  });
  assert.equal(explicitFallback.configured, true);
  assert.equal(explicitFallback.credentialSource, "pg_fallback");
  assert.equal(explicitFallback.clientId, "cf_test_pg_id_mock");

  const partialSubs = getCashfreeSubscriptionsConfig({
    CASHFREE_CLIENT_ID: "cf_test_pg_id_mock",
    CASHFREE_CLIENT_SECRET: "cf_test_pg_secret_placeholder",
    CASHFREE_SUBSCRIPTIONS_CLIENT_ID: "cf_test_sub_id_only",
    CASHFREE_SUBSCRIPTIONS_ALLOW_PG_FALLBACK: "true",
  });
  assert.equal(partialSubs.configured, false);
  assert.equal(partialSubs.credentialSource, "unconfigured");

  const dedicated = getCashfreeSubscriptionsConfig({
    CASHFREE_CLIENT_ID: "cf_test_pg_id_mock",
    CASHFREE_CLIENT_SECRET: "cf_test_pg_secret_placeholder",
    CASHFREE_SUBSCRIPTIONS_CLIENT_ID: "cf_test_sub_id_mock",
    CASHFREE_SUBSCRIPTIONS_CLIENT_SECRET: "cf_test_sub_secret_placeholder",
  });
  assert.equal(dedicated.configured, true);
  assert.equal(dedicated.credentialSource, "subscriptions_env");
  assert.equal(dedicated.clientId, "cf_test_sub_id_mock");
  assert.equal(dedicated.environment, "sandbox");

  const prodBlockedUntilActivated = getCashfreeSubscriptionsConfig({
    PAYMENTS_PROVIDER: "cashfree_prod",
    CASHFREE_PROD_SUBSCRIPTIONS_CLIENT_ID: "cf_prod_sub_id_mock",
    CASHFREE_PROD_SUBSCRIPTIONS_CLIENT_SECRET: "cf_prod_sub_secret_placeholder",
  });
  assert.equal(prodBlockedUntilActivated.configured, false);
  assert.equal(prodBlockedUntilActivated.activationGuard, "live_pending_activation");

  const prodActivated = getCashfreeSubscriptionsConfig({
    PAYMENTS_PROVIDER: "cashfree_prod",
    CASHFREE_SUBSCRIPTIONS_LIVE_ACTIVATED: "true",
    CASHFREE_PROD_SUBSCRIPTIONS_CLIENT_ID: "cf_prod_sub_id_mock",
    CASHFREE_PROD_SUBSCRIPTIONS_CLIENT_SECRET: "cf_prod_sub_secret_placeholder",
  });
  assert.equal(prodActivated.configured, true);
  assert.equal(prodActivated.activationGuard, "ready");
  assert.equal(prodActivated.environment, "production");
  assert.equal(prodActivated.baseUrl, "https://api.cashfree.com/pg");
});

function createSeededDb(seedMap) {
  const db = new FakeFirestore();
  for (const [docPath, data] of Object.entries(seedMap || {})) {
    db.seed(docPath, data);
  }
  return db;
}

test("Cashfree sandbox PG flow: order reserve, client verify idempotency, webhook signature & double-credit immunity", async () => {
  const db = createSeededDb({
    "users/uid-cf-owner": {
      email: "owner@example.com",
      emailVerified: true,
      phoneVerified: true,
      phoneE164: "+919876543210",
      firstRechargeBonusClaimed: true,
      walletBalancePaise: 5000,
      walletBalance: 50,
    },
    "users/uid-cf-referee": {
      email: "referee@example.com",
      emailVerified: true,
      phoneVerified: true,
      phoneE164: "+919876543211",
      referredByUid: "uid-cf-owner",
      firstRechargeBonusClaimed: true,
      walletBalancePaise: 0,
      walletBalance: 0,
    },
    "users/uid-cf-telecaller": {
      email: "tele@example.com",
      emailVerified: true,
    },
    "app_settings/pricing": {
      minRechargeInr: 1,
      leadPrice: 1,
      welcomeBonus: 100,
    },
  });

  const ordersState = new Map();
  const paymentsState = new Map();
  const fetchCalls = [];
  const originalFetch = globalThis.fetch;

  const mockFetch = async (url, init = {}) => {
    const urlStr = String(url);
    fetchCalls.push({ url: urlStr, method: init.method || "GET", headers: init.headers || {} });

    if (urlStr === "https://sandbox.cashfree.com/pg/orders" && init.method === "POST") {
      const payload = JSON.parse(String(init.body || "{}"));
      ordersState.set(payload.order_id, {
        order_id: payload.order_id,
        payment_session_id: `session_${payload.order_id}`,
        order_status: "ACTIVE",
        order_amount: payload.order_amount,
        order_currency: "INR",
        order_tags: payload.order_tags || {},
      });
      return new Response(JSON.stringify(ordersState.get(payload.order_id)), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }

    const orderMatch = urlStr.match(/^https:\/\/sandbox\.cashfree\.com\/pg\/orders\/([^/]+)$/);
    if (orderMatch && init.method === "GET") {
      const orderId = decodeURIComponent(orderMatch[1]);
      const stored = ordersState.get(orderId);
      return new Response(JSON.stringify(stored || { message: "Not found" }), {
        status: stored ? 200 : 404,
        headers: { "content-type": "application/json" },
      });
    }

    const payMatch = urlStr.match(/^https:\/\/sandbox\.cashfree\.com\/pg\/orders\/([^/]+)\/payments$/);
    if (payMatch && init.method === "GET") {
      const orderId = decodeURIComponent(payMatch[1]);
      return new Response(JSON.stringify(paymentsState.get(orderId) || []), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }

    throw new Error(`Unexpected external fetch to ${urlStr}`);
  };

  const tokenMap = {
    "tok-owner": { uid: "uid-cf-owner", email: "owner@example.com", email_verified: true },
    "tok-referee": { uid: "uid-cf-referee", email: "referee@example.com", email_verified: true },
    "tok-tele": { uid: "uid-cf-telecaller", email: "tele@example.com", email_verified: true },
  };
  const referralCalls = [];

  const { loadModule } = createTsHarness({
    "@/firebase-admin": {
      adminServices: () => ({
        db,
        auth: {
          verifyIdToken: async (tok) => {
            if (!tokenMap[tok]) throw new Error("Unauthorized");
            return tokenMap[tok];
          },
        },
      }),
    },
    "lib/mongo-client": {
      isMongoConfigured: () => false,
      tryMongoCollection: async () => null,
      loadMongoWalletAccount: async () => null,
    },
    "lib/referral-store": {
      settleReferralOnFirstTopup: async (_db, uid, topUpAmountPaise) => {
        referralCalls.push({ uid, topUpAmountPaise });
        return { settled: false };
      },
    },
    "lib/team-store": {
      resolveWorkspaceForUser: async (_db, user) => {
        if (user.uid === "uid-cf-telecaller") {
          return {
            actorUid: user.uid,
            actorEmail: user.email || null,
            actorName: "Telecaller",
            workspaceOwnerUid: "uid-cf-owner",
            role: "telecaller",
            isSubAccount: true,
          };
        }
        return {
          actorUid: user.uid,
          actorEmail: user.email || null,
          actorName: "Owner",
          workspaceOwnerUid: user.uid,
          role: "owner",
          isSubAccount: false,
        };
      },
      assertWorkspaceRole: (workspace, allowedRoles, actionLabel = "perform this action") => {
        if (!allowedRoles.includes(workspace.role)) {
          const err = new Error(`Only the workspace owner can ${actionLabel}.`);
          err.status = 403;
          err.code = "TEAM_ROLE_FORBIDDEN";
          throw err;
        }
      },
    },
  });

  const orderRoute = loadModule("app/api/cashfree/order/route.ts");
  const verifyRoute = loadModule("app/api/cashfree/verify/route.ts");
  const webhookRoute = loadModule("app/api/webhooks/cashfree/route.ts");
  const rzpOrderRoute = loadModule("app/api/razorpay/order/route.ts");

  globalThis.fetch = mockFetch;
  try {
    // When manual_upi is active, Cashfree endpoints reject cleanly without touching manual UPI flow
    await withEnv({ PAYMENTS_PROVIDER: "manual_upi", CASHFREE_CLIENT_ID: null, CASHFREE_CLIENT_SECRET: null }, async () => {
      const res = await orderRoute.POST(buildReq("https://leadglut.in/api/cashfree/order", { amount: 100 }));
      assert.equal(res.status, 409);
      assert.equal((await res.json()).code, "MANUAL_UPI_ACTIVE");
    });

    // Under cashfree_test sandbox mode
    await withEnv(
      {
        PAYMENTS_PROVIDER: "cashfree_test",
        CASHFREE_CLIENT_ID: "cf_test_pg_id_mock",
        CASHFREE_CLIENT_SECRET: "cf_test_pg_secret_placeholder",
        CASHFREE_WEBHOOK_SECRET: "cf_test_wh_secret_placeholder",
        MONGODB_URI: null,
      },
      async () => {
        // Telecaller RBAC denied
        const teleRes = await orderRoute.POST(
          buildReq("https://leadglut.in/api/cashfree/order", { amount: 100 }, { token: "tok-tele" }),
        );
        assert.equal(teleRes.status, 403);

        // Razorpay order route paused while Cashfree is active
        const rzpBlocked = await rzpOrderRoute.POST(
          buildReq("https://leadglut.in/api/razorpay/order", { amount: 100 }),
        );
        assert.equal(rzpBlocked.status, 409);
        assert.equal((await rzpBlocked.json()).code, "CASHFREE_ACTIVE");

        // Owner creates Cashfree sandbox order
        const orderRes = await orderRoute.POST(
          buildReq("https://leadglut.in/api/cashfree/order", { amount: 100 }),
        );
        assert.equal(orderRes.status, 200);
        const orderJson = await orderRes.json();
        assert.equal(orderJson.provider, "cashfree_test");
        assert.equal(orderJson.environment, "sandbox");
        assert.ok(orderJson.orderId.startsWith("cf_ord_"));
        assert.equal(orderJson.paymentSessionId, `session_${orderJson.orderId}`);
        assert.equal(orderJson.amount, 10_000);
        assert.equal(fetchCalls[0].headers["x-api-version"], "2023-08-01");

        // Verify fails safely before payment completes
        const unpaidRes = await verifyRoute.POST(
          buildReq("https://leadglut.in/api/cashfree/verify", { orderId: orderJson.orderId }),
        );
        assert.equal(unpaidRes.status, 400);
        assert.equal((await unpaidRes.json()).code, "PAYMENT_NOT_CAPTURED");

        // Mark sandbox payment paid
        ordersState.get(orderJson.orderId).order_status = "PAID";
        paymentsState.set(orderJson.orderId, [
          {
            cf_payment_id: 99110022,
            payment_status: "SUCCESS",
            payment_amount: 100,
            payment_currency: "INR",
          },
        ]);

        const verify1 = await verifyRoute.POST(
          buildReq("https://leadglut.in/api/cashfree/verify", { orderId: orderJson.orderId }),
        );
        const verify1Json = await verify1.json();
        assert.equal(verify1.status, 200, JSON.stringify(verify1Json));
        assert.equal(verify1Json.credited, true);
        assert.equal(verify1Json.balance, 150);
        assert.equal(verify1Json.paymentId, "cf_pay_99110022");

        // Repeat verify is idempotent
        const verify2 = await verifyRoute.POST(
          buildReq("https://leadglut.in/api/cashfree/verify", { orderId: orderJson.orderId }),
        );
        assert.equal(verify2.status, 200);
        const verify2Json = await verify2.json();
        assert.equal(verify2Json.credited, false);
        assert.equal(verify2Json.balance, 150);

        // Webhook signature verification + idempotent webhook credit for referee top-up
        const refOrderRes = await orderRoute.POST(
          buildReq("https://leadglut.in/api/cashfree/order", { amount: 100 }, { token: "tok-referee" }),
        );
        assert.equal(refOrderRes.status, 200);
        const refOrderJson = await refOrderRes.json();

        const webhookBody = JSON.stringify({
          type: "PAYMENT_SUCCESS_WEBHOOK",
          data: {
            order: {
              order_id: refOrderJson.orderId,
              order_amount: 100,
              order_currency: "INR",
              order_tags: { firebaseUid: "uid-cf-referee", purpose: "wallet_topup" },
            },
            payment: {
              cf_payment_id: "55443322",
              payment_amount: 100,
              payment_currency: "INR",
              payment_status: "SUCCESS",
            },
          },
        });
        const tsHeader = "1798900000000";
        const validSig = signCashfreeWebhook({
          rawBody: webhookBody,
          timestamp: tsHeader,
          secret: "cf_test_wh_secret_placeholder",
        });

        // Missing or wrong signature rejected 401
        const badSigRes = await webhookRoute.POST(
          buildReq("https://leadglut.in/api/webhooks/cashfree", webhookBody, {
            token: "",
            headers: { "x-webhook-timestamp": tsHeader, "x-webhook-signature": "invalid==" },
          }),
        );
        assert.equal(badSigRes.status, 401);

        // Malformed JSON even with valid signature returns 400
        const badJsonRaw = "{bad-json";
        const badJsonSig = signCashfreeWebhook({
          rawBody: badJsonRaw,
          timestamp: tsHeader,
          secret: "cf_test_wh_secret_placeholder",
        });
        const badJsonRes = await webhookRoute.POST(
          buildReq("https://leadglut.in/api/webhooks/cashfree", badJsonRaw, {
            token: "",
            headers: { "x-webhook-timestamp": tsHeader, "x-webhook-signature": badJsonSig },
          }),
        );
        assert.equal(badJsonRes.status, 400);

        // Signed failed payment webhook logs and leaves balance untouched
        const failedBody = JSON.stringify({
          type: "PAYMENT_FAILED_WEBHOOK",
          data: {
            order: { order_id: refOrderJson.orderId, order_amount: 100, order_currency: "INR" },
            payment: {
              cf_payment_id: "55443321",
              payment_status: "FAILED",
              error_details: { error_code: "FAILED", error_description: "Bank declined" },
            },
          },
        });
        const failedSig = signCashfreeWebhook({
          rawBody: failedBody,
          timestamp: tsHeader,
          secret: "cf_test_wh_secret_placeholder",
        });
        const failedRes = await webhookRoute.POST(
          buildReq("https://leadglut.in/api/webhooks/cashfree", failedBody, {
            token: "",
            headers: { "x-webhook-timestamp": tsHeader, "x-webhook-signature": failedSig },
          }),
        );
        assert.equal(failedRes.status, 200);
        assert.equal((await failedRes.json()).ignored, true);

        // Valid webhook credits referee wallet and settles referral reward once
        const wh1 = await webhookRoute.POST(
          buildReq("https://leadglut.in/api/webhooks/cashfree", webhookBody, {
            token: "",
            headers: { "x-webhook-timestamp": tsHeader, "x-webhook-signature": validSig },
          }),
        );
        assert.equal(wh1.status, 200);
        const wh1Json = await wh1.json();
        assert.equal(wh1Json.credited, true);
        assert.equal(wh1Json.paymentId, "cf_pay_55443322");

        // Replay does not double credit
        const wh2 = await webhookRoute.POST(
          buildReq("https://leadglut.in/api/webhooks/cashfree", webhookBody, {
            token: "",
            headers: { "x-webhook-timestamp": tsHeader, "x-webhook-signature": validSig },
          }),
        );
        assert.equal(wh2.status, 200);
        const wh2Json = await wh2.json();
        assert.equal(wh2Json.credited, false);

        const refereeSnap = await db.collection("users").doc("uid-cf-referee").get();
        const ownerSnap = await db.collection("users").doc("uid-cf-owner").get();
        assert.equal(getWalletBalancePaise(refereeSnap.data()), 10_000);
        assert.equal(getWalletBalancePaise(ownerSnap.data()), 15_000);
        assert.deepEqual(referralCalls, [
          { uid: "uid-cf-owner", topUpAmountPaise: 10_000 },
          { uid: "uid-cf-referee", topUpAmountPaise: 10_000 },
        ]);

        // Plan upgrade webhook activates workspace plan cleanly
        const planOrderRes = await orderRoute.POST(
          buildReq("https://leadglut.in/api/cashfree/order", { amount: 1 }),
        );
        assert.equal(planOrderRes.status, 200);
        const planOrderJson = await planOrderRes.json();
        const planWhBody = JSON.stringify({
          type: "PAYMENT_SUCCESS_WEBHOOK",
          data: {
            order: {
              order_id: planOrderJson.orderId,
              order_amount: 1,
              order_currency: "INR",
              order_tags: { firebaseUid: "uid-cf-owner", purpose: "plan_upgrade", planId: "starter" },
            },
            payment: {
              cf_payment_id: "99110099",
              payment_amount: 1,
              payment_currency: "INR",
              payment_status: "SUCCESS",
            },
          },
        });
        const planWhSig = signCashfreeWebhook({
          rawBody: planWhBody,
          timestamp: tsHeader,
          secret: "cf_test_wh_secret_placeholder",
        });
        const planWhRes = await webhookRoute.POST(
          buildReq("https://leadglut.in/api/webhooks/cashfree", planWhBody, {
            token: "",
            headers: { "x-webhook-timestamp": tsHeader, "x-webhook-signature": planWhSig },
          }),
        );
        assert.equal(planWhRes.status, 200);
        assert.equal((await planWhRes.json()).credited, true);
        const upgradedPlan = await loadWorkspacePlan({ db, userId: "uid-cf-owner" });
        assert.equal(upgradedPlan.planId, "starter");

        // Invoice label check
        const cfHtml = renderGstInvoiceHtml({
          invoiceNumber: "LG-INV-CF-1",
          issuedAtIso: "2027-01-02T10:00:00.000Z",
          paymentId: "cf_pay_99110022",
          orderId: orderJson.orderId,
          amountPaise: 10_000,
          buyerName: "Owner",
          buyerEmail: "owner@example.com",
        });
        assert.match(cfHtml, /Paid via Cashfree/);
      },
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("Cashfree Subscriptions UPI Autopay scaffold & webhook lifecycle require dedicated creds unless PG fallback is explicitly enabled", async () => {
  const db = createSeededDb({
    "users/uid-sub-owner": {
      email: "subowner@example.com",
      emailVerified: true,
      phoneVerified: true,
      phoneE164: "+919876543299",
      walletBalancePaise: 0,
      walletBalance: 0,
    },
    "app_settings/pricing": {
      minRechargeInr: 1,
      leadPrice: 1,
      welcomeBonus: 100,
    },
  });

  const subFetchCalls = [];
  const subsState = new Map();
  const originalFetch = globalThis.fetch;

  globalThis.fetch = async (url, init = {}) => {
    const urlStr = String(url);
    subFetchCalls.push({ url: urlStr, method: init.method || "GET", headers: init.headers || {} });

    if (urlStr === "https://sandbox.cashfree.com/pg/plans" && init.method === "POST") {
      const payload = JSON.parse(String(init.body || "{}"));
      assert.match(payload.plan_id, /^[A-Za-z0-9_-]{1,40}$/);
      assert.match(payload.plan_name, /^[A-Za-z0-9_-]{1,40}$/);
      assert.match(payload.plan_note || "", /^[A-Za-z0-9 _.-]{1,120}$/);
      return new Response(JSON.stringify({ plan_id: payload.plan_id, plan_status: "ACTIVE" }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }

    if (urlStr === "https://sandbox.cashfree.com/pg/subscriptions" && init.method === "POST") {
      const payload = JSON.parse(String(init.body || "{}"));
      const subObj = {
        subscription_id: payload.subscription_id,
        subscription_session_id: `sub_sess_${payload.subscription_id}`,
        subscription_status: "INITIALIZED",
        authorization_details: payload.authorization_details,
        subscription_tags: payload.subscription_tags || {},
        next_schedule_date: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString(),
      };
      subsState.set(payload.subscription_id, subObj);
      return new Response(JSON.stringify(subObj), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }

    const subGetMatch = urlStr.match(/^https:\/\/sandbox\.cashfree\.com\/pg\/subscriptions\/([^/]+)$/);
    if (subGetMatch && init.method === "GET") {
      const id = decodeURIComponent(subGetMatch[1]);
      return new Response(JSON.stringify(subsState.get(id) || { message: "Not found" }), {
        status: subsState.has(id) ? 200 : 404,
        headers: { "content-type": "application/json" },
      });
    }

    const subCancelMatch = urlStr.match(/^https:\/\/sandbox\.cashfree\.com\/pg\/subscriptions\/([^/]+)\/manage$/);
    if (subCancelMatch && init.method === "POST") {
      const id = decodeURIComponent(subCancelMatch[1]);
      const current = subsState.get(id) || {};
      current.subscription_status = "CANCELLED";
      subsState.set(id, current);
      return new Response(JSON.stringify(current), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }

    throw new Error(`Unexpected subscription fetch ${urlStr}`);
  };

  try {
    const { loadModule } = createTsHarness({
      "@/firebase-admin": {
        adminServices: () => ({
          db,
          auth: {
            verifyIdToken: async () => ({
              uid: "uid-sub-owner",
              email: "subowner@example.com",
              email_verified: true,
            }),
          },
        }),
      },
      "lib/mongo-client": {
        isMongoConfigured: () => false,
        tryMongoCollection: async () => null,
        loadMongoWalletAccount: async () => null,
      },
    });

    const plansRoute = loadModule("app/api/billing/plans/route.ts");
    const webhookRoute = loadModule("app/api/webhooks/cashfree/route.ts");

    // 1. Fails cleanly without separate subscription creds when PG fallback is not enabled
    await withEnv(
      {
        PAYMENTS_PROVIDER: "cashfree_test",
        CASHFREE_CLIENT_ID: "cf_test_pg_id_mock",
        CASHFREE_CLIENT_SECRET: "cf_test_pg_secret_placeholder",
        CASHFREE_SUBSCRIPTIONS_CLIENT_ID: null,
        CASHFREE_SUBSCRIPTIONS_CLIENT_SECRET: null,
        CASHFREE_SUBSCRIPTIONS_ALLOW_PG_FALLBACK: null,
        MONGODB_URI: null,
      },
      async () => {
        const res = await plansRoute.POST(
          buildReq("https://leadglut.in/api/billing/plans", {
            action: "create_plan_subscription",
            planId: "starter",
          }),
        );
        assert.equal(res.status, 503);
        assert.equal((await res.json()).code, "CASHFREE_SUBSCRIPTIONS_NOT_CONFIGURED");
      },
    );

    // 2. With dedicated subscription credentials configured, scaffolds UPI Autopay, credits webhook renewal idempotently, and cancels
    await withEnv(
      {
        PAYMENTS_PROVIDER: "cashfree_test",
        CASHFREE_CLIENT_ID: "cf_test_pg_id_mock",
        CASHFREE_CLIENT_SECRET: "cf_test_pg_secret_placeholder",
        CASHFREE_SUBSCRIPTIONS_CLIENT_ID: "cf_test_sub_id_mock",
        CASHFREE_SUBSCRIPTIONS_CLIENT_SECRET: "cf_test_sub_secret_placeholder",
        CASHFREE_WEBHOOK_SECRET: "cf_test_wh_secret_placeholder",
        MONGODB_URI: null,
      },
      async () => {
        const createRes = await plansRoute.POST(
          buildReq("https://leadglut.in/api/billing/plans", {
            action: "create_plan_subscription",
            planId: "starter",
          }),
        );
        assert.equal(createRes.status, 200);
        const created = await createRes.json();
        assert.equal(created.provider, "cashfree_test");
        assert.equal(created.credentialSource, "subscriptions_env");
        assert.ok(created.subscriptionId.startsWith("cf_sub_"));
        assert.equal(subFetchCalls[0].headers["x-client-id"], "cf_test_sub_id_mock");
        assert.deepEqual(subsState.get(created.subscriptionId).authorization_details.payment_methods, ["upi"]);

        // Verify fails cleanly while Cashfree subscription is still INITIALIZED (not yet authorized)
        const pendingVerifyRes = await plansRoute.POST(
          buildReq("https://leadglut.in/api/billing/plans", {
            action: "verify_plan_subscription",
            planId: "starter",
            subscriptionId: created.subscriptionId,
          }),
        );
        assert.equal(pendingVerifyRes.status, 400);
        assert.equal((await pendingVerifyRes.json()).code, "PAYMENT_NOT_CAPTURED");

        // Simulate Cashfree marking subscription ACTIVE
        subsState.get(created.subscriptionId).subscription_status = "ACTIVE";
        const verifyRes = await plansRoute.POST(
          buildReq("https://leadglut.in/api/billing/plans", {
            action: "verify_plan_subscription",
            planId: "starter",
            subscriptionId: created.subscriptionId,
          }),
        );
        assert.equal(verifyRes.status, 200);

        // Deliver subscription renewal payment webhook & replay
        const tsHeader = "1798900001000";
        const renewBody = JSON.stringify({
          type: "SUBSCRIPTION_PAYMENT_SUCCESS",
          data: {
            subscription_details: {
              subscription_id: created.subscriptionId,
              subscription_status: "ACTIVE",
              subscription_tags: { firebaseUid: "uid-sub-owner", planId: "starter" },
            },
            payment_details: {
              cf_payment_id: "77889900",
              payment_amount: 1,
              payment_currency: "INR",
              payment_status: "SUCCESS",
            },
          },
        });
        const renewSig = signCashfreeWebhook({
          rawBody: renewBody,
          timestamp: tsHeader,
          secret: "cf_test_wh_secret_placeholder",
        });

        const wh1 = await webhookRoute.POST(
          buildReq("https://leadglut.in/api/webhooks/cashfree", renewBody, {
            token: "",
            headers: { "x-webhook-timestamp": tsHeader, "x-webhook-signature": renewSig },
          }),
        );
        assert.equal(wh1.status, 200);
        assert.equal((await wh1.json()).credited, true);

        const wh2 = await webhookRoute.POST(
          buildReq("https://leadglut.in/api/webhooks/cashfree", renewBody, {
            token: "",
            headers: { "x-webhook-timestamp": tsHeader, "x-webhook-signature": renewSig },
          }),
        );
        assert.equal(wh2.status, 200);
        assert.equal((await wh2.json()).credited, false);

        const ownerSnap = await db.collection("users").doc("uid-sub-owner").get();
        assert.equal(getWalletBalancePaise(ownerSnap.data()), 100);

        // Cancel Autopay cleanly
        const cancelRes = await plansRoute.POST(
          buildReq("https://leadglut.in/api/billing/plans", { action: "cancel_autopay" }),
        );
        assert.equal(cancelRes.status, 200);
        const planAfterCancel = await loadWorkspacePlan({ db, userId: "uid-sub-owner" });
        assert.equal(planAfterCancel.autopayEnabled, false);
        assert.equal(planAfterCancel.autopayStatus, "cancelled");
      },
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("Cashfree webhook signature helper enforces HMAC-SHA256 base64 over timestamp+rawBody", () => {
  const secret = "cf_wh_unit_test_secret";
  const rawBody = "{\"type\":\"PAYMENT_SUCCESS_WEBHOOK\"}";
  const ts = "1798900000000";
  const sig = signCashfreeWebhook({ rawBody, timestamp: ts, secret });

  assert.equal(
    verifyCashfreeWebhookSignature({ rawBody, timestamp: ts, signature: sig, secrets: [secret] }).ok,
    true,
  );
  assert.equal(
    verifyCashfreeWebhookSignature({
      rawBody: `${rawBody} `,
      timestamp: ts,
      signature: sig,
      secrets: [secret],
    }).ok,
    false,
  );
  assert.equal(
    verifyCashfreeWebhookSignature({ rawBody, timestamp: "", signature: sig, secrets: [secret] }).ok,
    false,
  );
});

test("Cashfree prod PG routing, webhook test button + x-idempotency-key dedupe, and Manual UPI fallback preserve safety", async () => {
  const db = createSeededDb({
    "users/uid-prod-owner": {
      email: "prodowner@example.com",
      emailVerified: true,
      phoneVerified: false,
      walletBalancePaise: 0,
      walletBalance: 0,
    },
    "app_settings/pricing": {
      minRechargeInr: 1,
      leadPrice: 1,
      welcomeBonus: 100,
    },
  });

  const prodRequests = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, init = {}) => {
    const urlStr = String(url);
    prodRequests.push({ url: urlStr, method: init.method || "GET", headers: init.headers || {} });
    if (urlStr === "https://api.cashfree.com/pg/orders" && init.method === "POST") {
      const payload = JSON.parse(String(init.body || "{}"));
      return new Response(
        JSON.stringify({
          order_id: payload.order_id,
          payment_session_id: `prod_sess_${payload.order_id}`,
          order_status: "ACTIVE",
          order_amount: payload.order_amount,
          order_currency: "INR",
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }
    throw new Error(`Unexpected prod fetch ${urlStr}`);
  };

  try {
    const { loadModule } = createTsHarness({
      "@/firebase-admin": {
        adminServices: () => ({
          db,
          auth: {
            verifyIdToken: async () => ({
              uid: "uid-prod-owner",
              email: "prodowner@example.com",
              email_verified: true,
            }),
          },
        }),
      },
      "lib/mongo-client": {
        isMongoConfigured: () => false,
        tryMongoCollection: async () => null,
        loadMongoWalletAccount: async () => null,
      },
    });

        // Seed a historical UTR record to verify historical ledger records stay readable while Manual UPI is disabled
        db.seed("manual_upi_requests/hist-utr-1", {
          id: "hist-utr-1",
          uid: "uid-prod-owner",
          amountInr: 100,
          utr: "987654321012",
          status: "approved",
          createdAt: new Date("2027-01-01T10:00:00.000Z"),
        });

        const orderRoute = loadModule("app/api/cashfree/order/route.ts");
        const plansRoute = loadModule("app/api/billing/plans/route.ts");
        const webhookRoute = loadModule("app/api/webhooks/cashfree/route.ts");
        const manualSubmitRoute = loadModule("app/api/wallet/manual-upi/submit/route.ts");
        const manualMyRequestsRoute = loadModule("app/api/wallet/manual-upi/my-requests/route.ts");

    await withEnv(
      {
        PAYMENTS_PROVIDER: "cashfree_prod",
        CASHFREE_PROD_CLIENT_ID: "cf_prod_pg_id_mock",
        CASHFREE_PROD_CLIENT_SECRET: "cf_prod_pg_secret_placeholder",
        CASHFREE_PROD_WEBHOOK_SECRET: "cf_prod_wh_secret_placeholder",
        NEXT_PUBLIC_MANUAL_UPI_ENABLED: "false",
        NEXT_PUBLIC_MANUAL_UPI_ID: "merchant@ybl",
        NEXT_PUBLIC_MANUAL_UPI_NAME: "LeadGlut",
        MONGODB_URI: null,
      },
      async () => {
        // Explicit NEXT_PUBLIC_MANUAL_UPI_ENABLED=false disables Manual UPI everywhere
        assert.equal(getManualUpiConfig({ PAYMENTS_PROVIDER: "manual_upi", NEXT_PUBLIC_MANUAL_UPI_ENABLED: "false" }).enabled, false);
        assert.equal(getPaymentsProvider({ NEXT_PUBLIC_MANUAL_UPI_ENABLED: "false" }), "cashfree_test");

        // Production Cashfree order routes exclusively to api.cashfree.com
        const orderRes = await orderRoute.POST(
          buildReq("https://leadglut.in/api/cashfree/order", { amount: 25 }),
        );
        assert.equal(orderRes.status, 200);
        const orderJson = await orderRes.json();
        assert.equal(orderJson.provider, "cashfree_prod");
        assert.equal(orderJson.environment, "production");
        assert.equal(prodRequests[0].url, "https://api.cashfree.com/pg/orders");

        // Live subscriptions remain guarded until CASHFREE_SUBSCRIPTIONS_LIVE_ACTIVATED=true
        const subBlocked = await plansRoute.POST(
          buildReq("https://leadglut.in/api/billing/plans", {
            action: "create_plan_subscription",
            planId: "starter",
          }),
        );
        assert.equal(subBlocked.status, 403);
        assert.equal((await subBlocked.json()).code, "CASHFREE_SUBSCRIPTIONS_NOT_ACTIVATED");

        // Manual UPI submissions are gated off (503) while historical UTR records remain readable
        const blockedManualRes = await manualSubmitRoute.POST(
          buildReq("https://leadglut.in/api/wallet/manual-upi/submit", {
            amountInr: 100,
            utr: "987654321012",
          }),
        );
        assert.equal(blockedManualRes.status, 503);
        assert.equal((await blockedManualRes.json()).code, "MANUAL_UPI_UNAVAILABLE");

        const historyRes = await manualMyRequestsRoute.GET(
          new NextRequest("https://leadglut.in/api/wallet/manual-upi/my-requests", {
            headers: { authorization: "Bearer tok-prod-owner" },
          }),
        );
        assert.equal(historyRes.status, 200);
        const historyBody = await historyRes.json();
        assert.equal(historyBody.requests.length, 1);
        assert.equal(historyBody.requests[0].utr, "987654321012");
        assert.equal(historyBody.paymentConfig.enabled, false);

        // Cashfree Webhook Test button payload returns 200 when signed & 401 when unsigned
        const tsHeader = "1798900010000";
        const testWhBody = JSON.stringify({
          type: "WEBHOOK_TEST",
          data: { test_object: { test_key: "test_value" } },
        });
        const testWhSig = signCashfreeWebhook({
          rawBody: testWhBody,
          timestamp: tsHeader,
          secret: "cf_prod_wh_secret_placeholder",
        });

        const unauthTestRes = await webhookRoute.POST(
          buildReq("https://leadglut.in/api/webhooks/cashfree", testWhBody, { token: "" }),
        );
        assert.equal(unauthTestRes.status, 401);

        const validTestRes = await webhookRoute.POST(
          buildReq("https://leadglut.in/api/webhooks/cashfree", testWhBody, {
            token: "",
            headers: { "x-webhook-timestamp": tsHeader, "x-webhook-signature": testWhSig },
          }),
        );
        assert.equal(validTestRes.status, 200);
        assert.equal((await validTestRes.json()).testEvent, true);

        // Event-level x-idempotency-key deduplicates repeated webhook events cleanly with 200
        const payBody = JSON.stringify({
          type: "PAYMENT_SUCCESS_WEBHOOK",
          event_id: "evt_cf_prod_1",
          data: {
            order: {
              order_id: orderJson.orderId,
              order_amount: 25,
              order_currency: "INR",
              order_tags: { firebaseUid: "uid-prod-owner" },
            },
            payment: {
              cf_payment_id: "66001122",
              payment_amount: 25,
              payment_currency: "INR",
              payment_status: "SUCCESS",
            },
          },
        });
        const paySig = signCashfreeWebhook({
          rawBody: payBody,
          timestamp: tsHeader,
          secret: "cf_prod_wh_secret_placeholder",
        });
        const whFirst = await webhookRoute.POST(
          buildReq("https://leadglut.in/api/webhooks/cashfree", payBody, {
            token: "",
            headers: {
              "x-webhook-timestamp": tsHeader,
              "x-webhook-signature": paySig,
              "x-idempotency-key": "idem-cf-1",
            },
          }),
        );
        assert.equal(whFirst.status, 200);
        assert.equal((await whFirst.json()).credited, true);

        const whDuplicate = await webhookRoute.POST(
          buildReq("https://leadglut.in/api/webhooks/cashfree", payBody, {
            token: "",
            headers: {
              "x-webhook-timestamp": tsHeader,
              "x-webhook-signature": paySig,
              "x-idempotency-key": "idem-cf-1",
            },
          }),
        );
        assert.equal(whDuplicate.status, 200);
        const dupJson = await whDuplicate.json();
        assert.equal(dupJson.credited, false);
        assert.equal(dupJson.duplicate, true);

        // Subscription payment cancellation webhook is safely acknowledged (200) and UI wires subscriptionsCheckout
        const subCancelPayBody = JSON.stringify({
          event: "SUBSCRIPTION_PAYMENT_CANCELLED",
          event_id: "evt_cf_sub_cancel_1",
          data: {
            subscription: {
              subscription_id: "cf_sub_cancel_test_1",
              subscription_tags: { firebaseUid: "uid-prod-owner", planId: "starter" },
            },
            payment: {
              cf_payment_id: "77001122",
              payment_status: "CANCELLED",
            },
          },
        });
        const subCancelSig = signCashfreeWebhook({
          rawBody: subCancelPayBody,
          timestamp: tsHeader,
          secret: "cf_prod_wh_secret_placeholder",
        });
        const subCancelRes = await webhookRoute.POST(
          buildReq("https://leadglut.in/api/webhooks/cashfree", subCancelPayBody, {
            token: "",
            headers: { "x-webhook-timestamp": tsHeader, "x-webhook-signature": subCancelSig },
          }),
        );
        assert.equal(subCancelRes.status, 200);
        assert.equal((await subCancelRes.json()).recorded, true);

        const dashSrc = fs.readFileSync(path.join(PROJECT_ROOT, "components/DashboardClient.tsx"), "utf8");
        const panelsSrc = fs.readFileSync(path.join(PROJECT_ROOT, "components/dashboard/TeamAndBillingPanels.tsx"), "utf8");
        assert.match(dashSrc, /subscriptionsCheckout/);
        assert.doesNotMatch(dashSrc, /Or pay via Manual UPI QR/);
        assert.doesNotMatch(dashSrc, /LEAD100 credits ₹100 free/);
        assert.doesNotMatch(dashSrc, /Enter promo code to claim offers/);
        assert.doesNotMatch(dashSrc, /Referral &amp; Bonus Reward/);
        assert.doesNotMatch(panelsSrc, /Growth plans remove 'Powered by LeadGlut' WhatsApp footer/);
        assert.doesNotMatch(panelsSrc, /Low-balance alert ₹/);
      },
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});
