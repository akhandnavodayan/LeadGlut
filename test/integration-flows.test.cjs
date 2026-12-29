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
const { clearCache } = require("../lib/ttl-cache");
const { createTwoFactorCookieValue, TWO_FACTOR_COOKIE_NAME } = require("../lib/two-factor");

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
          const normalized = candidate;
          if (normalized.endsWith("lib/firebase-admin.ts") && overrides["@/firebase-admin"]) {
            return { virtual: "@/firebase-admin" };
          }
          if (normalized.endsWith("lib/mongo-client.js") && overrides["lib/mongo-client"]) {
            return { virtual: "lib/mongo-client" };
          }
          if (normalized.endsWith("lib/two-factor.js")) {
            return { real: normalized };
          }
          if (normalized.endsWith(".ts") || normalized.endsWith(".tsx")) {
            return { tsFile: normalized };
          }
          return { real: normalized };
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

function createMockFirebaseAuth(usersByToken) {
  const usersByUid = new Map(Object.values(usersByToken).map((u) => [u.uid, u]));
  return {
    async verifyIdToken(token) {
      const user = usersByToken[token];
      if (!user) {
        const err = new Error("Firebase ID token has expired or is invalid.");
        err.code = "auth/argument-error";
        throw err;
      }
      return user;
    },
    async getUser(uid) {
      const user = usersByUid.get(uid);
      if (!user) {
        const err = new Error("User not found");
        err.code = "auth/user-not-found";
        throw err;
      }
      return {
        uid: user.uid,
        email: user.email,
        emailVerified: user.email_verified,
        displayName: user.name || "",
        phoneNumber: user.phone_number || undefined,
        disabled: Boolean(user.disabled),
      };
    },
  };
}

function buildJsonRequest(url, method, { token, body, headers = {}, cookies = {} } = {}) {
  const reqHeaders = new Headers(headers);
  if (token) reqHeaders.set("authorization", `Bearer ${token}`);
  if (body !== undefined && !reqHeaders.has("content-type")) {
    reqHeaders.set("content-type", "application/json");
  }
  const cookiePairs = Object.entries(cookies).map(([k, v]) => `${k}=${v}`);
  if (cookiePairs.length > 0) {
    reqHeaders.set("cookie", cookiePairs.join("; "));
  }
  return new NextRequest(url, {
    method,
    headers: reqHeaders,
    ...(body !== undefined ? { body: typeof body === "string" ? body : JSON.stringify(body) } : {}),
  });
}

