"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const Module = require("node:module");
const path = require("node:path");
const test = require("node:test");
const ts = require("typescript");
const { NextRequest } = require("next/server.js");

const {
  buildQuickRechargePresets,
  normalizeAppPricingSettings,
  validatePricingSettingsUpdate,
} = require("../lib/pricing-config");
const {
  buildPlanCatalog,
  ensureRazorpayPlanId,
  getPlanDefinition,
} = require("../lib/plans-store");
const { FakeFirestore } = require("./fake-firestore.cjs");
const { clearCache } = require("../lib/ttl-cache");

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
      for (const candidate of [base, `${base}.ts`, `${base}.tsx`, `${base}.js`, `${base}.cjs`]) {
        if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
          if (candidate.endsWith("lib/firebase-admin.ts") && overrides["@/firebase-admin"]) {
            return { virtual: "@/firebase-admin" };
          }
          if (candidate.endsWith("lib/mongo-client.js") && overrides["lib/mongo-client"]) {
            return { virtual: "lib/mongo-client" };
          }
          if (candidate.endsWith("lib/wallet-mongo.js") && overrides["lib/wallet-mongo"]) {
            return { virtual: "lib/wallet-mongo" };
          }
          if (candidate.endsWith(".ts") || candidate.endsWith(".tsx") || candidate.endsWith(".js")) {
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
    const fn = new Function("exports", "require", "module", "__filename", "__dirname", outputText);
    fn(mod.exports, localRequire, mod, resolvedPath, path.dirname(resolvedPath));
    return mod.exports;
  }

  return { loadModule };
}

test("dynamic pricing validation, presets, and price-aware plan catalog", async () => {
  const normalizedFallback = normalizeAppPricingSettings({
    minRechargeInr: -5,
    planPricing: { starter: { priceInr: "bad", creditsInr: 5 } },
  });
  assert.equal(normalizedFallback.minRechargeInr, 1);
  assert.equal(normalizedFallback.planPricing.starter.priceInr, 1);
  assert.equal(normalizedFallback.planPricing.starter.creditsInr, 5);

  const valid = validatePricingSettingsUpdate({
    minRechargeInr: 49,
    planPricing: {
      starter: { priceInr: 99, creditsInr: 99 },
      pro: { priceInr: 299, creditsInr: 350 },
      agency: { priceInr: 999, creditsInr: 1200 },
    },
  });
  assert.equal(valid.minRechargeInr, 49);
  assert.equal(valid.planPricing.starter.priceInr, 99);
  assert.equal(valid.planPricing.pro.creditsInr, 350);

  assert.throws(
    () => validatePricingSettingsUpdate({ minRechargeInr: 0 }),
    /Minimum recharge limit must be/i,
  );
  assert.throws(
    () =>
      validatePricingSettingsUpdate({
        minRechargeInr: 10,
        planPricing: { starter: { priceInr: 0, creditsInr: 0 } },
      }),
    /STARTER monthly price must be/i,
  );

  assert.deepEqual(buildQuickRechargePresets(49), [49, 50, 100, 500, 1000, 2000]);
  assert.deepEqual(buildQuickRechargePresets(1), [1, 10, 50, 100, 500, 1000]);

  const catalog = buildPlanCatalog(valid);
  const starter = catalog.find((p) => p.id === "starter");
  const payg = catalog.find((p) => p.id === "payg");
  assert.equal(starter.priceInr, 99);
  assert.equal(starter.creditsInr, 99);
  assert.match(payg.features[0], /₹49/);

  // Env plan override must not mask an admin-configured custom price
  const prevEnvPlan = process.env.RAZORPAY_PLAN_ID_STARTER;
  process.env.RAZORPAY_PLAN_ID_STARTER = "plan_env_baseline_only";
  try {
    let createdPayload = null;
    const planId = await ensureRazorpayPlanId({
      razorpay: {
        plans: {
          create: async (payload) => {
            createdPayload = payload;
            return { id: "plan_custom_9900" };
          },
        },
      },
      plan: getPlanDefinition("starter", valid),
      credentialEpoch: "testepoch",
      db: new FakeFirestore(),
    });
    assert.equal(planId, "plan_custom_9900");
    assert.equal(createdPayload.item.amount, 9900);
  } finally {
    if (prevEnvPlan !== undefined) process.env.RAZORPAY_PLAN_ID_STARTER = prevEnvPlan;
    else delete process.env.RAZORPAY_PLAN_ID_STARTER;
  }
});

