"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const { enqueueWhatsAppJobMongo } = require("../whatsapp-server/job-queue");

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
        async countDocuments(filter = {}) {
          let total = 0;
          for (const doc of colMap.values()) if (matches(doc, filter)) total += 1;
          return total;
        },
        async insertOne(doc) {
          colMap.set(doc._id, structuredClone(doc));
          return { insertedId: doc._id };
        },
        async updateOne(filter, update, options = {}) {
          for (const [id, doc] of colMap.entries()) {
            if (matches(doc, filter)) {
              colMap.set(id, applyUpdate(doc, update));
              return { matchedCount: 1, modifiedCount: 1 };
            }
          }
          if (options.upsert) {
            colMap.set(filter._id, applyUpdate({ _id: filter._id }, update));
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

test("2-way WhatsApp reply flag allows follow-up messages after initial contact without bypassing first-touch guard", async () => {
  const now = new Date("2026-12-30T11:00:00.000Z");
  const db = createFakeMongo({
    wallet_accounts: { alice: { _id: "alice" } },
    saved_leads: {
      "alice:lead-replied": {
        purchasedAt: now,
        phone: "9876543210",
        contactedAt: now,
        contactStatus: "sent",
        whatsappReplied: true,
      },
    },
  });

  // Duplicate initial send is still rejected with 409
  await assert.rejects(
    () =>
      enqueueWhatsAppJobMongo(db, {
        userId: "alice",
        leadId: "lead-replied",
        message: "Duplicate blast",
        idempotencyKey: "wa-dup-1234",
        normalizeNumber: (v) => String(v || "").replace(/\D/g, ""),
        now,
      }),
    (err) => err.status === 409,
  );

  // Explicit 2-way inbox reply succeeds and queues follow-up message
  const queuedReply = await enqueueWhatsAppJobMongo(db, {
    userId: "alice",
    leadId: "lead-replied",
    message: "Here is your website demo link",
    idempotencyKey: "wa-reply-5678",
    normalizeNumber: (v) => String(v || "").replace(/\D/g, ""),
    reply: true,
    now,
  });
  assert.equal(queuedReply.queued, true);
  assert.equal(queuedReply.status, "queued");
});
