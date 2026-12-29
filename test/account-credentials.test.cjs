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
  RECENT_AUTH_WINDOW_SECONDS,
  TWO_FACTOR_COOKIE_NAME,
  createTwoFactorCookieValue,
  encryptTwoFactorSecret,
  generateHotp,
  generateRecoveryCodes,
  generateTotpSecret,
  hashRecoveryCode,
  isRecentAuthTime,
  validateCredentialEmail,
  validateCredentialPassword,
} = require("../lib/two-factor");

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
          if (candidate.endsWith("lib/firebase-admin.ts") && overrides["@/firebase-admin"]) {
            return { virtual: "@/firebase-admin" };
          }
          if (candidate.endsWith("lib/mongo-client.js") && overrides["lib/mongo-client"]) {
            return { virtual: "lib/mongo-client" };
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
    const compiled = new Function("exports", "require", "module", "__filename", "__dirname", outputText);
    compiled(mod.exports, localRequire, mod, resolvedPath, path.dirname(resolvedPath));
    return mod.exports;
  }

  return { loadModule };
}

test("isRecentAuthTime, validateCredentialPassword, and validateCredentialEmail validate bounds safely", () => {
  const nowSec = 1_700_000_000;
  assert.equal(isRecentAuthTime(nowSec - 10, nowSec), true);
  assert.equal(isRecentAuthTime(nowSec - RECENT_AUTH_WINDOW_SECONDS, nowSec), true);
  assert.equal(isRecentAuthTime(nowSec - RECENT_AUTH_WINDOW_SECONDS - 1, nowSec), false);
  assert.equal(isRecentAuthTime(0, nowSec), false);

  assert.equal(validateCredentialPassword("short").ok, false);
  assert.equal(validateCredentialPassword("onlyletters").ok, false);
  assert.equal(validateCredentialPassword("LeadGlut#2026").ok, true);

  assert.equal(validateCredentialEmail("bad-email", "a@b.com").ok, false);
  assert.equal(validateCredentialEmail("temp@mailinator.com", "a@b.com").ok, false);
  assert.equal(validateCredentialEmail("a@b.com", "a@b.com").ok, false);
  assert.deepEqual(validateCredentialEmail(" NewOwner@Webglut.me ", "old@webglut.me"), {
    ok: true,
    email: "newowner@webglut.me",
  });
});

