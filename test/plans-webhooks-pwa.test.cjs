"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const {
  PLAN_CATALOG,
  activateWorkspacePlan,
  getPlanDefinition,
  loadWorkspacePlan,
} = require("../lib/plans-store");
const { applyWhatsappBrandingFooter } = require("../lib/outreach-templates");
const {
  createWorkspaceWebhook,
  deliverSingleWebhook,
  signWebhookPayload,
} = require("../lib/outbound-webhooks");
const { FakeFirestore } = require("./fake-firestore.cjs");

test("workspace plans resolve server-side pricing, activate for 30 days, and fall back when expired", async () => {
  const db = new FakeFirestore();
  assert.ok(PLAN_CATALOG.length >= 4);
  assert.equal(getPlanDefinition("payg").priceInr, 0);
  assert.equal(getPlanDefinition("starter").priceInr, 1);
  assert.equal(getPlanDefinition("pro").priceInr, 2);
  assert.equal(getPlanDefinition("agency").priceInr, 3);
  assert.equal(getPlanDefinition("unknown_plan").id, "payg");

  const t0 = new Date("2026-12-01T00:00:00.000Z");
  await activateWorkspacePlan({
    db,
    userId: "alice",
    planId: "pro",
    orderId: "order_1",
    paymentId: "pay_1",
    durationDays: 30,
    now: t0,
  });

  const active = await loadWorkspacePlan({ db, userId: "alice", now: new Date("2026-12-15T00:00:00.000Z") });
  assert.equal(active.planId, "pro");
  assert.equal(active.seatLimit, 5);
  assert.equal(active.status, "active");
  assert.equal(active.removeWhatsappBranding, true);

  const bob = await loadWorkspacePlan({ db, userId: "bob", now: t0 });
  assert.equal(bob.planId, "payg");
  assert.equal(bob.removeWhatsappBranding, false);

  const expired = await loadWorkspacePlan({ db, userId: "alice", now: new Date("2027-01-10T00:00:00.000Z") });
  assert.equal(expired.planId, "payg");
  assert.equal(expired.status, "expired");
  assert.equal(expired.removeWhatsappBranding, false);
});

test("WhatsApp branding footer is enforced on free PayG outreach and removed automatically on active Growth Plans", () => {
  const freeMsg = applyWhatsappBrandingFooter("Hello Rajesh Ji, website ready.", {
    removeWhatsappBranding: false,
    isReply: false,
  });
  assert.equal(freeMsg, "Hello Rajesh Ji, website ready.\n\nPowered by LeadGlut");

  const paidMsg = applyWhatsappBrandingFooter("Hello Rajesh Ji, website ready.\n\nPowered by LeadGlut", {
    removeWhatsappBranding: true,
    isReply: false,
  });
  assert.equal(paidMsg, "Hello Rajesh Ji, website ready.");

  const replyMsg = applyWhatsappBrandingFooter("Sure, calling at 4 PM.", {
    removeWhatsappBranding: false,
    isReply: true,
  });
  assert.equal(replyMsg, "Sure, calling at 4 PM.");

  const waSendSrc = fs.readFileSync(path.join(__dirname, "../app/api/whatsapp/send/route.ts"), "utf8");
  assert.match(waSendSrc, /loadWorkspacePlan/);
  assert.match(waSendSrc, /applyWhatsappBrandingFooter/);
});