test("POST /api/razorpay/order and GET /api/billing/plans enforce admin pricing limits", async () => {
  const prevProvider = process.env.PAYMENTS_PROVIDER;
  const prevMongo = process.env.MONGODB_URI;
  const prevKeyId = process.env.RAZORPAY_KEY_ID;
  const prevKeySecret = process.env.RAZORPAY_KEY_SECRET;
  process.env.PAYMENTS_PROVIDER = "razorpay";
  delete process.env.MONGODB_URI;
  process.env.RAZORPAY_KEY_ID = "rzp_test_unitmock_1";
  process.env.RAZORPAY_KEY_SECRET = ["unit", "mock", "secret", "val"].join("_");
  clearCache();

  try {
    const db = new FakeFirestore();
    db.seed("users/u-dyn", {
      uid: "u-dyn",
      email: "owner@example.com",
      emailVerified: true,
      phoneVerified: true,
      phoneE164: "+919876543210",
      walletBalancePaise: 500,
    });
    db.seed("settings/app", {
      welcomeBonus: 10,
      leadPrice: 1,
      minRechargeInr: 100,
      planPricing: {
        starter: { priceInr: 149, creditsInr: 150 },
        pro: { priceInr: 499, creditsInr: 550 },
        agency: { priceInr: 999, creditsInr: 1100 },
      },
    });

    const harness = createTsHarness({
      "@/firebase-admin": {
        adminServices: () => ({
          db,
          auth: {
            verifyIdToken: async () => ({
              uid: "u-dyn",
              email: "owner@example.com",
              email_verified: true,
              phone_number: "+919876543210",
            }),
            getUser: async () => ({
              uid: "u-dyn",
              email: "owner@example.com",
              emailVerified: true,
              phoneNumber: "+919876543210",
            }),
          },
          messaging: null,
        }),
      },
      "lib/mongo-client": {
        isMongoConfigured: () => false,
        isMongoUnavailableError: () => false,
        tryMongoCollection: async () => null,
      },
    });

    const orderRoute = harness.loadModule("app/api/razorpay/order/route.ts");
    const rejectedOrder = await orderRoute.POST(
      new NextRequest("http://localhost/api/razorpay/order", {
        method: "POST",
        headers: {
          authorization: "Bearer tok",
          "content-type": "application/json",
        },
        body: JSON.stringify({ amount: 50 }),
      }),
    );
    assert.equal(rejectedOrder.status, 400);
    const rejectedBody = await rejectedOrder.json();
    assert.equal(rejectedBody.code, "BELOW_MINIMUM_RECHARGE");
    assert.equal(rejectedBody.minRechargeInr, 100);

    const plansRoute = harness.loadModule("app/api/billing/plans/route.ts");
    const plansRes = await plansRoute.GET(
      new NextRequest("http://localhost/api/billing/plans", {
        headers: { authorization: "Bearer tok" },
      }),
    );
    assert.equal(plansRes.status, 200);
    const plansBody = await plansRes.json();
    const starter = plansBody.plans.find((p) => p.id === "starter");
    assert.equal(starter.priceInr, 149);
    assert.equal(starter.creditsInr, 150);
    assert.equal(plansBody.pricing.minRechargeInr, 100);

    const pricingRoute = harness.loadModule("app/api/pricing/route.ts");
    const publicPricingRes = await pricingRoute.GET(new NextRequest("http://localhost/api/pricing"));
    assert.equal(publicPricingRes.status, 200);
    const publicPricing = await publicPricingRes.json();
    assert.equal(publicPricing.settings.minRechargeInr, 100);
    assert.deepEqual(publicPricing.quickPresets, [100, 500, 1000, 2000, 5000]);
  } finally {
    clearCache();
    if (prevProvider !== undefined) process.env.PAYMENTS_PROVIDER = prevProvider;
    else delete process.env.PAYMENTS_PROVIDER;
    if (prevMongo !== undefined) process.env.MONGODB_URI = prevMongo;
    else delete process.env.MONGODB_URI;
    if (prevKeyId !== undefined) process.env.RAZORPAY_KEY_ID = prevKeyId;
    else delete process.env.RAZORPAY_KEY_ID;
    if (prevKeySecret !== undefined) process.env.RAZORPAY_KEY_SECRET = prevKeySecret;
    else delete process.env.RAZORPAY_KEY_SECRET;
  }
});

