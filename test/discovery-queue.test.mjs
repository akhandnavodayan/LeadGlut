import assert from "node:assert/strict";
import test from "node:test";
import { claimNextDiscoveryJob, discoveryJobId, retryDiscoveryJob } from "../workers/discovery-queue.mjs";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { FakeFirestore } = require("./fake-firestore.cjs");

test("discovery idempotency keys generate stable user-scoped job IDs", () => {
  assert.equal(discoveryJobId("user-a", "request-123"), discoveryJobId("user-a", "request-123"));
  assert.notEqual(discoveryJobId("user-a", "request-123"), discoveryJobId("user-b", "request-123"));
});

test("a new worker reclaims a job with an expired lease after restart", async () => {
  const db = new FakeFirestore();
  db.seed("discoveryJobs/job-1", {
    status: "running",
    userId: "alice",
    attemptCount: 1,
    maxAttempts: 5,
    leaseId: "old-worker-lease",
    leaseExpiresAt: new Date("2020-01-01T00:00:00.000Z"),
  });

  const reclaimed = await claimNextDiscoveryJob(db, "worker-after-restart", new Date());
  assert.equal(reclaimed.id, "job-1");
  assert.equal(reclaimed.attemptCount, 2);
  assert.notEqual(reclaimed.leaseId, "old-worker-lease");
  assert.equal(db.read("discoveryJobs/job-1").status, "running");
});

test("failed discovery jobs retain durable retry status and backoff", async () => {
  const db = new FakeFirestore();
  db.seed("discoveryJobs/job-2", {
    status: "running",
    userId: "alice",
    attemptCount: 1,
    maxAttempts: 5,
    leaseId: "lease-1",
  });
  const now = new Date();
  const job = { id: "job-2", leaseId: "lease-1" };

  await retryDiscoveryJob(db, job, job.leaseId, new Error("temporary scrape failure"), now);
  const stored = db.read("discoveryJobs/job-2");
  assert.equal(stored.status, "retrying");
  assert.equal(stored.error, "temporary scrape failure");
  assert.equal(stored.nextAttemptAt.getTime(), now.getTime() + 10000);
});
