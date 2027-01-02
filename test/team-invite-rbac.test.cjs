"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const Module = require("node:module");
const path = require("node:path");
const test = require("node:test");
const ts = require("typescript");

const { MongoClient } = require("mongodb");
const crypto = require("node:crypto");
const { NextRequest } = require("next/server.js");
const { FakeFirestore } = require("./fake-firestore.cjs");
const { clearCache } = require("../lib/ttl-cache");
const { resetMongoClientCache } = require("../lib/mongo-client");
const { resetFirestoreQuotaCircuitForTest } = require("../lib/api-errors");
const {
  clampSettingsTabForWorkspace,
  clampTabForWorkspace,
  getAllowedSettingsTabsForWorkspace,
  getAllowedTabsForWorkspace,
  getWorkspaceCapabilities,
  resolveDashboardTabState,
} = require("../lib/workspace-rbac");

const PROJECT_ROOT = path.resolve(__dirname, "..");

class TeamTestFirestore extends FakeFirestore {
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
    return Promise.all(refs.map((ref) => ref.get()));
  }
}

function createStatefulFakeMongo(initialDocsByCollection = {}) {
  const collections = new Map();
  function getColMap(name) {
    if (!collections.has(name)) collections.set(name, new Map());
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
      for (const k of Object.keys(update.$unset)) delete next[k];
    }
    if (update.$inc) {
      for (const [k, delta] of Object.entries(update.$inc)) {
        next[k] = Number(next[k] || 0) + Number(delta);
      }
    }
    return next;
  }
  function makeCursor(colMap, filter = {}) {
    let items = Array.from(colMap.values()).filter((doc) => matchesFilter(doc, filter));
    const cursor = {
      sort(sortSpec = {}) {
        const entries = Object.entries(sortSpec);
        items = items.slice().sort((a, b) => {
          for (const [k, dir] of entries) {
            const va = a[k] instanceof Date ? a[k].getTime() : String(a[k] ?? "");
            const vb = b[k] instanceof Date ? b[k].getTime() : String(b[k] ?? "");
            if (va < vb) return dir < 0 ? 1 : -1;
            if (va > vb) return dir < 0 ? -1 : 1;
          }
          return 0;
        });
        return cursor;
      },
      skip(n = 0) {
        items = items.slice(Math.max(0, Number(n || 0)));
        return cursor;
      },
      limit(n = 100) {
        items = items.slice(0, Math.max(0, Number(n || 0)));
        return cursor;
      },
      async toArray() {
        return items.map((d) => structuredClone(d));
      },
    };
    return cursor;
  }
  return {
    collections,
    getCollection(name) {
      const colMap = getColMap(name);
      return {
        async findOne(filter = {}) {
          for (const doc of colMap.values()) {
            if (matchesFilter(doc, filter)) return structuredClone(doc);
          }
          return null;
        },
        find(filter = {}) {
          return makeCursor(colMap, filter);
        },
        async countDocuments(filter = {}) {
          let c = 0;
          for (const doc of colMap.values()) if (matchesFilter(doc, filter)) c += 1;
          return c;
        },
        async insertOne(doc = {}) {
          const id = String(doc._id || `id-${colMap.size + 1}-${Math.random().toString(36).slice(2, 7)}`);
          colMap.set(id, structuredClone({ ...doc, _id: id }));
          return { insertedId: id };
        },
        async updateOne(filter = {}, update = {}, opts = {}) {
          for (const [id, doc] of colMap.entries()) {
            if (matchesFilter(doc, filter)) {
              colMap.set(id, applyUpdate(doc, update));
              return { matchedCount: 1, modifiedCount: 1, upsertedCount: 0 };
            }
          }
          if (opts.upsert) {
            const baseId = filter._id ? String(filter._id) : `upsert-${colMap.size + 1}`;
            const inserted = applyUpdate({ _id: baseId, ...(update.$setOnInsert || {}) }, update);
            colMap.set(baseId, inserted);
            return { matchedCount: 0, modifiedCount: 0, upsertedCount: 1 };
          }
          return { matchedCount: 0, modifiedCount: 0, upsertedCount: 0 };
        },
        async findOneAndUpdate(filter = {}, update = {}, opts = {}) {
          for (const [id, doc] of colMap.entries()) {
            if (matchesFilter(doc, filter)) {
              const updated = applyUpdate(doc, update);
              colMap.set(id, updated);
              return opts.returnDocument === "after" ? structuredClone(updated) : structuredClone(doc);
            }
          }
          return null;
        },
      };
    },
  };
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
    const fn = new Function("exports", "require", "module", "__filename", "__dirname", outputText);
    fn(mod.exports, localRequire, mod, resolvedPath, path.dirname(resolvedPath));
    return mod.exports;
  }
  return { loadModule };
}

