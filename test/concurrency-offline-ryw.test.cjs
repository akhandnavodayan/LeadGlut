"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const Module = require("node:module");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const test = require("node:test");
const ts = require("typescript");
const { FakeFirestore } = require("./fake-firestore.cjs");
const { clearCache } = require("../lib/ttl-cache");

const PROJECT_ROOT = path.resolve(__dirname, "..");

class VersionTestFirestore extends FakeFirestore {
  batch() {
    const writes = [];
    return {
      set: (ref, data, options = {}) => writes.push({ type: "set", ref, data, options }),
      delete: (ref) => writes.push({ type: "delete", ref }),
      commit: async () => {
        for (const w of writes) {
          if (w.type === "set") await w.ref.set(w.data, w.options);
          else if (w.type === "delete") this.records.delete(w.ref.path);
        }
      },
    };
  }
  async getAll(...refs) {
    return Promise.all(refs.map((r) => r.get()));
  }
}

function loadLeadsStore(overrides = {}) {
  const cache = new Map();
  function resolveTarget(request, fromDir) {
    if (Object.prototype.hasOwnProperty.call(overrides, request)) return { virtual: request };
    if (request.startsWith(".") || request.startsWith("/")) {
      const base = path.resolve(fromDir, request);
      for (const candidate of [base, `${base}.ts`, `${base}.js`, `${base}.cjs`]) {
        if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
          if (candidate.endsWith("lib/firebase-admin.ts") && overrides["@/firebase-admin"]) {
            return { virtual: "@/firebase-admin" };
          }
          if (candidate.endsWith("lib/mongo-client.js") && overrides["lib/mongo-client"]) {
            return { virtual: "lib/mongo-client" };
          }
          if (candidate.endsWith(".ts")) return { tsFile: candidate };
          return { real: candidate };
        }
      }
    }
    return { real: require.resolve(request, { paths: [fromDir, PROJECT_ROOT] }) };
  }
  function load(filePath) {
    const abs = path.resolve(PROJECT_ROOT, filePath);
    if (cache.has(abs)) return cache.get(abs).exports;
    const src = fs.readFileSync(abs, "utf8");
    const { outputText } = ts.transpileModule(src, {
      fileName: abs,
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
    });
    const mod = new Module(abs);
    cache.set(abs, mod);
    mod.filename = abs;
    mod.paths = Module._nodeModulePaths(path.dirname(abs));
    new Function("exports", "require", "module", "__filename", "__dirname", outputText)(
      mod.exports,
      (s) => {
        const r = resolveTarget(s, path.dirname(abs));
        if (r.virtual) return overrides[r.virtual];
        if (r.tsFile) return load(r.tsFile);
        return require(r.real);
      },
      mod,
      abs,
      path.dirname(abs),
    );
    return mod.exports;
  }
  return load("lib/leads-store.ts");
}

