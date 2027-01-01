"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const Module = require("node:module");
const path = require("node:path");
const test = require("node:test");
const ts = require("typescript");
const { NextRequest } = require("next/server.js");
const { FakeFirestore } = require("./fake-firestore.cjs");
const {
  MailerError,
  assertSmtpConfigured,
  buildBrandedEmailOtpTemplate,
  resolveSmtpConfig,
  sendSmtpMail,
} = require("../lib/mailer");
const {
  issueEmailOtpChallenge,
  verifyEmailOtpChallenge,
} = require("../lib/email-otp-store");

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
      const val = doc[k];
      if (cond && typeof cond === "object" && !Array.isArray(cond) && !(cond instanceof Date)) {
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
          if (candidate.endsWith("lib/mailer.js") && overrides["lib/mailer"]) {
            return { virtual: "lib/mailer" };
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

test("Autopay subscription & plan order creation are blocked with 409 MANUAL_UPI_ACTIVE under manual_upi mode", async () => {
  const prevProvider = process.env.PAYMENTS_PROVIDER;
  const prevMongo = process.env.MONGODB_URI;
  process.env.PAYMENTS_PROVIDER = "manual_upi";
  delete process.env.MONGODB_URI;

  const db = new FakeFirestore();
  await db.collection("users").doc("u-plan").set({
    uid: "u-plan",
    email: "owner@example.com",
    emailVerified: true,
  });

  const auth = {
    async verifyIdToken() {
      return { uid: "u-plan", email: "owner@example.com", email_verified: true, name: "Owner" };
    },
    async getUser(uid) {
      return { uid, disabled: false };
    },
  };

  const harness = createTsHarness({
    "@/firebase-admin": { adminServices: () => ({ db, auth }) },
  });
  const plansRoute = harness.loadModule("app/api/billing/plans/route.ts");

  try {
    const subRes = await plansRoute.POST(
      new NextRequest("http://localhost/api/billing/plans", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: "Bearer token-plan",
        },
        body: JSON.stringify({ action: "create_plan_subscription", planId: "pro" }),
      }),
    );
    assert.equal(subRes.status, 409);
    const subBody = await subRes.json();
    assert.equal(subBody.code, "MANUAL_UPI_ACTIVE");
    assert.match(subBody.error, /Autopay is temporarily paused while manual UPI payments are active/i);

    const ordRes = await plansRoute.POST(
      new NextRequest("http://localhost/api/billing/plans", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: "Bearer token-plan",
        },
        body: JSON.stringify({ action: "create_plan_order", planId: "pro" }),
      }),
    );
    assert.equal(ordRes.status, 409);
    assert.equal((await ordRes.json()).code, "MANUAL_UPI_ACTIVE");

    const panelSrc = fs.readFileSync(
      path.join(PROJECT_ROOT, "components", "dashboard", "TeamAndBillingPanels.tsx"),
      "utf8",
    );
    assert.match(panelSrc, /Autopay is temporarily paused — recharge your wallet via PhonePe\/UPI to continue\./);
  } finally {
    if (prevProvider === undefined) delete process.env.PAYMENTS_PROVIDER;
    else process.env.PAYMENTS_PROVIDER = prevProvider;
    if (prevMongo === undefined) delete process.env.MONGODB_URI;
    else process.env.MONGODB_URI = prevMongo;
  }
});