function buildReq(url, method = "GET", { token, body } = {}) {
  const headers = { origin: "https://www.webglut.me" };
  if (token) headers.authorization = `Bearer ${token}`;
  if (body !== undefined) headers["content-type"] = "application/json";
  return new NextRequest(url, {
    method,
    headers,
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
}

test("workspace-rbac clamps ?tab=Find+leads & ?tab=Wallet cleanly and gates unresolved state", () => {
  assert.deepEqual(
    getAllowedTabsForWorkspace({ role: "owner", isSubAccount: false }),
    ["Overview", "Find leads", "Saved leads", "Wallet", "Refer & Earn", "Subscription", "Settings"],
  );
  assert.deepEqual(
    getAllowedTabsForWorkspace({ role: "manager", isSubAccount: true }),
    ["Overview", "Find leads", "Saved leads", "Settings"],
  );
  assert.deepEqual(
    getAllowedTabsForWorkspace({ role: "telecaller", isSubAccount: true }),
    ["Overview", "Saved leads", "Settings"],
  );

  const teleSub = clampTabForWorkspace("Subscription", { role: "telecaller", isSubAccount: true }, "Saved leads");
  assert.equal(teleSub.tab, "Saved leads");
  assert.equal(teleSub.clamped, true);

  const mgrRef = clampTabForWorkspace("Refer & Earn", { role: "manager", isSubAccount: true }, "Saved leads");
  assert.equal(mgrRef.tab, "Saved leads");
  assert.equal(mgrRef.clamped, true);

  const teleFind = clampTabForWorkspace("Find leads", { role: "telecaller", isSubAccount: true }, "Saved leads");
  assert.equal(teleFind.tab, "Saved leads");
  assert.equal(teleFind.clamped, true);

  const teleWallet = clampTabForWorkspace("Wallet", { role: "telecaller", isSubAccount: true }, "Saved leads");
  assert.equal(teleWallet.tab, "Saved leads");
  assert.equal(teleWallet.clamped, true);

  const mgrWallet = clampTabForWorkspace("Wallet", { role: "manager", isSubAccount: true }, "Saved leads");
  assert.equal(mgrWallet.tab, "Saved leads");
  assert.equal(mgrWallet.clamped, true);

  const mgrFind = clampTabForWorkspace("Find leads", { role: "manager", isSubAccount: true }, "Saved leads");
  assert.equal(mgrFind.tab, "Find leads");
  assert.equal(mgrFind.clamped, false);

  const unresolved = resolveDashboardTabState("Find leads", null, { resolved: false });
  assert.equal(unresolved.ready, false);
  assert.equal(unresolved.tab, null);

  assert.deepEqual(
    getAllowedSettingsTabsForWorkspace({ role: "telecaller", isSubAccount: true }),
    ["general", "billing"],
  );
  assert.equal(
    clampSettingsTabForWorkspace("outreach", { role: "telecaller", isSubAccount: true }),
    "general",
  );
  assert.equal(
    getWorkspaceCapabilities({ role: "manager", isSubAccount: true }).canViewWallet,
    false,
  );
  assert.equal(
    getWorkspaceCapabilities({ role: "manager", isSubAccount: true }).canViewDiscoveryPool,
    true,
  );
});

test("DashboardClient and Home enforce zero role flash and tab/panel guards", () => {
  const clientSrc = fs.readFileSync(path.join(PROJECT_ROOT, "components/DashboardClient.tsx"), "utf8");
  const homeSrc = fs.readFileSync(path.join(PROJECT_ROOT, "components/pages/HomeClient.tsx"), "utf8");

  assert.match(homeSrc, /initialWorkspace=\{workspaceHydration\.resolved \? workspaceHydration\.workspace : null\}/);
  assert.match(homeSrc, /initialPendingInvites=\{workspaceHydration\.pendingInvites\}/);
  assert.match(clientSrc, /useState<boolean>\(\(\) => Boolean\(initialWorkspace\)\)/);
  assert.match(clientSrc, /!workspaceResolved && \(\s*<section[\s\S]*workspace-resolving-gate/);
  assert.match(clientSrc, /\{workspaceResolved && workspaceCaps\.canViewDiscoveryPool && activeNav === "Find leads"/);
  assert.match(clientSrc, /\{workspaceResolved && workspaceCaps\.canViewWallet && activeNav === "Wallet"/);
  assert.match(clientSrc, /!workspaceResolved \? \(\s*<span[\s\S]*skeleton-block/);
});

test("end-to-end team invite consent lifecycle & strict 403 route guards", async () => {
  clearCache();
  resetMongoClientCache();
  resetFirestoreQuotaCircuitForTest();

  const origMongoUri = process.env.MONGODB_URI;
  const origZohoPass = process.env.ZOHO_APP_PASSWORD;
  const origAppUrl = process.env.APP_URL;
  const origConnect = MongoClient.prototype.connect;
  process.env.MONGODB_URI = "mongodb://127.0.0.1:27017/leadglut_team_rbac_test";
  process.env.ZOHO_APP_PASSWORD = "test-app-password";
  process.env.APP_URL = "https://www.webglut.me";

  const sentEmails = [];
  const nodemailerStub = {
    createTransport() {
      return {
        async sendMail(mail) {
          sentEmails.push(mail);
          return { messageId: `<invite-${sentEmails.length}@webglut.me>` };
        },
      };
    },
  };

  try {
    const db = new TeamTestFirestore();
    await db.collection("leads").doc("avail-1").set({
      name: "Avail Dental",
      category: "Dental",
      location: "Delhi",
      status: "available",
      phone: "+919800000001",
    });
    await db.collection("users").doc("uid-owner").set({
      walletBalance: 500,
      walletBalancePaise: 50000,
      autoLeadEnabled: true,
      autoLeadCategory: "Dental",
      autoLeadCity: "Delhi",
      autoLeadDailyLimit: 20,
    });
    await db.collection("users").doc("uid-rep").set({
      walletBalance: 120,
      walletBalancePaise: 12000,
    });
    await db.collection("users").doc("uid-owner").collection("savedLeads").doc("lead-assigned").set({
      id: "lead-assigned",
      name: "Assigned Clinic",
      phone: "+919811111111",
      status: "purchased",
      purchasedAt: new Date(),
      assignedToUid: "uid-rep",
      assignedToEmail: "rep@alpha.example",
      createdAt: new Date(),
    });
    await db.collection("users").doc("uid-owner").collection("savedLeads").doc("lead-private").set({
      id: "lead-private",
      name: "Unassigned Owner Lead",
      phone: "+919822222222",
      status: "purchased",
      purchasedAt: new Date(),
      createdAt: new Date(),
    });

    const now = new Date();
    const fakeMongo = createStatefulFakeMongo({
      user_profiles: [
        {
          _id: "uid-owner",
          uid: "uid-owner",
          email: "owner@alpha.example",
          displayName: "Owner <script>alert(1)</script>",
          businessName: "Alpha Growth <img src=x onerror=alert(1)>",
        },
      ],
      wallet_accounts: [
        {
          _id: "uid-owner",
          uid: "uid-owner",
          email: "owner@alpha.example",
          canonicalEmail: "owner@alpha.example",
          walletBalance: 500,
          walletBalancePaise: 50000,
          phoneVerified: true,
          autoLeadEnabled: true,
          autoLeadCategory: "Dental",
          autoLeadCity: "Delhi",
          autoLeadDailyLimit: 20,
        },
        {
          _id: "uid-rep",
          uid: "uid-rep",
          email: "rep@alpha.example",
          canonicalEmail: "rep@alpha.example",
          walletBalance: 120,
          walletBalancePaise: 12000,
          phoneVerified: false,
        },
      ],
      leads: [
        {
          _id: "avail-1",
          id: "avail-1",
          name: "Avail Dental",
          category: "Dental",
          location: "Delhi",
          status: "available",
          phone: "+919800000001",
        },
      ],
      saved_leads: [
        {
          _id: "uid-owner:lead-assigned",
          id: "lead-assigned",
          leadId: "lead-assigned",
          userId: "uid-owner",
          name: "Assigned Clinic",
          phone: "+919811111111",
          status: "purchased",
          purchasedAt: now,
          assignedToUid: "uid-rep",
          assignedToEmail: "rep@alpha.example",
          createdAt: now,
          updatedAt: now,
        },
        {
          _id: "uid-owner:lead-private",
          id: "lead-private",
          leadId: "lead-private",
          userId: "uid-owner",
          name: "Unassigned Owner Lead",
          phone: "+919822222222",
          status: "purchased",
          purchasedAt: now,
          createdAt: now,
          updatedAt: now,
        },
      ],
      team_memberships: [
        {
          _id: "uid-owner:mgr@alpha.example",
          ownerUid: "uid-owner",
          memberUid: "uid-mgr",
          memberEmail: "mgr@alpha.example",
          name: "Active Manager",
          role: "manager",
          status: "active",
          createdAt: now,
          updatedAt: now,
        },
      ],
    });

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

    const tokens = {
      "tok-owner": { uid: "uid-owner", email: "owner@alpha.example", email_verified: true, name: "Owner" },
      "tok-rep": { uid: "uid-rep", email: "rep@alpha.example", email_verified: true, name: "Sales Rep" },
      "tok-mgr": { uid: "uid-mgr", email: "mgr@alpha.example", email_verified: true, name: "Manager" },
      "tok-other": { uid: "uid-other", email: "other@beta.example", email_verified: true, name: "Other User" },
    };

    const auth = {
      async verifyIdToken(token) {
        if (!tokens[token]) throw new Error("Invalid token");
        return tokens[token];
      },
      async getUser(uid) {
        return { uid, disabled: false };
      },
    };

    const mongoOverride = {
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
      "lib/mongo-client": mongoOverride,
      "lib/mongodb": {
        async mongoCollection(name) {
          return fakeMongo.getCollection(name);
        },
      },
      nodemailer: nodemailerStub,
    });

    const teamRoute = harness.loadModule("app/api/team/route.ts");
    const teamInviteRoute = harness.loadModule("app/api/team/invite/route.ts");
    const accountStatusRoute = harness.loadModule("app/api/account/status/route.ts");
    const leadsRoute = harness.loadModule("app/api/leads/route.ts");
    const automationRoute = harness.loadModule("app/api/leads/automation/route.ts");
    const walletInitRoute = harness.loadModule("app/api/wallet/initialize/route.ts");
    const walletCouponRoute = harness.loadModule("app/api/wallet/coupon/route.ts");
    const walletInvoiceRoute = harness.loadModule("app/api/wallet/invoice/route.ts");
    const walletReferralRoute = harness.loadModule("app/api/wallet/referral/route.ts");
    const razorpayVerifyRoute = harness.loadModule("app/api/razorpay/verify/route.ts");
    const razorpayWebhookRoute = harness.loadModule("app/api/razorpay/webhook/route.ts");
    const plansRoute = harness.loadModule("app/api/billing/plans/route.ts");
    const discoverRoute = harness.loadModule("app/api/leads/discover/route.ts");
    const sequencesRoute = harness.loadModule("app/api/sequences/route.ts");

    // 1. Owner invites rep -> created as PENDING (not active!), email sent safely with escaped HTML
    const inviteRes = await teamRoute.POST(
      buildReq("https://www.webglut.me/api/team", "POST", {
        token: "tok-owner",
        body: { action: "invite", email: "rep@alpha.example", name: "Sales Rep", role: "telecaller" },
      }),
    );
    assert.equal(inviteRes.status, 200);
    const inviteJson = await inviteRes.json();
    assert.equal(inviteJson.member.status, "pending");
    assert.equal(inviteJson.member.memberUid, null);
    assert.equal(inviteJson.member.rawToken, undefined);
    assert.equal(inviteJson.member.inviteTokenHash, undefined);
    assert.equal(inviteJson.emailSent, true);
    assert.equal(sentEmails.length, 1);

    const emailHtml = sentEmails[0].html;
    assert.ok(!emailHtml.includes("<script>"), "Email HTML must escape user-controlled fields");
    assert.ok(!emailHtml.includes("<img src=x"), "Email HTML must escape business name HTML");
    assert.match(emailHtml, /https:\/\/www\.webglut\.me\/team\/invite\?token=[a-f0-9]+&amp;decision=accept/);
    assert.match(emailHtml, /https:\/\/www\.webglut\.me\/team\/invite\?token=[a-f0-9]+&amp;decision=decline/);

    const tokenMatch = sentEmails[0].text.match(/https:\/\/www\.webglut\.me\/team\/invite\?token=([a-f0-9]+)&decision=accept/);
    assert.ok(tokenMatch && tokenMatch[1], "Text email must carry invite token link");
    const firstToken = tokenMatch[1];

    // 2. While PENDING: rep stays personal owner, sees pendingInvites, does NOT see owner leads or restrictions
    const pendingStatus = await (
      await accountStatusRoute.GET(buildReq("https://www.webglut.me/api/account/status", "GET", { token: "tok-rep" }))
    ).json();
    assert.equal(pendingStatus.workspace.role, "owner");
    assert.equal(pendingStatus.workspace.isSubAccount, false);
    assert.equal(pendingStatus.pendingInvites.length, 1);
    assert.equal(pendingStatus.pendingInvites[0].role, "telecaller");

    const repOwnWallet = await walletInitRoute.POST(
      buildReq("https://www.webglut.me/api/wallet/initialize", "POST", { token: "tok-rep" }),
    );
    assert.equal(repOwnWallet.status, 200);
    assert.equal((await repOwnWallet.json()).balance, 120);

    const repSavedBefore = await (
      await leadsRoute.GET(buildReq("https://www.webglut.me/api/leads?saved=1", "GET", { token: "tok-rep" }))
    ).json();
    assert.deepEqual(repSavedBefore.leads, []);

    const assignPending = await teamRoute.POST(
      buildReq("https://www.webglut.me/api/team", "POST", {
        token: "tok-owner",
        body: { action: "assign", leadIds: ["lead-private"], assigneeEmail: "rep@alpha.example" },
      }),
    );
    assert.equal(assignPending.status, 404);

    // 3. Another signed-in email CANNOT preview/accept/decline rep's token (403 mismatch)
    const wrongPreview = await (
      await teamInviteRoute.GET(
        buildReq(`https://www.webglut.me/api/team/invite?token=${firstToken}`, "GET", { token: "tok-other" }),
      )
    ).json();
    assert.equal(wrongPreview.emailMatches, false);

    const wrongAccept = await teamInviteRoute.POST(
      buildReq("https://www.webglut.me/api/team/invite", "POST", {
        token: "tok-other",
        body: { token: firstToken, decision: "accept" },
      }),
    );
    assert.equal(wrongAccept.status, 403);
    assert.equal((await wrongAccept.json()).code, "INVITE_EMAIL_MISMATCH");

    // 4. Rep declines invite -> status becomes declined, personal account untouched, token is burned
    const declineRes = await teamInviteRoute.POST(
      buildReq("https://www.webglut.me/api/team/invite", "POST", {
        token: "tok-rep",
        body: { inviteId: pendingStatus.pendingInvites[0].id, decision: "decline" },
      }),
    );
    assert.equal(declineRes.status, 200);
    assert.equal((await declineRes.json()).decision, "decline");

    const reuseDeclinedToken = await teamInviteRoute.POST(
      buildReq("https://www.webglut.me/api/team/invite", "POST", {
        token: "tok-rep",
        body: { token: firstToken, decision: "accept" },
      }),
    );
    assert.equal(reuseDeclinedToken.status, 404);

    // 5. Owner resends invite -> rep accepts -> now becomes telecaller seat!
    const resendRes = await teamRoute.POST(
      buildReq("https://www.webglut.me/api/team", "POST", {
        token: "tok-owner",
        body: { action: "resend", inviteId: pendingStatus.pendingInvites[0].id },
      }),
    );
    assert.equal(resendRes.status, 200);
    assert.equal(sentEmails.length, 2);
    const secondToken = sentEmails[1].text.match(/token=([a-f0-9]+)&decision=accept/)[1];
    assert.notEqual(secondToken, firstToken);

    const acceptRes = await teamInviteRoute.POST(
      buildReq("https://www.webglut.me/api/team/invite", "POST", {
        token: "tok-rep",
        body: { token: secondToken, decision: "accept" },
      }),
    );
    assert.equal(acceptRes.status, 200);
    const acceptJson = await acceptRes.json();
    assert.equal(acceptJson.workspace.role, "telecaller");
    assert.equal(acceptJson.workspace.isSubAccount, true);
    assert.deepEqual(acceptJson.pendingInvites, []);

    // Token cannot be replayed after accept
    const replayRes = await teamInviteRoute.POST(
      buildReq("https://www.webglut.me/api/team/invite", "POST", {
        token: "tok-rep",
        body: { token: secondToken, decision: "accept" },
      }),
    );
    assert.equal(replayRes.status, 404);

    // 6. Active telecaller now gets strict 403 from restricted routes & scoped Saved leads
    for (const [label, fn] of [
      ["GET /api/leads (discovery pool)", () => leadsRoute.GET(buildReq("https://www.webglut.me/api/leads", "GET", { token: "tok-rep" }))],
      ["GET /api/leads/automation", () => automationRoute.GET(buildReq("https://www.webglut.me/api/leads/automation", "GET", { token: "tok-rep" }))],
      ["GET /api/wallet/initialize", () => walletInitRoute.GET(buildReq("https://www.webglut.me/api/wallet/initialize", "GET", { token: "tok-rep" }))],
      ["POST /api/wallet/initialize", () => walletInitRoute.POST(buildReq("https://www.webglut.me/api/wallet/initialize", "POST", { token: "tok-rep" }))],
      ["POST /api/wallet/coupon", () => walletCouponRoute.POST(buildReq("https://www.webglut.me/api/wallet/coupon", "POST", { token: "tok-rep", body: { code: "LEAD100" } }))],
      ["GET /api/wallet/invoice", () => walletInvoiceRoute.GET(buildReq("https://www.webglut.me/api/wallet/invoice?txId=x", "GET", { token: "tok-rep" }))],
      ["GET /api/wallet/referral", () => walletReferralRoute.GET(buildReq("https://www.webglut.me/api/wallet/referral", "GET", { token: "tok-rep" }))],
      ["POST /api/razorpay/verify", () => razorpayVerifyRoute.POST(buildReq("https://www.webglut.me/api/razorpay/verify", "POST", { token: "tok-rep", body: { razorpay_order_id: "o1", razorpay_payment_id: "p1", razorpay_signature: "a".repeat(64) } }))],
      ["GET /api/billing/plans", () => plansRoute.GET(buildReq("https://www.webglut.me/api/billing/plans", "GET", { token: "tok-rep" }))],
      ["GET /api/leads/discover", () => discoverRoute.GET(buildReq("https://www.webglut.me/api/leads/discover", "GET", { token: "tok-rep" }))],
      ["GET /api/sequences", () => sequencesRoute.GET(buildReq("https://www.webglut.me/api/sequences", "GET", { token: "tok-rep" }))],
    ]) {
      const res = await fn();
      assert.equal(res.status, 403, `${label} must return 403 for telecaller`);
    }

    const teleSaved = await (
      await leadsRoute.GET(buildReq("https://www.webglut.me/api/leads?saved=1", "GET", { token: "tok-rep" }))
    ).json();
    assert.deepEqual(teleSaved.leads.map((l) => l.id), ["lead-assigned"]);

    // 7. Active manager can access Find leads / automation (owner-scoped), but gets 403 on Wallet/Billing
    const mgrLeadsRes = await leadsRoute.GET(buildReq("https://www.webglut.me/api/leads", "GET", { token: "tok-mgr" }));
    assert.equal(mgrLeadsRes.status, 200);
    const mgrAutoRes = await automationRoute.GET(buildReq("https://www.webglut.me/api/leads/automation", "GET", { token: "tok-mgr" }));
    assert.equal(mgrAutoRes.status, 200);
    assert.equal((await mgrAutoRes.json()).settings.enabled, true);

    assert.equal(
      (await walletInitRoute.POST(buildReq("https://www.webglut.me/api/wallet/initialize", "POST", { token: "tok-mgr" }))).status,
      403,
    );
    assert.equal(
      (await plansRoute.GET(buildReq("https://www.webglut.me/api/billing/plans", "GET", { token: "tok-mgr" }))).status,
      403,
    );

    // 8. Revoke seat removes access & expired invite returns 410
    const delRes = await teamRoute.DELETE(
      buildReq(`https://www.webglut.me/api/team?id=${encodeURIComponent(acceptJson.inviteId)}`, "DELETE", {
        token: "tok-owner",
      }),
    );
    assert.equal(delRes.status, 200);

    const postRevokeStatus = await (
      await accountStatusRoute.GET(buildReq("https://www.webglut.me/api/account/status", "GET", { token: "tok-rep" }))
    ).json();
    assert.equal(postRevokeStatus.workspace.role, "owner");
    assert.equal(postRevokeStatus.workspace.isSubAccount, false);

    // Razorpay webhook signature + plan upgrade parity + idempotency + bad JSON check
    const origWhSecret = process.env.RAZORPAY_WEBHOOK_SECRET;
    process.env.RAZORPAY_WEBHOOK_SECRET = "whsec_live_audit_test_secret";
    try {
      const missingSigRes = await razorpayWebhookRoute.POST(
        new NextRequest("https://www.webglut.me/api/razorpay/webhook", {
          method: "POST",
          body: "{}",
        }),
      );
      assert.equal(missingSigRes.status, 401);

      const badJsonBody = "{not-valid-json";
      const badJsonSig = crypto
        .createHmac("sha256", process.env.RAZORPAY_WEBHOOK_SECRET)
        .update(badJsonBody)
        .digest("hex");
      const badJsonRes = await razorpayWebhookRoute.POST(
        new NextRequest("https://www.webglut.me/api/razorpay/webhook", {
          method: "POST",
          headers: { "x-razorpay-signature": badJsonSig },
          body: badJsonBody,
        }),
      );
      assert.equal(badJsonRes.status, 400);

      const planCol = fakeMongo.getCollection("wallet_orders");
      await planCol.insertOne({
        _id: "order_plan_wh_1",
        uid: "uid-owner",
        status: "created",
        topUpPaise: 100,
        discountPaise: 0,
        bonusPaise: 0,
        payableAmountPaise: 100,
      });
      const planBody = JSON.stringify({
        event: "payment.captured",
        payload: {
          payment: {
            entity: {
              id: "pay_plan_wh_1",
              order_id: "order_plan_wh_1",
              amount: 100,
              currency: "INR",
              status: "captured",
              notes: { firebaseUid: "uid-owner", purpose: "plan_upgrade", planId: "starter" },
            },
          },
        },
      });
      const planSig = crypto
        .createHmac("sha256", process.env.RAZORPAY_WEBHOOK_SECRET)
        .update(planBody)
        .digest("hex");
      const planWhRes = await razorpayWebhookRoute.POST(
        new NextRequest("https://www.webglut.me/api/razorpay/webhook", {
          method: "POST",
          headers: { "x-razorpay-signature": planSig, "content-type": "application/json" },
          body: planBody,
        }),
      );
      assert.equal(planWhRes.status, 200);
      assert.equal((await planWhRes.json()).credited, true);
      const savedPlan = await fakeMongo.getCollection("workspace_plans").findOne({ _id: "uid-owner" });
      assert.equal(savedPlan?.planId, "starter");

      const replayPlanRes = await razorpayWebhookRoute.POST(
        new NextRequest("https://www.webglut.me/api/razorpay/webhook", {
          method: "POST",
          headers: { "x-razorpay-signature": planSig, "content-type": "application/json" },
          body: planBody,
        }),
      );
      assert.equal(replayPlanRes.status, 200);
      assert.equal((await replayPlanRes.json()).credited, false);
    } finally {
      if (origWhSecret !== undefined) process.env.RAZORPAY_WEBHOOK_SECRET = origWhSecret;
      else delete process.env.RAZORPAY_WEBHOOK_SECRET;
    }

    // Create a fresh invite and backdate its expiry to test 410 Gone
    await teamRoute.POST(
      buildReq("https://www.webglut.me/api/team", "POST", {
        token: "tok-owner",
        body: { action: "invite", email: "rep@alpha.example", name: "Sales Rep", role: "telecaller" },
      }),
    );
    const thirdToken = sentEmails[2].text.match(/token=([a-f0-9]+)&decision=accept/)[1];
    const doc = fakeMongo.collections.get("team_memberships").get("uid-owner:rep@alpha.example");
    doc.expiresAt = new Date(Date.now() - 60_000);
    const expiredRes = await teamInviteRoute.POST(
      buildReq("https://www.webglut.me/api/team/invite", "POST", {
        token: "tok-rep",
        body: { token: thirdToken, decision: "accept" },
      }),
    );
    assert.equal(expiredRes.status, 410);
    assert.equal((await expiredRes.json()).code, "INVITE_EXPIRED");

    // Audit log recorded lifecycle actions
    const auditActions = Array.from(fakeMongo.collections.get("audit_logs").values()).map((d) => d.action);
    for (const expectedAction of [
      "team.invite.created",
      "team.invite.mismatch_denied",
      "team.invite.declined",
      "team.invite.reinvited",
      "team.invite.accepted",
      "team.seat.revoked",
    ]) {
      assert.ok(auditActions.includes(expectedAction), `Missing audit log action ${expectedAction}`);
    }
  } finally {
    MongoClient.prototype.connect = origConnect;
    if (origMongoUri !== undefined) process.env.MONGODB_URI = origMongoUri;
    else delete process.env.MONGODB_URI;
    if (origZohoPass !== undefined) process.env.ZOHO_APP_PASSWORD = origZohoPass;
    else delete process.env.ZOHO_APP_PASSWORD;
    if (origAppUrl !== undefined) process.env.APP_URL = origAppUrl;
    else delete process.env.APP_URL;
    clearCache();
    resetMongoClientCache();
    resetFirestoreQuotaCircuitForTest();
  }
});
