"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const Module = require("node:module");
const path = require("node:path");
const test = require("node:test");
const ts = require("typescript");
const { MongoClient } = require("mongodb");
const { NextRequest } = require("next/server.js");

const { resetMongoClientCache } = require("../lib/mongo-client");
const {
  resetErrorTrackerForTest,
  scrubErrorText,
  trackErrorEvent,
  listErrorEvents,
  resolveErrorEvent,
} = require("../lib/error-tracker");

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
    const compiled = new Function("exports", "require", "module", "__filename", "__dirname", outputText);
    compiled(mod.exports, localRequire, mod, resolvedPath, path.dirname(resolvedPath));
    return mod.exports;
  }

  return { loadModule };
}

test("staging middleware & next.config headers add X-Robots-Tag: noindex while production leaves public pages indexable", async () => {
  const prevIsStaging = process.env.IS_STAGING;
  const prevDb = process.env.MONGODB_DB;
  delete process.env.IS_STAGING;
  process.env.MONGODB_DB = "leadglut";

  try {
    const harness = createTsHarness();
    const { middleware } = harness.loadModule("middleware.ts");
    const nextConfigMod = harness.loadModule("next.config.ts");

    const stagingReq = new NextRequest("https://staging.webglut.me/api/health", {
      headers: { host: "staging.webglut.me" },
    });
    const stagingRes = middleware(stagingReq);
    assert.equal(stagingRes.headers.get("X-Robots-Tag"), "noindex, nofollow, noarchive");

    const prodReq = new NextRequest("https://www.webglut.me/api/health", {
      headers: { host: "www.webglut.me" },
    });
    const prodRes = middleware(prodReq);
    assert.equal(prodRes.headers.get("X-Robots-Tag"), null);

    // Check next.config.ts global /:path* headers under IS_STAGING=1 vs production
    process.env.IS_STAGING = "1";
    const stagingCfg = nextConfigMod.default("phase-production-build");
    const stagingHeaders = await stagingCfg.headers();
    const stagingGlobal = stagingHeaders.find((h) => h.source === "/:path*");
    assert.ok(
      stagingGlobal.headers.some((h) => h.key === "X-Robots-Tag" && /noindex/.test(h.value)),
    );

    delete process.env.IS_STAGING;
    process.env.MONGODB_DB = "leadglut";
    const prodCfg = nextConfigMod.default("phase-production-build");
    const prodHeaders = await prodCfg.headers();
    const prodGlobal = prodHeaders.find((h) => h.source === "/:path*");
    assert.equal(
      prodGlobal.headers.some((h) => h.key === "X-Robots-Tag"),
      false,
    );
  } finally {
    if (prevIsStaging !== undefined) process.env.IS_STAGING = prevIsStaging;
    else delete process.env.IS_STAGING;
    if (prevDb !== undefined) process.env.MONGODB_DB = prevDb;
    else delete process.env.MONGODB_DB;
  }
});