test("end-to-end auth signup/init, 2FA logout cookie cleanup, and RBAC refusal", async () => {
  const prevMongo = process.env.MONGODB_URI;
  const prevSecret = process.env.TWO_FACTOR_SECRET;
  delete process.env.MONGODB_URI;
  process.env.TWO_FACTOR_SECRET = "integration-2fa-secret-key-at-least-32-chars";
  clearCache();

  try {
    const db = new FakeFirestore();
    const auth = createMockFirebaseAuth({
      "tok-owner": {
        uid: "owner-1",
        email: "Founder@Example.com",
        email_verified: true,
        name: "Owner User",
        auth_time: Math.floor(Date.now() / 1000),
      },
      "tok-telecaller": {
        uid: "sub-1",
        email: "telecaller@example.com",
        email_verified: true,
        name: "Telecaller User",
        auth_time: Math.floor(Date.now() / 1000),
      },
    });
    const teamRecords = [
      {
        _id: "sub-1",
        ownerUid: "owner-1",
        memberUid: "sub-1",
        memberEmail: "telecaller@example.com",
        role: "telecaller",
        status: "active",
      },
    ];
    const fakeMongoCollections = {
      team_memberships: {
        async findOne(query) {
          return teamRecords.find((doc) =>
            Object.entries(query).every(([k, v]) => {
              if (v && typeof v === "object" && "$in" in v) return v.$in.includes(doc[k]);
              return doc[k] === v;
            }),
          ) || null;
        },
        find(query = {}) {
          const matched = teamRecords.filter((doc) =>
            Object.entries(query).every(([k, v]) => doc[k] === v),
          );
          return {
            sort() { return this; },
            limit() { return this; },
            async toArray() { return matched; },
          };
        },
        async updateOne() { return { matchedCount: 0, modifiedCount: 0 }; },
      },
    };

    const harness = createTsHarness({
      "@/firebase-admin": { adminServices: () => ({ db, auth }) },
      "lib/mongo-client": {
        isMongoConfigured: () => true,
        async tryMongoCollection(name) {
          return fakeMongoCollections[name] || null;
        },
      },
    });

    const accountRoute = harness.loadModule("app/api/account/status/route.ts");
    const walletInitRoute = harness.loadModule("app/api/wallet/initialize/route.ts");
    const purchaseRoute = harness.loadModule("app/api/leads/purchase/route.ts");
    const logoutRoute = harness.loadModule("app/api/auth/logout/route.ts");

    // 1. Unauthenticated access fails closed and includes tracing headers
    const unauthRes = await accountRoute.GET(
      buildJsonRequest("http://localhost/api/account/status", "GET"),
    );
    assert.equal(unauthRes.status, 401);
    assert.ok(unauthRes.headers.get("x-request-id"));
    assert.ok(unauthRes.headers.get("x-trace-id"));

    // 2. Signed-up verified user initializes wallet and passes account/status
    const initRes = await walletInitRoute.POST(
      buildJsonRequest("http://localhost/api/wallet/initialize", "POST", { token: "tok-owner" }),
    );
    assert.equal(initRes.status, 200);
    const initBody = await initRes.json();
    assert.equal(initBody.balance, 0);
    assert.equal(initBody.firstRechargeBonusClaimed, false);

    const statusRes = await accountRoute.GET(
      buildJsonRequest("http://localhost/api/account/status", "GET", { token: "tok-owner" }),
    );
    assert.equal(statusRes.status, 200);
    const statusBody = await statusRes.json();
    assert.equal(statusBody.blocked, false);
    assert.equal(statusBody.workspace.role, "owner");

    // 3. Telecaller sub-account is blocked by server-side RBAC on privileged lead unlock
    const telecallerRes = await purchaseRoute.POST(
      buildJsonRequest("http://localhost/api/leads/purchase", "POST", {
        token: "tok-telecaller",
        body: { leadId: "lead-x" },
      }),
    );
    assert.equal(telecallerRes.status, 403);
    const telecallerBody = await telecallerRes.json();
    assert.equal(telecallerBody.code, "FORBIDDEN_ROLE");

    // 4. Logout clears the HttpOnly/SameSite 2FA session cookie
    const validCookie = createTwoFactorCookieValue("owner-1", Math.floor(Date.now() / 1000));
    assert.ok(validCookie.length > 20);
    const logoutRes = await logoutRoute.POST(
      buildJsonRequest("http://localhost/api/auth/logout", "POST", {
        cookies: { [TWO_FACTOR_COOKIE_NAME]: validCookie },
      }),
    );
    assert.equal(logoutRes.status, 200);
    const setCookieHeader = logoutRes.headers.get("set-cookie") || "";
    assert.match(setCookieHeader, new RegExp(`${TWO_FACTOR_COOKIE_NAME}=;`));
    assert.match(setCookieHeader, /Max-Age=0/i);
    assert.match(setCookieHeader, /HttpOnly/i);
  } finally {
    if (prevMongo !== undefined) process.env.MONGODB_URI = prevMongo;
    else delete process.env.MONGODB_URI;
    if (prevSecret !== undefined) process.env.TWO_FACTOR_SECRET = prevSecret;
    else delete process.env.TWO_FACTOR_SECRET;
  }
});