test("header single-line desktop layout, Wallet plan grid span, and Integrations webhook checkboxes stay properly formatted", () => {
  const css = fs.readFileSync(path.join(__dirname, "../app/globals.css"), "utf8");
  const panels = fs.readFileSync(path.join(__dirname, "../components/dashboard/TeamAndBillingPanels.tsx"), "utf8");
  const plansStoreSrc = fs.readFileSync(path.join(__dirname, "../lib/plans-store.js"), "utf8");
  const dashSrc = fs.readFileSync(path.join(__dirname, "../components/DashboardClient.tsx"), "utf8");

  assert.match(css, /\.dashboard-page \.settings-card input:not\(\[type=checkbox\]\):not\(\[type=radio\]\)/);
  assert.match(css, /\.dashboard-page \.dashboard-header\.macos-header[\s\S]*flex-wrap:\s*nowrap/);
  assert.match(css, /\.dashboard-page \.wallet-grid \.workspace-plans-card[\s\S]*grid-column:\s*1 \/ -1/);
  assert.match(css, /\.plans-tier-grid/);
  assert.match(css, /\.subscription-plans-wrap \.plans-tier-grid\.lg-momentum-deck[\s\S]*grid-auto-flow:\s*row !important/);
  assert.match(css, /\.webhook-event-chip/);

  assert.match(plansStoreSrc, /No 'Powered by LeadGlut' WhatsApp footer/);
  assert.match(panels, /workspace-plans-card/);
  assert.match(dashSrc, /No 'Powered by LeadGlut' footer/);
  assert.match(panels, /webhooks-card/);
  assert.match(panels, /webhook-event-chip/);
});

test("outbound webhooks block SSRF targets, redact stored secrets, sign HMAC payloads, and retry failures", async () => {
  const db = new FakeFirestore();

  await assert.rejects(() =>
    createWorkspaceWebhook({
      db,
      userId: "alice",
      name: "Localhost Bad",
      url: "https://127.0.0.1/hook",
      events: ["lead.replied"],
    }),
  );

  await assert.rejects(() =>
    createWorkspaceWebhook({
      db,
      userId: "alice",
      name: "Plain HTTP",
      url: "http://hooks.zapier.com/test",
      events: ["lead.replied"],
    }),
  );

  const created = await createWorkspaceWebhook({
    db,
    userId: "alice",
    name: "Google Sheets Sync",
    url: "https://hooks.zapier.com/hooks/catch/123/abc",
    events: ["lead.replied", "quote.paid"],
    lookup: async () => [{ address: "93.184.216.34", family: 4 }],
  });
  assert.ok(created.secret.startsWith("whsec_"));
  assert.match(created.webhook.secretPreview, /^whsec_••••/);

  // Sign check
  const sigHeader = signWebhookPayload("whsec_testsecret", '{"hello":"world"}', 1700000000);
  assert.match(sigHeader, /^t=1700000000,v1=[a-f0-9]{64}$/);

  // Retry once on 502 then succeed on attempt 2
  let calls = 0;
  let receivedHeaders = null;
  const delivered = await deliverSingleWebhook({
    hook: { url: created.webhook.url, secret: created.secret },
    event: "quote.paid",
    payload: { amountInr: 2000 },
    lookup: async () => [{ address: "93.184.216.34", family: 4 }],
    fetchImpl: async (_url, init) => {
      calls += 1;
      receivedHeaders = init.headers;
      return new Response("ok", { status: calls === 1 ? 502 : 200 });
    },
  });
  assert.equal(delivered.ok, true);
  assert.equal(delivered.attempts, 2);
  assert.equal(receivedHeaders["X-LeadGlut-Event"], "quote.paid");
  assert.match(receivedHeaders["X-LeadGlut-Signature"], /^t=\d+,v1=[a-f0-9]{64}$/);
});

test("PWA manifest and service worker exist and never cache /api/* responses", () => {
  const swSrc = fs.readFileSync(path.join(__dirname, "../public/sw.js"), "utf8");
  const manifestSrc = fs.readFileSync(path.join(__dirname, "../app/manifest.ts"), "utf8");
  assert.match(manifestSrc, /standalone/);
  assert.match(manifestSrc, /\/icon-192\.png/);
  assert.match(manifestSrc, /\/icon-512\.png/);
  assert.match(swSrc, /STATIC_ASSETS\s*=\s*\["\/icon\.svg",\s*"\/icon-192\.png",\s*"\/logo\.png",\s*"\/favicon\.ico"\]/);
  assert.match(swSrc, /if \(!STATIC_ASSETS\.includes\(url\.pathname\)\)/);
});