test("app/robots.ts blocks crawlers completely on staging and allows public routes on production", async () => {
  const prevIsStaging = process.env.IS_STAGING;
  const prevDb = process.env.MONGODB_DB;
  const prevSiteUrl = process.env.NEXT_PUBLIC_SITE_URL;
  delete process.env.IS_STAGING;
  process.env.MONGODB_DB = "leadglut";
  process.env.NEXT_PUBLIC_SITE_URL = "https://www.webglut.me";

  let currentHost = "staging.webglut.me";
  const harness = createTsHarness({
    "next/headers": {
      async headers() {
        return new Headers({ host: currentHost });
      },
    },
  });
  const robotsMod = harness.loadModule("app/robots.ts");

  try {
    const stagingRobots = await robotsMod.default();
    assert.deepEqual(stagingRobots.rules, [{ userAgent: "*", disallow: "/" }]);

    currentHost = "www.webglut.me";
    const prodRobots = await robotsMod.default();
    assert.ok(Array.isArray(prodRobots.rules));
    assert.equal(prodRobots.rules[0].userAgent, "*");
    assert.equal(prodRobots.rules[0].allow, "/");
    assert.ok(prodRobots.rules[0].disallow.includes("/admin"));
    assert.ok(prodRobots.rules[0].disallow.includes("/api/"));
    for (const bot of ["OAI-SearchBot", "GPTBot", "PerplexityBot", "ClaudeBot", "Google-Extended", "Applebot-Extended", "Bingbot"]) {
      assert.ok(
        prodRobots.rules.some((rule) => rule.userAgent === bot && rule.allow === "/"),
        `Missing explicit allow rule for ${bot}`,
      );
    }
    assert.equal(prodRobots.host, undefined, "Non-standard Host directive must be omitted for RFC 9309/Semrush validity");
    for (const rule of prodRobots.rules) {
      const disallows = Array.isArray(rule.disallow) ? rule.disallow : [rule.disallow];
      for (const d of disallows) {
        assert.ok(typeof d === "string" && d.startsWith("/"), `Invalid disallow prefix: ${d}`);
        assert.equal(/[*?]/.test(d), false, `Disallow rule should avoid ambiguous wildcards: ${d}`);
      }
    }
    assert.equal(prodRobots.sitemap, "https://leadglut.in/sitemap.xml");
  } finally {
    if (prevIsStaging !== undefined) process.env.IS_STAGING = prevIsStaging;
    else delete process.env.IS_STAGING;
    if (prevDb !== undefined) process.env.MONGODB_DB = prevDb;
    else delete process.env.MONGODB_DB;
    if (prevSiteUrl !== undefined) process.env.NEXT_PUBLIC_SITE_URL = prevSiteUrl;
    else delete process.env.NEXT_PUBLIC_SITE_URL;
  }
});

test("CI workflow runs typecheck, lint, tests, and Next.js build on every push", () => {
  const ciPath = path.join(PROJECT_ROOT, ".github/workflows/ci.yml");
  assert.equal(fs.existsSync(ciPath), true, ".github/workflows/ci.yml is missing");
  const ci = fs.readFileSync(ciPath, "utf8");
  assert.match(ci, /push:/);
  assert.match(ci, /pull_request:/);
  assert.match(ci, /npx tsc --noEmit/);
  assert.match(ci, /npm run lint/);
  assert.match(ci, /npm test/);
  assert.match(ci, /npm test --prefix whatsapp-server/);
  assert.match(ci, /npm run build/);
});