test("middleware rejects forged Next-Action header probes before hitting page handlers", () => {
  const harness = createTsHarness();
  const mw = harness.loadModule("middleware.ts");
  const res = mw.middleware(
    new NextRequest("https://leadglut.in/", {
      method: "POST",
      headers: {
        host: "leadglut.in",
        "next-action": "x",
      },
    }),
  );
  assert.equal(res.status, 400);
  assert.ok(res.headers.get("x-request-id"));
});

test("admin resolveBulkErrors and nudgeReadyUsers actions work safely and return updated state", async () => {
  const prevMongo = process.env.MONGODB_URI;
  const prevAdminEmails = process.env.ADMIN_EMAILS;
  delete process.env.MONGODB_URI;
  process.env.ADMIN_EMAILS = "admin@example.com";
  clearCache();

  try {
    const db = new FakeFirestore();
    const errorDocs = [
      { fingerprint: "fp1", version: "oldbuild1", resolved: false, lastSeenAt: new Date() },
      { fingerprint: "fp2", version: "currentbuild", resolved: false, lastSeenAt: new Date() },
    ];
    let lastUpdateMany = null;
    const insertedPopups = [];
    const fakeMongo = {
      app_settings: {
        async findOne() { return null; },
        async updateOne() { return { matchedCount: 1 }; },
      },
      error_events: {
        find() {
          return {
            sort() { return this; },
            limit() { return this; },
            async toArray() { return errorDocs; },
          };
        },
        async updateMany(filter, update) {
          lastUpdateMany = { filter, update };
          let modified = 0;
          for (const doc of errorDocs) {
            if (!doc.resolved && (!filter.version || doc.version !== filter.version.$ne)) {
              doc.resolved = true;
              modified += 1;
            }
          }
          return { matchedCount: modified, modifiedCount: modified };
        },
      },
      wallet_accounts: {
        find() {
          return {
            project() { return this; },
            limit() { return this; },
            async toArray() {
              return [
                { _id: "u-ready", uid: "u-ready", phoneVerified: true, walletBalancePaise: 0 },
                { _id: "u-paid", uid: "u-paid", phoneVerified: true, walletBalancePaise: 0 },
              ];
            },
          };
        },
      },
      wallet_transactions: {
        find() {
          return {
            project() { return this; },
            async toArray() {
              return [{ uid: "u-paid", type: "razorpay_topup" }];
            },
          };
        },
      },
      user_popups: {
        async updateOne(filter, update) {
          insertedPopups.push({ filter, doc: update.$set });
          return { upsertedCount: 1 };
        },
      },
      audit_logs: {
        async countDocuments() { return 0; },
        findOne: async () => null,
        insertOne: async () => ({ insertedId: "a1" }),
      },
    };

    const harness = createTsHarness({
      "@/firebase-admin": {
        adminServices: () => ({
          db,
          auth: {
            verifyIdToken: async () => ({
              uid: "admin-1",
              email: "admin@example.com",
              email_verified: true,
              auth_time: Math.floor(Date.now() / 1000),
            }),
          },
          messaging: null,
        }),
      },
      "lib/mongo-client": {
        isMongoConfigured: () => true,
        isMongoUnavailableError: () => false,
        tryMongoCollection: async (name) => fakeMongo[name] || null,
      },
    });
    const adminRoute = harness.loadModule("app/api/admin/route.ts");

    const prevAppVer = process.env.APP_VERSION;
    process.env.APP_VERSION = "currentbuild";
    try {
      const bulkRes = await adminRoute.POST(
        new NextRequest("http://localhost/api/admin", {
          method: "POST",
          headers: { authorization: "Bearer tok", "content-type": "application/json" },
          body: JSON.stringify({ action: "resolveBulkErrors", mode: "old_versions" }),
        }),
      );
      assert.equal(bulkRes.status, 200);
      const bulkBody = await bulkRes.json();
      assert.equal(bulkBody.modifiedCount, 1);
      assert.equal(errorDocs[0].resolved, true);
      assert.equal(errorDocs[1].resolved, false);
      assert.equal(lastUpdateMany.filter.version.$ne, "currentbuild");
    } finally {
      if (prevAppVer !== undefined) process.env.APP_VERSION = prevAppVer;
      else delete process.env.APP_VERSION;
    }

    const nudgeRes = await adminRoute.POST(
      new NextRequest("http://localhost/api/admin", {
        method: "POST",
        headers: { authorization: "Bearer tok", "content-type": "application/json" },
        body: JSON.stringify({ action: "nudgeReadyUsers", couponCode: "WELCOME20" }),
      }),
    );
    assert.equal(nudgeRes.status, 200);
    const nudgeBody = await nudgeRes.json();
    assert.equal(nudgeBody.nudged, 1);
    assert.equal(insertedPopups.length, 1);
    assert.equal(insertedPopups[0].doc.uid, "u-ready");
    assert.match(insertedPopups[0].doc.body, /WELCOME20/);
  } finally {
    clearCache();
    if (prevMongo !== undefined) process.env.MONGODB_URI = prevMongo;
    else delete process.env.MONGODB_URI;
    if (prevAdminEmails !== undefined) process.env.ADMIN_EMAILS = prevAdminEmails;
    else delete process.env.ADMIN_EMAILS;
  }
});

