"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const { recordIncomingWhatsAppReply } = require("../followups-service");
const { enqueueWhatsAppJobMongo } = require("../job-queue");
const { enqueueGoogleMessagesJob } = require("../google-messages-queue");

function createFakeMongo(seed = {}) {
  const collections = new Map();
  for (const [name, docs] of Object.entries(seed)) {
    const colMap = new Map();
    for (const [id, doc] of Object.entries(docs)) {
      colMap.set(id, { _id: id, ...structuredClone(doc) });
    }
    collections.set(name, colMap);
  }
  function matches(doc, filter = {}) {
    for (const [k, cond] of Object.entries(filter)) {
      if (k === "$or") {
        if (!cond.some((c) => matches(doc, c))) return false;
        continue;
      }
      const val = doc[k];
      if (cond && typeof cond === "object" && !(cond instanceof Date) && !Array.isArray(cond)) {
        if ("$ne" in cond && val === cond.$ne) return false;
        if ("$in" in cond && !cond.$in.includes(val)) return false;
        if ("$lt" in cond && !(Number(val ?? 0) < cond.$lt)) return false;
        if ("$exists" in cond && Boolean(k in doc) !== cond.$exists) return false;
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
              const field = condNode[0].$eq[0].slice(1);
              const expected = condNode[0].$eq[1];
              const thenNode = condNode[1];
              const countField = (typeof thenNode === "string" ? thenNode : thenNode.$ifNull[0]).slice(1);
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
    return next;
  }
  return {
    collection(name) {
      if (!collections.has(name)) collections.set(name, new Map());
      const colMap = collections.get(name);
      return {
        async findOne(filter) {
          for (const doc of colMap.values()) {
            if (matches(doc, filter)) return structuredClone(doc);
          }
          return null;
        },
        find(filter) {
          const matched = [];
          for (const doc of colMap.values()) {
            if (matches(doc, filter)) matched.push(structuredClone(doc));
          }
          return {
            project: () => ({ limit: (n) => ({ toArray: async () => matched.slice(0, n) }) }),
            limit: (n) => ({ toArray: async () => matched.slice(0, n) }),
          };
        },
        async insertOne(doc) {
          const id = doc._id || `doc_${colMap.size + 1}`;
          colMap.set(id, { _id: id, ...structuredClone(doc) });
          return { insertedId: id };
        },
        async updateOne(filter, update, options = {}) {
          for (const [id, doc] of colMap.entries()) {
            if (matches(doc, filter)) {
              colMap.set(id, applyUpdate(doc, update));
              return { matchedCount: 1, modifiedCount: 1 };
            }
          }
          if (options.upsert) {
            const id = filter._id || `up_${colMap.size + 1}`;
            const created = applyUpdate({ _id: id, ...(update.$setOnInsert || {}) }, update);
            colMap.set(id, created);
            return { matchedCount: 0, upsertedCount: 1 };
          }
          return { matchedCount: 0, modifiedCount: 0 };
        },
        async updateMany(filter, update) {
          let modifiedCount = 0;
          for (const [id, doc] of colMap.entries()) {
            if (matches(doc, filter)) {
              colMap.set(id, applyUpdate(doc, update));
              modifiedCount += 1;
            }
          }
          return { modifiedCount };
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

test("incoming STOP WhatsApp reply records workspace DND, marks lead not_interested, and stops sequences", async () => {
  const now = new Date("2026-12-30T10:00:00.000Z");
  const mongoDb = createFakeMongo({
    saved_leads: {
      "alice:lead-1": { userId: "alice", leadId: "lead-1", phone: "+919876543210", crmStage: "contacted", purchasedAt: now },
    },
    outreach_sequences: {
      "alice:lead-1": { userId: "alice", leadId: "lead-1", status: "active" },
    },
  });

  const outcome = await recordIncomingWhatsAppReply(
    mongoDb,
    null,
    "alice",
    { from: "919876543210@c.us", body: "STOP messaging me", fromMe: false, isStatus: false },
    now,
  );
  assert.equal(outcome.matchedCount, 1);
  assert.equal(outcome.optedOut, true);

  const saved = await mongoDb.collection("saved_leads").findOne({ _id: "alice:lead-1" });
  assert.equal(saved.crmStage, "not_interested");
  assert.equal(saved.dndBlocked, true);

  const seq = await mongoDb.collection("outreach_sequences").findOne({ _id: "alice:lead-1" });
  assert.equal(seq.status, "opted_out_stopped");

  const dnd = await mongoDb.collection("workspace_dnd").findOne({ userId: "alice" });
  assert.equal(dnd.contactKey, "phone:9876543210");
});

test("WhatsApp and SMS queues reject dndBlocked leads and enforce Day-1 warm-up cap", async () => {
  const now = new Date("2026-12-30T10:00:00.000Z");
  const day = now.toISOString().slice(0, 10);

  const db = createFakeMongo({
    wallet_accounts: {
      alice: { _id: "alice", contactDay: day, contactCount: 8, smsDay: day, smsCount: 25 },
    },
    whatsapp_sessions: {
      alice: { _id: "alice", linked: true, linkedAt: now },
    },
    google_messages_sessions: {
      alice: { _id: "alice", linked: true, linkedAt: now },
    },
    saved_leads: {
      "alice:lead-dnd": { purchasedAt: now, phone: "+919876543210", dndBlocked: true },
      "alice:lead-ok": { purchasedAt: now, phone: "+919876543211" },
    },
  });

  await assert.rejects(
    () =>
      enqueueWhatsAppJobMongo(db, {
        userId: "alice",
        leadId: "lead-dnd",
        message: "Hi",
        idempotencyKey: "wa-dnd-123",
        normalizeNumber: (v) => String(v || "").replace(/\D/g, ""),
        now,
      }),
    (err) => err.status === 409 && err.code === "CONTACT_OPTED_OUT",
  );

  await assert.rejects(
    () =>
      enqueueWhatsAppJobMongo(db, {
        userId: "alice",
        leadId: "lead-ok",
        message: "Hi",
        idempotencyKey: "wa-warm-123",
        normalizeNumber: (v) => String(v || "").replace(/\D/g, ""),
        now,
      }),
    (err) => err.status === 429 && err.code === "DAILY_WHATSAPP_LIMIT_REACHED",
  );

  await assert.rejects(
    () =>
      enqueueGoogleMessagesJob(db, {
        userId: "alice",
        leadId: "lead-ok",
        to: "+919876543211",
        message: "Hi SMS",
        idempotencyKey: "sms-warm-123",
        now,
      }),
    (err) => err.status === 429 && err.code === "DAILY_SMS_LIMIT_REACHED",
  );
});
