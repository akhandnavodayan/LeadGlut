"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const { createWhatsAppLinkCoordinator } = require("../whatsapp-link-queue");
const { MAX_ACTIVE_WA_JOBS_PER_USER, enqueueWhatsAppJobMongo } = require("../job-queue");
const { MAX_ACTIVE_SMS_JOBS_PER_USER, enqueueGoogleMessagesJob } = require("../google-messages-queue");
const { MAX_ACTIVE_IG_JOBS_PER_USER, enqueueInstagramFollowJob } = require("../instagram-queue");

function createFakeMongoWithCount(seed = {}, forcedCounts = {}) {
  const collections = new Map();
  for (const [name, docs] of Object.entries(seed)) {
    const colMap = new Map();
    for (const [id, doc] of Object.entries(docs)) {
      colMap.set(id, { _id: id, ...structuredClone(doc) });
    }
    collections.set(name, colMap);
  }

  function matches(doc, filter = {}) {
    if (!doc) return false;
    for (const [key, cond] of Object.entries(filter)) {
      if (key === "$or") {
        if (!cond.some((sub) => matches(doc, sub))) return false;
        continue;
      }
      const val = doc[key];
      if (cond && typeof cond === "object" && !(cond instanceof Date) && !Array.isArray(cond)) {
        if ("$ne" in cond && val === cond.$ne) return false;
        if ("$in" in cond && !cond.$in.includes(val)) return false;
        if ("$lt" in cond && !(Number(val ?? 0) < cond.$lt)) return false;
        if ("$gt" in cond && !(Number(val ?? 0) > cond.$gt)) return false;
      } else if (val !== cond) {
        return false;
      }
    }
    return true;
  }

  function applyUpdate(doc, update) {
    const next = structuredClone(doc);
    if (Array.isArray(update)) {
      for (const stage of update) {
        if (stage.$set) {
          for (const [k, expr] of Object.entries(stage.$set)) {
            if (expr && typeof expr === "object" && "$add" in expr) {
              const condNode = expr.$add[0].$cond;
              const eqPair = condNode[0].$eq;
              const field = eqPair[0].slice(1);
              const expected = eqPair[1];
              const thenNode = expr.$add[0].$cond[1];
              const rawField = typeof thenNode === "string" ? thenNode : thenNode?.$ifNull?.[0] || "$contactCount";
              const countField = rawField.slice(1);
              const base = next[field] === expected ? Number(next[countField] ?? 0) : 0;
              next[k] = base + expr.$add[1];
            } else {
              next[k] = expr;
            }
          }
        }
      }
      return next;
    }
    if (update.$set) Object.assign(next, structuredClone(update.$set));
    if (update.$inc) {
      for (const [k, delta] of Object.entries(update.$inc)) {
        next[k] = Number(next[k] ?? 0) + delta;
      }
    }
    return next;
  }

  return {
    collection(name) {
      if (!collections.has(name)) collections.set(name, new Map());
      const colMap = collections.get(name);
      return {
        async countDocuments(filter = {}) {
          if (typeof forcedCounts[name] === "function") {
            return forcedCounts[name](filter, colMap);
          }
          let total = 0;
          for (const doc of colMap.values()) {
            if (matches(doc, filter)) total += 1;
          }
          return total;
        },
        async findOne(filter) {
          for (const doc of colMap.values()) {
            if (matches(doc, filter)) return structuredClone(doc);
          }
          return null;
        },
        async insertOne(doc) {
          colMap.set(doc._id, structuredClone(doc));
          return { insertedId: doc._id };
        },
        async updateOne(filter, update, options = {}) {
          for (const [id, doc] of colMap.entries()) {
            if (matches(doc, filter)) {
              const updated = applyUpdate(doc, update);
              colMap.set(id, updated);
              return { matchedCount: 1, modifiedCount: 1 };
            }
          }
          if (options.upsert && filter._id) {
            const created = applyUpdate({ _id: filter._id }, update);
            colMap.set(filter._id, created);
            return { matchedCount: 0, upsertedCount: 1 };
          }
          return { matchedCount: 0, modifiedCount: 0 };
        },
        async findOneAndUpdate(filter, update) {
          for (const [id, doc] of colMap.entries()) {
            if (matches(doc, filter)) {
              const updated = applyUpdate(doc, update);
              colMap.set(id, updated);
              return structuredClone(updated);
            }
          }
          return null;
        },
      };
    },
  };
}