test("homepage replaces fake testimonials with interactive sample preview without startup route prefetch", () => {
  const homeSrc = fs.readFileSync(path.join(PROJECT_ROOT, "components/pages/HomeClient.tsx"), "utf8");
  assert.doesNotMatch(homeSrc, /Riya Mehta|Arjun Kapoor|Neha Sharma/);
  assert.match(homeSrc, /SampleLeadsPreview/);

  const previewSrc = fs.readFileSync(path.join(PROJECT_ROOT, "components/pages/SampleLeadsPreview.tsx"), "utf8");
  const harness = createTsHarness();
  const { listAllLeadSlugPairs } = harness.loadModule("lib/growth-catalog.ts");
  const validSlugs = new Set(listAllLeadSlugPairs().map((item) => item.slug));
  const hrefMatches = [...previewSrc.matchAll(/marketHref:\s*"\/leads\/([^"]+)"/g)];
  assert.ok(hrefMatches.length >= 4);
  for (const [, slug] of hrefMatches) {
    assert.ok(validSlugs.has(slug), `SampleLeadsPreview slug /leads/${slug} must exist in SEO directory slugs`);
  }

  const landingSrc = fs.readFileSync(path.join(PROJECT_ROOT, "components/pages/LandingPage.tsx"), "utf8");
  assert.doesNotMatch(landingSrc, /router\.prefetch/);
});

test("GET /api/leads?saved=1 runs job reconciliation only on paginated slice rather than full 500-lead list", async () => {
  const leadsApiSrc = fs.readFileSync(path.join(PROJECT_ROOT, "app/api/leads/route.ts"), "utf8");
  assert.match(leadsApiSrc, /reconcileJobs:\s*false/);
  assert.match(leadsApiSrc, /reconcileSavedLeadPageJobs\(/);
  const storeSrc = fs.readFileSync(path.join(PROJECT_ROOT, "lib/leads-store.ts"), "utf8");
  assert.match(storeSrc, /\.limit\(2500\)/);
});
