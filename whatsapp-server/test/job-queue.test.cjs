"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const {
  claimNextWhatsAppJob,
  completeWhatsAppJob,
  heartbeatWhatsAppJob,
  markWhatsAppDeliveryStarted,
  retryWhatsAppJob,
  whatsappJobId,
} = require("../job-queue");
const { FakeFirestore } = require("../../test/fake-firestore.cjs");

test("WhatsApp jobs are recovered by a replacement worker after restart", async () => {
  const db = new FakeFirestore();
  db.seed("whatsapp_send_jobs/job-1", {
    id: "job-1",
    userId: "alice",
    leadId: "lead-1",
    status: "running",
    attemptCount: 1,
    maxAttempts: 5,
    leaseId: "old-lease",
    leaseExpiresAt: new Date("2020-01-01T00:00:00.000Z"),
  });

  const recovered = await claimNextWhatsAppJob(db, "replacement-worker", new Date());
  assert.equal(recovered.id, "job-1");
  assert.equal(recovered.attemptCount, 2);
  assert.notEqual(recovered.leaseId, "old-lease");
});

test("a worker restart after delivery begins marks the job uncertain instead of resending", async () => {
  const db = new FakeFirestore();
  db.seed("users/alice", { contactDay: "2026-12-01", contactCount: 1 });
  db.seed("users/alice/savedLeads/lead-1", {
    purchasedAt: new Date(),
    contactInProgress: true,
    contactJobId: "job-2",
    contactStatus: "sending",
  });
  db.seed("whatsapp_send_jobs/job-2", {
    id: "job-2",
    userId: "alice",
    leadId: "lead-1",
    contactDay: "2026-12-01",
    status: "sending",
    attemptCount: 1,
    maxAttempts: 5,
    deliveryStartedAt: new Date("2026-12-01T10:00:00.000Z"),
    leaseId: "dead-worker",
    leaseExpiresAt: new Date("2020-01-01T00:00:00.000Z"),
  });

  const next = await claimNextWhatsAppJob(db, "replacement-worker", new Date());
  assert.equal(next, null);
  assert.equal(db.read("whatsapp_send_jobs/job-2").status, "uncertain");
  assert.equal(db.read("users/alice/savedLeads/lead-1").contactStatus, "uncertain");
  assert.equal(db.read("users/alice").contactCount, 1);
});

test("WhatsApp workers renew their lease and stale workers cannot extend it", async () => {
  const db = new FakeFirestore();
  const now = new Date("2026-12-01T10:00:00.000Z");
  db.seed("whatsapp_send_jobs/job-lease", {
    status: "running",
    leaseId: "active-lease",
    leaseExpiresAt: new Date(now.getTime() + 1000),
  });

  assert.equal(await heartbeatWhatsAppJob(db, {
    id: "job-lease",
    leaseId: "active-lease",
  }, now, 120000), true);
  assert.equal(
    db.read("whatsapp_send_jobs/job-lease").leaseExpiresAt.getTime(),
    now.getTime() + 120000,
  );
  assert.equal(await heartbeatWhatsAppJob(db, {
    id: "job-lease",
    leaseId: "stale-lease",
  }, now, 120000), false);
});

test("pre-delivery failures retry with durable backoff", async () => {
  const db = new FakeFirestore();
  db.seed("whatsapp_send_jobs/job-3", {
    id: "job-3",
    userId: "alice",
    status: "running",
    attemptCount: 1,
    maxAttempts: 5,
    leaseId: "lease-1",
  });
  const now = new Date();
  await retryWhatsAppJob(db, { id: "job-3", leaseId: "lease-1" }, new Error("session starting"), {
    retryable: true,
    now,
  });

  const stored = db.read("whatsapp_send_jobs/job-3");
  assert.equal(stored.status, "retrying");
  const delayMs = stored.nextAttemptAt.getTime() - now.getTime();
  assert.ok(delayMs >= 7500 && delayMs <= 12500, `expected jittered backoff in [7500, 12500], got ${delayMs}`);
  const reclaimed = await claimNextWhatsAppJob(db, "worker-restart", new Date(now.getTime() + 13000));
  assert.equal(reclaimed.id, "job-3");
  assert.equal(reclaimed.attemptCount, 2);
});

test("completed sends persist the sent state on the purchased lead", async () => {
  const db = new FakeFirestore();
  const now = new Date();
  db.seed("whatsapp_send_jobs/job-complete", {
    userId: "alice",
    leadId: "lead-1",
    status: "sending",
    leaseId: "active-lease",
  });
  db.seed("users/alice/savedLeads/lead-1", {
    purchasedAt: new Date(),
    contactInProgress: true,
    contactJobId: "job-complete",
    contactStatus: "sending",
  });

  assert.equal(await completeWhatsAppJob(db, {
    id: "job-complete",
    userId: "alice",
    leadId: "lead-1",
    leaseId: "active-lease",
  }, "message-1", now), true);
  const saved = db.read("users/alice/savedLeads/lead-1");
  assert.equal(saved.contactStatus, "sent");
  assert.equal(saved.contactInProgress, false);
  assert.equal(saved.contactedAt.getTime(), now.getTime());
  assert.equal(db.read("whatsapp_send_jobs/job-complete").status, "complete");
});

test("WhatsApp idempotency keys are stable and user-scoped", () => {
  assert.equal(whatsappJobId("alice", "request-123"), whatsappJobId("alice", "request-123"));
  assert.notEqual(whatsappJobId("alice", "request-123"), whatsappJobId("bob", "request-123"));
});
