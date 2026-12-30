"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const Module = require("node:module");
const path = require("node:path");
const test = require("node:test");
const ts = require("typescript");
const { NextRequest } = require("next/server.js");
const { FakeFirestore } = require("./fake-firestore.cjs");

const PROJECT_ROOT = path.resolve(__dirname, "..");

function createRouteHarness(overrides = {}) {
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

function makeHexId(n) {
  return String(n).padStart(64, "a");
}

test("WhatsApp and SMS GET ?jobIds= execute one batched Mongo query scoped to workspace owner and block cross-user reads", async () => {
  const firestore = new FakeFirestore();
  firestore.seed("users/alice", { uid: "alice", email: "alice@example.com" });
  firestore.seed("users/bob", { uid: "bob", email: "bob@example.com" });

  const waJob1 = makeHexId(1);
  const waJobBob = makeHexId(2);
  const smsJob1 = makeHexId(3);
  const smsJobBob = makeHexId(4);

  const findLog = [];
  const fakeDocs = {
    whatsapp_send_jobs: [
      { _id: waJob1, userId: "alice", leadId: "lead-wa-1", status: "complete", attemptCount: 1 },
      { _id: waJobBob, userId: "bob", leadId: "lead-wa-bob", status: "complete", attemptCount: 1 },
    ],
    google_messages_jobs: [
      { _id: smsJob1, userId: "alice", leadId: "lead-sms-1", to: "+919876543210", status: "sending", attemptCount: 1 },
      { _id: smsJobBob, userId: "bob", leadId: "lead-sms-bob", to: "+919876543211", status: "complete", attemptCount: 1 },
    ],
  };

  const harness = createRouteHarness({
    "@/firebase-admin": {
      adminServices: () => ({
        db: firestore,
        auth: {
          verifyIdToken: async (tok) => ({
            uid: tok,
            email: `${tok}@example.com`,
            email_verified: true,
            auth_time: Math.floor(Date.now() / 1000),
          }),
          getUser: async (uid) => ({
            uid,
            email: `${uid}@example.com`,
            emailVerified: true,
            disabled: false,
          }),
        },
        messaging: null,
      }),
    },
    "lib/mongo-client": {
      isMongoConfigured: () => true,
      isMongoUnavailableError: () => false,
      tryMongoCollection: async (name) => ({
        findOne: async () => null,
        find: (filter) => {
          findLog.push({ collection: name, filter });
          const idIn = filter?._id?.$in || [];
          const uid = filter?.userId;
          const matched = (fakeDocs[name] || []).filter(
            (doc) => idIn.includes(doc._id) && doc.userId === uid,
          );
          return {
            limit: (n) => ({
              toArray: async () => matched.slice(0, n),
            }),
          };
        },
      }),
    },
  });

  const waRoute = harness.loadModule("app/api/whatsapp/send/route.ts");
  const smsRoute = harness.loadModule("app/api/sms/send/route.ts");

  // WhatsApp batch GET returns Alice's job and excludes Bob's job in 1 Mongo find
  const waRes = await waRoute.GET(
    new NextRequest(
      `https://webglut.me/api/whatsapp/send?jobIds=${waJob1},${waJobBob},${waJob1},not-hex`,
      { headers: { Authorization: "Bearer alice" } },
    ),
  );
  assert.equal(waRes.status, 200);
  assert.equal(waRes.headers.get("cache-control"), "no-store");
  const waJson = await waRes.json();
  assert.equal(waJson.jobs.length, 1);
  assert.equal(waJson.jobs[0].jobId, waJob1);
  assert.equal(waJson.jobs[0].status, "complete");

  // SMS batch GET returns Alice's job and excludes Bob's job in 1 Mongo find
  const smsRes = await smsRoute.GET(
    new NextRequest(
      `https://webglut.me/api/sms/send?jobIds=${smsJob1},${smsJobBob},bad-id`,
      { headers: { Authorization: "Bearer alice" } },
    ),
  );
  assert.equal(smsRes.status, 200);
  assert.equal(smsRes.headers.get("cache-control"), "no-store");
  const smsJson = await smsRes.json();
  assert.equal(smsJson.jobs.length, 1);
  assert.equal(smsJson.jobs[0].jobId, smsJob1);
  assert.equal(smsJson.jobs[0].status, "sending");

  assert.equal(findLog.length, 2);
  assert.deepEqual(findLog[0].filter._id.$in, [waJob1, waJobBob]);
  assert.equal(findLog[0].filter.userId, "alice");
  assert.deepEqual(findLog[1].filter._id.$in, [smsJob1, smsJobBob]);
  assert.equal(findLog[1].filter.userId, "alice");

  // Empty/invalid jobIds returns empty jobs array without hitting Mongo
  const emptyRes = await waRoute.GET(
    new NextRequest("https://webglut.me/api/whatsapp/send?jobIds=invalid", {
      headers: { Authorization: "Bearer alice" },
    }),
  );
  assert.equal(emptyRes.status, 200);
  assert.deepEqual(await emptyRes.json(), { jobs: [] });
  assert.equal(findLog.length, 2);
});

test("DashboardClient coalesces workspace/wallet/leads requests and batches outreach polling with visibility + 429 backoff", () => {
  const src = fs.readFileSync(
    path.join(__dirname, "..", "components/DashboardClient.tsx"),
    "utf8",
  );

  // Coalesced wallet & leads requests
  assert.match(src, /dedupeRequest\(\s*`ws:\$\{[^`]+\}:wallet-init`/);
  assert.match(src, /dedupeRequest\(\s*`ws:\$\{[^`]+\}:leads`/);
  assert.match(src, /dedupeRequest\(\s*`ws:\$\{[^`]+\}:leads-saved`/);
  assert.match(src, /dedupeRequest\(\s*`ws:\$\{[^`]+\}:sms-summary`/);

  // Batched outreach status polling instead of per-lead N+1 jobId loops
  assert.match(src, /\/api\/whatsapp\/send\?jobIds=/);
  assert.match(src, /\/api\/sms\/send\?jobIds=/);
  assert.match(src, /\/api\/instagram\/follow\?jobIds=/);
  assert.doesNotMatch(src, /\/api\/whatsapp\/send\?jobId=/);
  assert.doesNotMatch(src, /\/api\/sms\/send\?jobId=/);

  // Visibility gating + Retry-After backoff
  assert.match(src, /document\.addEventListener\("visibilitychange",\s*onVisibilityChange\)/);
  assert.match(src, /response\.status === 429/);
  assert.match(src, /batchResponse\.status === 429/);
});
