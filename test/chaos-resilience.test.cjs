"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const Module = require("node:module");
const path = require("node:path");
const test = require("node:test");
const ts = require("typescript");
const { pathToFileURL } = require("node:url");
const { NextRequest } = require("next/server.js");

const { clearCache, getOrLoadCached } = require("../lib/ttl-cache");

const PROJECT_ROOT = path.resolve(__dirname, "..");

function createChaosHarness(overrides = {}) {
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
}

test("chaos drill: Redis outage falls back seamlessly and broken worker keeps /api/health degraded cleanly", async () => {
  clearCache();
  // 1. Even if Redis client is unconfigured/offline, getOrLoadCached serves loader output cleanly
  const val = await getOrLoadCached("chaos:flags", 5000, async () => ({ chaosSafe: true }));
  assert.deepEqual(val, { chaosSafe: true });

  // 2. When WhatsApp worker fails/times out while Mongo is healthy, /api/health returns 200 with whatsapp.ok=false
  const prevWaUrl = process.env.WHATSAPP_SERVER_URL;
  process.env.WHATSAPP_SERVER_URL = "http://127.0.0.1:59999";
  try {
    const harness = createChaosHarness({
      "lib/mongo-client": {
        isMongoConfigured: () => true,
        pingMongoHealth: async () => ({ ok: true, configured: true, latencyMs: 3, maxPoolSize: 20 }),
      },
    });
    const healthRoute = harness.loadModule("app/api/health/route.ts");
    const res = await healthRoute.GET(new NextRequest("http://127.0.0.1:3000/api/health"));
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.ok, true);
    assert.equal(body.whatsapp?.ok, false);
  } finally {
    if (prevWaUrl !== undefined) process.env.WHATSAPP_SERVER_URL = prevWaUrl;
    else delete process.env.WHATSAPP_SERVER_URL;
  }
});

test("chaos staging script blocks production targets and vm-release.sh enforces canary smoke probes", async () => {
  const { assertSafeChaosTarget, runStagingChaosChecks } = await import(
    pathToFileURL(path.join(__dirname, "../scripts/chaos-test-staging.mjs")).href
  );

  assert.throws(() => assertSafeChaosTarget("https://www.webglut.me"), /production host/i);
  assert.throws(() => assertSafeChaosTarget("https://webglut.in"), /production host/i);
  assert.equal(assertSafeChaosTarget("https://staging.webglut.me/"), "https://staging.webglut.me");

  const simulated = await runStagingChaosChecks({
    baseUrl: "https://staging.webglut.me",
    fetchImpl: async (url) => {
      if (url.endsWith("/api/health/live")) {
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }
      if (url.endsWith("/api/leads")) {
        return new Response(JSON.stringify({ error: "Missing authorization token." }), { status: 401 });
      }
      return new Response(JSON.stringify({ error: "Invalid JSON request body." }), { status: 400 });
    },
  });
  assert.equal(simulated.ok, true);
  assert.equal(simulated.scenarios.length, 3);

  const releaseSrc = fs.readFileSync(path.join(__dirname, "../scripts/vm-release.sh"), "utf8");
  assert.match(releaseSrc, /CANARY_SMOKE_ROUTES/);
  assert.match(releaseSrc, /rollback_release/);
});
