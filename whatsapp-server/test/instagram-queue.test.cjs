"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const {
  DAILY_INSTAGRAM_FOLLOW_LIMIT,
  claimNextInstagramFollowJob,
  completeInstagramFollowJob,
  enqueueInstagramFollowJob,
  retryOrFailInstagramFollowJob,
} = require("../instagram-queue");
const { FakeFirestore } = require("../../test/fake-firestore.cjs");

test("Instagram follow queue processes leads one-by-one and enforces the cooldown gap between follows", async () => {
  const db = new FakeFirestore();
  const t0 = new Date("2026-12-07T08:00:00.000Z");

  db.seed("users/alice", { uid: "alice" });
  db.seed("users/alice/savedLeads/lead-1", { purchasedAt: t0, instagram: "https://instagram.com/clinic1/" });
  db.seed("users/alice/savedLeads/lead-2", { purchasedAt: new Date(t0.getTime() + 100), instagram: "@clinic2" });

  const q1 = await enqueueInstagramFollowJob(db, {
    userId: "alice",
    leadId: "lead-1",
    targetHandle: "clinic1",
    targetUrl: "https://www.instagram.com/clinic1/",
    idempotencyKey: "ig-lead-1",
    now: t0,
  });
  const q2 = await enqueueInstagramFollowJob(db, {
    userId: "alice",
    leadId: "lead-2",
    targetHandle: "clinic2",
    targetUrl: "https://www.instagram.com/clinic2/",
    idempotencyKey: "ig-lead-2",
    now: new Date(t0.getTime() + 200),
  });

  assert.equal(q1.status, "queued");
  assert.equal(q1.usedToday, 1);
  assert.equal(q2.status, "queued");
  assert.equal(q2.usedToday, 2);

  // First job claims immediately.
  const firstClaim = await claimNextInstagramFollowJob(db, "worker-1", new Date(t0.getTime() + 500));
  assert.equal(firstClaim.job.leadId, "lead-1");

  // While first job is running for Alice, second job must wait (strictly sequential per user).
  const whileRunning = await claimNextInstagramFollowJob(db, "worker-1", new Date(t0.getTime() + 600));
  assert.equal(whileRunning.job, null);

  // Complete first job with a 60s time gap.
  const doneTime = new Date(t0.getTime() + 2000);
  await completeInstagramFollowJob(db, firstClaim.job, {
    followState: "followed",
    targetHandle: "clinic1",
  }, { now: doneTime, delayMs: 60_000 });

  assert.equal(db.read("users/alice/savedLeads/lead-1").instagramStatus, "followed");

  // 20s later: second job is still paused waiting for the remaining ~40s time gap!
  const duringGap = await claimNextInstagramFollowJob(db, "worker-1", new Date(doneTime.getTime() + 20_000));
  assert.equal(duringGap.job, null);
  assert.equal(duringGap.nextWaitMs, 40_000);

  // After the 60s gap elapses: second job claims cleanly!
  const afterGap = await claimNextInstagramFollowJob(db, "worker-1", new Date(doneTime.getTime() + 60_500));
  assert.equal(afterGap.job.leadId, "lead-2");
});

test("Instagram follow queue enforces the 30/day limit and refunds slot on terminal failure", async () => {
  const db = new FakeFirestore();
  const now = new Date("2026-12-07T09:00:00.000Z");
  const day = now.toISOString().slice(0, 10);

  db.seed("users/bob", {
    uid: "bob",
    instagramFollowDay: day,
    instagramFollowCount: DAILY_INSTAGRAM_FOLLOW_LIMIT - 1,
  });
  db.seed("users/bob/savedLeads/lead-30", { purchasedAt: now, instagram: "@lead30" });
  db.seed("users/bob/savedLeads/lead-31", { purchasedAt: now, instagram: "@lead31" });

  // 30th follow succeeds in queueing.
  const queued = await enqueueInstagramFollowJob(db, {
    userId: "bob",
    leadId: "lead-30",
    targetHandle: "lead30",
    targetUrl: "https://www.instagram.com/lead30/",
    idempotencyKey: "ig-30",
    now,
  });
  assert.equal(queued.usedToday, 30);

  // 31st follow on the same day is rejected with HTTP 429.
  await assert.rejects(
    () =>
      enqueueInstagramFollowJob(db, {
        userId: "bob",
        leadId: "lead-31",
        targetHandle: "lead31",
        targetUrl: "https://www.instagram.com/lead31/",
        idempotencyKey: "ig-31",
        now,
      }),
    (err) => err.status === 429 && /limit of 30/i.test(err.message),
  );

  // If the 30th job fails non-retryably, quota slot is released back to 29.
  const claim = await claimNextInstagramFollowJob(db, "worker-1", new Date(now.getTime() + 100));
  await retryOrFailInstagramFollowJob(db, claim.job, new Error("Profile not found."), {
    retryable: false,
    now: new Date(now.getTime() + 200),
  });

  assert.equal(db.read("users/bob").instagramFollowCount, 29);
  assert.equal(db.read("users/bob/savedLeads/lead-30").instagramStatus, "failed");
});
