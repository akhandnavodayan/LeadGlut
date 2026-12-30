"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const Module = require("node:module");
const path = require("node:path");
const test = require("node:test");
const ts = require("typescript");
const { z } = require("zod");
const { NextRequest } = require("next/server.js");
const { FakeFirestore } = require("./fake-firestore.cjs");
const { clearCache } = require("../lib/ttl-cache");

const PROJECT_ROOT = path.resolve(__dirname, "..");

class ContractFirestore extends FakeFirestore {
  batch() {
    const writes = [];
    return {
      set: (ref, data, options = {}) => writes.push({ type: "set", ref, data, options }),
      delete: (ref) => writes.push({ type: "delete", ref }),
      commit: async () => {
        for (const w of writes) {
          if (w.type === "set") {
            await w.ref.set(w.data, w.options);
          } else if (w.type === "delete") {
            this.records.delete(w.ref.path);
          }
        }
      },
    };
  }

  async getAll(...refs) {
    return Promise.all(refs.map((ref) => ref.get()));
  }
}

function createContractHarness(overrides = {}) {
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

const HealthLiveContract = z.object({
  ok: z.literal(true),
  status: z.literal("alive"),
  service: z.literal("leadglut-web"),
  version: z.string().min(1),
  uptimeSec: z.number().nonnegative(),
  memoryMb: z.number().positive(),
  ts: z.string().min(10),
});

const HealthReadinessContract = z.object({
  ok: z.boolean(),
  service: z.literal("leadglut-web"),
  uptimeSec: z.number().nonnegative(),
  memoryMb: z.number().positive(),
  latencyMs: z.number().nonnegative(),
  slo: z.object({
    targetAvailabilityPct: z.number(),
    budgetExhausted: z.boolean(),
    rtoMinutesTarget: z.number(),
    rpoHoursTarget: z.number(),
  }),
  mongo: z.object({
    ok: z.boolean(),
    configured: z.boolean(),
  }),
  redis: z.object({
    ok: z.boolean(),
  }),
});

const LeadsResponseContract = z.object({
  leads: z.array(z.record(z.string(), z.unknown())),
  pagination: z.object({
    page: z.number().int().min(1),
    limit: z.number().int().min(1).max(100),
    total: z.number().int().min(0),
    totalPages: z.number().int().min(1),
    hasMore: z.boolean(),
  }),
});

const SavedLeadsResponseContract = LeadsResponseContract.extend({
  instagramQuota: z.unknown(),
  workspace: z.object({
    actorUid: z.string().min(1),
    workspaceOwnerUid: z.string().min(1),
    role: z.string().min(1),
  }),
});

const ProfileResponseContract = z.object({
  displayName: z.string().nullable(),
  businessName: z.string().nullable(),
  photoUrl: z.string().nullable(),
  billingCompany: z.string().nullable(),
  gstin: z.string().nullable(),
  billingAddress: z.string().nullable(),
});

test("API contract checks validate exact response shapes and headers for health, flags, logout, leads, and profile", async () => {
  const prevMongo = process.env.MONGODB_URI;
  delete process.env.MONGODB_URI;
  clearCache();
  try {
  const db = new ContractFirestore();
  db.seed("users/contract-u1", {
    uid: "contract-u1",
    email: "contract@company.com",
    emailVerified: true,
    phoneVerified: true,
    walletBalancePaise: 5000,
  });
  db.seed("settings/app", { leadPrice: 1, welcomeBonus: 10 });
  db.seed("leads/lead-open-1", {
    status: "available",
    businessName: "Contract Clinic",
    category: "Clinic",
    city: "Lucknow",
    phone: "+919800001111",
  });
  db.seed("users/contract-u1/savedLeads/lead-saved-1", {
    leadId: "lead-saved-1",
    userId: "contract-u1",
    businessName: "Saved Dental",
    phone: "+919800002222",
  });

  const mongoMock = {
    isMongoConfigured: () => false,
    isMongoUnavailableError: () => false,
    tryMongoCollection: async () => null,
    pingMongoHealth: async () => ({ ok: true, configured: false, latencyMs: 1, maxPoolSize: 0 }),
  };

  const harness = createContractHarness({
    "@/firebase-admin": {
      adminServices: () => ({
        db,
        auth: {
          verifyIdToken: async (tok) => {
            if (tok !== "valid-token") throw Object.assign(new Error("Invalid token"), { code: "auth/argument-error" });
            return { uid: "contract-u1", email: "contract@company.com", email_verified: true, auth_time: Math.floor(Date.now() / 1000) };
          },
          getUser: async () => ({ uid: "contract-u1", email: "contract@company.com", emailVerified: true, phoneNumber: "+919876543210", disabled: false }),
        },
        messaging: null,
      }),
    },
    "lib/mongo-client": mongoMock,
  });

  // 1. /api/health/live
  const liveRoute = harness.loadModule("app/api/health/live/route.ts");
  const liveRes = await liveRoute.GET(new NextRequest("https://www.webglut.me/api/health/live"));
  assert.equal(liveRes.status, 200);
  assert.ok(liveRes.headers.get("x-request-id"));
  assert.equal(HealthLiveContract.safeParse(await liveRes.json()).success, true);

  // 2. /api/health
  const healthRoute = harness.loadModule("app/api/health/route.ts");
  const healthRes = await healthRoute.GET(new NextRequest("https://www.webglut.me/api/health"));
  assert.equal(healthRes.status, 200);
  assert.equal(HealthReadinessContract.safeParse(await healthRes.json()).success, true);

  // 3. /api/flags
  const flagsRoute = harness.loadModule("app/api/flags/route.ts");
  const flagsRes = await flagsRoute.GET(new NextRequest("https://www.webglut.me/api/flags"));
  assert.equal(flagsRes.status, 200);
  const flagsBody = await flagsRes.json();
  assert.ok(flagsBody.flags && typeof flagsBody.flags === "object");

  // 4. /api/auth/logout
  const logoutRoute = harness.loadModule("app/api/auth/logout/route.ts");
  const logoutRes = await logoutRoute.POST(
    new NextRequest("https://www.webglut.me/api/auth/logout", {
      method: "POST",
      headers: { origin: "https://www.webglut.me", host: "www.webglut.me" },
    }),
  );
  assert.equal(logoutRes.status, 200);
  assert.deepEqual(await logoutRes.json(), { ok: true, signedOut: true });

  // 5. /api/leads authenticated & unauthenticated
  const leadsRoute = harness.loadModule("app/api/leads/route.ts");
  const unauthLeadsRes = await leadsRoute.GET(new NextRequest("https://www.webglut.me/api/leads"));
  assert.equal(unauthLeadsRes.status, 401);
  const unauthJson = await unauthLeadsRes.json();
  assert.equal(typeof unauthJson.error, "string");

  const leadsRes = await leadsRoute.GET(
    new NextRequest("https://www.webglut.me/api/leads?limit=20", {
      headers: { authorization: "Bearer valid-token" },
    }),
  );
  assert.equal(leadsRes.status, 200);
  assert.match(leadsRes.headers.get("cache-control") || "", /no-store/i);
  const leadsBody = await leadsRes.json();
  const parsedLeads = LeadsResponseContract.safeParse(leadsBody);
  assert.equal(parsedLeads.success, true, parsedLeads.success ? "" : JSON.stringify(parsedLeads.error.issues));

  const savedLeadsRes = await leadsRoute.GET(
    new NextRequest("https://www.webglut.me/api/leads?saved=1&limit=20", {
      headers: { authorization: "Bearer valid-token" },
    }),
  );
  const savedLeadsBody = await savedLeadsRes.json();
  assert.equal(savedLeadsRes.status, 200, JSON.stringify(savedLeadsBody));
  assert.match(savedLeadsRes.headers.get("cache-control") || "", /no-store/i);
  const parsedSavedLeads = SavedLeadsResponseContract.safeParse(savedLeadsBody);
  assert.equal(parsedSavedLeads.success, true, parsedSavedLeads.success ? "" : JSON.stringify(parsedSavedLeads.error.issues));

  // 6. /api/profile authenticated
  const profileRoute = harness.loadModule("app/api/profile/route.ts");
  const profileRes = await profileRoute.GET(
    new NextRequest("https://www.webglut.me/api/profile", {
      headers: { authorization: "Bearer valid-token" },
    }),
  );
  assert.equal(profileRes.status, 200);
  assert.match(profileRes.headers.get("cache-control") || "", /no-store/i);
  const profileBody = await profileRes.json();
  const parsedProfile = ProfileResponseContract.safeParse(profileBody);
  assert.equal(parsedProfile.success, true, parsedProfile.success ? "" : JSON.stringify(parsedProfile.error.issues));
  } finally {
    if (prevMongo !== undefined) process.env.MONGODB_URI = prevMongo;
    else delete process.env.MONGODB_URI;
  }
});
