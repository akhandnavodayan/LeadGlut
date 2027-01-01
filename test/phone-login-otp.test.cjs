"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const {
  PHONE_LOGIN_OTP_COOLDOWN_MS,
  PHONE_LOGIN_OTP_MAX_ATTEMPTS,
  PHONE_LOGIN_OTP_TTL_MS,
  comparePhoneLoginOtpHash,
  generatePhoneLoginOtp,
  hashPhoneLoginOtp,
  sendPhoneLoginOtpSms,
} = require("../lib/phone-login-otp");
const { createAuthOtpHandler } = require("../whatsapp-server/auth-otp-route");
const { normalizeSmsPhone } = require("../whatsapp-server/google-messages-service");

test("phone login OTP has bounded lifetime, resend cooldown, capped attempts, and keyed hashes", () => {
  assert.equal(PHONE_LOGIN_OTP_TTL_MS, 10 * 60 * 1000);
  assert.equal(PHONE_LOGIN_OTP_COOLDOWN_MS, 60 * 1000);
  assert.equal(PHONE_LOGIN_OTP_MAX_ATTEMPTS, 5);
  assert.match(generatePhoneLoginOtp(), /^\d{6}$/);

  const secret = "test-phone-login-otp-secret-with-more-than-32-bytes";
  const hash = hashPhoneLoginOtp({
    uid: "user-1",
    phoneE164: "+919876543210",
    otp: "123456",
    secret,
  });
  assert.equal(comparePhoneLoginOtpHash(hash, hash), true);
  assert.equal(
    comparePhoneLoginOtpHash(
      hash,
      hashPhoneLoginOtp({ uid: "user-1", phoneE164: "+919876543210", otp: "123457", secret }),
    ),
    false,
  );
  assert.throws(
    () => hashPhoneLoginOtp({ uid: "user-1", phoneE164: "+919876543210", otp: "123456", secret: "short" }),
    (error) => error.code === "PHONE_OTP_NOT_CONFIGURED",
  );
});

test("web application routes login OTP through the configured Google Messages personal-number worker", async () => {
  let observed = null;
  await sendPhoneLoginOtpSms({
    to: "+919876543210",
    otp: "123456",
    env: {
      WHATSAPP_SERVER_URL: "https://worker.example/",
      WHATSAPP_SERVER_API_KEY: "worker-api-key-fixture",
    },
    fetchImpl: async (url, options) => {
      observed = { url, options };
      return new Response('{"ok":true}', { status: 202 });
    },
  });

  assert.equal(observed.url, "https://worker.example/api/google-messages/auth-otp");
  assert.equal(observed.options.headers["x-api-key"], "worker-api-key-fixture");
  assert.deepEqual(JSON.parse(observed.options.body), { to: "+919876543210", code: "123456" });
  assert.equal(observed.options.signal instanceof AbortSignal, true);
});

test("worker OTP endpoint uses only the configured personal sender and fixed login message", async () => {
  const sent = [];
  const handler = createAuthOtpHandler({
    hasValidApiKey: (request) => request.headers["x-api-key"] === "valid-key",
    getSenderUid: () => "personal-sender-uid",
    manager: {
      normalizeSmsPhone,
      async sendSms(args) {
        sent.push(args);
      },
    },
  });
  const response = {
    statusCode: 0,
    body: null,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(body) {
      this.body = body;
      return this;
    },
  };
  await handler(
    { headers: { "x-api-key": "valid-key" }, body: { to: "9876543210", code: "123456", userId: "attacker" } },
    response,
  );
  assert.equal(response.statusCode, 202);
  assert.deepEqual(sent, [{
    uid: "personal-sender-uid",
    to: "+919876543210",
    text: "Your LeadGlut login code is 123456. It expires in 10 minutes. Do not share this code.",
  }]);

  const invalidResponse = { ...response, statusCode: 0, body: null };
  await handler(
    { headers: { "x-api-key": "bad-key" }, body: { to: "9876543210", code: "123456" } },
    invalidResponse,
  );
  assert.equal(invalidResponse.statusCode, 401);

  const workerSource = fs.readFileSync(
    path.join(__dirname, "../whatsapp-server/server.js"),
    "utf8",
  );
  assert.match(workerSource, /"\/api\/google-messages\/auth-otp"/);
  assert.match(workerSource, /PHONE_OTP_SMS_SENDER_UID/);
});
