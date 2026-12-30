"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const {
  computeTargetWorkerCount,
  resolveWorkerBounds,
} = require("../workers/queue-scaler");
const { createRealtimeBus } = require("../lib/realtime-bus");
const {
  archiveColdOutreachHistory,
  restoreArchivedOutreach,
} = require("../lib/archive-store");
const { assertMongoRlsCoverage, getCollectionRlsPolicy } = require("../lib/mongo-rls");

test("worker queue scaler adds workers after 1 min backlog wait, enforces max ceiling, and scales down slowly", () => {
  const bounds = resolveWorkerBounds({ minWorkers: 1, maxWorkers: 4 });
  assert.equal(bounds.minWorkers, 1);
  assert.equal(bounds.maxWorkers, 4);

  // Under 60s wait: stays at minWorkers even with backlog
  const premature = computeTargetWorkerCount({
    queuedCount: 5,
    oldestQueuedAgeMs: 40_000,
    currentWorkers: 1,
    freeMemMb: 600,
  });
  assert.equal(premature.targetWorkers, 1);
  assert.equal(premature.scaledDirection, "hold");

  // >= 60s wait: scales up aggressively within maxWorkers & RAM safety limit
  const step1 = computeTargetWorkerCount({
    queuedCount: 12,
    oldestQueuedAgeMs: 65_000,
    currentWorkers: 1,
    maxWorkers: 4,
    freeMemMb: 600,
  });
  assert.equal(step1.targetWorkers, 2);
  assert.equal(step1.scaledDirection, "up");

  // Large backlog >= 2x wait ceiling still respects maxWorkers=4
  const capped = computeTargetWorkerCount({
    queuedCount: 50,
    oldestQueuedAgeMs: 180_000,
    currentWorkers: 3,
    maxWorkers: 4,
    freeMemMb: 600,
  });
  assert.equal(capped.targetWorkers, 4);

  // Low free VM RAM prevents scale-up and steps down safely
  const lowRam = computeTargetWorkerCount({
    queuedCount: 10,
    oldestQueuedAgeMs: 120_000,
    currentWorkers: 3,
    maxWorkers: 4,
    freeMemMb: 120,
    minFreeMemMb: 180,
  });
  assert.equal(lowRam.targetWorkers, 2);
  assert.equal(lowRam.scaledDirection, "down");

  // Empty queue removes only 1 worker at a time and respects cooldown
  const now = 1_000_000;
  const slowDown1 = computeTargetWorkerCount({
    queuedCount: 0,
    oldestQueuedAgeMs: 0,
    currentWorkers: 4,
    freeMemMb: 600,
    lastScaleDownAtMs: 0,
    nowMs: now,
    scaleDownCooldownMs: 120_000,
  });
  assert.equal(slowDown1.targetWorkers, 3);
  assert.equal(slowDown1.scaledDirection, "down");

  // During cooldown window, does not drop another worker yet
  const cooldownHold = computeTargetWorkerCount({
    queuedCount: 0,
    oldestQueuedAgeMs: 0,
    currentWorkers: 3,
    freeMemMb: 600,
    lastScaleDownAtMs: now,
    nowMs: now + 30_000,
    scaleDownCooldownMs: 120_000,
  });
  assert.equal(cooldownHold.targetWorkers, 3);
  assert.equal(cooldownHold.scaledDirection, "hold");

  // After cooldown elapses, drops 1 more toward minWorkers
  const slowDown2 = computeTargetWorkerCount({
    queuedCount: 0,
    oldestQueuedAgeMs: 0,
    currentWorkers: 3,
    freeMemMb: 600,
    lastScaleDownAtMs: now,
    nowMs: now + 125_000,
    scaleDownCooldownMs: 120_000,
  });
  assert.equal(slowDown2.targetWorkers, 2);
  assert.equal(slowDown2.scaledDirection, "down");
});

test("realtime bus delivers cross-process Redis pubsub events cleanly with in-memory fallback and unsubscribe cleanup", async () => {
  // Shared in-memory Redis pub/sub broker across two separate worker/web processes
  const brokerSubs = new Map();
  const makeFakeRedis = () => {
    const handlers = new Map();
    const client = {
      status: "ready",
      on(ev, fn) {
        if (!handlers.has(ev)) handlers.set(ev, new Set());
        handlers.get(ev).add(fn);
      },
      async subscribe(ch) {
        if (!brokerSubs.has(ch)) brokerSubs.set(ch, new Set());
        brokerSubs.get(ch).add(client);
        return 1;
      },
      async unsubscribe(ch) {
        brokerSubs.get(ch)?.delete(client);
        return 1;
      },
      async publish(ch, payload) {
        for (const target of brokerSubs.get(ch) || []) {
          for (const fn of target._messageHandlers()) {
            fn(ch, payload);
          }
        }
        return 1;
      },
      disconnect() {},
      _messageHandlers() {
        return [...(handlers.get("message") || [])];
      },
    };
    return client;
  };

  const webProcessBus = createRealtimeBus({
    originId: "web-proc-1",
    redisUrl: "redis://127.0.0.1:6379",
    createRedisClient: makeFakeRedis,
  });
  const workerProcessBus = createRealtimeBus({
    originId: "worker-proc-2",
    redisUrl: "redis://127.0.0.1:6379",
    createRedisClient: makeFakeRedis,
  });

  const ownerAReceived = [];
  const ownerBReceived = [];
  const unsubA = webProcessBus.subscribeWorkspaceEvents("owner-a", (msg) => ownerAReceived.push(msg));
  const unsubB = webProcessBus.subscribeWorkspaceEvents("owner-b", (msg) => ownerBReceived.push(msg));
  await webProcessBus.ensureSubscriberConnected();

  await workerProcessBus.publishWorkspaceEvent("owner-a", "discovery_job", {
    id: "job-42",
    status: "complete",
    saved: 15,
  });

  assert.equal(ownerAReceived.length, 1);
  assert.equal(ownerAReceived[0].event, "discovery_job");
  assert.equal(ownerAReceived[0].data.saved, 15);
  assert.equal(ownerAReceived[0].crossProcess, true);
  assert.equal(ownerBReceived.length, 0);

  unsubA();
  unsubB();
  assert.equal(webProcessBus.listenerCountForOwner("owner-a"), 0);
  await webProcessBus.close();
  await workerProcessBus.close();

  // Zero-Redis fallback works in-process
  const localBus = createRealtimeBus({ redisUrl: "" });
  const localEvents = [];
  const unsubLocal = localBus.subscribeWorkspaceEvents("owner-c", (msg) => localEvents.push(msg));
  await localBus.publishWorkspaceEvent("owner-c", "leads_updated", { version: 3 });
  assert.equal(localEvents.length, 1);
  assert.equal(localEvents[0].crossProcess, false);
  unsubLocal();
  await localBus.close();
});

