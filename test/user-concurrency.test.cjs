"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const {
  acquireUserChannelSlot,
  clearUserChannelSlots,
} = require("../lib/user-concurrency.js");

test("acquireUserChannelSlot enforces per-user per-channel cap, isolates users/channels, and releases idempotently", () => {
  clearUserChannelSlots();

  const aliceWa1 = acquireUserChannelSlot("alice", "whatsapp", 1);
  assert.equal(aliceWa1.acquired, true);
  assert.equal(aliceWa1.activeCount, 1);

  // Concurrent second submission for same user + channel is blocked with Retry-After hint.
  const aliceWa2 = acquireUserChannelSlot("alice", "whatsapp", 1);
  assert.equal(aliceWa2.acquired, false);
  assert.equal(aliceWa2.retryAfterSec, 3);

  // Different channel for same user OR same channel for different user is NOT blocked.
  const aliceSms = acquireUserChannelSlot("alice", "sms", 1);
  const bobWa = acquireUserChannelSlot("bob", "whatsapp", 1);
  assert.equal(aliceSms.acquired, true);
  assert.equal(bobWa.acquired, true);

  // Releasing once (and calling release twice idempotently) opens slot cleanly without underflow.
  aliceWa1.release();
  aliceWa1.release();
  const aliceWa3 = acquireUserChannelSlot("alice", "whatsapp", 1);
  assert.equal(aliceWa3.acquired, true);
  assert.equal(aliceWa3.activeCount, 1);

  aliceSms.release();
  bobWa.release();
  aliceWa3.release();
});

test("outreach and WhatsApp linking routes enforce per-user channel guards and forward Retry-After on 429", () => {
  const routes = [
    "app/api/whatsapp/send/route.ts",
    "app/api/sms/send/route.ts",
    "app/api/instagram/follow/route.ts",
  ];
  for (const rel of routes) {
    const src = fs.readFileSync(path.join(__dirname, "..", rel), "utf8");
    assert.match(src, /acquireUserChannelSlot/, `${rel} must guard per-user channel submissions`);
    assert.match(src, /CHANNEL_BUSY/, `${rel} must return CHANNEL_BUSY code on overlap`);
    assert.match(src, /Retry-After/, `${rel} must set Retry-After header on 429`);
  }

  const statusSrc = fs.readFileSync(
    path.join(__dirname, "..", "app/api/whatsapp/status/route.ts"),
    "utf8",
  );
  assert.match(statusSrc, /Retry-After/, "whatsapp/status route must propagate 429 Retry-After");
});
