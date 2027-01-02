"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const {
  DAILY_GOOGLE_MESSAGES_LIMIT,
  classifyGoogleMessagesPageState,
  gmClientId,
  isComposerCleared,
  isComposerTextVerified,
  isSendButtonLabelValid,
  normalizeSmsPhone,
} = require("../google-messages-service");
const {
  claimNextGoogleMessagesJob,
  completeGoogleMessagesJob,
  enqueueGoogleMessagesJob,
  googleMessagesJobId,
  markGoogleMessagesDeliveryStarted,
  retryOrFailGoogleMessagesJob,
} = require("../google-messages-queue");

function createFakeMongoDb(seed = {}) {
  const collections = new Map();
  for (const [name, docs] of Object.entries(seed)) {
    const colMap = new Map();
    for (const [id, doc] of Object.entries(docs)) {
      colMap.set(id, { _id: id, ...structuredClone(doc) });
    }
    collections.set(name, colMap);
  }

  function matchesFilter(doc, filter = {}) {
    if (!doc) return false;
    for (const [key, cond] of Object.entries(filter)) {
      if (key === "$or") {
        if (!cond.some((sub) => matchesFilter(doc, sub))) return false;
        continue;
      }
      const val = doc[key];
      if (cond && typeof cond === "object" && !(cond instanceof Date) && !Array.isArray(cond)) {
        if ("$ne" in cond && val === cond.$ne) return false;
        if ("$lt" in cond && !(Number(val ?? 0) < cond.$lt)) return false;
        if ("$gt" in cond && !(Number(val ?? 0) > cond.$gt)) return false;
        if ("$in" in cond && !cond.$in.includes(val)) return false;
        if ("$exists" in cond && Boolean(key in doc) !== cond.$exists) return false;
      } else if (cond === null) {
        if (val !== null && val !== undefined) return false;
      } else if (val !== cond) {
        return false;
      }
    }
    return true;
  }

  function applyUpdate(doc, update) {
    const next = structuredClone(doc);
    if (Array.isArray(update)) {
      // Aggregation pipeline style for atomic daily counter
      for (const stage of update) {
        if (stage.$set) {
          for (const [k, expr] of Object.entries(stage.$set)) {
            if (expr && typeof expr === "object" && "$add" in expr) {
              const condNode = expr.$add[0].$cond;
              const eqPair = condNode[0].$eq;
              const field = eqPair[0].slice(1);
              const expected = eqPair[1];
              const base = next[field] === expected ? Number(next.smsCount ?? 0) : 0;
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
        _raw: colMap,
        async findOne(filter) {
          for (const doc of colMap.values()) {
            if (matchesFilter(doc, filter)) return structuredClone(doc);
          }
          return null;
        },
        async insertOne(doc) {
          const id = doc._id;
          if (colMap.has(id)) {
            const err = new Error("Duplicate key");
            err.code = 11000;
            throw err;
          }
          colMap.set(id, structuredClone(doc));
          return { insertedId: id };
        },
        async updateOne(filter, update, opts = {}) {
          let targetId = null;
          for (const [id, doc] of colMap.entries()) {
            if (matchesFilter(doc, filter)) {
              targetId = id;
              break;
            }
          }
          if (!targetId) {
            if (opts.upsert) {
              const id = filter._id;
              const base = { _id: id, ...(update.$setOnInsert || {}), ...(update.$set || {}) };
              colMap.set(id, structuredClone(base));
            }
            return { matchedCount: targetId ? 1 : 0 };
          }
          const updated = applyUpdate(colMap.get(targetId), update);
          colMap.set(targetId, updated);
          return { matchedCount: 1 };
        },
        async findOneAndUpdate(filter, update, opts = {}) {
          let targetId = null;
          for (const [id, doc] of colMap.entries()) {
            if (matchesFilter(doc, filter)) {
              targetId = id;
              break;
            }
          }
          if (!targetId) return null;
          const prev = colMap.get(targetId);
          const next = applyUpdate(prev, update);
          colMap.set(targetId, next);
          return opts.returnDocument === "before" ? structuredClone(prev) : structuredClone(next);
        },
        async countDocuments(filter) {
          let count = 0;
          for (const doc of colMap.values()) {
            if (matchesFilter(doc, filter)) count += 1;
          }
          return count;
        },
        find(filter) {
          const items = [];
          for (const doc of colMap.values()) {
            if (matchesFilter(doc, filter)) items.push(structuredClone(doc));
          }
          return {
            sort() { return this; },
            limit(n) { items.splice(n); return this; },
            async toArray() { return items; },
          };
        },
      };
    },
  };
}

test("classifyGoogleMessagesPageState and normalizeSmsPhone classify QR, switch-to-QR, and ready states", () => {
  assert.equal(DAILY_GOOGLE_MESSAGES_LIMIT, 100);
  assert.equal(normalizeSmsPhone("98765 43210"), "+919876543210");
  assert.equal(gmClientId("user-1").startsWith("gm-"), true);
  assert.equal(
    classifyGoogleMessagesPageState({ url: "https://messages.google.com/web/conversations", hasStartChat: true }),
    "ready",
  );
  assert.equal(
    classifyGoogleMessagesPageState({ url: "https://messages.google.com/web/authentication", hasQrElement: true }),
    "qr",
  );
  assert.equal(
    classifyGoogleMessagesPageState({ url: "https://messages.google.com/web/authentication", hasSwitchToQr: true }),
    "switch_to_qr",
  );
  assert.equal(
    classifyGoogleMessagesPageState({ url: "https://messages.google.com/web/welcome", hasWelcomeSignIn: true }),
    "sign_in",
  );
  assert.equal(
    classifyGoogleMessagesPageState({ url: "https://messages.google.com/web/welcome?redirectUrl=/conversations", hasWelcomeSignIn: true }),
    "sign_in",
  );
  assert.equal(
    classifyGoogleMessagesPageState({ url: "https://accounts.google.com/v3/signin/identifier", hasGoogleAuthScreen: true }),
    "google_auth",
  );
});

test("Google Messages SMS queue enforces 100/day SIM limit, idempotency, and crash recovery in MongoDB", async () => {
  const now = new Date("2026-12-07T08:00:00.000Z");
  const day = now.toISOString().slice(0, 10);
  const mongoDb = createFakeMongoDb({
    google_messages_sessions: {
      alice: { uid: "alice", linked: true },
    },
    wallet_accounts: {
      alice: { uid: "alice", smsDay: day, smsCount: 99 },
    },
    saved_leads: {
      "alice:lead-1": { id: "lead-1", userId: "alice", phone: "+919876543210", purchasedAt: now },
      "alice:lead-2": { id: "lead-2", userId: "alice", phone: "+919876543211", purchasedAt: now },
    },
  });

  const queued = await enqueueGoogleMessagesJob(mongoDb, {
    userId: "alice",
    leadId: "lead-1",
    to: "+919876543210",
    message: "Hello clinic team",
    idempotencyKey: "sms-req-100",
    now,
  });
  assert.equal(queued.usedToday, 100);
  assert.equal(queued.dailyLimit, 100);
  assert.equal(queued.remainingToday, 0);
  assert.equal(queued.jobId, googleMessagesJobId("alice", "sms-req-100"));

  // 101st SMS for the same day must be rejected with 429 DAILY_SMS_LIMIT_REACHED
  await assert.rejects(
    () =>
      enqueueGoogleMessagesJob(mongoDb, {
        userId: "alice",
        leadId: "lead-2",
        to: "+919876543211",
        message: "Second lead SMS",
        idempotencyKey: "sms-req-101",
        now,
      }),
    (err) => err.status === 429 && err.code === "DAILY_SMS_LIMIT_REACHED",
  );

  // Claim -> mark delivery started -> complete
  const claimed = await claimNextGoogleMessagesJob(mongoDb, "worker-1", now);
  assert.equal(claimed.job.id, queued.jobId);
  assert.equal(await markGoogleMessagesDeliveryStarted(mongoDb, claimed.job, now), true);
  assert.equal(
    await completeGoogleMessagesJob(mongoDb, claimed.job, { messageId: "gm_msg_1" }, { now, delayMs: 15_000 }),
    true,
  );
  assert.equal(mongoDb.collection("saved_leads")._raw.get("alice:lead-1").smsStatus, "sent");
  assert.equal(mongoDb.collection("outreach_history")._raw.size, 1);

  // Non-retryable pre-send failure refunds daily quota slot cleanly
  await mongoDb.collection("wallet_accounts").updateOne({ _id: "alice" }, { $set: { smsCount: 5, nextGoogleMessagesAt: null } });
  const failQueued = await enqueueGoogleMessagesJob(mongoDb, {
    userId: "alice",
    leadId: "lead-2",
    to: "+919876543211",
    message: "Will fail pre-send",
    idempotencyKey: "sms-req-fail",
    now: new Date(now.getTime() + 20_000),
  });
  const failClaim = await claimNextGoogleMessagesJob(mongoDb, "worker-1", new Date(now.getTime() + 20_000));
  await retryOrFailGoogleMessagesJob(mongoDb, failClaim.job, new Error("Session unpaired"), {
    retryable: false,
    deliveryStarted: false,
    now: new Date(now.getTime() + 21_000),
  });
  assert.equal(mongoDb.collection("google_messages_jobs")._raw.get(failQueued.jobId).status, "failed");
  assert.equal(mongoDb.collection("wallet_accounts")._raw.get("alice").smsCount, 5);
});

test("Google Messages composer verification rejects empty boxes, detects cleared sends, and filters false Send buttons", () => {
  const sampleMsg = "Hi Clinic,\nWe noticed your business in Delhi.";
  assert.equal(isComposerTextVerified("", sampleMsg), false);
  assert.equal(isComposerTextVerified("Hi", sampleMsg), false);
  assert.equal(isComposerTextVerified("Hi\u00a0Clinic,\nWe noticed your business in Delhi.", sampleMsg), true);

  assert.equal(isComposerCleared("", sampleMsg), true);
  assert.equal(isComposerCleared("   \n", sampleMsg), true);
  assert.equal(isComposerCleared(null, sampleMsg), false);
  assert.equal(isComposerCleared("Hi Clinic,", sampleMsg), false);
  assert.equal(isComposerCleared(sampleMsg, sampleMsg), false);
  assert.equal(isSendButtonLabelValid("Voice message"), false);

  assert.equal(isSendButtonLabelValid("Send SMS"), true);
  assert.equal(isSendButtonLabelValid("Send message"), true);
  assert.equal(isSendButtonLabelValid("Send encrypted message"), true);
  assert.equal(isSendButtonLabelValid("Send from SIM 1"), true);
  assert.equal(isSendButtonLabelValid("Send with Jio"), true);
  assert.equal(isSendButtonLabelValid("Send"), true);
  assert.equal(isSendButtonLabelValid("Send feedback"), false);
  assert.equal(isSendButtonLabelValid("Send voice"), false);
  assert.equal(isSendButtonLabelValid("Send to +919876543210"), false);
  assert.equal(isSendButtonLabelValid("Resend"), false);

  const fs = require("node:fs");
  const path = require("node:path");
  const gmSrc = fs.readFileSync(path.join(__dirname, "..", "google-messages-service.js"), "utf8");
  assert.doesNotMatch(gmSrc, /el\.textContent\s*=\s*value/);
  assert.doesNotMatch(gmSrc, /keyboard\.type\(\s*" "\s*/);
  assert.match(gmSrc, /isComposerTextVerified\(\s*preSendValue\s*,\s*cleanText\s*\)/);
});