test("Zoho SMTP mailer fails cleanly when unconfigured and formats branded 6-digit OTP email", async () => {
  assert.throws(
    () => assertSmtpConfigured({}),
    (err) => err instanceof MailerError && err.status === 503 && err.code === "EMAIL_NOT_CONFIGURED",
  );

  const cfg = resolveSmtpConfig({
    SMTP_HOST: "smtppro.zoho.in",
    SMTP_PORT: "465",
    SMTP_USER: "noreply@leadglut.in",
    SMTP_PASS: "zoho-app-secret-fixture",
    EMAIL_FROM: "LeadGlut <noreply@leadglut.in>",
  });
  assert.equal(cfg.configured, true);
  assert.equal(cfg.host, "smtppro.zoho.in");
  assert.equal(cfg.port, 465);
  assert.equal(cfg.secure, true);

  const tpl = buildBrandedEmailOtpTemplate({ otp: "482913", expiresMinutes: 10 });
  assert.equal(tpl.subject, "Your LeadGlut verification code: 482913");
  assert.match(tpl.text, /482913/);
  assert.match(tpl.text, /Valid for 10 minutes/);
  assert.match(tpl.html, /<table role="presentation"/);
  assert.match(tpl.html, /white-space:nowrap;word-break:keep-all;overflow-wrap:normal/);
  assert.match(tpl.html, /aria-label="482913">482913<\/td>/);
  assert.equal((tpl.html.match(/display:inline-block;width:0\.72em/g) || []).length, 0);
  assert.match(tpl.html, /Never share this code/);

  let captured = null;
  await sendSmtpMail({
    to: "user@example.com",
    subject: tpl.subject,
    text: tpl.text,
    html: tpl.html,
    env: {
      SMTP_USER: "noreply@leadglut.in",
      SMTP_PASS: "zoho-app-secret-fixture",
      EMAIL_FROM: "LeadGlut <noreply@leadglut.in>",
    },
    transportFactory: () => ({
      async sendMail(msg) {
        captured = msg;
        return { messageId: "msg-1" };
      },
      close() {},
    }),
  });
  assert.equal(captured.from, "LeadGlut <noreply@leadglut.in>");
  assert.equal(captured.to, "user@example.com");
});

