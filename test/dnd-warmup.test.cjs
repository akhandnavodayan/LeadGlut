"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const {
  createUnsubscribeToken,
  isContactDndBlocked,
  isOptOutMessageText,
  listWorkspaceDnd,
  recordWorkspaceDnd,
  removeWorkspaceDnd,
  verifyUnsubscribeToken,
} = require("../lib/dnd-store");
const { computeChannelWarmupLimit } = require("../lib/warmup-pacing");
const { FakeFirestore } = require("./fake-firestore.cjs");

test("isOptOutMessageText catches English and Hinglish opt-out phrases accurately", () => {
  assert.equal(isOptOutMessageText("STOP"), true);
  assert.equal(isOptOutMessageText("Please unsubscribe me from this list"), true);
  assert.equal(isOptOutMessageText("Not interested"), true);
  assert.equal(isOptOutMessageText("bhai mat bhejo message"), true);
  assert.equal(isOptOutMessageText("Band karo"), true);
  assert.equal(isOptOutMessageText("Yes send demo link"), false);
  assert.equal(isOptOutMessageText("Price kya hai sir?"), false);
});

test("signed unsubscribe tokens verify strictly and fail on tampering", () => {
  const token = createUnsubscribeToken(
    { userId: "alice", email: "Buyer@Clinic.in", leadId: "lead-9" },
    { MEDIA_SIGNING_SECRET: "unit-test-signing-secret-value-123456" },
  );
  assert.ok(token);
  const verified = verifyUnsubscribeToken(token, {
    MEDIA_SIGNING_SECRET: "unit-test-signing-secret-value-123456",
  });
  assert.deepEqual(verified, {
    userId: "alice",
    email: "buyer@clinic.in",
    leadId: "lead-9",
  });
  assert.equal(
    verifyUnsubscribeToken(`${token}x`, {
      MEDIA_SIGNING_SECRET: "unit-test-signing-secret-value-123456",
    }),
    null,
  );
});

test("DND blocklist suppresses matching phone/email/IG per workspace and supports removal", async () => {
  const db = new FakeFirestore();
  const res = await recordWorkspaceDnd({
    db,
    userId: "alice",
    phone: "+91 98765 43210",
    email: "Owner@Clinic.com",
    instagram: "https://instagram.com/clinic_care/",
    leadId: "lead-1",
    reason: "reply_opt_out",
    source: "whatsapp_reply",
  });
  assert.equal(res.recorded, 3);

  // Blocks matching phone even with different formatting, while keeping Bob isolated.
  const aliceCheck = await isContactDndBlocked({
    db,
    userId: "alice",
    phone: "9876543210",
  });
  assert.equal(aliceCheck.blocked, true);

  const bobCheck = await isContactDndBlocked({
    db,
    userId: "bob",
    phone: "9876543210",
  });
  assert.equal(bobCheck.blocked, false);

  const list = await listWorkspaceDnd({ db, userId: "alice" });
  assert.equal(list.length, 3);

  await removeWorkspaceDnd({
    db,
    userId: "alice",
    contactKey: "phone:9876543210",
    leadId: "lead-1",
  });
  const afterRemove = await isContactDndBlocked({
    db,
    userId: "alice",
    phone: "9876543210",
  });
  assert.equal(afterRemove.blocked, false);
});

test("computeChannelWarmupLimit ramps new WhatsApp & SMS sessions and honors aged bypass", () => {
  const now = new Date("2026-12-30T12:00:00.000Z");
  const day1 = new Date("2026-12-30T01:00:00.000Z");
  const day4 = new Date("2026-12-27T01:00:00.000Z");
  const day7 = new Date("2026-12-23T01:00:00.000Z");

  assert.equal(computeChannelWarmupLimit({ channel: "whatsapp", linkedAt: day1, now }).effectiveLimit, 8);
  assert.equal(computeChannelWarmupLimit({ channel: "whatsapp", linkedAt: day4, now }).effectiveLimit, 14);
  assert.equal(computeChannelWarmupLimit({ channel: "whatsapp", linkedAt: day7, now }).effectiveLimit, 20);
  assert.equal(
    computeChannelWarmupLimit({ channel: "whatsapp", linkedAt: day1, warmupEnabled: false, now }).effectiveLimit,
    20,
  );

  assert.equal(computeChannelWarmupLimit({ channel: "sms", linkedAt: day1, now }).effectiveLimit, 25);
  assert.equal(computeChannelWarmupLimit({ channel: "sms", linkedAt: day4, now }).effectiveLimit, 55);
  assert.equal(computeChannelWarmupLimit({ channel: "sms", linkedAt: day7, now }).effectiveLimit, 100);
});