test("Razorpay gateway error mapper surfaces actionable non-leaky statuses and codes", () => {
  const { mapRazorpayGatewayError, sanitizeGatewayText } = require("../lib/razorpay-errors");

  const fakeLivePrefix = "rzp_" + "live_";
  const authErr = mapRazorpayGatewayError({
    statusCode: 401,
    error: { code: "BAD_REQUEST_ERROR", description: `Authentication failed for ${fakeLivePrefix}SecretKey123456` },
  });
  assert.equal(authErr.status, 502);
  assert.equal(authErr.code, "RAZORPAY_AUTH_FAILED");
  assert.equal(authErr.message.includes(fakeLivePrefix), false);

  const liveErr = mapRazorpayGatewayError({
    statusCode: 403,
    error: { code: "BAD_REQUEST_ERROR", description: "Live mode is disabled for merchant" },
  });
  assert.equal(liveErr.status, 403);
  assert.equal(liveErr.code, "RAZORPAY_LIVE_RESTRICTED");

  const minErr = mapRazorpayGatewayError({
    statusCode: 400,
    error: { code: "BAD_REQUEST_ERROR", description: "The amount must be atleast INR 1.00" },
  });
  assert.equal(minErr.status, 400);
  assert.equal(minErr.code, "RAZORPAY_INVALID_AMOUNT");

  const sanitized = sanitizeGatewayText(`Bad key ${fakeLivePrefix}AbCdEfGhIj123456`);
  assert.equal(sanitized.includes("AbCdEfGhIj"), false);
  assert.match(sanitized, /\[REDACTED\]/);
});

