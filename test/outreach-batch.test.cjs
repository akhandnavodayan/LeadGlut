"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const {
  MAX_EMAIL_BATCH_SIZE,
  MAX_SMS_BATCH_SIZE,
  MAX_WHATSAPP_BATCH_SIZE,
  executeBatchItems,
  isValidLeadId,
  parseBatchRequestItems,
  resolveBatchIdempotencyKey,
} = require("../lib/outreach-batch");

test("batch caps are positive integers matching WhatsApp/SMS/Email limits", () => {
  assert.equal(MAX_WHATSAPP_BATCH_SIZE, 20);
  assert.equal(MAX_SMS_BATCH_SIZE, 50);
  assert.equal(MAX_EMAIL_BATCH_SIZE, 50);
});

test("isValidLeadId rejects empty values and slashes while accepting normal IDs", () => {
  assert.equal(isValidLeadId("lead_123"), true);
  assert.equal(isValidLeadId("   "), false);
  assert.equal(isValidLeadId("bad/lead"), false);
  assert.equal(isValidLeadId("x".repeat(1501)), false);
});

test("resolveBatchIdempotencyKey preserves valid keys and builds valid fallback keys", () => {
  assert.equal(
    resolveBatchIdempotencyKey("wa-lead_1-12345678", "wa", "lead_1"),
    "wa-lead_1-12345678",
  );
  const generated = resolveBatchIdempotencyKey("bad/key", "sms", "lead:one/two");
  assert.match(generated, /^[A-Za-z0-9._:-]{8,128}$/);
});

test("parseBatchRequestItems enforces limits and deduplicates duplicate lead IDs", () => {
  const tooMany = Array.from({ length: MAX_WHATSAPP_BATCH_SIZE + 1 }, (_, i) => ({
    leadId: `lead_${i}`,
    message: "Hello there",
  }));
  const overflow = parseBatchRequestItems({
    rawItems: tooMany,
    maxItems: MAX_WHATSAPP_BATCH_SIZE,
    channelLabel: "WhatsApp",
    normalizeItem: (raw) => ({
      ok: true,
      leadId: String(raw.leadId),
      value: raw,
    }),
  });
  assert.equal(overflow.ok, false);
  assert.equal(overflow.status, 400);

  const parsed = parseBatchRequestItems({
    rawItems: [
      { leadId: "lead_1", message: "Hi 1" },
      { leadId: "lead_1", message: "Hi duplicate" },
      { leadId: "bad/id", message: "Bad lead" },
      { leadId: "lead_2", message: "Hi 2" },
    ],
    maxItems: MAX_SMS_BATCH_SIZE,
    channelLabel: "SMS",
    normalizeItem: (raw) => {
      if (!isValidLeadId(raw.leadId)) {
        return { ok: false, leadId: String(raw.leadId || ""), error: "Invalid lead." };
      }
      return { ok: true, leadId: raw.leadId.trim(), value: raw };
    },
  });
  assert.equal(parsed.ok, true);
  assert.equal(parsed.data.validItems.length, 2);
  assert.equal(parsed.data.invalidResults.length, 2);
  assert.equal(parsed.data.invalidResults[0].result.code, "DUPLICATE_IN_BATCH");
  assert.equal(parsed.data.invalidResults[1].result.code, "INVALID_ITEM");
});

test("executeBatchItems preserves order, continues on per-lead errors, and stops on fatal quota errors", async () => {
  const parsed = parseBatchRequestItems({
    rawItems: [
      { leadId: "lead_a" },
      { leadId: "lead_b" },
      { leadId: "lead_c" },
      { leadId: "lead_d" },
      { leadId: "lead_e" },
    ],
    maxItems: 10,
    channelLabel: "SMS",
    normalizeItem: (raw) => ({ ok: true, leadId: raw.leadId, value: raw }),
  });
  assert.equal(parsed.ok, true);

  const executed = [];
  const results = await executeBatchItems({
    parsed: parsed.data,
    concurrency: 1,
    isFatalStop: (item) => item.status === 429,
    execute: async ({ leadId }) => {
      executed.push(leadId);
      if (leadId === "lead_b") {
        return { leadId, ok: false, status: 409, code: "ALREADY_SENT", error: "Already sent" };
      }
      if (leadId === "lead_c") {
        return { leadId, ok: false, status: 429, code: "DAILY_SMS_LIMIT_REACHED", error: "Daily cap hit" };
      }
      return { leadId, ok: true, status: 202 };
    },
    createSkippedResult: ({ leadId }, blocker) => ({
      leadId,
      ok: false,
      skipped: true,
      status: blocker.status,
      code: blocker.code,
      error: blocker.error,
    }),
    createFallbackResult: ({ leadId }) => ({
      leadId,
      ok: false,
      status: 500,
      error: "Unexpected missing outcome",
    }),
  });

  assert.deepEqual(executed, ["lead_a", "lead_b", "lead_c"]);
  assert.equal(results.length, 5);
  assert.equal(results[0].ok, true);
  assert.equal(results[1].status, 409);
  assert.equal(results[2].status, 429);
  assert.equal(results[3].skipped, true);
  assert.equal(results[3].code, "DAILY_SMS_LIMIT_REACHED");
  assert.equal(results[4].skipped, true);
});
