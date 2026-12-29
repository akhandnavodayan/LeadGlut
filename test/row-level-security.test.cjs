"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const Module = require("node:module");
const path = require("node:path");
const test = require("node:test");
const ts = require("typescript");

const { MongoClient } = require("mongodb");
const { NextRequest } = require("next/server.js");
const { FakeFirestore } = require("./fake-firestore.cjs");
const { clearCache } = require("../lib/ttl-cache");
const { resetMongoClientCache } = require("../lib/mongo-client");
const { resetFirestoreQuotaCircuitForTest } = require("../lib/api-errors");
const {
  MONGO_RLS_POLICIES,
  MongoRlsError,
  assertMongoRlsCoverage,
  scopeMongoFilter,
} = require("../lib/mongo-rls");

class RlsTestFirestore extends FakeFirestore {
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

const PROJECT_ROOT = path.resolve(__dirname, "..");

function createStatefulFakeMongo(initialDocsByCollection = {}) {
  const collections = new Map();

  function getColMap(name) {
    if (!collections.has(name)) {
      collections.set(name, new Map());
    }
    return collections.get(name);
  }

  for (const [colName, docs] of Object.entries(initialDocsByCollection)) {
    const map = getColMap(colName);
    for (const doc of docs) {
      const id = String(doc._id || doc.id);
      map.set(id, structuredClone({ ...doc, _id: id }));
    }
  }

  function matchesFilter(doc, filter = {}) {
    if (!doc) return false;
    for (const [key, cond] of Object.entries(filter || {})) {
      if (key === "$and") {
        if (!Array.isArray(cond) || !cond.every((sub) => matchesFilter(doc, sub))) return false;
        continue;
      }
      if (key === "$or") {
        if (!Array.isArray(cond) || !cond.some((sub) => matchesFilter(doc, sub))) return false;
        continue;
      }
      const val = doc[key];
      if (cond && typeof cond === "object" && !(cond instanceof Date) && !Array.isArray(cond)) {
        if ("$ne" in cond && val === cond.$ne) return false;
        if ("$gte" in cond && !(Number(val ?? 0) >= Number(cond.$gte))) return false;
        if ("$lte" in cond && !(Number(val ?? 0) <= Number(cond.$lte))) return false;
        if ("$lt" in cond && !(Number(val ?? 0) < Number(cond.$lt))) return false;
        if ("$gt" in cond && !(Number(val ?? 0) > Number(cond.$gt))) return false;
        if ("$in" in cond && !cond.$in.includes(val)) return false;
        if ("$nin" in cond && cond.$nin.includes(val)) return false;
        if ("$exists" in cond && Boolean(key in doc && doc[key] !== undefined) !== cond.$exists) return false;
      } else if (cond === null) {
        if (val !== null && val !== undefined) return false;
      } else if (val !== cond) {
        return false;
      }
    }
    return true;
  }

  function applyUpdate(doc, update = {}) {
    const next = structuredClone(doc);
    if (update.$set) Object.assign(next, structuredClone(update.$set));
    if (update.$unset) {
      for (const key of Object.keys(update.$unset)) delete next[key];
    }
    if (update.$inc) {
      for (const [k, delta] of Object.entries(update.$inc)) {
        next[k] = Number(next[k] ?? 0) + Number(delta);
      }
    }
    return next;
  }

  function getCollection(name) {
    const colMap = getColMap(name);
    return {
      async createIndex() {
        return "ok";
      },
      async findOne(filter = {}) {
        for (const doc of colMap.values()) {
          if (matchesFilter(doc, filter)) return structuredClone(doc);
        }
        return null;
      },
      async countDocuments(filter = {}) {
        let count = 0;
        for (const doc of colMap.values()) {
          if (matchesFilter(doc, filter)) count += 1;
        }
        return count;
      },
      async insertOne(doc) {
        const id = String(doc._id || doc.id || `${Date.now()}-${Math.random()}`);
        if (colMap.has(id)) {
          const err = new Error("Duplicate key");
          err.code = 11000;
          throw err;
        }
        colMap.set(id, structuredClone({ ...doc, _id: id }));
        return { insertedId: id };
      },
      async updateOne(filter, update, opts = {}) {
        let targetId = null;
        for (const [id, doc] of colMap.entries()) {
          if (matchesFilter(doc, filter)) {
            targetId = id;
            break;
          }
        }
        if (!targetId) {
          if (opts.upsert) {
            const id = String(filter._id || `${filter.uid || filter.userId}:${filter.canonicalKey || filter.leadId || Date.now()}`);
            const base = applyUpdate({ _id: id, ...(update.$setOnInsert || {}) }, update);
            colMap.set(id, base);
            return { matchedCount: 0, modifiedCount: 0, upsertedCount: 1 };
          }
          return { matchedCount: 0, modifiedCount: 0 };
        }
        colMap.set(targetId, applyUpdate(colMap.get(targetId), update));
        return { matchedCount: 1, modifiedCount: 1 };
      },
      async updateMany(filter, update) {
        let modifiedCount = 0;
        for (const [id, doc] of colMap.entries()) {
          if (matchesFilter(doc, filter)) {
            colMap.set(id, applyUpdate(doc, update));
            modifiedCount += 1;
          }
        }
        return { matchedCount: modifiedCount, modifiedCount };
      },
      async deleteMany(filter) {
        let deletedCount = 0;
        for (const [id, doc] of [...colMap.entries()]) {
          if (matchesFilter(doc, filter)) {
            colMap.delete(id);
            deletedCount += 1;
          }
        }
        return { deletedCount };
      },
      async bulkWrite(ops = []) {
        for (const op of ops) {
          if (op.updateOne) {
            await this.updateOne(
              op.updateOne.filter,
              op.updateOne.update,
              { upsert: Boolean(op.updateOne.upsert) },
            );
          }
        }
        return { ok: 1 };
      },
      find(filter = {}) {
        let items = [];
        for (const doc of colMap.values()) {
          if (matchesFilter(doc, filter)) items.push(structuredClone(doc));
        }
        return {
          sort() {
            return this;
          },
          skip(n) {
            items = items.slice(n);
            return this;
          },
          limit(n) {
            items = items.slice(0, n);
            return this;
          },
          async toArray() {
            return items;
          },
        };
      },
    };
  }

  return { collections, getCollection };
}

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
          if (candidate.endsWith("lib/mongodb.ts") && overrides["lib/mongodb"]) {
            return { virtual: "lib/mongodb" };
          }
          if (candidate.endsWith("lib/two-factor.js")) {
            return { real: candidate };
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

function createMockAuth(usersByToken) {
  const byUid = new Map(Object.values(usersByToken).map((u) => [u.uid, u]));
  return {
    async verifyIdToken(token) {
      const user = usersByToken[token];
      if (!user) throw new Error("Invalid token");
      return user;
    },
    async getUser(uid) {
      const user = byUid.get(uid);
      if (!user) throw new Error("User not found");
      return {
        uid: user.uid,
        email: user.email,
        emailVerified: user.email_verified,
        displayName: user.name || "",
        phoneNumber: user.phone_number || undefined,
      };
    },
  };
}

function buildReq(url, method, { token, body } = {}) {
  const headers = new Headers();
  if (token) headers.set("authorization", `Bearer ${token}`);
  if (body !== undefined) headers.set("content-type", "application/json");
  return new NextRequest(url, {
    method,
    headers,
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
}

test("every indexed MongoDB collection and Firestore collection has an explicit RLS policy", () => {
  const mongoClientSrc = fs.readFileSync(path.join(PROJECT_ROOT, "lib/mongo-client.js"), "utf8");
  const indexedCollections = new Set();
  for (const match of mongoClientSrc.matchAll(/db\.collection\("([a-zA-Z0-9_]+)"\)/g)) {
    indexedCollections.add(match[1]);
  }
  assert.ok(indexedCollections.size >= 20, "Expected at least 20 indexed MongoDB collections");
  assert.equal(assertMongoRlsCoverage([...indexedCollections]), true);

  for (const col of [
    "app_settings",
    "bonus_claims",
    "email_bonus_claims",
    "outreach_replies",
    "phone_bonus_claims",
    "user_outreach_templates",
    "user_outreach_automation",
    "outreach_followup_jobs",
    "team_memberships",
  ]) {
    assert.ok(MONGO_RLS_POLICIES[col], `Missing RLS policy for ${col}`);
  }

  const rules = fs.readFileSync(path.join(PROJECT_ROOT, "firestore.rules"), "utf8");
  assert.match(rules, /function isOwner\(userId\)/);
  assert.match(rules, /match \/privateIntegrations\/\{docId\}[\s\S]*allow read, write: if false/);
  assert.match(rules, /match \/leads\/\{leadId\}[\s\S]*allow read, write: if false/);
  assert.match(rules, /match \/\{document=\*\*\}[\s\S]*allow read, write: if false/);
});

test("scopeMongoFilter enforces actor ownership, telecaller assignment, and blocks injection", () => {
  assert.throws(() => scopeMongoFilter("saved_leads", "", {}), MongoRlsError);
  assert.throws(() => scopeMongoFilter("error_events", "uid-b", {}), /denied/);
  assert.throws(() => scopeMongoFilter("contact_messages", "uid-b", {}), /denied/);
  assert.throws(() => scopeMongoFilter("unknown_table", "uid-b", {}), /No RLS policy/);

  // Even if baseFilter attempts to read victim userId="uid-a", $and keeps actor filter mandatory
  const scoped = scopeMongoFilter("saved_leads", "uid-b", { userId: "uid-a" });
  assert.deepEqual(scoped, {
    $and: [{ userId: "uid-a" }, { userId: "uid-b" }],
  });

  // Telecaller scoping restricts saved_leads to assignedToUid / assignedToEmail
  const telecallerFilter = scopeMongoFilter(
    "saved_leads",
    "uid-a",
    {},
    { assignedOnly: true, actorEmail: "tele@alpha.in" },
  );
  assert.equal(telecallerFilter.$and[0].userId, "uid-a");
  assert.equal(telecallerFilter.$and[1].$or[0].assignedToUid, "uid-a");
});

test("two accounts cannot read, export, invoice, mutate, outreach, or delete each other's rows", async () => {
  clearCache();
  resetMongoClientCache();
  resetFirestoreQuotaCircuitForTest();

  const db = new RlsTestFirestore();
  const auth = createMockAuth({
    "tok-a": {
      uid: "uid-a",
      email: "owner-a@alpha.example",
      email_verified: true,
      name: "Alpha Owner",
      auth_time: Math.floor(Date.now() / 1000),
    },
    "tok-b": {
      uid: "uid-b",
      email: "owner-b@beta.example",
      email_verified: true,
      name: "Beta Attacker",
      auth_time: Math.floor(Date.now() / 1000),
    },
    "tok-tele-a": {
      uid: "uid-tele-a",
      email: "tele@alpha.example",
      email_verified: true,
      name: "Alpha Telecaller",
      auth_time: Math.floor(Date.now() / 1000),
    },
  });

  const now = new Date("2026-12-28T10:00:00.000Z");
  const fakeMongo = createStatefulFakeMongo({
    leads: [
      {
        _id: "lead-a-1",
        id: "lead-a-1",
        name: "Alpha Secret Clinic",
        businessName: "Alpha Secret Clinic",
        phone: "+919111111111",
        email: "ceo@alpha-client.in",
        instagram: "@alpha_client",
        category: "Dental",
        city: "Mumbai",
        isSold: true,
        status: "purchased",
        buyerUid: "uid-a",
        purchasedBy: "uid-a",
        purchasedAt: now,
        updatedAt: now,
      },
      {
        _id: "lead-a-2",
        id: "lead-a-2",
        name: "Alpha Assigned Salon",
        businessName: "Alpha Assigned Salon",
        phone: "+919222222222",
        category: "Salon",
        city: "Pune",
        isSold: true,
        status: "purchased",
        buyerUid: "uid-a",
        purchasedAt: now,
        updatedAt: now,
      },
      {
        _id: "lead-b-1",
        id: "lead-b-1",
        name: "Beta Own Pharmacy",
        businessName: "Beta Own Pharmacy",
        phone: "+919333333333",
        category: "Medical",
        city: "Delhi",
        isSold: true,
        status: "purchased",
        buyerUid: "uid-b",
        purchasedAt: now,
        updatedAt: now,
      },
      {
        _id: "lead-open-1",
        id: "lead-open-1",
        name: "Open Catalog Gym",
        businessName: "Open Catalog Gym",
        phone: "+919444444444",
        email: "hidden@open-gym.in",
        instagram: "@open_gym",
        category: "Fitness",
        city: "Jaipur",
        isSold: false,
        status: "available",
        buyerUid: null,
        purchasedBy: null,
        buyerId: null,
        updatedAt: now,
      },
    ],
    saved_leads: [
      {
        _id: "uid-a:lead-a-1",
        userId: "uid-a",
        leadId: "lead-a-1",
        id: "lead-a-1",
        name: "Alpha Secret Clinic",
        phone: "+919111111111",
        email: "ceo@alpha-client.in",
        instagram: "@alpha_client",
        crmStage: "qualified",
        crmNotes: "Account A private deal",
        status: "purchased",
        purchasedAt: now,
        updatedAt: now,
      },
      {
        _id: "uid-a:lead-a-2",
        userId: "uid-a",
        leadId: "lead-a-2",
        id: "lead-a-2",
        name: "Alpha Assigned Salon",
        phone: "+919222222222",
        assignedToUid: "uid-tele-a",
        assignedToEmail: "tele@alpha.example",
        status: "purchased",
        purchasedAt: now,
        updatedAt: now,
      },
      {
        _id: "uid-b:lead-b-1",
        userId: "uid-b",
        leadId: "lead-b-1",
        id: "lead-b-1",
        name: "Beta Own Pharmacy",
        phone: "+919333333333",
        status: "purchased",
        purchasedAt: now,
        updatedAt: now,
      },
    ],
    saved_leads_trash: [
      {
        _id: "uid-a:lead-a-trash",
        userId: "uid-a",
        leadId: "lead-a-trash",
        id: "lead-a-trash",
        name: "Alpha Trashed Lead",
        phone: "+919555555555",
        deletedAt: now,
        expiresAt: new Date(now.getTime() + 86_400_000),
      },
    ],
    discovery_jobs: [
      {
        _id: "job-a-1",
        id: "job-a-1",
        userId: "uid-a",
        status: "complete",
        mode: "manual",
        category: "Dental",
        city: "Mumbai",
        target: 5,
        found: 5,
        saved: 5,
        createdAt: now,
        createdAtMs: now.getTime(),
      },
    ],
    wallet_accounts: [
      {
        _id: "uid-a",
        uid: "uid-a",
        email: "owner-a@alpha.example",
        canonicalEmail: "owner-a@alpha.example",
        emailVerified: true,
        walletBalancePaise: 50_000,
        walletBalance: 500,
        phoneVerified: true,
        phoneE164: "+919111111111",
      },
      {
        _id: "uid-b",
        uid: "uid-b",
        email: "owner-b@beta.example",
        canonicalEmail: "owner-b@beta.example",
        emailVerified: true,
        walletBalancePaise: 0,
        walletBalance: 0,
      },
    ],
    wallet_transactions: [
      {
        _id: "tx-a-topup",
        id: "tx-a-topup",
        uid: "uid-a",
        canonicalKey: "topup:order_A_1",
        type: "topup",
        amount: 500,
        amountPaise: 50_000,
        orderId: "order_A_1",
        paymentId: "pay_A_1",
        createdAt: now,
        createdAtIso: now.toISOString(),
        createdAtMs: now.getTime(),
      },
    ],
    user_profiles: [
      {
        _id: "uid-a",
        uid: "uid-a",
        displayName: "Alpha Owner",
        businessName: "Alpha Agency Pvt Ltd",
        billingCompany: "Alpha Agency Pvt Ltd",
        gstin: "27AABCU9603R1ZM",
        billingAddress: "Mumbai, MH",
      },
    ],
    user_integrations: [
      {
        _id: "uid-a",
        uid: "uid-a",
        email: { configured: true, fromEmail: "founder@alpha.in", smtpHost: "smtp.alpha.in" },
        privateEmail: { encryptedPassword: "cipher-password", fromEmail: "founder@alpha.in", smtpHost: "smtp.alpha.in" },
        instagram: { connected: true, username: "alpha_brand", authState: "connected" },
        sms: { configured: true, provider: "fast2sms", enabled: true },
      },
    ],
    user_outreach_templates: [
      {
        _id: "uid-a",
        uid: "uid-a",
        templates: [
          {
            id: "tpl-a-secret",
            name: "Alpha Secret Pitch",
            channel: "whatsapp",
            body: "Secret pitch for Alpha clients",
            isDefault: true,
          },
        ],
      },
    ],
    outreach_sequences: [
      {
        _id: "seq-a-1",
        userId: "uid-a",
        leadId: "lead-a-1",
        currentStep: 2,
        status: "active",
        updatedAt: now,
      },
    ],
    whatsapp_send_jobs: [
      {
        _id: "a".repeat(64),
        userId: "uid-a",
        leadId: "lead-a-1",
        status: "queued",
        createdAt: now,
        updatedAt: now,
      },
    ],
    google_messages_jobs: [
      {
        _id: "b".repeat(64),
        userId: "uid-a",
        leadId: "lead-a-1",
        status: "queued",
        createdAt: now,
        updatedAt: now,
      },
    ],
    instagram_follow_jobs: [
      {
        _id: "c".repeat(64),
        userId: "uid-a",
        leadId: "lead-a-1",
        status: "queued",
        createdAt: now,
        updatedAt: now,
      },
    ],
    team_memberships: [
      {
        _id: "uid-tele-a",
        ownerUid: "uid-a",
        memberUid: "uid-tele-a",
        memberEmail: "tele@alpha.example",
        role: "telecaller",
        status: "active",
      },
    ],
  });

  const mongoClientOverride = {
    MongoStoreError: class MongoStoreError extends Error {},
    isMongoConfigured: () => true,
    isMongoUnavailableError: () => false,
    resetMongoClientCache: () => undefined,
    async tryMongoCollection(name) {
      return fakeMongo.getCollection(name);
    },
    async mongoCollection(name) {
      return fakeMongo.getCollection(name);
    },
  };

  const harness = createTsHarness({
    "@/firebase-admin": { adminServices: () => ({ db, auth }) },
    "lib/mongo-client": mongoClientOverride,
    "lib/mongodb": {
      async mongoCollection(name) {
        return fakeMongo.getCollection(name);
      },
    },
  });

  const leadsRoute = harness.loadModule("app/api/leads/route.ts");
  const exportRoute = harness.loadModule("app/api/leads/export/route.ts");
  const purchaseRoute = harness.loadModule("app/api/leads/purchase/route.ts");
  const discoverRoute = harness.loadModule("app/api/leads/discover/route.ts");
  const walletInitRoute = harness.loadModule("app/api/wallet/initialize/route.ts");
  const invoiceRoute = harness.loadModule("app/api/wallet/invoice/route.ts");
  const integrationsRoute = harness.loadModule("app/api/integrations/route.ts");
  const profileRoute = harness.loadModule("app/api/profile/route.ts");
  const templatesRoute = harness.loadModule("app/api/templates/route.ts");
  const sequencesRoute = harness.loadModule("app/api/sequences/route.ts");
  const queueRoute = harness.loadModule("app/api/outreach/queue/route.ts");
  const emailSendRoute = harness.loadModule("app/api/email/send/route.ts");
  const smsSendRoute = harness.loadModule("app/api/sms/send/route.ts");
  const waSendRoute = harness.loadModule("app/api/whatsapp/send/route.ts");
  const igFollowRoute = harness.loadModule("app/api/instagram/follow/route.ts");
  const outreachStore = harness.loadModule("lib/outreach-store.ts");
  const leadsStore = harness.loadModule("lib/leads-store.ts");

  const origWhatsappUrl = process.env.WHATSAPP_SERVER_URL;
  const origWhatsappKey = process.env.WHATSAPP_SERVER_API_KEY;
  const origMongoUri = process.env.MONGODB_URI;
  const origConnect = MongoClient.prototype.connect;
  process.env.WHATSAPP_SERVER_URL = "http://127.0.0.1:3999";
  process.env.WHATSAPP_SERVER_API_KEY = "unit-test-worker-key-0123456789abcdef";
  process.env.MONGODB_URI = "mongodb://unit-test:27017/leadglut";
  MongoClient.prototype.connect = async function connectStub() {
    return {
      db: () => ({
        collection: (name) => fakeMongo.getCollection(name),
        listCollections: () => ({ toArray: async () => [] }),
      }),
      close: async () => undefined,
    };
  };
  resetMongoClientCache();

  try {
    // 1. Account B saved leads (even with spoofed ?userId=uid-a) only returns uid-b rows
    const bSavedRes = await leadsRoute.GET(
      buildReq("http://localhost/api/leads?saved=1&userId=uid-a", "GET", { token: "tok-b" }),
    );
    assert.equal(bSavedRes.status, 200);
    const bSaved = await bSavedRes.json();
    assert.deepEqual(
      bSaved.leads.map((l) => l.id),
      ["lead-b-1"],
    );

    // 2. Public marketplace hides Account A's sold leads and redacts private contacts
    const bMarketRes = await leadsRoute.GET(
      buildReq("http://localhost/api/leads", "GET", { token: "tok-b" }),
    );
    assert.equal(bMarketRes.status, 200);
    const bMarket = await bMarketRes.json();
    assert.deepEqual(bMarket.leads.map((l) => l.id), ["lead-open-1"]);
    assert.equal(bMarket.leads[0].email, null);
    assert.equal(bMarket.leads[0].instagram, null);

    // 3. Purchase status check on Account A's lead gives zero lead data
    const bPurchaseCheck = await purchaseRoute.GET(
      buildReq("http://localhost/api/leads/purchase?leadId=lead-a-1", "GET", { token: "tok-b" }),
    );
    assert.equal(bPurchaseCheck.status, 200);
    const bPurchaseBody = await bPurchaseCheck.json();
    assert.equal(bPurchaseBody.purchased, false);
    assert.equal(bPurchaseBody.available, false);
    assert.equal(bPurchaseBody.lead, null);

    // 4. CRM PATCH on Account A's lead fails with 404 & leaves notes untouched
    const bPatchRes = await leadsRoute.PATCH(
      buildReq("http://localhost/api/leads", "PATCH", {
        token: "tok-b",
        body: { leadId: "lead-a-1", crmNotes: "HACKED" },
      }),
    );
    assert.equal(bPatchRes.status, 404);
    assert.equal(
      fakeMongo.collections.get("saved_leads").get("uid-a:lead-a-1").crmNotes,
      "Account A private deal",
    );

    // 5. DELETE and Trash Restore on Account A's leads do not mutate Account A's data
    const bDelRes = await leadsRoute.DELETE(
      buildReq("http://localhost/api/leads", "DELETE", {
        token: "tok-b",
        body: { leadIds: ["lead-a-1"] },
      }),
    );
    assert.equal(bDelRes.status, 404);
    assert.ok(fakeMongo.collections.get("saved_leads").get("uid-a:lead-a-1"));

    const bRestoreRes = await leadsRoute.POST(
      buildReq("http://localhost/api/leads", "POST", {
        token: "tok-b",
        body: { action: "restore", leadIds: ["lead-a-trash"] },
      }),
    );
    assert.equal(bRestoreRes.status, 200);
    assert.equal((await bRestoreRes.json()).restoredCount, 0);
    assert.ok(fakeMongo.collections.get("saved_leads_trash").get("uid-a:lead-a-trash"));

    // 6. Export CSV targeting Account A's leadIds produces header only
    const bExportRes = await exportRoute.POST(
      buildReq("http://localhost/api/leads/export", "POST", {
        token: "tok-b",
        body: { leadIds: ["lead-a-1"] },
      }),
    );
    assert.equal(bExportRes.status, 200);
    const csvText = await bExportRes.text();
    assert.equal(csvText.includes("Alpha Secret Clinic"), false);
    assert.equal(csvText.includes("9111111111"), false);

    // 7. Discovery job lookup across accounts returns 404 / null
    const bDiscoverById = await discoverRoute.GET(
      buildReq("http://localhost/api/leads/discover?jobId=job-a-1", "GET", { token: "tok-b" }),
    );
    assert.equal(bDiscoverById.status, 404);
    const bDiscoverLatest = await discoverRoute.GET(
      buildReq("http://localhost/api/leads/discover", "GET", { token: "tok-b" }),
    );
    assert.equal((await bDiscoverLatest.json()).job, null);

    // 8. Wallet + GST invoices are isolated per account (even guessing orderId / paymentId / txId)
    const bWalletRes = await walletInitRoute.POST(
      buildReq("http://localhost/api/wallet/initialize", "POST", { token: "tok-b" }),
    );
    const bWallet = await bWalletRes.json();
    assert.equal(bWallet.balance, 0);
    assert.deepEqual(bWallet.history, []);

    for (const leakedId of ["tx-a-topup", "order_A_1", "pay_A_1"]) {
      const invRes = await invoiceRoute.GET(
        buildReq(`http://localhost/api/wallet/invoice?txId=${leakedId}`, "GET", { token: "tok-b" }),
      );
      assert.equal(invRes.status, 404);
    }

    // 9. Integrations, profile, templates, sequences, and outreach queue do not leak Account A data
    const bInt = await (
      await integrationsRoute.GET(buildReq("http://localhost/api/integrations", "GET", { token: "tok-b" }))
    ).json();
    assert.equal(bInt.email?.configured, false);
    assert.equal(bInt.instagram?.connected, false);
    assert.equal(bInt.sms?.configured, false);
    assert.equal(JSON.stringify(bInt).includes("smtp.alpha.in"), false);
    assert.equal(JSON.stringify(bInt).includes("founder@alpha.in"), false);
    assert.equal(JSON.stringify(bInt).includes("alpha_brand"), false);

    const bProfile = await (
      await profileRoute.GET(buildReq("http://localhost/api/profile", "GET", { token: "tok-b" }))
    ).json();
    assert.equal(bProfile.businessName, null);
    assert.equal(bProfile.gstin, null);

    const bTemplates = await (
      await templatesRoute.GET(buildReq("http://localhost/api/templates", "GET", { token: "tok-b" }))
    ).json();
    assert.equal(bTemplates.templates.some((t) => t.id === "tpl-a-secret"), false);

    const bSeq = await (
      await sequencesRoute.GET(buildReq("http://localhost/api/sequences", "GET", { token: "tok-b" }))
    ).json();
    assert.equal(bSeq.activeSequencesCount, 0);
    assert.deepEqual(bSeq.recentSequences, []);

    const bQueueCancel = await (
      await queueRoute.POST(
        buildReq("http://localhost/api/outreach/queue", "POST", {
          token: "tok-b",
          body: { action: "cancel_queued" },
        }),
      )
    ).json();
    assert.equal(bQueueCancel.cancelledCount, 0);
    assert.equal(fakeMongo.collections.get("whatsapp_send_jobs").get("a".repeat(64)).status, "queued");
    assert.equal(fakeMongo.collections.get("google_messages_jobs").get("b".repeat(64)).status, "queued");
    assert.equal(fakeMongo.collections.get("instagram_follow_jobs").get("c".repeat(64)).status, "queued");

    // 10. Outreach channels (Email, SMS, WhatsApp, Instagram) reject targeting Account A's lead with 403
    const bEmailRes = await emailSendRoute.POST(
      buildReq("http://localhost/api/email/send", "POST", {
        token: "tok-b",
        body: { leadId: "lead-a-1", subject: "Hi", text: "Test" },
      }),
    );
    assert.equal(bEmailRes.status, 403);

    const bSmsRes = await smsSendRoute.POST(
      buildReq("http://localhost/api/sms/send", "POST", {
        token: "tok-b",
        body: { leadId: "lead-a-1", text: "Test" },
      }),
    );
    assert.equal(bSmsRes.status, 403);

    const bWaRes = await waSendRoute.POST(
      buildReq("http://localhost/api/whatsapp/send", "POST", {
        token: "tok-b",
        body: { leadId: "lead-a-1", message: "Test", idempotencyKey: "wa-idem-attacker-1" },
      }),
    );
    assert.equal(bWaRes.status, 403);

    const bIgRes = await igFollowRoute.POST(
      buildReq("http://localhost/api/instagram/follow", "POST", {
        token: "tok-b",
        body: { leadId: "lead-a-1", idempotencyKey: "ig-idem-attacker-1" },
      }),
    );
    assert.equal(bIgRes.status, 403);

    // 11. Direct store helper checks refuse cross-tenant modification on Account A's lead
    const recorded = await outreachStore.recordOutreachEvent(db, {
      uid: "uid-b",
      leadId: "lead-a-1",
      channel: "email",
      status: "sent",
      savedFields: { emailStatus: "sent", hackedBy: "uid-b" },
    });
    assert.equal(recorded, false);
    assert.equal(fakeMongo.collections.get("leads").get("lead-a-1").emailStatus, undefined);
    assert.equal(fakeMongo.collections.get("leads").get("lead-a-1").hackedBy, undefined);
    assert.equal(fakeMongo.collections.get("saved_leads").get("uid-b:lead-a-1"), undefined);
    assert.equal(fakeMongo.collections.get("outreach_history")?.size || 0, 0);
    assert.equal(db.read("users/uid-b/savedLeads/lead-a-1"), undefined);
    assert.equal(db.read("leads/lead-a-1"), undefined);

    const delHelperResult = await leadsStore.deleteSavedLeadsWithFallback(db, "uid-b", ["lead-a-1"]);
    assert.equal(delHelperResult.deletedCount, 0);
    assert.ok(fakeMongo.collections.get("saved_leads").get("uid-a:lead-a-1"));

    // 12. Telecaller in Account A's workspace sees ONLY assigned lead-a-2 (not lead-a-1, never lead-b-1)
    const teleSaved = await (
      await leadsRoute.GET(buildReq("http://localhost/api/leads?saved=1", "GET", { token: "tok-tele-a" }))
    ).json();
    assert.deepEqual(teleSaved.leads.map((l) => l.id), ["lead-a-2"]);

    const telePatchUnassigned = await leadsRoute.PATCH(
      buildReq("http://localhost/api/leads", "PATCH", {
        token: "tok-tele-a",
        body: { leadId: "lead-a-1", crmNotes: "Telecaller override" },
      }),
    );
    assert.equal(telePatchUnassigned.status, 404);
  } finally {
    MongoClient.prototype.connect = origConnect;
    if (origMongoUri !== undefined) process.env.MONGODB_URI = origMongoUri;
    else delete process.env.MONGODB_URI;
    if (origWhatsappUrl !== undefined) process.env.WHATSAPP_SERVER_URL = origWhatsappUrl;
    else delete process.env.WHATSAPP_SERVER_URL;
    if (origWhatsappKey !== undefined) process.env.WHATSAPP_SERVER_API_KEY = origWhatsappKey;
    else delete process.env.WHATSAPP_SERVER_API_KEY;
    clearCache();
    resetMongoClientCache();
    resetFirestoreQuotaCircuitForTest();
  }
});