test("POST /api/billing/plans create_plan_order returns clear non-leaky status codes on Razorpay failures", async () => {
  const { createTsHarness } = (() => {
    const fs = require("node:fs");
    const Module = require("node:module");
    const ts = require("typescript");
    const root = path.resolve(__dirname, "..");
    return {
      createTsHarness(overrides = {}) {
        const cache = new Map();
        function resolveTarget(request, fromDir) {
          if (Object.prototype.hasOwnProperty.call(overrides, request)) return { virtual: request };
          if (request === "next/server") return { real: require.resolve("next/server.js", { paths: [root] }) };
          if (request.startsWith(".") || request.startsWith("/")) {
            const base = path.resolve(fromDir, request);
            for (const c of [base, `${base}.ts`, `${base}.tsx`, `${base}.js`, `${base}.cjs`]) {
              if (fs.existsSync(c) && fs.statSync(c).isFile()) {
                if (c.endsWith("lib/firebase-admin.ts") && overrides["@/firebase-admin"]) return { virtual: "@/firebase-admin" };
                if (c.endsWith(".ts") || c.endsWith(".tsx")) return { tsFile: c };
                return { real: c };
              }
            }
          }
          return { real: require.resolve(request, { paths: [fromDir, root] }) };
        }
        function loadModule(filePath) {
          const resolvedPath = path.resolve(root, filePath);
          if (cache.has(resolvedPath)) return cache.get(resolvedPath).exports;
          const src = fs.readFileSync(resolvedPath, "utf8");
          const { outputText } = ts.transpileModule(src, {
            fileName: resolvedPath,
            compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true, isolatedModules: true },
          });
          const mod = new Module(resolvedPath);
          cache.set(resolvedPath, mod);
          mod.filename = resolvedPath;
          mod.paths = Module._nodeModulePaths(path.dirname(resolvedPath));
          const localRequire = (spec) => {
            const resolved = resolveTarget(spec, path.dirname(resolvedPath));
            if (resolved.virtual) return overrides[resolved.virtual];
            if (resolved.tsFile) return loadModule(resolved.tsFile);
            return require(resolved.real);
          };
          new Function("exports", "require", "module", "__filename", "__dirname", outputText)(
            mod.exports,
            localRequire,
            mod,
            resolvedPath,
            path.dirname(resolvedPath),
          );
          return mod.exports;
        }
        return { loadModule };
      },
    };
  })();

  const { NextRequest } = require("next/server.js");
  const prevProvider = process.env.PAYMENTS_PROVIDER;
  const prevId = process.env.RAZORPAY_KEY_ID;
  const prevSec = process.env.RAZORPAY_KEY_SECRET;
  const prevMongo = process.env.MONGODB_URI;
  process.env.PAYMENTS_PROVIDER = "razorpay";
  delete process.env.MONGODB_URI;

  let nextBehavior = "auth_error";
  class MockRazorpay {
    constructor() {
      this.orders = {
        create: async () => {
          if (nextBehavior === "auth_error") {
            throw { statusCode: 401, error: { code: "BAD_REQUEST_ERROR", description: "Authentication failed for rzp_live_Secret999" } };
          }
          if (nextBehavior === "live_restricted") {
            throw { statusCode: 403, error: { code: "BAD_REQUEST_ERROR", description: "Live mode disabled until KYC approved" } };
          }
          if (nextBehavior === "rate_limited") {
            throw { statusCode: 429, error: { code: "RATE_LIMIT_EXCEEDED", description: "Too many requests" } };
          }
          return { id: "order_plan_ok_1", amount: 100, currency: "INR" };
        },
      };
    }
  }

  const db = new FakeFirestore();
  await db.collection("users").doc("uid-owner").set({
    phoneVerified: true,
    phoneE164: "+919800000001",
    walletBalance: 50,
    walletBalancePaise: 5000,
  });
  const auth = {
    async verifyIdToken() {
      return { uid: "uid-owner", email: "owner@example.com", email_verified: true, name: "Owner" };
    },
    async getUser(uid) {
      return { uid, disabled: false };
    },
  };

  try {
    const harness = createTsHarness({
      "@/firebase-admin": { adminServices: () => ({ db, auth }) },
      razorpay: MockRazorpay,
    });
    const plansRoute = harness.loadModule("app/api/billing/plans/route.ts");

    delete process.env.RAZORPAY_KEY_ID;
    delete process.env.RAZORPAY_KEY_SECRET;
    const missingRes = await plansRoute.POST(
      new NextRequest("https://www.webglut.me/api/billing/plans", {
        method: "POST",
        headers: { authorization: "Bearer tok", "content-type": "application/json", origin: "https://www.webglut.me" },
        body: JSON.stringify({ action: "create_plan_order", planId: "starter" }),
      }),
    );
    assert.equal(missingRes.status, 503);
    assert.equal((await missingRes.json()).code, "RAZORPAY_NOT_CONFIGURED");

    process.env.RAZORPAY_KEY_ID = ["rzp_", "live_", "MockPublicId12"].join("");
    process.env.RAZORPAY_KEY_SECRET = "MockSecretValue123456";
    nextBehavior = "auth_error";
    const authRes = await plansRoute.POST(
      new NextRequest("https://www.webglut.me/api/billing/plans", {
        method: "POST",
        headers: { authorization: "Bearer tok", "content-type": "application/json", origin: "https://www.webglut.me" },
        body: JSON.stringify({ action: "create_plan_order", planId: "starter" }),
      }),
    );
    assert.equal(authRes.status, 502);
    const authBody = await authRes.json();
    assert.equal(authBody.code, "RAZORPAY_AUTH_FAILED");
    assert.equal(authBody.error.includes("Secret999"), false);

    nextBehavior = "live_restricted";
    const liveRes = await plansRoute.POST(
      new NextRequest("https://www.webglut.me/api/billing/plans", {
        method: "POST",
        headers: { authorization: "Bearer tok", "content-type": "application/json", origin: "https://www.webglut.me" },
        body: JSON.stringify({ action: "create_plan_order", planId: "starter" }),
      }),
    );
    assert.equal(liveRes.status, 403);
    assert.equal((await liveRes.json()).code, "RAZORPAY_LIVE_RESTRICTED");

    nextBehavior = "rate_limited";
    const gatewayLimitedRes = await plansRoute.POST(
      new NextRequest("https://www.webglut.me/api/billing/plans", {
        method: "POST",
        headers: { authorization: "Bearer tok", "content-type": "application/json", origin: "https://www.webglut.me" },
        body: JSON.stringify({ action: "create_plan_order", planId: "starter" }),
      }),
    );
    assert.equal(gatewayLimitedRes.status, 429);
    assert.equal((await gatewayLimitedRes.json()).code, "RAZORPAY_RATE_LIMITED");
    assert.equal(gatewayLimitedRes.headers.get("retry-after"), "30");

    nextBehavior = "ok";
    const okRes = await plansRoute.POST(
      new NextRequest("https://www.webglut.me/api/billing/plans", {
        method: "POST",
        headers: { authorization: "Bearer tok", "content-type": "application/json", origin: "https://www.webglut.me" },
        body: JSON.stringify({ action: "create_plan_order", planId: "starter" }),
      }),
    );
    assert.equal(okRes.status, 200);
    const okBody = await okRes.json();
    assert.equal(okBody.orderId, "order_plan_ok_1");
    assert.equal(okBody.amount, 100);
    assert.equal(okBody.payableAmount, 1);

    const limitedHarness = createTsHarness({
      "@/firebase-admin": { adminServices: () => ({ db, auth }) },
      "razorpay": MockRazorpay,
      "../../../../lib/rate-limit": {
        enforceRateLimit: () => ({ allowed: false, retryAfter: 42 }),
      },
    });
    const limitedPlansRoute = limitedHarness.loadModule("app/api/billing/plans/route.ts");
    const limitedRes = await limitedPlansRoute.POST(
      new NextRequest("https://www.webglut.me/api/billing/plans", {
        method: "POST",
        headers: { authorization: "Bearer tok", "content-type": "application/json", origin: "https://www.webglut.me" },
        body: JSON.stringify({ action: "create_plan_order", planId: "starter" }),
      }),
    );
    assert.equal(limitedRes.status, 429);
    assert.equal((await limitedRes.json()).code, "BILLING_PLAN_RATE_LIMITED");
    assert.equal(limitedRes.headers.get("retry-after"), "42");
  } finally {
    if (prevProvider !== undefined) process.env.PAYMENTS_PROVIDER = prevProvider;
    else delete process.env.PAYMENTS_PROVIDER;
    if (prevId !== undefined) process.env.RAZORPAY_KEY_ID = prevId;
    else delete process.env.RAZORPAY_KEY_ID;
    if (prevSec !== undefined) process.env.RAZORPAY_KEY_SECRET = prevSec;
    else delete process.env.RAZORPAY_KEY_SECRET;
    if (prevMongo !== undefined) process.env.MONGODB_URI = prevMongo;
    else delete process.env.MONGODB_URI;
  }
});