test("createWhatsAppLinkCoordinator bounds active browsers, FIFO-queues excess users, and promotes on release", () => {
  const coordinator = createWhatsAppLinkCoordinator({
    maxActiveLinks: 2,
    maxQueueSize: 2,
    estimatedSlotSeconds: 15,
  });

  const s1 = coordinator.requestLinkSlot("user-1", { qrRequested: true });
  const s2 = coordinator.requestLinkSlot("user-2", { qrRequested: true });
  assert.equal(s1.granted, true);
  assert.equal(s2.granted, true);

  // Duplicate single-flight click from active user reuses active slot.
  const s1Dup = coordinator.requestLinkSlot("user-1", { qrRequested: true });
  assert.equal(s1Dup.granted, true);
  assert.equal(s1Dup.reused, true);

  // Excess users receive explicit FIFO queue position + wait estimate.
  const q1 = coordinator.requestLinkSlot("user-3", { qrRequested: true });
  assert.equal(q1.granted, false);
  assert.equal(q1.queued, true);
  assert.equal(q1.state, "queued");
  assert.equal(q1.queuePosition, 1);
  assert.equal(q1.estimatedWaitSec, 15);
  assert.match(q1.message, /#1/);

  // Re-polling by queued user keeps the same FIFO position without duplicating.
  const q1Poll = coordinator.requestLinkSlot("user-3", { qrRequested: true });
  assert.equal(q1Poll.queuePosition, 1);
  assert.equal(q1Poll.queueLength, 1);

  const q2 = coordinator.requestLinkSlot("user-4", { qrRequested: true });
  assert.equal(q2.queued, true);
  assert.equal(q2.queuePosition, 2);
  assert.equal(q2.estimatedWaitSec, 30);

  // Full waiting queue returns HTTP 429 + Retry-After metadata.
  const rejected = coordinator.requestLinkSlot("user-5", { qrRequested: true });
  assert.equal(rejected.rejected, true);
  assert.equal(rejected.status, 429);
  assert.equal(rejected.retryAfterSec, 30);
  assert.equal(rejected.code, "WHATSAPP_LINK_QUEUE_FULL");

  // Releasing user-1 promotes user-3 and moves user-4 to #1.
  const promoted = coordinator.releaseLinkSlot("user-1");
  assert.equal(promoted.uid, "user-3");
  const q2After = coordinator.getQueueStatus("user-4");
  assert.equal(q2After.queuePosition, 1);
});

test("WhatsApp, SMS, and Instagram Mongo queues enforce per-user active caps and return queued metadata", async () => {
  const now = new Date("2026-12-30T10:00:00.000Z");

  // 1. WhatsApp queue metadata + per-user isolation + 429 cap
  const waDb = createFakeMongoWithCount(
    {
      wallet_accounts: { alice: { _id: "alice" } },
      whatsapp_sessions: { alice: { _id: "alice", linked: true } },
      saved_leads: {
        "alice:lead-1": { purchasedAt: now, phone: "9876543210" },
        "alice:lead-over": { purchasedAt: now, phone: "9876543211" },
      },
    },
    {
      whatsapp_send_jobs: (filter) => {
        if (filter.userId === "alice-full") return MAX_ACTIVE_WA_JOBS_PER_USER;
        return 0;
      },
    },
  );
  const waQueued = await enqueueWhatsAppJobMongo(waDb, {
    userId: "alice",
    leadId: "lead-1",
    message: "Hello clinic",
    idempotencyKey: "wa-1-key",
    now,
    normalizeNumber: (v) => String(v || "").replace(/\D/g, ""),
  });
  assert.equal(waQueued.queued, true);
  assert.equal(waQueued.queuePosition, 1);
  assert.equal(waQueued.maxActivePerUser, MAX_ACTIVE_WA_JOBS_PER_USER);
  assert.match(waQueued.message, /WhatsApp send queue/);

  const waFullDb = createFakeMongoWithCount(
    {
      wallet_accounts: { "alice-full": { _id: "alice-full" } },
      whatsapp_sessions: { "alice-full": { _id: "alice-full", linked: true } },
      saved_leads: { "alice-full:lead-1": { purchasedAt: now, phone: "9876543210" } },
    },
    {
      whatsapp_send_jobs: () => MAX_ACTIVE_WA_JOBS_PER_USER,
    },
  );
  await assert.rejects(
    () =>
      enqueueWhatsAppJobMongo(waFullDb, {
        userId: "alice-full",
        leadId: "lead-1",
        message: "Overflow",
        idempotencyKey: "wa-full-key",
        now,
        normalizeNumber: (v) => String(v || "").replace(/\D/g, ""),
      }),
    (err) => err.status === 429 && err.code === "USER_QUEUE_FULL" && err.retryAfterSec === 30,
  );

  // 2. SMS Google Messages queue metadata + 429 cap
  const smsDb = createFakeMongoWithCount(
    {
      google_messages_sessions: { alice: { _id: "alice", linked: true } },
      wallet_accounts: { alice: { _id: "alice", smsCount: 0 } },
      saved_leads: { "alice:lead-2": { purchasedAt: now, phone: "+919876543210" } },
    },
    {
      google_messages_jobs: (filter) => (filter.userId === "alice-full" ? MAX_ACTIVE_SMS_JOBS_PER_USER : 2),
    },
  );
  const smsQueued = await enqueueGoogleMessagesJob(smsDb, {
    userId: "alice",
    leadId: "lead-2",
    to: "+919876543210",
    message: "Hello SMS",
    idempotencyKey: "sms-1-key",
    now,
  });
  assert.equal(smsQueued.queued, true);
  assert.equal(smsQueued.queuePosition, 3);
  assert.equal(smsQueued.maxActivePerUser, MAX_ACTIVE_SMS_JOBS_PER_USER);
  assert.match(smsQueued.message, /SMS send queue/);

  const smsFullDb = createFakeMongoWithCount(
    {
      google_messages_sessions: { "alice-full": { _id: "alice-full", linked: true } },
      wallet_accounts: { "alice-full": { _id: "alice-full", smsCount: 0 } },
      saved_leads: { "alice-full:lead-2": { purchasedAt: now, phone: "+919876543210" } },
    },
    {
      google_messages_jobs: () => MAX_ACTIVE_SMS_JOBS_PER_USER,
    },
  );
  await assert.rejects(
    () =>
      enqueueGoogleMessagesJob(smsFullDb, {
        userId: "alice-full",
        leadId: "lead-2",
        to: "+919876543210",
        message: "Overflow SMS",
        idempotencyKey: "sms-full-key",
        now,
      }),
    (err) => err.status === 429 && err.code === "USER_QUEUE_FULL" && err.retryAfterSec === 30,
  );

  // 3. Instagram Mongo queue metadata + 429 cap
  const igDb = createFakeMongoWithCount(
    {
      wallet_accounts: { alice: { _id: "alice", instagramFollowCount: 0 } },
      saved_leads: { "alice:lead-3": { purchasedAt: now, instagram: "@clinic3" } },
    },
    {
      instagram_follow_jobs: () => 1,
    },
  );
  const igQueued = await enqueueInstagramFollowJob(null, {
    userId: "alice",
    leadId: "lead-3",
    targetHandle: "clinic3",
    targetUrl: "https://www.instagram.com/clinic3/",
    idempotencyKey: "ig-1-key",
    now,
    mongoDb: igDb,
  });
  assert.equal(igQueued.queued, true);
  assert.equal(igQueued.queuePosition, 2);
  assert.equal(igQueued.maxActivePerUser, MAX_ACTIVE_IG_JOBS_PER_USER);
  assert.match(igQueued.message, /Instagram follow queue/);

  const igFullDb = createFakeMongoWithCount(
    {
      wallet_accounts: { "alice-full": { _id: "alice-full", instagramFollowCount: 0 } },
      saved_leads: { "alice-full:lead-3": { purchasedAt: now, instagram: "@clinic3" } },
    },
    {
      instagram_follow_jobs: () => MAX_ACTIVE_IG_JOBS_PER_USER,
    },
  );
  await assert.rejects(
    () =>
      enqueueInstagramFollowJob(null, {
        userId: "alice-full",
        leadId: "lead-3",
        targetHandle: "clinic3",
        targetUrl: "https://www.instagram.com/clinic3/",
        idempotencyKey: "ig-full-key",
        now,
        mongoDb: igFullDb,
      }),
    (err) => err.status === 429 && err.code === "USER_QUEUE_FULL" && err.retryAfterSec === 30,
  );
});