test("Email OTP store enforces hash-only storage, 5-attempt lockout, expiry, 60s cooldown, and atomic single-use", async () => {
  const fakeMongo = createFakeMongoHarness();
  const mongoClientPath = require.resolve("../lib/mongo-client");
  const otpStorePath = require.resolve("../lib/email-otp-store");
  const origMongo = require.cache[mongoClientPath];
  const origOtpStore = require.cache[otpStorePath];

  const db = new FakeFirestore();
  const authUpdates = [];
  const auth = {
    async updateUser(uid, props) {
      authUpdates.push({ uid, props });
      return { uid, ...props };
    },
  };

  try {
    require.cache[mongoClientPath] = {
      id: mongoClientPath,
      filename: mongoClientPath,
      loaded: true,
      exports: {
        ...(origMongo ? origMongo.exports : require(mongoClientPath)),
        isMongoConfigured: () => true,
        tryMongoCollection: async (name) => fakeMongo.getCollection(name),
      },
    };
    delete require.cache[otpStorePath];
    const store = require(otpStorePath);

    const t0 = new Date("2027-01-01T10:00:00.000Z");
    const first = await store.issueEmailOtpChallenge({
      db,
      uid: "u-otp",
      email: "newuser@example.com",
      now: t0,
    });
    assert.match(first.otp, /^\d{6}$/);

    // Stored record contains hash only, never plaintext OTP
    const rawDoc = await fakeMongo.getCollection("email_otp_verifications").findOne({ _id: first.challengeId });
    assert.ok(rawDoc.otpHash && rawDoc.otpHash.length === 64);
    assert.equal(rawDoc.otp, undefined);

    // 60s resend cooldown blocks immediate re-issue
    await assert.rejects(
      () =>
        store.issueEmailOtpChallenge({
          db,
          uid: "u-otp",
          email: "newuser@example.com",
          now: new Date(t0.getTime() + 15_000),
        }),
      (err) => err && err.status === 429 && err.code === "OTP_COOLDOWN",
    );

    // 5 wrong attempts locks out even the true OTP afterwards
    const wrongOtp = first.otp === "000000" ? "111111" : "000000";
    for (let i = 0; i < 4; i += 1) {
      await assert.rejects(
        () =>
          store.verifyEmailOtpChallenge({
            db,
            auth,
            uid: "u-otp",
            email: "newuser@example.com",
            code: wrongOtp,
            now: new Date(t0.getTime() + 20_000 + i * 1000),
          }),
        (err) => err && err.status === 400 && err.code === "INVALID_OTP",
      );
    }
    await assert.rejects(
      () =>
        store.verifyEmailOtpChallenge({
          db,
          auth,
          uid: "u-otp",
          email: "newuser@example.com",
          code: wrongOtp,
          now: new Date(t0.getTime() + 30_000),
        }),
      (err) => err && err.status === 429 && err.code === "OTP_LOCKED",
    );
    await assert.rejects(
      () =>
        store.verifyEmailOtpChallenge({
          db,
          auth,
          uid: "u-otp",
          email: "newuser@example.com",
          code: first.otp,
          now: new Date(t0.getTime() + 35_000),
        }),
      (err) => err && err.status === 400 && err.code === "OTP_NOT_FOUND",
    );

    // Expiry check after 10 minutes
    const t2 = new Date(t0.getTime() + 90_000);
    const second = await store.issueEmailOtpChallenge({
      db,
      uid: "u-otp",
      email: "newuser@example.com",
      now: t2,
    });
    await assert.rejects(
      () =>
        store.verifyEmailOtpChallenge({
          db,
          auth,
          uid: "u-otp",
          email: "newuser@example.com",
          code: second.otp,
          now: new Date(t2.getTime() + 10 * 60 * 1000 + 1),
        }),
      (err) => err && err.status === 400 && err.code === "OTP_EXPIRED",
    );

    // Atomic single-use on concurrent verify calls
    const t3 = new Date(t2.getTime() + 11 * 60 * 1000);
    const third = await store.issueEmailOtpChallenge({
      db,
      uid: "u-otp",
      email: "newuser@example.com",
      now: t3,
    });
    const [r1, r2] = await Promise.allSettled([
      store.verifyEmailOtpChallenge({
        db,
        auth,
        uid: "u-otp",
        email: "newuser@example.com",
        code: third.otp,
        now: new Date(t3.getTime() + 5000),
      }),
      store.verifyEmailOtpChallenge({
        db,
        auth,
        uid: "u-otp",
        email: "newuser@example.com",
        code: third.otp,
        now: new Date(t3.getTime() + 5000),
      }),
    ]);
    const okCount = [r1, r2].filter((r) => r.status === "fulfilled").length;
    const errCount = [r1, r2].filter((r) => r.status === "rejected").length;
    assert.equal(okCount, 1);
    assert.equal(errCount, 1);
    assert.equal(authUpdates.length, 1);
    assert.deepEqual(authUpdates[0], {
      uid: "u-otp",
      props: { email: "newuser@example.com", emailVerified: true },
    });
    const walletDoc = await fakeMongo.getCollection("wallet_accounts").findOne({ _id: "u-otp" });
    assert.equal(walletDoc.email, "newuser@example.com");
    assert.equal(walletDoc.emailVerified, true);
  } finally {
    if (origMongo) require.cache[mongoClientPath] = origMongo;
    else delete require.cache[mongoClientPath];
    if (origOtpStore) require.cache[otpStorePath] = origOtpStore;
    else delete require.cache[otpStorePath];
  }
});

