"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const Module = require("node:module");
const path = require("node:path");
const test = require("node:test");
const ts = require("typescript");
const { NextRequest } = require("next/server.js");
const { FakeFirestore } = require("./fake-firestore.cjs");
const { createAuthOtpHandler } = require("../whatsapp-server/auth-otp-route");
const { normalizeSmsPhone } = require("../whatsapp-server/google-messages-service");

const PROJECT_ROOT = path.resolve(__dirname, "..");

function createFakeMongoHarness() {
  const collections = new Map();
  function colMap(name) {
    if (!collections.has(name)) collections.set(name, new Map());
    return collections.get(name);
  }
  function matches(doc, filter = {}) {
    if (!doc) return false;
    for (const [k, cond] of Object.entries(filter || {})) {
      if (k === "$and") {
        if (!Array.isArray(cond) || !cond.every((sub) => matches(doc, sub))) return false;
        continue;
      }
      if (k === "$or") {
        if (!Array.isArray(cond) || !cond.some((sub) => matches(doc, sub))) return false;
        continue;
      }
      const val = doc[k];
      if (cond && typeof cond === "object" && !Array.isArray(cond) && !(cond instanceof Date)) {
        if ("$ne" in cond && val === cond.$ne) return false;
        if ("$lt" in cond && !(Number(val ?? 0) < Number(cond.$lt))) return false;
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
    if (update.$inc) {
      for (const [k, delta] of Object.entries(update.$inc)) {
        next[k] = Number(next[k] ?? 0) + Number(delta);
      }
    }
    if (update.$set) Object.assign(next, structuredClone(update.$set));
    return next;
  }
  function getCollection(name) {
    const map = colMap(name);
    return {
      async findOne(filter = {}) {
        for (const doc of map.values()) {
          if (matches(doc, filter)) return structuredClone(doc);
        }
        return null;
      },
      async insertOne(doc) {
        const id = String(doc._id || doc.id);
        map.set(id, structuredClone({ ...doc, _id: id }));
        return { insertedId: id };
      },
      async updateOne(filter, update, opts = {}) {
        for (const [id, doc] of map.entries()) {
          if (matches(doc, filter)) {
            map.set(id, applyUpdate(doc, update));
            return { matchedCount: 1, modifiedCount: 1 };
          }
        }
        if (opts.upsert) {
          const id = String(filter._id || Date.now());
          map.set(id, applyUpdate({ _id: id, ...(update.$setOnInsert || {}) }, update));
          return { matchedCount: 0, modifiedCount: 0, upsertedCount: 1 };
        }
        return { matchedCount: 0, modifiedCount: 0 };
      },
      async updateMany(filter, update) {
        let modifiedCount = 0;
        for (const [id, doc] of map.entries()) {
          if (matches(doc, filter)) {
            map.set(id, applyUpdate(doc, update));
            modifiedCount += 1;
          }
        }
        return { matchedCount: modifiedCount, modifiedCount };
      },
      async findOneAndUpdate(filter, update, opts = {}) {
        for (const [id, doc] of map.entries()) {
          if (matches(doc, filter)) {
            const before = structuredClone(doc);
            const after = applyUpdate(doc, update);
            map.set(id, after);
            return opts.returnDocument === "before" ? before : structuredClone(after);
          }
        }
        return null;
      },
      find(filter = {}) {
        let items = [];
        for (const doc of map.values()) {
          if (matches(doc, filter)) items.push(structuredClone(doc));
        }
        return {
          sort(spec = {}) {
            const [k, dir] = Object.entries(spec)[0] || [];
            if (k) {
              items.sort((a, b) => {
                const va = new Date(a[k] || 0).getTime();
                const vb = new Date(b[k] || 0).getTime();
                return dir < 0 ? vb - va : va - vb;
              });
            }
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
  return { colMap, getCollection };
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
    const compiled = new Function("exports", "require", "module", "__filename", "__dirname", outputText);
    compiled(mod.exports, localRequire, mod, resolvedPath, path.dirname(resolvedPath));
    return mod.exports;
  }
  return { loadModule };
}

test("server-side phone OTP send/verify never leaks OTP/hash/sender, locks after 5 tries, and routes via admin otpSenderUid", async () => {
  const prevAdminEmails = process.env.ADMIN_EMAILS;
  const prevWorkerUrl = process.env.WHATSAPP_SERVER_URL;
  const prevWorkerKey = process.env.WHATSAPP_SERVER_API_KEY;
  const prevSenderEnv = process.env.PHONE_OTP_SMS_SENDER_UID;
  const prevLoginSecret = process.env.PHONE_LOGIN_OTP_SECRET;
  const originalFetch = globalThis.fetch;

  process.env.ADMIN_EMAILS = "admin@leadglut.in";
  process.env.WHATSAPP_SERVER_URL = "https://internal-worker.example";
  process.env.WHATSAPP_SERVER_API_KEY = "super-secret-worker-key";
  process.env.PHONE_OTP_SMS_SENDER_UID = "env-fallback-sender-uid";
  process.env.PHONE_LOGIN_OTP_SECRET = "test-phone-otp-hmac-secret-with-at-least-32-chars";

  const fakeMongo = createFakeMongoHarness();
  fakeMongo.colMap("app_config").set("sms_otp_sender", {
    _id: "sms_otp_sender",
    otpSenderUid: "admin-sender-uid-1",
    updatedBy: "admin@leadglut.in",
  });
  fakeMongo.colMap("google_messages_sessions").set("admin-sender-uid-1", {
    _id: "admin-sender-uid-1",
    uid: "admin-sender-uid-1",
    linked: true,
    phoneLabel: "+91 98••••1111",
    lastConnectedAt: new Date("2027-01-01T00:00:00Z"),
  });

  const mongoClientPath = require.resolve("../lib/mongo-client");
  const otpConfigPath = require.resolve("../lib/otp-sender-config");
  const phoneVerifyStorePath = require.resolve("../lib/phone-verification-otp-store");
  const walletMongoPath = require.resolve("../lib/wallet-mongo");
  const origMongo = require.cache[mongoClientPath];
  const origOtpConfig = require.cache[otpConfigPath];
  const origPhoneVerifyStore = require.cache[phoneVerifyStorePath];
  const origWalletMongo = require.cache[walletMongoPath];
  const mockMongoExports = {
    ...require(mongoClientPath),
    isMongoConfigured: () => true,
    tryMongoCollection: async (name) => fakeMongo.getCollection(name),
  };
  require.cache[mongoClientPath] = {
    id: mongoClientPath,
    filename: mongoClientPath,
    loaded: true,
    exports: mockMongoExports,
  };
  delete require.cache[otpConfigPath];
  delete require.cache[phoneVerifyStorePath];
  delete require.cache[walletMongoPath];
  const { invalidateOtpSenderConfigCache } = require(otpConfigPath);
  invalidateOtpSenderConfigCache();

  const db = new FakeFirestore();
  const userPhones = new Map([["u-login-only", "+919876543210"]]);
  const auth = {
    async verifyIdToken(token) {
      if (token === "tok-admin") {
        return { uid: "uid-admin", email: "admin@leadglut.in", email_verified: true };
      }
      if (token === "tok-user") {
        return { uid: "uid-user", email: "member@example.com", email_verified: true };
      }
      throw new Error("Unauthorized");
    },
    async getUser(uid) {
      if (uid === "u-login-only") {
        return { uid, email: "login@example.com", emailVerified: true, phoneNumber: "+919876543210" };
      }
      return { uid, disabled: false, email: "member@example.com", emailVerified: true };
    },
    async getUserByPhoneNumber(phone) {
      for (const [uid, p] of userPhones.entries()) {
        if (p === phone) return { uid, email: "login@example.com", emailVerified: true, phoneNumber: p };
      }
      const err = new Error("User not found");
      err.code = "auth/user-not-found";
      throw err;
    },
    async updateUser(uid, props) {
      if (props?.phoneNumber) userPhones.set(uid, props.phoneNumber);
      return { uid, phoneNumber: props?.phoneNumber || null };
    },
    async createCustomToken(uid) {
      return `custom:${uid}`;
    },
  };

  const dispatched = [];
  globalThis.fetch = async (url, options = {}) => {
    const href = String(url);
    if (href.startsWith("https://internal-worker.example/api/google-messages/status")) {
      return new Response(
        JSON.stringify({ status: "connected", state: "ready", linked: true, phoneLabel: "+91 98••••1111" }),
        { status: 200 },
      );
    }
    if (href === "https://internal-worker.example/api/google-messages/auth-otp") {
      dispatched.push(JSON.parse(String(options.body || "{}")));
      return new Response(JSON.stringify({ ok: true }), { status: 202 });
    }
    throw new Error(`Unexpected fetch URL: ${href}`);
  };

  const harness = createTsHarness({
    "@/firebase-admin": { adminServices: () => ({ db, auth }) },
    "lib/mongo-client": mockMongoExports,
  });
  const adminSenderRoute = harness.loadModule("app/api/admin/otp-sender/route.ts");
  const phoneOtpSendRoute = harness.loadModule("app/api/verify/phone/otp/send/route.ts");
  const phoneOtpVerifyRoute = harness.loadModule("app/api/verify/phone/otp/verify/route.ts");
  const loginOtpSendRoute = harness.loadModule("app/api/auth/phone/login/send/route.ts");

  try {
    // 1. Non-admin calling /api/admin/otp-sender receives 403; unauthenticated receives 401
    const unauthAdminGet = await adminSenderRoute.GET(new NextRequest("http://localhost/api/admin/otp-sender"));
    assert.equal(unauthAdminGet.status, 401);

    const nonAdminGet = await adminSenderRoute.GET(
      new NextRequest("http://localhost/api/admin/otp-sender", {
        headers: { authorization: "Bearer tok-user" },
      }),
    );
    assert.equal(nonAdminGet.status, 403);

    const nonAdminPost = await adminSenderRoute.POST(
      new NextRequest("http://localhost/api/admin/otp-sender", {
        method: "POST",
        headers: { "content-type": "application/json", authorization: "Bearer tok-user" },
        body: JSON.stringify({ action: "set", otpSenderUid: "attacker-uid-123" }),
      }),
    );
    assert.equal(nonAdminPost.status, 403);

    // 2. GET /api/admin/otp-sender masks UID and never leaks worker URL/API key/raw UID
    const adminGet = await adminSenderRoute.GET(
      new NextRequest("http://localhost/api/admin/otp-sender", {
        headers: { authorization: "Bearer tok-admin" },
      }),
    );
    assert.equal(adminGet.status, 200);
    const adminGetRaw = await adminGet.text();
    assert.doesNotMatch(adminGetRaw, /admin-sender-uid-1/);
    assert.doesNotMatch(adminGetRaw, /internal-worker\.example/);
    assert.doesNotMatch(adminGetRaw, /super-secret-worker-key/);
    const adminSummary = JSON.parse(adminGetRaw);
    assert.equal(adminSummary.configured, true);
    assert.equal(adminSummary.connectionStatus, "connected");

    // 3. Wallet phone verification send returns minimal payload & zero OTP/hash/senderUid
    const sendRes = await phoneOtpSendRoute.POST(
      new NextRequest("http://localhost/api/verify/phone/otp/send", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: "Bearer tok-user",
          "x-forwarded-for": "203.0.113.10",
        },
        body: JSON.stringify({ phoneNumber: "9123456789" }),
      }),
    );
    assert.equal(sendRes.status, 200);
    const sendRaw = await sendRes.text();
    const sendJson = JSON.parse(sendRaw);
    assert.deepEqual(sendJson, { ok: true, cooldownSeconds: 60, expiresInSeconds: 600 });

    // Wait briefly for background SMS dispatch task to run
    await new Promise((resolve) => setTimeout(resolve, 25));
    assert.equal(dispatched.length, 1);
    assert.equal(dispatched[0].to, "+919123456789");
    assert.equal(dispatched[0].senderUid, "admin-sender-uid-1");
    assert.equal(dispatched[0].purpose, "verify");
    const realOtp = dispatched[0].code;
    assert.match(realOtp, /^\d{6}$/);
    assert.doesNotMatch(sendRaw, new RegExp(realOtp));
    assert.doesNotMatch(sendRaw, /admin-sender-uid-1/);

    // Verify DB stores hash only (never plaintext OTP)
    const storedDocs = [...fakeMongo.colMap("phone_verification_otps").values()];
    assert.equal(storedDocs.length, 1);
    assert.match(storedDocs[0].otpHash, /^[a-f0-9]{64}$/);
    assert.equal(JSON.stringify(storedDocs[0]).includes(realOtp), false);

    // Resend within 60s cooldown is blocked cleanly with 429 + retryAfterSec
    const cooldownRes = await phoneOtpSendRoute.POST(
      new NextRequest("http://localhost/api/verify/phone/otp/send", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: "Bearer tok-user",
          "x-forwarded-for": "203.0.113.10",
        },
        body: JSON.stringify({ phoneNumber: "9123456789" }),
      }),
    );
    assert.equal(cooldownRes.status, 429);
    const cooldownJson = await cooldownRes.json();
    assert.ok(cooldownJson.retryAfterSec >= 1 && cooldownJson.retryAfterSec <= 60);

    // 4. Wrong OTP increments attempts and locks after 5 attempts
    const wrongOtp = realOtp === "000000" ? "000001" : "000000";
    for (let i = 1; i <= 4; i += 1) {
      const badRes = await phoneOtpVerifyRoute.POST(
        new NextRequest("http://localhost/api/verify/phone/otp/verify", {
          method: "POST",
          headers: { "content-type": "application/json", authorization: "Bearer tok-user" },
          body: JSON.stringify({ phoneNumber: "9123456789", code: wrongOtp }),
        }),
      );
      assert.equal(badRes.status, 400);
    }
    const lockRes = await phoneOtpVerifyRoute.POST(
      new NextRequest("http://localhost/api/verify/phone/otp/verify", {
        method: "POST",
        headers: { "content-type": "application/json", authorization: "Bearer tok-user" },
        body: JSON.stringify({ phoneNumber: "9123456789", code: wrongOtp }),
      }),
    );
    assert.equal(lockRes.status, 429);
    assert.equal((await lockRes.json()).code, "OTP_LOCKED");

    // 5. Changing otpSenderUid in /admin immediately routes BOTH verification & login OTPs to new sender
    const switchRes = await adminSenderRoute.POST(
      new NextRequest("http://localhost/api/admin/otp-sender", {
        method: "POST",
        headers: { "content-type": "application/json", authorization: "Bearer tok-admin" },
        body: JSON.stringify({ action: "set", otpSenderUid: "switched-admin-sender-2" }),
      }),
    );
    assert.equal(switchRes.status, 200);
    const switchRaw = await switchRes.text();
    assert.doesNotMatch(switchRaw, /switched-admin-sender-2/);

    // Age prior user challenge past cooldown so fresh OTP can be requested under new sender
    for (const doc of fakeMongo.colMap("phone_verification_otps").values()) {
      doc.resendAvailableAt = new Date(Date.now() - 1000);
      doc.createdAt = new Date(Date.now() - 120_000);
    }

    const sendSwitchedRes = await phoneOtpSendRoute.POST(
      new NextRequest("http://localhost/api/verify/phone/otp/send", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: "Bearer tok-user",
          "x-forwarded-for": "203.0.113.10",
        },
        body: JSON.stringify({ phoneNumber: "9123456789" }),
      }),
    );
    assert.equal(sendSwitchedRes.status, 200);
    await new Promise((resolve) => setTimeout(resolve, 25));
    assert.equal(dispatched.length, 2);
    assert.equal(dispatched[1].senderUid, "switched-admin-sender-2");

    // Valid OTP verifies cleanly across Mongo + Firestore and rejects replay
    const validVerifyRes = await phoneOtpVerifyRoute.POST(
      new NextRequest("http://localhost/api/verify/phone/otp/verify", {
        method: "POST",
        headers: { "content-type": "application/json", authorization: "Bearer tok-user" },
        body: JSON.stringify({ phoneNumber: "9123456789", code: dispatched[1].code }),
      }),
    );
    assert.equal(validVerifyRes.status, 200);
    assert.deepEqual(await validVerifyRes.json(), { ok: true, phoneVerified: true });
    assert.equal(fakeMongo.colMap("wallet_accounts").get("uid-user").phoneVerified, true);
    assert.equal(db.read("users/uid-user").phoneVerified, true);

    const replayVerifyRes = await phoneOtpVerifyRoute.POST(
      new NextRequest("http://localhost/api/verify/phone/otp/verify", {
        method: "POST",
        headers: { "content-type": "application/json", authorization: "Bearer tok-user" },
        body: JSON.stringify({ phoneNumber: "9123456789", code: dispatched[1].code }),
      }),
    );
    assert.equal(replayVerifyRes.status, 400); // Active challenge already usedAt !== null

    // Login OTP route also uses switched-admin-sender-2 immediately
    const loginSendRes = await loginOtpSendRoute.POST(
      new NextRequest("http://localhost/api/auth/phone/login/send", {
        method: "POST",
        headers: { "content-type": "application/json", "x-forwarded-for": "203.0.113.55" },
        body: JSON.stringify({ phoneNumber: "+919876543210" }),
      }),
    );
    assert.equal(loginSendRes.status, 200);
    assert.equal(dispatched.length, 3);
    assert.equal(dispatched[2].senderUid, "switched-admin-sender-2");

    // Worker auth-otp handler uses dynamic getSenderUid & verification copy without leaking internals
    const workerSent = [];
    const workerHandler = createAuthOtpHandler({
      hasValidApiKey: (req) => req.headers["x-api-key"] === "super-secret-worker-key",
      getSenderUid: async () => "switched-admin-sender-2",
      manager: {
        normalizeSmsPhone,
        async sendSms(args) {
          workerSent.push(args);
        },
      },
    });
    const workerResp = {
      statusCode: 0,
      body: null,
      status(c) {
        this.statusCode = c;
        return this;
      },
      json(b) {
        this.body = b;
        return this;
      },
    };
    await workerHandler(
      { headers: { "x-api-key": "super-secret-worker-key" }, body: { to: "9123456789", code: "654321", purpose: "verify" } },
      workerResp,
    );
    assert.equal(workerResp.statusCode, 202);
    assert.deepEqual(workerSent[0], {
      uid: "switched-admin-sender-2",
      to: "+919123456789",
      text: "Your LeadGlut verification code is 654321. It expires in 10 minutes. Do not share this code.",
    });

    // Admin & Dashboard UI assertions
    const adminPageSrc = fs.readFileSync(path.join(PROJECT_ROOT, "app", "admin", "page.tsx"), "utf8");
    assert.match(adminPageSrc, /OTP SMS Sender \(Google Messages\)/);
    assert.match(adminPageSrc, /\/api\/admin\/otp-sender/);

    const dashSrc = fs.readFileSync(path.join(PROJECT_ROOT, "components", "DashboardClient.tsx"), "utf8");
    assert.match(dashSrc, /\/api\/verify\/phone\/otp\/send/);
    assert.match(dashSrc, /\/api\/verify\/phone\/otp\/verify/);
    assert.doesNotMatch(dashSrc, /Get WhatsApp Code/);
  } finally {
    invalidateOtpSenderConfigCache();
    globalThis.fetch = originalFetch;
    if (origMongo) require.cache[mongoClientPath] = origMongo;
    else delete require.cache[mongoClientPath];
    if (origOtpConfig) require.cache[otpConfigPath] = origOtpConfig;
    else delete require.cache[otpConfigPath];
    if (origPhoneVerifyStore) require.cache[phoneVerifyStorePath] = origPhoneVerifyStore;
    else delete require.cache[phoneVerifyStorePath];
    if (origWalletMongo) require.cache[walletMongoPath] = origWalletMongo;
    else delete require.cache[walletMongoPath];
    if (prevAdminEmails === undefined) delete process.env.ADMIN_EMAILS;
    else process.env.ADMIN_EMAILS = prevAdminEmails;
    if (prevWorkerUrl === undefined) delete process.env.WHATSAPP_SERVER_URL;
    else process.env.WHATSAPP_SERVER_URL = prevWorkerUrl;
    if (prevWorkerKey === undefined) delete process.env.WHATSAPP_SERVER_API_KEY;
    else process.env.WHATSAPP_SERVER_API_KEY = prevWorkerKey;
    if (prevSenderEnv === undefined) delete process.env.PHONE_OTP_SMS_SENDER_UID;
    else process.env.PHONE_OTP_SMS_SENDER_UID = prevSenderEnv;
    if (prevLoginSecret === undefined) delete process.env.PHONE_LOGIN_OTP_SECRET;
    else process.env.PHONE_LOGIN_OTP_SECRET = prevLoginSecret;
  }
});