test("billing plans and WhatsApp status use stable refs, dedupeRequest caching, and 429 backoff", () => {
  const root = path.resolve(__dirname, "..");
  const panels = fs.readFileSync(path.join(root, "components/dashboard/TeamAndBillingPanels.tsx"), "utf8");
  const dash = fs.readFileSync(path.join(root, "components/DashboardClient.tsx"), "utf8");
  const waApi = fs.readFileSync(path.join(root, "lib/whatsapp-api.ts"), "utf8");

  assert.match(panels, /dedupeRequest\(/);
  assert.match(panels, /billingPlansRateLimitedUntilMs/);
  assert.match(panels, /Number\(res\.headers\.get\("retry-after"\)\)/);
  assert.match(panels, /const getTokenRef = useRef\(getToken\)/);
  assert.match(panels, /const loadPlans = useCallback\(async \(refreshAfterCheckout = false\) =>[\s\S]*\}, \[\]\);/);

  assert.match(dash, /getStableAuthToken/);
  assert.match(dash, /handleWorkspacePlanChange/);
  assert.match(dash, /let restoreRequested = false/);
  assert.match(dash, /rateWaitSec/);
  assert.match(dash, /const shouldRestore = !restoreRequested/);
  assert.match(waApi, /shouldRetry:\s*\(error\)\s*=>[\s\S]*status\?: number[\s\S]*!== 429/);

  assert.match(waApi, /whatsappStatusRateLimitUntilMs/);
  assert.match(waApi, /dedupeRequest\(/);
});

test("Razorpay secret rotation changes credential epoch and unlocks order/plan retries immediately", async () => {
  const { getRazorpayCredentialEpoch } = require("../lib/razorpay-errors");
  const { NextRequest } = require("next/server.js");
  const fs = require("node:fs");
  const Module = require("node:module");
  const ts = require("typescript");
  const root = path.resolve(__dirname, "..");

  const keyId = ["rzp_", "live_", "EpochTestKey1"].join("");
  const epoch1 = getRazorpayCredentialEpoch(keyId, "OldBrokenSecret_12345");
  const epoch2 = getRazorpayCredentialEpoch(keyId, "RotatedNewSecret_67890");
  assert.equal(epoch1.length, 8);
  assert.notEqual(epoch1, epoch2);
  assert.equal(getRazorpayCredentialEpoch("", ""), "unconfigured");

  function loadWithHarness(relPath, overrides) {
    const cache = new Map();
    function resolveTarget(request, fromDir) {
      if (Object.prototype.hasOwnProperty.call(overrides, request)) return { virtual: request };
      if (request === "next/server") return { real: require.resolve("next/server.js", { paths: [root] }) };
      if (request.startsWith(".") || request.startsWith("/")) {
        const base = path.resolve(fromDir, request);
        for (const c of [base, `${base}.ts`, `${base}.tsx`, `${base}.js`, `${base}.cjs`]) {
          if (fs.existsSync(c) && fs.statSync(c).isFile()) {
            if (c.endsWith("lib/firebase-admin.ts") && overrides["@/firebase-admin"]) return { virtual: "@/firebase-admin" };
            if (c.endsWith(".ts") || c.endsWith(".tsx")) return { tsFile: c };
            return { real: c };
          }
        }
      }
      return { real: require.resolve(request, { paths: [fromDir, root] }) };
    }
    function loadModule(filePath) {
      const resolvedPath = path.resolve(root, filePath);
      if (cache.has(resolvedPath)) return cache.get(resolvedPath).exports;
      const src = fs.readFileSync(resolvedPath, "utf8");
      const { outputText } = ts.transpileModule(src, {
        fileName: resolvedPath,
        compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true, isolatedModules: true },
      });
      const mod = new Module(resolvedPath);
      cache.set(resolvedPath, mod);
      mod.filename = resolvedPath;
      mod.paths = Module._nodeModulePaths(path.dirname(resolvedPath));
      const localRequire = (spec) => {
        const resolved = resolveTarget(spec, path.dirname(resolvedPath));
        if (resolved.virtual) return overrides[resolved.virtual];
        if (resolved.tsFile) return loadModule(resolved.tsFile);
        return require(resolved.real);
      };
      new Function("exports", "require", "module", "__filename", "__dirname", outputText)(
        mod.exports,
        localRequire,
        mod,
        resolvedPath,
        path.dirname(resolvedPath),
      );
      return mod.exports;
    }
    return loadModule(relPath);
  }

  const db = new FakeFirestore();
  await db.collection("users").doc("uid-rotate").set({
    phoneVerified: true,
    phoneE164: "+919800000099",
    walletBalance: 0,
    walletBalancePaise: 0,
  });
  const auth = {
    async verifyIdToken() {
      return { uid: "uid-rotate", email: "rotate@example.com", email_verified: true, name: "Rotate" };
    },
    async getUser(uid) {
      return { uid, disabled: false };
    },
  };
  let orderCounter = 0;
  class StubRazorpay {
    constructor() {
      this.orders = {
        create: async ({ amount, currency }) => ({
          id: `order_rot_${++orderCounter}`,
          amount,
          currency,
        }),
      };
    }
  }

  const prevProvider = process.env.PAYMENTS_PROVIDER;
  const prevId = process.env.RAZORPAY_KEY_ID;
  const prevSec = process.env.RAZORPAY_KEY_SECRET;
  const prevWh = process.env.RAZORPAY_WEBHOOK_SECRET;
  const prevMongo = process.env.MONGODB_URI;
  process.env.PAYMENTS_PROVIDER = "razorpay";
  delete process.env.MONGODB_URI;

  try {
    const orderRoute = loadWithHarness("app/api/razorpay/order/route.ts", {
      "@/firebase-admin": { adminServices: () => ({ db, auth }) },
      razorpay: StubRazorpay,
    });
    const webhookRoute = loadWithHarness("app/api/razorpay/webhook/route.ts", {
      "@/firebase-admin": { adminServices: () => ({ db, auth }) },
    });

    // Missing keys fail fast with 503 BEFORE incrementing rate limits
    delete process.env.RAZORPAY_KEY_ID;
    delete process.env.RAZORPAY_KEY_SECRET;
    const missRes = await orderRoute.POST(
      new NextRequest("https://www.webglut.me/api/razorpay/order", {
        method: "POST",
        headers: { authorization: "Bearer tok", "content-type": "application/json", origin: "https://www.webglut.me" },
        body: JSON.stringify({ amount: 1 }),
      }),
    );
    assert.equal(missRes.status, 503);
    assert.equal((await missRes.json()).code, "RAZORPAY_NOT_CONFIGURED");

    // Exhaust limit under old secret
    process.env.RAZORPAY_KEY_ID = keyId;
    process.env.RAZORPAY_KEY_SECRET = ["old", "fixture", "111"].join("_");
    for (let i = 0; i < 15; i += 1) {
      const ok = await orderRoute.POST(
        new NextRequest("https://www.webglut.me/api/razorpay/order", {
          method: "POST",
          headers: { authorization: "Bearer tok", "content-type": "application/json", origin: "https://www.webglut.me" },
          body: JSON.stringify({ amount: 1 }),
        }),
      );
      assert.equal(ok.status, 200);
    }
    const blocked = await orderRoute.POST(
      new NextRequest("https://www.webglut.me/api/razorpay/order", {
        method: "POST",
        headers: { authorization: "Bearer tok", "content-type": "application/json", origin: "https://www.webglut.me" },
        body: JSON.stringify({ amount: 1 }),
      }),
    );
    assert.equal(blocked.status, 429);
    const blockedJson = await blocked.json();
    assert.equal(blockedJson.code, "PAYMENT_ORDER_RATE_LIMITED");
    assert.ok(blockedJson.retryAfterSec >= 1);

    // Rotate secret -> retries immediately succeed with HTTP 200
    process.env.RAZORPAY_KEY_SECRET = ["new", "fixture", "222"].join("_");
    const afterRotate = await orderRoute.POST(
      new NextRequest("https://www.webglut.me/api/razorpay/order", {
        method: "POST",
        headers: { authorization: "Bearer tok", "content-type": "application/json", origin: "https://www.webglut.me" },
        body: JSON.stringify({ amount: 1 }),
      }),
    );
    assert.equal(afterRotate.status, 200);

    // Webhook payment.failed signed payload records cleanly with 200, unsigned fails with 401
    process.env.RAZORPAY_WEBHOOK_SECRET = ["wh", "fixture", "123"].join("_");
    const unsignedWh = await webhookRoute.POST(
      new NextRequest("https://www.webglut.me/api/razorpay/webhook", {
        method: "POST",
        body: "{}",
      }),
    );
    assert.equal(unsignedWh.status, 401);
    assert.equal((await unsignedWh.json()).code, "INVALID_WEBHOOK_SIGNATURE");

    const crypto = require("node:crypto");
    const failedBody = JSON.stringify({
      event: "payment.failed",
      payload: { payment: { entity: { id: "pay_fail_1", order_id: "order_fail_1", error_code: "BAD_REQUEST_ERROR", error_description: "Card declined" } } },
    });
    const failedSig = crypto.createHmac("sha256", process.env.RAZORPAY_WEBHOOK_SECRET).update(failedBody).digest("hex");
    const failedWh = await webhookRoute.POST(
      new NextRequest("https://www.webglut.me/api/razorpay/webhook", {
        method: "POST",
        headers: { "x-razorpay-signature": failedSig },
        body: failedBody,
      }),
    );
    assert.equal(failedWh.status, 200);
    assert.equal((await failedWh.json()).recorded, true);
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