function createMemoryArchiveCollection(seedDocs = []) {
  const store = new Map(seedDocs.map((d) => [d._id, { ...d }]));
  return {
    store,
    matchesFilter(doc, filter = {}) {
      for (const [k, v] of Object.entries(filter)) {
        if (k === "_id" && v && typeof v === "object" && Array.isArray(v.$in)) {
          if (!v.$in.includes(doc._id)) return false;
        } else if (k === "createdAt" && v && typeof v === "object" && v.$lt instanceof Date) {
          if (!(new Date(doc.createdAt) < v.$lt)) return false;
        } else if (doc[k] !== v) {
          return false;
        }
      }
      return true;
    },
    async countDocuments(filter) {
      return [...store.values()].filter((d) => this.matchesFilter(d, filter)).length;
    },
    find(filter) {
      let rows = [...store.values()].filter((d) => this.matchesFilter(d, filter)).map((d) => ({ ...d }));
      return {
        sort(spec = {}) {
          const [field, dir] = Object.entries(spec)[0] || [];
          if (field) {
            rows.sort((a, b) => (new Date(a[field]).getTime() - new Date(b[field]).getTime()) * dir);
          }
          return this;
        },
        limit(n) {
          rows = rows.slice(0, n);
          return this;
        },
        async toArray() {
          return rows;
        },
      };
    },
    async bulkWrite(ops) {
      for (const op of ops) {
        const id = op.updateOne.filter._id;
        store.set(id, { ...op.updateOne.update.$set });
      }
      return { ok: 1 };
    },
    async deleteMany(filter) {
      let deletedCount = 0;
      for (const [id, doc] of store.entries()) {
        if (this.matchesFilter(doc, filter)) {
          store.delete(id);
          deletedCount += 1;
        }
      }
      return { deletedCount };
    },
  };
}

test("cold outreach archival moves >90d rows safely, preserves recent rows, restores per tenant, and has RLS policy", async () => {
  const now = new Date("2026-12-30T00:00:00Z");
  const dayMs = 86_400_000;

  const liveCol = createMemoryArchiveCollection([
    { _id: "h-old-a1", userId: "owner-a", leadId: "l-1", channel: "whatsapp", createdAt: new Date(now.getTime() - 120 * dayMs) },
    { _id: "h-old-b1", userId: "owner-b", leadId: "l-2", channel: "sms", createdAt: new Date(now.getTime() - 105 * dayMs) },
    { _id: "h-fresh-a", userId: "owner-a", leadId: "l-3", channel: "email", createdAt: new Date(now.getTime() - 10 * dayMs) },
  ]);
  const archiveCol = createMemoryArchiveCollection([]);

  // Dry-run finds both old records but leaves collections untouched
  const drySummary = await archiveColdOutreachHistory({
    liveCol,
    archiveCol,
    cutoffDays: 90,
    dryRun: true,
    now,
  });
  assert.equal(drySummary.dryRun, true);
  assert.equal(drySummary.candidateCount, 2);
  assert.equal(liveCol.store.size, 3);
  assert.equal(archiveCol.store.size, 0);

  // Live archival moves only >90d rows and keeps fresh 10d row hot
  const archiveRes = await archiveColdOutreachHistory({
    liveCol,
    archiveCol,
    cutoffDays: 90,
    batchSize: 10,
    dryRun: false,
    now,
  });
  assert.equal(archiveRes.archivedCount, 2);
  assert.equal(liveCol.store.size, 1);
  assert.ok(liveCol.store.has("h-fresh-a"));
  assert.equal(archiveCol.store.size, 2);
  assert.ok(archiveCol.store.get("h-old-a1").archivedAt instanceof Date);

  // Restore missing userId throws; tenant-scoped restore restores only owner-a
  await assert.rejects(() => restoreArchivedOutreach({ archiveCol, liveCol, userId: "" }), /userId is required/i);
  const restoreRes = await restoreArchivedOutreach({
    archiveCol,
    liveCol,
    userId: "owner-a",
    now,
  });
  assert.equal(restoreRes.restoredCount, 1);
  assert.equal(liveCol.store.size, 2);
  assert.ok(liveCol.store.has("h-old-a1"));
  assert.equal(archiveCol.store.size, 1);
  assert.ok(archiveCol.store.has("h-old-b1"));

  // Verify RLS coverage for outreach_history_archive
  assert.doesNotThrow(() => assertMongoRlsCoverage(["outreach_history_archive"]));
  assert.equal(getCollectionRlsPolicy("outreach_history_archive").mode, "owner");
});
