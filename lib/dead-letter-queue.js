"use strict";

const { isMongoConfigured, tryMongoCollection } = require("./mongo-client");

const SUPPORTED_DLQ_COLLECTIONS = new Set([
  "discovery_jobs",
  "whatsapp_send_jobs",
  "google_messages_jobs",
  "instagram_follow_jobs",
]);

function dlqDocId(sourceQueue, sourceJobId) {
  return `${String(sourceQueue)}:${String(sourceJobId)}`;
}

async function enqueueDeadLetterJob({
  mongoDb = null,
  dlqCol = null,
  sourceQueue,
  sourceJobId,
  userId = null,
  payload = {},
  errorMessage = "Job exhausted its retry limit.",
  attemptCount = 0,
  now = new Date(),
}) {
  if (!SUPPORTED_DLQ_COLLECTIONS.has(sourceQueue) || !sourceJobId) return null;
  const col =
    dlqCol ||
    (mongoDb?.collection ? mongoDb.collection("dead_letter_jobs") : null) ||
    (isMongoConfigured() ? await tryMongoCollection("dead_letter_jobs").catch(() => null) : null);
  if (!col) return null;

  const id = dlqDocId(sourceQueue, sourceJobId);
  const sanitizedPayload = {
    ...(payload.leadId ? { leadId: String(payload.leadId) } : {}),
    ...(payload.category ? { category: String(payload.category) } : {}),
    ...(payload.city ? { city: String(payload.city) } : {}),
    ...(payload.mode ? { mode: String(payload.mode) } : {}),
    ...(payload.target ? { target: String(payload.target) } : {}),
  };

  await col.updateOne(
    { _id: id },
    {
      $set: {
        _id: id,
        id,
        sourceQueue,
        sourceJobId: String(sourceJobId),
        userId: userId ? String(userId) : null,
        payload: sanitizedPayload,
        errorMessage: String(errorMessage || "Job failed").slice(0, 500),
        attemptCount: Number(attemptCount || 0),
        status: "dead_letter",
        updatedAt: now,
      },
      $setOnInsert: {
        createdAt: now,
        replayCount: 0,
      },
    },
    { upsert: true },
  );
  return id;
}

async function listDeadLetterJobs({ dlqCol = null, status = "dead_letter", limit = 50 } = {}) {
  const col =
    dlqCol ||
    (isMongoConfigured() ? await tryMongoCollection("dead_letter_jobs").catch(() => null) : null);
  if (!col) return [];
  const safeLimit = Math.max(1, Math.min(200, Number(limit) || 50));
  const filter = status && status !== "all" ? { status } : {};
  const docs = await col.find(filter).sort({ updatedAt: -1 }).limit(safeLimit).toArray();
  return docs.map((d) => ({
    id: String(d.id || d._id || ""),
    sourceQueue: String(d.sourceQueue || ""),
    sourceJobId: String(d.sourceJobId || ""),
    userId: d.userId ? String(d.userId) : null,
    payload: d.payload && typeof d.payload === "object" ? d.payload : {},
    errorMessage: String(d.errorMessage || ""),
    attemptCount: Number(d.attemptCount ?? 0),
    replayCount: Number(d.replayCount ?? 0),
    status: String(d.status || "dead_letter"),
    createdAt: d.createdAt instanceof Date ? d.createdAt.toISOString() : null,
    updatedAt: d.updatedAt instanceof Date ? d.updatedAt.toISOString() : null,
    replayedAt: d.replayedAt instanceof Date ? d.replayedAt.toISOString() : null,
  }));
}

async function replayDeadLetterJob({
  dlqId,
  dlqCol = null,
  getQueueCol = null,
  now = new Date(),
}) {
  const id = String(dlqId || "").trim();
  const col =
    dlqCol ||
    (isMongoConfigured() ? await tryMongoCollection("dead_letter_jobs").catch(() => null) : null);
  if (!col || !id) {
    throw new Error("Dead-letter job ID is required.");
  }
  const entry = await col.findOne({ _id: id });
  if (!entry) {
    throw new Error("Dead-letter job not found.");
  }
  if (!SUPPORTED_DLQ_COLLECTIONS.has(entry.sourceQueue)) {
    throw new Error(`Unsupported queue "${entry.sourceQueue}" for replay.`);
  }
  const targetCol =
    typeof getQueueCol === "function"
      ? await getQueueCol(entry.sourceQueue)
      : await tryMongoCollection(entry.sourceQueue);
  if (!targetCol) {
    throw new Error("Queue storage is temporarily unavailable.");
  }

  const updateRes = await targetCol.updateOne(
    { _id: entry.sourceJobId },
    {
      $set: {
        status: "queued",
        attemptCount: 0,
        nextAttemptAt: now,
        error: null,
        leaseId: null,
        leaseExpiresAt: null,
        finishedAt: null,
        updatedAt: now,
      },
    },
  );

  await col.updateOne(
    { _id: id },
    {
      $set: { status: "replayed", replayedAt: now, updatedAt: now },
      $inc: { replayCount: 1 },
    },
  );

  return {
    replayed: true,
    id,
    sourceQueue: entry.sourceQueue,
    sourceJobId: entry.sourceJobId,
    matchedSourceJob: Number(updateRes?.matchedCount ?? 1) > 0,
  };
}

module.exports = {
  SUPPORTED_DLQ_COLLECTIONS,
  dlqDocId,
  enqueueDeadLetterJob,
  listDeadLetterJobs,
  replayDeadLetterJob,
};