test("error tracker scrubs PII/secrets, tags version, and alerts on newly seen or reopened errors", async () => {
  resetErrorTrackerForTest();
  resetMongoClientCache();

  const dirty = scrubErrorText("User john@example.com +919876543210 bearer tok_12345 failed");
  assert.equal(dirty.includes("john@example.com"), false);
  assert.equal(dirty.includes("9876543210"), false);
  assert.equal(dirty.includes("tok_12345"), false);

  const origConnect = MongoClient.prototype.connect;
  const origUri = process.env.MONGODB_URI;
  const origWebhook = process.env.ERROR_ALERT_WEBHOOK_URL;
  const origVersion = process.env.APP_VERSION;
  const origFetch = global.fetch;
  const { setSsrfLookupForTest } = require("../lib/error-tracker");
  setSsrfLookupForTest(async () => [{ address: "93.184.216.34", family: 4 }]);

  const docs = new Map();
  const webhookCalls = [];
  process.env.MONGODB_URI = "mongodb://unit-test:27017/leadglut";
  process.env.ERROR_ALERT_WEBHOOK_URL = "https://alerts.example.test/webhook";
  process.env.APP_VERSION = "release-42a";

  global.fetch = async (url, init) => {
    webhookCalls.push({ url, body: JSON.parse(init.body) });
    return new Response("ok", { status: 200 });
  };

  MongoClient.prototype.connect = async function connectStub() {
    return {
      db: () => ({
        collection: () => ({
          async createIndex() { return "ok"; },
          async findOne(filter = {}) {
            return docs.get(filter.fingerprint) || null;
          },
          async updateOne(filter, update = {}, opts = {}) {
            const fp = filter.fingerprint;
            const prev = docs.get(fp);
            if (!prev && opts.upsert) {
              const created = { fingerprint: fp, ...(update.$setOnInsert || {}), ...(update.$set || {}), count: 1 };
              docs.set(fp, created);
              return { matchedCount: 0, modifiedCount: 0, upsertedCount: 1 };
            }
            if (!prev) return { matchedCount: 0, modifiedCount: 0 };
            const next = { ...prev, ...(update.$set || {}), count: (prev.count || 0) + (update.$inc?.count || 0) };
            docs.set(fp, next);
            return { matchedCount: 1, modifiedCount: 1 };
          },
          find() {
            return {
              sort() { return this; },
              limit() { return this; },
              async toArray() { return [...docs.values()]; },
            };
          },
        }),
        listCollections: () => ({ toArray: async () => [] }),
      }),
      close: async () => undefined,
    };
  };

  try {
    // 1. Brand new non-500 browser crash triggers new-fingerprint webhook alert with version & zero PII
    const fp = await trackErrorEvent({
      source: "client",
      severity: "warn",
      message: "Rendering crash for owner@alpha.in",
      route: "/saved",
      statusCode: 400,
    });
    await new Promise((r) => setTimeout(r, 10));
    assert.ok(fp);
    assert.equal(webhookCalls.length, 1);
    assert.equal(webhookCalls[0].body.isNew, true);
    assert.equal(webhookCalls[0].body.version, "release-42a");
    assert.equal(JSON.stringify(webhookCalls[0].body).includes("owner@alpha.in"), false);

    // 2. Repeated same error within cooldown does NOT re-alert
    await trackErrorEvent({
      source: "client",
      severity: "warn",
      message: "Rendering crash for other@beta.in",
      route: "/saved",
      statusCode: 400,
    });
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(webhookCalls.length, 1);

    // 3. After admin resolves error, a regression re-alerts as new/reopened
    assert.equal(await resolveErrorEvent(fp, true), true);
    await trackErrorEvent({
      source: "client",
      severity: "warn",
      message: "Rendering crash for again@alpha.in",
      route: "/saved",
      statusCode: 400,
    });
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(webhookCalls.length, 2);

    const listed = await listErrorEvents(10);
    assert.equal(listed[0].version, "release-42a");
    assert.equal(listed[0].count, 3);
  } finally {
    global.fetch = origFetch;
    MongoClient.prototype.connect = origConnect;
    if (origUri !== undefined) process.env.MONGODB_URI = origUri;
    else delete process.env.MONGODB_URI;
    if (origWebhook !== undefined) process.env.ERROR_ALERT_WEBHOOK_URL = origWebhook;
    else delete process.env.ERROR_ALERT_WEBHOOK_URL;
    if (origVersion !== undefined) process.env.APP_VERSION = origVersion;
    else delete process.env.APP_VERSION;
    resetErrorTrackerForTest();
    resetMongoClientCache();
  }
});

test("/api/health/live reports process liveness cleanly separate from dependency readiness", async () => {
  const harness = createTsHarness();
  const liveRoute = harness.loadModule("app/api/health/live/route.ts");
  const res = await liveRoute.GET(new NextRequest("http://localhost/api/health/live"));
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.ok, true);
  assert.equal(body.status, "alive");
  assert.equal(body.service, "leadglut-web");
  assert.ok(body.version);

  const waServerSrc = fs.readFileSync(path.join(PROJECT_ROOT, "whatsapp-server/server.js"), "utf8");
  assert.match(waServerSrc, /app\.get\("\/health\/live"/);
});