test("Email OTP send & verify routes reject unauthenticated calls (401), fail cleanly when SMTP missing (503), and verify end-to-end", async () => {
  const prevSmtpUser = process.env.SMTP_USER;
  const prevSmtpPass = process.env.SMTP_PASS;
  const prevEmailFrom = process.env.EMAIL_FROM;
  const prevZohoUser = process.env.ZOHO_SMTP_USER;
  const prevZohoPass = process.env.ZOHO_APP_PASSWORD;
  const prevMongo = process.env.MONGODB_URI;
  delete process.env.MONGODB_URI;
  delete process.env.SMTP_USER;
  delete process.env.SMTP_PASS;
  delete process.env.EMAIL_FROM;
  delete process.env.ZOHO_SMTP_USER;
  delete process.env.ZOHO_APP_PASSWORD;

  const db = new FakeFirestore();
  await db.collection("users").doc("u-route-otp").set({
    uid: "u-route-otp",
    email: "verifyme@example.com",
    emailVerified: false,
  });
  let firebaseEmailVerified = false;
  let customClaims = { plan: "starter" };
  const auth = {
    async verifyIdToken(token) {
      if (token === "tok-verify") {
        return {
          uid: "u-route-otp",
          email: "verifyme@example.com",
          email_verified: firebaseEmailVerified,
        };
      }
      throw new Error("Unauthorized");
    },
    async getUser(uid) {
      return {
        uid,
        disabled: false,
        email: firebaseEmail,
        emailVerified: firebaseEmailVerified,
        displayName: "Verify Me",
        customClaims,
      };
    },
    async updateUser(_uid, props) {
      if (typeof props?.email === "string") {
        firebaseEmail = props.email;
      }
      if (typeof props?.emailVerified === "boolean") {
        firebaseEmailVerified = props.emailVerified;
      }
      return {
        uid: "u-route-otp",
        email: firebaseEmail,
        emailVerified: firebaseEmailVerified,
        displayName: "Verify Me",
        customClaims,
      };
    },
    async setCustomUserClaims(_uid, claims) {
      customClaims = claims;
    },
  };
  let firebaseEmail = "verifyme@example.com";

  const sentMessages = [];
  const realMailer = require("../lib/mailer");
  const mockMailer = {
    ...realMailer,
    sendSmtpMail: async (params) => {
      sentMessages.push(params);
      return { messageId: "mock-otp-msg" };
    },
  };

  const harness = createTsHarness({
    "@/firebase-admin": { adminServices: () => ({ db, auth }) },
    "lib/mailer": mockMailer,
    "../../../../../lib/firestore-rate-limit": {
      enforceFirestoreRateLimit: async () => ({ allowed: true, retryAfter: 0 }),
    },
    "../../../../../lib/wallet-mongo": {
      findMongoWalletAccountByPhone: async () => null,
      loadMongoWalletAccountForPhoneVerification: async () => null,
    },
    "../../../../../lib/whatsapp-phone-verification": {
      buildWhatsAppVerificationUrl: () => "https://wa.me/919999999999?text=OTP",
      createPendingPhoneVerification: async () => ({
        code: "123456",
        expiresAt: new Date(Date.now() + 5 * 60 * 1000),
      }),
      findVerifiedPhoneOwner: async () => null,
      getBusinessWhatsAppNumber: () => "+919999999999",
      hashValue: (value) => String(value),
    },
  });
  const sendRoute = harness.loadModule("app/api/auth/email-otp/send/route.ts");
  const verifyRoute = harness.loadModule("app/api/auth/email-otp/verify/route.ts");
  const { resetUserRateLimits } = harness.loadModule("lib/rate-limit.ts");
  resetUserRateLimits("u-route-otp");

  try {
    // 1. Unauthenticated requests fail closed (401)
    const unauthSend = await sendRoute.POST(
      new NextRequest("http://localhost/api/auth/email-otp/send", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({}),
      }),
    );
    assert.equal(unauthSend.status, 401);

    const unauthVerify = await verifyRoute.POST(
      new NextRequest("http://localhost/api/auth/email-otp/verify", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ code: "123456" }),
      }),
    );
    assert.equal(unauthVerify.status, 401);

    // 2. Missing SMTP credentials returns 503 EMAIL_NOT_CONFIGURED
    const noSmtpRes = await sendRoute.POST(
      new NextRequest("http://localhost/api/auth/email-otp/send", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: "Bearer tok-verify",
          "x-forwarded-for": "198.51.100.20",
        },
        body: JSON.stringify({}),
      }),
    );
    assert.equal(noSmtpRes.status, 503);
    assert.equal((await noSmtpRes.json()).code, "EMAIL_NOT_CONFIGURED");

    // 3. With SMTP configured, OTP sends & verifies cleanly
    process.env.SMTP_USER = "noreply@leadglut.in";
    process.env.SMTP_PASS = "test-zoho-app-pw";
    process.env.EMAIL_FROM = "LeadGlut <noreply@leadglut.in>";

    const okSend = await sendRoute.POST(
      new NextRequest("http://localhost/api/auth/email-otp/send", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: "Bearer tok-verify",
          "x-forwarded-for": "198.51.100.20",
        },
        body: JSON.stringify({}),
      }),
    );
    assert.equal(okSend.status, 200);
    assert.equal(sentMessages.length, 1);
    const otpMatch = sentMessages[0].subject.match(/(\d{6})/);
    assert.ok(otpMatch, "Branded subject contains 6-digit OTP");

    const okVerify = await verifyRoute.POST(
      new NextRequest("http://localhost/api/auth/email-otp/verify", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: "Bearer tok-verify",
          "x-forwarded-for": "198.51.100.20",
        },
        body: JSON.stringify({ code: otpMatch[1] }),
      }),
    );
    assert.equal(okVerify.status, 200);
    assert.equal((await okVerify.json()).emailVerified, true);
    assert.equal(firebaseEmailVerified, true);
    assert.equal(firebaseEmail, "verifyme@example.com");
    assert.equal(db.read("users/u-route-otp").emailVerified, true);
    assert.equal(db.read("users/u-route-otp").email, "verifyme@example.com");
    assert.equal(db.read("users/u-route-otp").displayName, "Verify Me");
    assert.equal(db.read("users/u-route-otp").lastVerifiedAuthMethod, "email_otp");
    assert.equal(customClaims.plan, "starter");
    assert.ok(typeof customClaims.emailOtpVerifiedAt === "string");

    // The verified account's existing Firebase token remains valid for authenticated dashboard APIs.
    const phoneStartRoute = harness.loadModule("app/api/verify/phone/start/route.ts");
    const phoneStart = await phoneStartRoute.POST(
      new NextRequest("http://localhost/api/verify/phone/start", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: "Bearer tok-verify",
        },
        body: JSON.stringify({ phoneNumber: "+919876543210" }),
      }),
    );
    assert.equal(phoneStart.status, 200, JSON.stringify(await phoneStart.json()));

    const profileRoute = harness.loadModule("app/api/profile/route.ts");
    const profileResponse = await profileRoute.GET(
      new NextRequest("http://localhost/api/profile", {
        headers: { authorization: "Bearer tok-verify" },
      }),
    );
    assert.equal(profileResponse.status, 200);
    assert.equal((await profileResponse.json()).email, "verifyme@example.com");
  } finally {
    resetUserRateLimits("u-route-otp");
    if (prevSmtpUser === undefined) delete process.env.SMTP_USER;
    else process.env.SMTP_USER = prevSmtpUser;
    if (prevSmtpPass === undefined) delete process.env.SMTP_PASS;
    else process.env.SMTP_PASS = prevSmtpPass;
    if (prevEmailFrom === undefined) delete process.env.EMAIL_FROM;
    else process.env.EMAIL_FROM = prevEmailFrom;
    if (prevZohoUser === undefined) delete process.env.ZOHO_SMTP_USER;
    else process.env.ZOHO_SMTP_USER = prevZohoUser;
    if (prevZohoPass === undefined) delete process.env.ZOHO_APP_PASSWORD;
    else process.env.ZOHO_APP_PASSWORD = prevZohoPass;
    if (prevMongo === undefined) delete process.env.MONGODB_URI;
    else process.env.MONGODB_URI = prevMongo;
  }
});

