"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const {
  getSenderPhone,
  getWebhookUrl,
  handlePhoneVerificationMessage,
} = require("../phone-verification-listener");

test("phone verification listener normalizes only direct Indian WhatsApp sender IDs", () => {
  assert.equal(getSenderPhone("919876543210@c.us"), "+919876543210");
  assert.equal(getSenderPhone("919876543210@s.whatsapp.net"), "+919876543210");
  assert.equal(getSenderPhone("123456@g.us"), null);
  assert.equal(getSenderPhone("status@broadcast"), null);
  assert.equal(getSenderPhone("123456789@lid"), null);
});

test("phone verification listener posts only exact incoming verification codes", async () => {
  const calls = [];
  const response = await handlePhoneVerificationMessage({
    from: "919876543210@c.us",
    fromMe: false,
    body: " verify-8k4p2m ",
    id: { _serialized: "message-1" },
  }, {
    env: {
      NEXT_PUBLIC_SITE_URL: "https://leadglut.in/",
      WHATSAPP_SERVER_API_KEY: "shared-internal-test-secret",
    },
    fetchImpl: async (url, options) => {
      calls.push({ url, options });
      return { ok: true, json: async () => ({ ok: true, verified: true }) };
    },
  });

  assert.deepEqual(response, { ok: true, verified: true });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "https://leadglut.in/api/verify/phone/webhook");
  assert.equal(calls[0].options.headers["x-api-key"], "shared-internal-test-secret");
  assert.deepEqual(JSON.parse(calls[0].options.body), {
    code: "VERIFY-8K4P2M",
    senderPhone: "+919876543210",
    messageId: "message-1",
  });
});

test("phone verification listener ignores sent, group, status, and non-code messages", async () => {
  let calls = 0;
  const options = {
    env: { NEXT_PUBLIC_SITE_URL: "https://leadglut.in", WHATSAPP_SERVER_API_KEY: "secret" },
    fetchImpl: async () => {
      calls += 1;
      return { ok: true, json: async () => ({}) };
    },
  };
  const base = { from: "919876543210@c.us", body: "VERIFY-8K4P2M", fromMe: false };
  await handlePhoneVerificationMessage({ ...base, fromMe: true }, options);
  await handlePhoneVerificationMessage({ ...base, from: "123456@g.us" }, options);
  await handlePhoneVerificationMessage({ ...base, from: "status@broadcast", isStatus: true }, options);
  await handlePhoneVerificationMessage({ ...base, body: "VERIFY-8K4P2" }, options);
  assert.equal(calls, 0);
});

test("phone verification webhook URL rejects insecure non-local origins", () => {
  assert.throws(() => getWebhookUrl({ APP_BASE_URL: "http://example.com" }), /must use HTTPS/);
  assert.equal(
    getWebhookUrl({ APP_BASE_URL: "http://localhost:3000/" }),
    "http://localhost:3000/api/verify/phone/webhook",
  );
});

test("phone verification listener skips non-business or unidentified sessions when business number is configured", async () => {
  let calls = 0;
  const env = {
    NEXT_PUBLIC_SITE_URL: "https://leadglut.in",
    WHATSAPP_SERVER_API_KEY: "shared-internal-test-secret",
    NEXT_PUBLIC_BUSINESS_WHATSAPP_NUMBER: "+91 98765 00000",
  };
  const fetchImpl = async () => {
    calls += 1;
    return { ok: true, json: async () => ({ ok: true, verified: true }) };
  };
  const message = {
    from: "919876543210@c.us",
    fromMe: false,
    body: "VERIFY-8K4P2M",
    id: { _serialized: "msg-session-check-1" },
  };

  assert.deepEqual(
    await handlePhoneVerificationMessage(message, { env, fetchImpl, sessionPhoneNumber: null }),
    { skipped: true, reason: "unidentified_session" },
  );
  assert.deepEqual(
    await handlePhoneVerificationMessage(message, { env, fetchImpl, sessionPhoneNumber: "919999999999" }),
    { skipped: true, reason: "non_business_session" },
  );
  assert.equal(calls, 0);
});

test("phone verification listener forwards webhook when sessionPhoneNumber matches business number", async () => {
  const calls = [];
  const response = await handlePhoneVerificationMessage(
    {
      from: "919876543210@c.us",
      fromMe: false,
      body: "VERIFY-8K4P2M",
      id: { _serialized: "msg-session-check-2" },
    },
    {
      env: {
        NEXT_PUBLIC_SITE_URL: "https://leadglut.in",
        WHATSAPP_SERVER_API_KEY: "shared-internal-test-secret",
        NEXT_PUBLIC_BUSINESS_WHATSAPP_NUMBER: "+91 98765 00000",
      },
      sessionPhoneNumber: "+91 98765 00000",
      fetchImpl: async (url, options) => {
        calls.push({ url, options });
        return { ok: true, json: async () => ({ ok: true, verified: true }) };
      },
    },
  );

  assert.deepEqual(response, { ok: true, verified: true });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "https://leadglut.in/api/verify/phone/webhook");
});
