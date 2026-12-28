"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const {
  assertPublicWebhookUrl,
  normalizeSmsPhone,
  redactSmsIntegration,
  sendSmsWithClientIntegration,
  validateSmsIntegrationInput,
} = require("../lib/sms-integration");

const publicLookup = async () => [{ address: "93.184.216.34", family: 4 }];

test("normalizeSmsPhone normalizes 10-digit Indian numbers and preserves international E.164", () => {
  assert.equal(normalizeSmsPhone("9876543210"), "+919876543210");
  assert.equal(normalizeSmsPhone("098765-43210"), "+919876543210");
  assert.equal(normalizeSmsPhone("+14155550199"), "+14155550199");
  assert.throws(() => normalizeSmsPhone("123"), /valid phone number/i);
});

test("assertPublicWebhookUrl blocks private IPs, localhost, and http URLs", async () => {
  await assert.rejects(() => assertPublicWebhookUrl("http://example.com/sms", publicLookup), /https:\/\//);
  await assert.rejects(() => assertPublicWebhookUrl("https://127.0.0.1/sms", publicLookup), /Private/i);
  await assert.rejects(
    () => assertPublicWebhookUrl("https://sms.internal.example/hook", async () => [{ address: "10.0.0.12" }]),
    /private network/i,
  );
  const ok = await assertPublicWebhookUrl("https://sms.example.com/send", publicLookup);
  assert.equal(ok, "https://sms.example.com/send");
});

test("validateSmsIntegrationInput encrypts Twilio secret and reuses existing secret on update", async () => {
  process.env.EMAIL_ENCRYPTION_KEY = "unit-test-secret-key-for-sms";
  const first = await validateSmsIntegrationInput({
    provider: "twilio",
    accountSid: "AC1234567890abcdef1234567890abcd",
    fromNumber: "+14155550100",
    apiSecret: "super-secret-token",
  });
  assert.equal(first.config.provider, "twilio");
  assert.equal(first.config.fromNumber, "+14155550100");
  assert.ok(first.encryptedSecret && !first.encryptedSecret.includes("super-secret-token"));

  const second = await validateSmsIntegrationInput(
    {
      provider: "twilio",
      accountSid: "AC1234567890abcdef1234567890abcd",
      fromNumber: "+14155550101",
      apiSecret: "",
    },
    first.encryptedSecret,
    "twilio",
  );
  assert.equal(second.encryptedSecret, first.encryptedSecret);
  assert.equal(redactSmsIntegration(second.config).configured, true);
  assert.equal("encryptedSecret" in redactSmsIntegration(second.config), false);
});

test("sendSmsWithClientIntegration posts to Twilio and custom webhooks with decrypted secrets", async () => {
  process.env.EMAIL_ENCRYPTION_KEY = "unit-test-secret-key-for-sms";
  const twilio = await validateSmsIntegrationInput({
    provider: "twilio",
    accountSid: "AC1234567890abcdef1234567890abcd",
    fromNumber: "+14155550100",
    apiSecret: "twilio-token-xyz",
  });

  const calls = [];
  const res = await sendSmsWithClientIntegration({
    config: twilio.config,
    encryptedSecret: twilio.encryptedSecret,
    to: "9876543210",
    text: "Hello from LeadGlut",
    fetchImpl: async (url, init) => {
      calls.push({ url, init });
      return new Response(JSON.stringify({ sid: "SM123" }), { status: 201 });
    },
  });
  assert.equal(res.messageId, "SM123");
  assert.equal(res.to, "+919876543210");
  assert.ok(calls[0].url.includes("AC1234567890abcdef1234567890abcd/Messages.json"));
  assert.ok(String(calls[0].init.body).includes("To=%2B919876543210"));

  const webhook = await validateSmsIntegrationInput(
    {
      provider: "webhook",
      webhookUrl: "https://gateway.example.com/sms",
      senderId: "LDGLUT",
      authHeaderName: "X-Api-Key",
      apiSecret: "wh-secret-1",
    },
    "",
    "",
    { lookup: publicLookup },
  );
  const whRes = await sendSmsWithClientIntegration({
    config: webhook.config,
    encryptedSecret: webhook.encryptedSecret,
    to: "9876543210",
    text: "Webhook SMS test",
    lookup: publicLookup,
    fetchImpl: async (url, init) => {
      calls.push({ url, init });
      return new Response(JSON.stringify({ messageId: "wh-999" }), { status: 200 });
    },
  });
  assert.equal(whRes.messageId, "wh-999");
  assert.equal(calls[1].init.headers["X-Api-Key"], "wh-secret-1");
});

test("validateSmsIntegrationInput and redactSmsIntegration support google_messages 100/day SIM provider", async () => {
  const result = await validateSmsIntegrationInput({
    provider: "google_messages",
  });
  assert.equal(result.config.provider, "google_messages");
  assert.equal(result.config.dailyLimit, 100);
  assert.equal(result.encryptedSecret, "");

  const redacted = redactSmsIntegration({
    ...result.config,
    verified: true,
    usedToday: 14,
    remainingToday: 86,
  });
  assert.equal(redacted.configured, true);
  assert.equal(redacted.provider, "google_messages");
  assert.equal(redacted.dailyLimit, 100);
  assert.equal(redacted.usedToday, 14);
  assert.equal(redacted.remainingToday, 86);
});