test("end-to-end payment (order -> verify -> webhook idempotency) and lead unlock flow", async () => {
  const prevMongo = process.env.MONGODB_URI;
  const prevRzpId = process.env.RAZORPAY_KEY_ID;
  const prevRzpSecret = process.env.RAZORPAY_KEY_SECRET;
  const prevWebhookSecret = process.env.RAZORPAY_WEBHOOK_SECRET;
  delete process.env.MONGODB_URI;
  process.env.RAZORPAY_KEY_ID = "rzp_test_integration";
  process.env.RAZORPAY_KEY_SECRET = "rzp_test_secret_123456";
  process.env.RAZORPAY_WEBHOOK_SECRET = "whsec_test_secret_123456";
  clearCache();

  try {
    const db = new FakeFirestore();
    db.seed("users/buyer-1", {
      email: "buyer@example.com",
      canonicalEmail: "buyer@example.com",
      walletBalance: 5,
      walletBalancePaise: 500,
      phoneVerified: false,
    });
    db.seed("leads/lead-e2e-1", {
      status: "available",
      businessName: "Sharma Dental Studio",
      category: "Dentist",
      city: "Lucknow",
      phone: "9876543210",
      email: "studio@example.com",
    });

    const auth = createMockFirebaseAuth({
      "tok-buyer-1": {
        uid: "buyer-1",
        email: "buyer@example.com",
        email_verified: true,
        name: "Buyer One",
        auth_time: Math.floor(Date.now() / 1000),
      },
      "tok-buyer-2": {
        uid: "buyer-2",
        email: "buyer2@example.com",
        email_verified: true,
        name: "Buyer Two",
        auth_time: Math.floor(Date.now() / 1000),
      },
    });
    db.seed("users/buyer-2", {
      email: "buyer2@example.com",
      canonicalEmail: "buyer2@example.com",
      walletBalance: 50,
      walletBalancePaise: 5000,
    });

    const ordersStore = new Map();
    const paymentsStore = new Map();
    class FakeRazorpay {
      constructor() {
        this.orders = {
          async create(params) {
            const order = {
              id: "order_e2e_1001",
              amount: params.amount,
              currency: params.currency,
              notes: params.notes,
            };
            ordersStore.set(order.id, order);
            return order;
          },
          async fetch(orderId) {
            return ordersStore.get(orderId);
          },
        };
        this.payments = {
          async fetch(paymentId) {
            return paymentsStore.get(paymentId);
          },
        };
      }
    }

    const harness = createTsHarness({
      "@/firebase-admin": { adminServices: () => ({ db, auth }) },
      razorpay: FakeRazorpay,
    });

    const orderRoute = harness.loadModule("app/api/razorpay/order/route.ts");
    const verifyRoute = harness.loadModule("app/api/razorpay/verify/route.ts");
    const webhookRoute = harness.loadModule("app/api/razorpay/webhook/route.ts");
    const purchaseRoute = harness.loadModule("app/api/leads/purchase/route.ts");

    // Step A0: Unverified phone is blocked from Razorpay recharge (403)
    const unverifiedOrderRes = await orderRoute.POST(
      buildJsonRequest("http://localhost/api/razorpay/order", "POST", {
        token: "tok-buyer-1",
        body: { amount: 100 },
      }),
    );
    assert.equal(unverifiedOrderRes.status, 403);

    // Link verified +91 phone and create Razorpay ₹100 top-up order
    db.seed("users/buyer-1", {
      ...db.read("users/buyer-1"),
      phoneVerified: true,
      phoneE164: "+919811112222",
    });

    // Step A: Create Razorpay ₹100 top-up order
    const orderRes = await orderRoute.POST(
      buildJsonRequest("http://localhost/api/razorpay/order", "POST", {
        token: "tok-buyer-1",
        body: { amount: 100 },
      }),
    );
    assert.equal(orderRes.status, 200);
    const orderBody = await orderRes.json();
    assert.equal(orderBody.orderId, "order_e2e_1001");
    assert.equal(orderBody.payableAmount, 100);

    // Seed captured payment returned by Razorpay gateway
    paymentsStore.set("pay_e2e_9001", {
      id: "pay_e2e_9001",
      order_id: "order_e2e_1001",
      amount: 10000,
      currency: "INR",
      status: "captured",
    });

    // Step B: Forged Razorpay checkout signature is rejected with 400
    const badVerifyRes = await verifyRoute.POST(
      buildJsonRequest("http://localhost/api/razorpay/verify", "POST", {
        token: "tok-buyer-1",
        body: {
          razorpay_order_id: "order_e2e_1001",
          razorpay_payment_id: "pay_e2e_9001",
          razorpay_signature: "0".repeat(64),
        },
      }),
    );
    assert.equal(badVerifyRes.status, 400);

    // Step C: Valid signature credits wallet atomically (5 + 100 = ₹105)
    const validSig = crypto
      .createHmac("sha256", process.env.RAZORPAY_KEY_SECRET)
      .update("order_e2e_1001|pay_e2e_9001")
      .digest("hex");
    const goodVerifyRes = await verifyRoute.POST(
      buildJsonRequest("http://localhost/api/razorpay/verify", "POST", {
        token: "tok-buyer-1",
        body: {
          razorpay_order_id: "order_e2e_1001",
          razorpay_payment_id: "pay_e2e_9001",
          razorpay_signature: validSig,
        },
      }),
    );
    assert.equal(goodVerifyRes.status, 200);
    const verifyBody = await goodVerifyRes.json();
    assert.equal(verifyBody.credited, true);
    assert.equal(verifyBody.balance, 105);

    // Step D: Invalid webhook signature returns 401; valid webhook replay is idempotent (does not double-credit)
    const webhookPayload = JSON.stringify({
      event: "payment.captured",
      payload: {
        payment: {
          entity: {
            id: "pay_e2e_9001",
            order_id: "order_e2e_1001",
            amount: 10000,
            currency: "INR",
            status: "captured",
            notes: { firebaseUid: "buyer-1" },
          },
        },
      },
    });

    const badWebhookRes = await webhookRoute.POST(
      buildJsonRequest("http://localhost/api/razorpay/webhook", "POST", {
        body: webhookPayload,
        headers: { "x-razorpay-signature": "a".repeat(64) },
      }),
    );
    assert.equal(badWebhookRes.status, 401);

    const validWebhookSig = crypto
      .createHmac("sha256", process.env.RAZORPAY_WEBHOOK_SECRET)
      .update(webhookPayload)
      .digest("hex");
    const replayWebhookRes = await webhookRoute.POST(
      buildJsonRequest("http://localhost/api/razorpay/webhook", "POST", {
        body: webhookPayload,
        headers: { "x-razorpay-signature": validWebhookSig },
      }),
    );
    assert.equal(replayWebhookRes.status, 200);
    const replayWebhookBody = await replayWebhookRes.json();
    assert.equal(replayWebhookBody.credited, false);
    assert.equal(db.read("users/buyer-1").walletBalancePaise, 10500);

    // Step E: Buyer 1 checks available lead, purchases it (105 -> 104), and Buyer 2 gets 409 LEAD_UNAVAILABLE
    const beforeCheckRes = await purchaseRoute.GET(
      buildJsonRequest("http://localhost/api/leads/purchase?leadId=lead-e2e-1", "GET", {
        token: "tok-buyer-1",
      }),
    );
    assert.equal(beforeCheckRes.status, 200);
    const beforeCheck = await beforeCheckRes.json();
    assert.equal(beforeCheck.purchased, false);
    assert.equal(beforeCheck.available, true);

    const unlockRes = await purchaseRoute.POST(
      buildJsonRequest("http://localhost/api/leads/purchase", "POST", {
        token: "tok-buyer-1",
        body: { leadId: "lead-e2e-1" },
      }),
    );
    assert.equal(unlockRes.status, 200);
    const unlockBody = await unlockRes.json();
    assert.equal(unlockBody.purchased, true);
    assert.equal(unlockBody.charged, true);
    assert.equal(unlockBody.balance, 104);
    assert.equal(unlockBody.lead.phone, "+919876543210");
    assert.equal(db.read("users/buyer-1/savedLeads/lead-e2e-1").name, "Sharma Dental Studio");

    const rivalRes = await purchaseRoute.POST(
      buildJsonRequest("http://localhost/api/leads/purchase", "POST", {
        token: "tok-buyer-2",
        body: { leadId: "lead-e2e-1" },
      }),
    );
    assert.equal(rivalRes.status, 409);
    const rivalBody = await rivalRes.json();
    assert.equal(rivalBody.code, "LEAD_UNAVAILABLE");
    assert.equal(db.read("users/buyer-2").walletBalancePaise, 5000);
  } finally {
    if (prevMongo !== undefined) process.env.MONGODB_URI = prevMongo;
    else delete process.env.MONGODB_URI;
    if (prevRzpId !== undefined) process.env.RAZORPAY_KEY_ID = prevRzpId;
    else delete process.env.RAZORPAY_KEY_ID;
    if (prevRzpSecret !== undefined) process.env.RAZORPAY_KEY_SECRET = prevRzpSecret;
    else delete process.env.RAZORPAY_KEY_SECRET;
    if (prevWebhookSecret !== undefined) process.env.RAZORPAY_WEBHOOK_SECRET = prevWebhookSecret;
    else delete process.env.RAZORPAY_WEBHOOK_SECRET;
  }
});