test("POST /api/auth/credentials requires recent re-auth and re-prompts for 2FA on password and email changes", async () => {
  clearCache();
  resetMongoClientCache();
  resetFirestoreQuotaCircuitForTest();

  const origMongoUri = process.env.MONGODB_URI;
  const origSecret = process.env.TWO_FACTOR_SECRET;
  const origSmtp = process.env.ZOHO_APP_PASSWORD;
  const origConnect = MongoClient.prototype.connect;
  process.env.MONGODB_URI = "mongodb://unit-test:27017/leadglut";
  process.env.TWO_FACTOR_SECRET = "credentials-2fa-secret-key-at-least-32-chars";
  delete process.env.ZOHO_APP_PASSWORD;

  const collections = new Map();
  const getCol = (name) => {
    if (!collections.has(name)) collections.set(name, new Map());
    const map = collections.get(name);
    return {
      async createIndex() { return "ok"; },
      async findOne(filter = {}) {
        for (const doc of map.values()) {
          if (Object.entries(filter).every(([k, v]) => doc[k] === v)) {
            return structuredClone(doc);
          }
        }
        return null;
      },
      async updateOne(filter, update = {}, opts = {}) {
        let hitKey = null;
        for (const [key, doc] of map.entries()) {
          if (Object.entries(filter).every(([k, v]) => doc[k] === v)) {
            hitKey = key;
            break;
          }
        }
        if (!hitKey) {
          if (!opts.upsert) return { matchedCount: 0, modifiedCount: 0 };
          const id = String(filter._id || filter.uid || Date.now());
          const created = { _id: id, ...(update.$setOnInsert || {}), ...(update.$set || {}) };
          map.set(id, structuredClone(created));
          return { matchedCount: 0, modifiedCount: 0, upsertedCount: 1 };
        }
        const next = structuredClone(map.get(hitKey));
        if (update.$set) Object.assign(next, structuredClone(update.$set));
        if (update.$unset) {
          for (const k of Object.keys(update.$unset)) delete next[k];
        }
        map.set(hitKey, next);
        return { matchedCount: 1, modifiedCount: 1 };
      },
      async deleteOne(filter = {}) {
        for (const [key, doc] of map.entries()) {
          if (Object.entries(filter).every(([k, v]) => doc[k] === v)) {
            map.delete(key);
            return { deletedCount: 1 };
          }
        }
        return { deletedCount: 0 };
      },
      find() {
        return { sort() { return this; }, limit() { return this; }, async toArray() { return [...map.values()]; } };
      },
    };
  };

  MongoClient.prototype.connect = async function connectStub() {
    return {
      db: () => ({ collection: getCol, listCollections: () => ({ toArray: async () => [] }) }),
      close: async () => undefined,
    };
  };

  const nowSec = Math.floor(Date.now() / 1000);
  const totpSecret = generateTotpSecret();
  const [backupCode] = generateRecoveryCodes(1);

  await getCol("wallet_accounts").updateOne(
    { _id: "u-sec" },
    {
      $set: {
        uid: "u-sec",
        email: "user@example.com",
        canonicalEmail: "user@example.com",
        emailVerified: true,
        walletBalancePaise: 0,
      },
    },
    { upsert: true },
  );

  const authUpdates = [];
  const db = new FakeFirestore();
  const tokens = {
    "tok-stale": {
      uid: "u-sec",
      email: "user@example.com",
      email_verified: true,
      name: "Security User",
      auth_time: nowSec - 900, // 15 minutes ago (stale)
    },
    "tok-fresh": {
      uid: "u-sec",
      email: "user@example.com",
      email_verified: true,
      name: "Security User",
      auth_time: nowSec - 10, // freshly re-authenticated
    },
    "tok-ratelimit": {
      uid: "u-rl",
      email: "rl@example.com",
      email_verified: true,
      name: "Rate Limited User",
      auth_time: nowSec - 5,
    },
  };

  const mockAuth = {
    async verifyIdToken(token) {
      if (!tokens[token]) throw new Error("Invalid token");
      return tokens[token];
    },
    async getUser(uid) {
      return { uid, email: "user@example.com", emailVerified: true, displayName: "Security User" };
    },
    async getUserByEmail(email) {
      if (email === "taken@example.com") return { uid: "other-uid", email };
      const err = new Error("Not found");
      err.code = "auth/user-not-found";
      throw err;
    },
    async updateUser(uid, props) {
      authUpdates.push({ uid, props });
      return { uid, ...props };
    },
  };

  const harness = createTsHarness({
    "@/firebase-admin": { adminServices: () => ({ db, auth: mockAuth }) },
    "lib/mongo-client": {
      isMongoConfigured: () => true,
      isMongoUnavailableError: () => false,
      resetMongoClientCache: () => undefined,
      async tryMongoCollection(name) {
        return getCol(name);
      },
      async mongoCollection(name) {
        return getCol(name);
      },
    },
  });

  const credRoute = harness.loadModule("app/api/auth/credentials/route.ts");
  const { resetRateLimit } = harness.loadModule("lib/rate-limit.ts");

  const makeReq = (token, body, cookies = {}) => {
    const headers = new Headers({
      authorization: `Bearer ${token}`,
      "content-type": "application/json",
      "x-real-ip": "127.0.0.10",
    });
    const cookieStr = Object.entries(cookies).map(([k, v]) => `${k}=${v}`).join("; ");
    if (cookieStr) headers.set("cookie", cookieStr);
    return new NextRequest("http://localhost/api/auth/credentials", {
      method: "POST",
      headers,
      body: JSON.stringify(body),
    });
  };

  try {
    resetRateLimit("cred-update-uid:u-sec");
    resetRateLimit("cred-update-ip:127.0.0.10");

    // 1. Stale auth_time is blocked BEFORE updating password
    const staleRes = await credRoute.POST(
      makeReq("tok-stale", { action: "change_password", newPassword: "NewStrong#Password1" }),
    );
    assert.equal(staleRes.status, 403);
    assert.equal((await staleRes.json()).code, "REAUTH_REQUIRED");
    assert.equal(authUpdates.length, 0);

    // 2. Fresh auth_time succeeds when 2FA is disabled
    const okNo2fa = await credRoute.POST(
      makeReq("tok-fresh", { action: "change_password", newPassword: "NewStrong#Password1" }),
    );
    assert.equal(okNo2fa.status, 200);
    assert.equal(authUpdates.length, 1);
    assert.equal(authUpdates[0].props.password, "NewStrong#Password1");

    // Enable 2FA for user u-sec
    await getCol("user_two_factor").updateOne(
      { uid: "u-sec" },
      {
        $set: {
          uid: "u-sec",
          enabled: true,
          encryptedSecret: encryptTwoFactorSecret(totpSecret),
          recoveryHashes: [hashRecoveryCode(backupCode)],
        },
      },
      { upsert: true },
    );

    const sessionCookie = createTwoFactorCookieValue("u-sec", tokens["tok-fresh"].auth_time);

    // 3. Even WITH valid 2FA session cookie, changing password or email MUST ask again for a fresh 2FA code
    const missing2faRes = await credRoute.POST(
      makeReq(
        "tok-fresh",
        { action: "change_password", newPassword: "Another#Password2" },
        { [TWO_FACTOR_COOKIE_NAME]: sessionCookie },
      ),
    );
    assert.equal(missing2faRes.status, 403);
    assert.equal((await missing2faRes.json()).code, "TWO_FACTOR_CODE_REQUIRED");

    const bad2faRes = await credRoute.POST(
      makeReq(
        "tok-fresh",
        { action: "change_email", newEmail: "newowner@webglut.me", twoFactorCode: "000000" },
        { [TWO_FACTOR_COOKIE_NAME]: sessionCookie },
      ),
    );
    assert.equal(bad2faRes.status, 400);
    assert.equal((await bad2faRes.json()).code, "INVALID_TWO_FACTOR_CODE");

    // 4. Valid fresh TOTP passes 2FA step-up for password update
    const currentStep = Math.floor(Date.now() / 1000 / 30);
    const liveTotp = generateHotp(totpSecret, currentStep);
    const okTotpRes = await credRoute.POST(
      makeReq(
        "tok-fresh",
        { action: "change_password", newPassword: "Another#Password2", twoFactorCode: liveTotp },
        { [TWO_FACTOR_COOKIE_NAME]: sessionCookie },
      ),
    );
    assert.equal(okTotpRes.status, 200);
    assert.equal(authUpdates.length, 2);
    assert.equal(authUpdates[1].props.password, "Another#Password2");

    // 5. Rejects taken email (409) and disposable email (400)
    const takenRes = await credRoute.POST(
      makeReq(
        "tok-fresh",
        { action: "change_email", newEmail: "taken@example.com", twoFactorCode: liveTotp },
        { [TWO_FACTOR_COOKIE_NAME]: sessionCookie },
      ),
    );
    assert.equal(takenRes.status, 409);

    const disposableRes = await credRoute.POST(
      makeReq(
        "tok-fresh",
        { action: "change_email", newEmail: "fake@mailinator.com", twoFactorCode: liveTotp },
        { [TWO_FACTOR_COOKIE_NAME]: sessionCookie },
      ),
    );
    assert.equal(disposableRes.status, 400);

    // 6. Single-use backup recovery code unlocks email change, syncs Mongo, and is consumed afterward
    const okBackupEmailRes = await credRoute.POST(
      makeReq(
        "tok-fresh",
        { action: "change_email", newEmail: "newowner@webglut.me", twoFactorCode: backupCode },
        { [TWO_FACTOR_COOKIE_NAME]: sessionCookie },
      ),
    );
    assert.equal(okBackupEmailRes.status, 200);
    const emailBody = await okBackupEmailRes.json();
    assert.equal(emailBody.email, "newowner@webglut.me");
    assert.equal(authUpdates[2].props.email, "newowner@webglut.me");
    assert.equal(authUpdates[2].props.emailVerified, false);

    const syncedWallet = await getCol("wallet_accounts").findOne({ uid: "u-sec" });
    assert.equal(syncedWallet.email, "newowner@webglut.me");
    assert.equal(syncedWallet.canonicalEmail, "newowner@webglut.me");
    assert.equal(syncedWallet.emailVerified, false);

    const afterRecovery = await getCol("user_two_factor").findOne({ uid: "u-sec" });
    assert.deepEqual(afterRecovery.recoveryHashes, []);

    // Reusing consumed backup code is rejected
    resetRateLimit("cred-update-uid:u-sec");
    resetRateLimit("cred-update-ip:127.0.0.10");
    const replayBackup = await credRoute.POST(
      makeReq(
        "tok-fresh",
        { action: "change_password", newPassword: "Third#Password3", twoFactorCode: backupCode },
        { [TWO_FACTOR_COOKIE_NAME]: sessionCookie },
      ),
    );
    assert.equal(replayBackup.status, 400);

    // 7. Rate limit returns 429 with Retry-After after 8 attempts
    resetRateLimit("cred-update-uid:u-rl");
    resetRateLimit("cred-update-ip:127.0.0.10");
    for (let i = 0; i < 8; i += 1) {
      await credRoute.POST(
        makeReq("tok-ratelimit", { action: "change_password", newPassword: "bad" }),
      );
    }
    const rlRes = await credRoute.POST(
      makeReq("tok-ratelimit", { action: "change_password", newPassword: "bad" }),
    );
    assert.equal(rlRes.status, 429);
    assert.ok(rlRes.headers.get("Retry-After"));
  } finally {
    MongoClient.prototype.connect = origConnect;
    if (origMongoUri !== undefined) process.env.MONGODB_URI = origMongoUri;
    else delete process.env.MONGODB_URI;
    if (origSecret !== undefined) process.env.TWO_FACTOR_SECRET = origSecret;
    else delete process.env.TWO_FACTOR_SECRET;
    if (origSmtp !== undefined) process.env.ZOHO_APP_PASSWORD = origSmtp;
    else delete process.env.ZOHO_APP_PASSWORD;
    clearCache();
    resetMongoClientCache();
    resetFirestoreQuotaCircuitForTest();
  }
});