test("personal-number phone login OTP sends, enforces attempts, issues a Firebase token, and consumes the code once", async () => {
  const prevSecret = process.env.PHONE_LOGIN_OTP_SECRET;
  const prevWorkerUrl = process.env.WHATSAPP_SERVER_URL;
  const prevWorkerKey = process.env.WHATSAPP_SERVER_API_KEY;
  const originalFetch = globalThis.fetch;
  const secret = "test-phone-login-otp-secret-with-more-than-32-bytes";
  process.env.PHONE_LOGIN_OTP_SECRET = secret;
  process.env.WHATSAPP_SERVER_URL = "https://worker.example";
  process.env.WHATSAPP_SERVER_API_KEY = "worker-key-fixture";

  const db = new FakeFirestore();
  const auth = {
    async getUserByPhoneNumber(phoneNumber) {
      return { uid: "u-phone-login", email: "member@example.com", phoneNumber };
    },
    async getUser(uid) {
      return { uid, email: "member@example.com", phoneNumber: "+919876543210" };
    },
    async createCustomToken(uid) {
      return `custom:${uid}`;
    },
  };
  let sentCode = "";
  globalThis.fetch = async (url, options) => {
    assert.equal(url, "https://worker.example/api/google-messages/auth-otp");
    assert.equal(options.headers["x-api-key"], "worker-key-fixture");
    sentCode = JSON.parse(options.body).code;
    return new Response('{"ok":true}', { status: 202 });
  };
  const harness = createTsHarness({
    "@/firebase-admin": { adminServices: () => ({ db, auth }) },
  });
  const sendRoute = harness.loadModule("app/api/auth/phone/login/send/route.ts");
  const verifyRoute = harness.loadModule("app/api/auth/phone/login/verify/route.ts");

  try {
    const sent = await sendRoute.POST(
      new NextRequest("http://localhost/api/auth/phone/login/send", {
        method: "POST",
        headers: { "content-type": "application/json", "x-forwarded-for": "198.51.100.91" },
        body: JSON.stringify({ phoneNumber: "+919876543210" }),
      }),
    );
    assert.equal(sent.status, 200);
    assert.match(sentCode, /^\d{6}$/);

    const wrongCode = sentCode === "000000" ? "000001" : "000000";
    const wrong = await verifyRoute.POST(
      new NextRequest("http://localhost/api/auth/phone/login/verify", {
        method: "POST",
        headers: { "content-type": "application/json", "x-forwarded-for": "198.51.100.92" },
        body: JSON.stringify({ phoneNumber: "+919876543210", code: wrongCode }),
      }),
    );
    assert.equal(wrong.status, 400);
    const challengeId = require("node:crypto").createHash("sha256").update("+919876543210").digest("hex");
    assert.equal(db.read(`phone_login_otp_challenges/${challengeId}`).attempts, 1);

    const verified = await verifyRoute.POST(
      new NextRequest("http://localhost/api/auth/phone/login/verify", {
        method: "POST",
        headers: { "content-type": "application/json", "x-forwarded-for": "198.51.100.93" },
        body: JSON.stringify({ phoneNumber: "+919876543210", code: sentCode }),
      }),
    );
    assert.equal(verified.status, 200);
    assert.deepEqual(await verified.json(), { customToken: "custom:u-phone-login" });

    const replay = await verifyRoute.POST(
      new NextRequest("http://localhost/api/auth/phone/login/verify", {
        method: "POST",
        headers: { "content-type": "application/json", "x-forwarded-for": "198.51.100.94" },
        body: JSON.stringify({ phoneNumber: "+919876543210", code: sentCode }),
      }),
    );
    assert.equal(replay.status, 409);
  } finally {
    globalThis.fetch = originalFetch;
    if (prevSecret === undefined) delete process.env.PHONE_LOGIN_OTP_SECRET;
    else process.env.PHONE_LOGIN_OTP_SECRET = prevSecret;
    if (prevWorkerUrl === undefined) delete process.env.WHATSAPP_SERVER_URL;
    else process.env.WHATSAPP_SERVER_URL = prevWorkerUrl;
    if (prevWorkerKey === undefined) delete process.env.WHATSAPP_SERVER_API_KEY;
    else process.env.WHATSAPP_SERVER_API_KEY = prevWorkerKey;
  }
});

test("Home auth modal exposes mobile number OTP login through personal-number SMS endpoints", () => {
  const homeSource = fs.readFileSync(
    path.join(PROJECT_ROOT, "components", "pages", "HomeClient.tsx"),
    "utf8",
  );
  assert.match(homeSource, /Sign in with Mobile OTP/);
  assert.match(homeSource, /\/api\/auth\/phone\/login\/send/);
  assert.match(homeSource, /\/api\/auth\/phone\/login\/verify/);
  assert.match(homeSource, /signInWithCustomToken/);
});

test("Dashboard email settings follow profile hydration and phone verification refreshes an expired token once", () => {
  const dashboardSource = fs.readFileSync(
    path.join(PROJECT_ROOT, "components/DashboardClient.tsx"),
    "utf8",
  );
  assert.match(dashboardSource, /value=\{profileEmail\}/);
  assert.match(dashboardSource, /setProfileEmail\(parsedProfile\.data\.email \|\| currentUser\.email \|\| ""\)/);
  assert.match(dashboardSource, /if \(response\.status === 401\)[\s\S]*?user\.getIdToken\(true\)/);
});