test("optimistic version column rejects stale concurrent edit without losing teammate work and records versionHistory", async () => {
  clearCache();
  const db = new VersionTestFirestore();
  db.seed("users/owner-1/savedLeads/lead-99", {
    id: "lead-99",
    leadId: "lead-99",
    userId: "owner-1",
    name: "City Dental",
    status: "purchased",
    purchasedAt: new Date("2026-12-01T00:00:00Z"),
    crmStage: "new",
    crmNotes: "Initial lead",
    version: 1,
    versionHistory: [],
  });

  const savedLeadDocs = new Map([
    [
      "owner-1:lead-99",
      {
        _id: "owner-1:lead-99",
        id: "lead-99",
        leadId: "lead-99",
        userId: "owner-1",
        name: "City Dental",
        status: "purchased",
        purchasedAt: new Date("2026-12-01T00:00:00Z"),
        crmStage: "new",
        crmNotes: "Initial lead",
        version: 1,
        versionHistory: [],
      },
    ],
  ]);

  const savedCol = {
    collectionName: "saved_leads",
    find(filter) {
      const items = [...savedLeadDocs.values()].filter((d) => d.userId === filter.userId);
      return {
        sort() { return this; },
        limit() { return this; },
        async toArray() { return items; },
      };
    },
    async findOne(filter) {
      return savedLeadDocs.get(filter._id) || null;
    },
    async updateOne(filter, update) {
      const doc = savedLeadDocs.get(filter._id);
      if (!doc) return { matchedCount: 0, modifiedCount: 0 };
      const orClauses = filter.$or || [];
      const matchesVersion = orClauses.some((c) => c.version === doc.version);
      if (orClauses.length && !matchesVersion) {
        return { matchedCount: 0, modifiedCount: 0 };
      }
      savedLeadDocs.set(filter._id, { ...doc, ...update.$set });
      return { matchedCount: 1, modifiedCount: 1 };
    },
  };

  const leadsStore = loadLeadsStore({
    "@/firebase-admin": { adminServices: () => ({ db }) },
    "lib/mongo-client": {
      isMongoConfigured: () => true,
      tryMongoCollection: async (name) => (name === "saved_leads" ? savedCol : null),
    },
  });

  // Teammate A opens v1 and saves -> succeeds, advances to v2
  const editA = await leadsStore.updateSavedLeadsCrmWithFallback(db, "owner-1", {
    leadIds: ["lead-99"],
    crmStage: "followup",
    crmNotes: "Teammate A scheduled demo tomorrow",
    expectedVersion: 1,
    actorLabel: "teammateA@agency.com",
  });
  assert.equal(editA.conflict, false);
  assert.equal(editA.newVersion, 2);
  assert.equal(editA.versionHistory.length, 1);

  // Teammate B opened stale v1 and saves -> gets 409 conflict with current v2 record; A's notes stay untouched!
  const editB = await leadsStore.updateSavedLeadsCrmWithFallback(db, "owner-1", {
    leadIds: ["lead-99"],
    crmStage: "won",
    crmNotes: "Teammate B note that would clobber A",
    expectedVersion: 1,
    actorLabel: "teammateB@agency.com",
  });
  assert.equal(editB.conflict, true);
  assert.equal(editB.updatedCount, 0);
  assert.equal(editB.currentRecord.version, 2);
  assert.equal(editB.currentRecord.crmNotes, "Teammate A scheduled demo tomorrow");
  assert.equal(savedLeadDocs.get("owner-1:lead-99").crmNotes, "Teammate A scheduled demo tomorrow");
});

test("offline mutation queue coalesces and reconciles on reconnect while read-your-writes bypasses stale reads", async () => {
  const { enqueueOfflineMutation, flushOfflineQueue } = await import(
    pathToFileURL(path.join(__dirname, "../lib/offline-queue.ts")).href
  );
  const { clearReadYourWritesForTest, markLocalWrite, shouldReadFromPrimary } = await import(
    pathToFileURL(path.join(__dirname, "../lib/read-your-writes.ts")).href
  );

  // Read-your-writes fence stays true immediately after write despite lagged read replica
  clearReadYourWritesForTest();
  assert.equal(shouldReadFromPrimary("u1", "leads", 1000), false);
  markLocalWrite("u1", "leads", 10_000, 1000);
  assert.equal(shouldReadFromPrimary("u1", "leads", 6000), true, "Immediate post-write read within 5s must bypass replica lag");
  assert.equal(shouldReadFromPrimary("u1", "leads", 12000), false);

  // Offline queue flush merges/executes clean items and surfaces 409 conflicts safely
  const q1 = enqueueOfflineMutation("u1", { leadId: "l1", payload: { crmNotes: "Synced note" } });
  assert.equal(q1.length, 1);
  const q2 = [
    ...q1,
    { id: "off_2", leadId: "l2", payload: { crmNotes: "Conflicting note" }, createdAtMs: 2 },
  ];
  const flushed = await flushOfflineQueue({
    uid: "u1",
    queueOverride: q2,
    executor: async (item) =>
      item.leadId === "l1"
        ? { ok: true, status: 200 }
        : { ok: false, status: 409, conflict: { version: 3 } },
  });
  assert.equal(flushed.syncedCount, 1);
  assert.equal(flushed.conflicts.length, 1);
  assert.equal(flushed.conflicts[0].item.leadId, "l2");
});
