"use strict";

const crypto = require("node:crypto");
const { isFirestoreQuotaOpen } = require("./api-errors");
const { enqueueDeadLetterJob } = require("./dead-letter-queue");
const { isMongoConfigured, tryMongoCollection } = require("./mongo-client");
const { computeBackoffWithJitter } = require("./retry");
const { assertSafeOutboundUrl, safeOutboundFetch } = require("./ssrf-guard");

const ALLOWED_WEBHOOK_EVENTS = Object.freeze([
  "lead.purchased",
  "lead.stage_changed",
  "lead.replied",
  "quote.paid",
  "contact.opted_out",
  "webhook.test",
]);

const EVENT_SET = new Set(ALLOWED_WEBHOOK_EVENTS);

function normalizeWebhookEvents(events) {
  const list = Array.isArray(events) ? events : [];
  const filtered = Array.from(
    new Set(
      list
        .map((item) => (typeof item === "string" ? item.trim().toLowerCase() : ""))
        .filter((item) => EVENT_SET.has(item)),
    ),
  );
  return filtered.length > 0 ? filtered : ["lead.replied", "lead.stage_changed", "quote.paid"];
}

function redactWebhook(doc) {
  if (!doc || typeof doc !== "object") return null;
  const rawSecret = typeof doc.secret === "string" ? doc.secret : "";
  return {
    id: String(doc.id || doc._id || ""),
    name: String(doc.name || "Webhook"),
    url: String(doc.url || ""),
    events: Array.isArray(doc.events) ? doc.events : [],
    active: doc.active !== false,
    secretPreview: rawSecret ? `whsec_••••${rawSecret.slice(-4)}` : "",
    lastStatus: typeof doc.lastStatus === "number" ? doc.lastStatus : null,
    lastError: typeof doc.lastError === "string" ? doc.lastError : null,
    lastDeliveredAt: doc.lastDeliveredAt
      ? new Date(doc.lastDeliveredAt?.toDate ? doc.lastDeliveredAt.toDate() : doc.lastDeliveredAt).toISOString()
      : null,
    createdAt: doc.createdAt
      ? new Date(doc.createdAt?.toDate ? doc.createdAt.toDate() : doc.createdAt).toISOString()
      : null,
  };
}

function signWebhookPayload(secret, rawBody, timestampSec = Math.floor(Date.now() / 1000)) {
  const ts = Number(timestampSec) || Math.floor(Date.now() / 1000);
  const sig = crypto
    .createHmac("sha256", String(secret || ""))
    .update(`${ts}.${rawBody}`)
    .digest("hex");
  return `t=${ts},v1=${sig}`;
}

async function listWorkspaceWebhooks({ db = null, mongoDb = null, userId } = {}) {
  const cleanUid = typeof userId === "string" ? userId.trim() : "";
  if (!cleanUid) return [];

  const col = mongoDb
    ? mongoDb.collection("workspace_webhooks")
    : isMongoConfigured()
      ? await tryMongoCollection("workspace_webhooks")
      : null;
  if (col) {
    const docs = await col
      .find({ userId: cleanUid })
      .sort({ createdAt: -1 })
      .limit(20)
      .toArray()
      .catch(() => []);
    return docs.map(redactWebhook).filter(Boolean);
  }

  if (db && !isFirestoreQuotaOpen()) {
    const snap = await db.collection("users").doc(cleanUid).collection("webhooks").limit(20).get().catch(() => null);
    if (!snap) return [];
    return snap.docs.map((d) => redactWebhook({ id: d.id, ...d.data() })).filter(Boolean);
  }
  return [];
}

async function createWorkspaceWebhook({
  db = null,
  mongoDb = null,
  userId,
  name,
  url,
  events,
  maxWebhooks = 5,
  lookup,
  now = new Date(),
}) {
  const cleanUid = typeof userId === "string" ? userId.trim() : "";
  if (!cleanUid) throw new Error("User ID is required.");
  const cleanName = String(name || "").trim().slice(0, 80);
  if (cleanName.length < 2) throw new Error("Webhook name must be at least 2 characters.");
  const verifiedUrl = await assertSafeOutboundUrl(url, {
    allowHttp: false,
    lookup,
    label: "Webhook URL",
  });
  const normalizedEvents = normalizeWebhookEvents(events);

  const existing = await listWorkspaceWebhooks({ db, mongoDb, userId: cleanUid });
  if (existing.length >= Math.max(1, maxWebhooks)) {
    throw new Error(`Webhook limit reached (${maxWebhooks} per plan). Remove an old webhook or upgrade plan.`);
  }

  const id = `wh_${crypto.randomBytes(12).toString("hex")}`;
  const secret = `whsec_${crypto.randomBytes(20).toString("hex")}`;
  const doc = {
    _id: id,
    id,
    userId: cleanUid,
    name: cleanName,
    url: verifiedUrl,
    events: normalizedEvents,
    secret,
    active: true,
    lastStatus: null,
    lastError: null,
    lastDeliveredAt: null,
    createdAt: now,
    updatedAt: now,
  };

  const col = mongoDb
    ? mongoDb.collection("workspace_webhooks")
    : isMongoConfigured()
      ? await tryMongoCollection("workspace_webhooks")
      : null;
  if (col) {
    await col.insertOne(doc);
  }

  if (db && !isFirestoreQuotaOpen()) {
    await db.collection("users").doc(cleanUid).collection("webhooks").doc(id).set(doc).catch(() => undefined);
  }

  return {
    webhook: redactWebhook(doc),
    secret,
  };
}

async function deleteWorkspaceWebhook({ db = null, mongoDb = null, userId, webhookId }) {
  const cleanUid = typeof userId === "string" ? userId.trim() : "";
  const cleanId = typeof webhookId === "string" ? webhookId.trim() : "";
  if (!cleanUid || !cleanId) return false;

  const col = mongoDb
    ? mongoDb.collection("workspace_webhooks")
    : isMongoConfigured()
      ? await tryMongoCollection("workspace_webhooks")
      : null;
  let deleted = false;
  if (col) {
    const res = await col.deleteOne({ _id: cleanId, userId: cleanUid }).catch(() => ({ deletedCount: 0 }));
    if ((res?.deletedCount || 0) > 0) deleted = true;
  }

  if (db && !isFirestoreQuotaOpen()) {
    const ref = db.collection("users").doc(cleanUid).collection("webhooks").doc(cleanId);
    if (typeof ref.delete === "function") {
      await ref.delete().catch(() => undefined);
    } else {
      await ref.set({ active: false, deletedAt: new Date() }, { merge: true }).catch(() => undefined);
    }
    deleted = true;
  }
  return deleted;
}

async function deliverSingleWebhook({
  hook,
  event,
  payload,
  fetchImpl = globalThis.fetch,
  lookup,
  maxAttempts = 3,
  now = new Date(),
}) {
  const bodyObj = {
    id: `evt_${crypto.randomBytes(10).toString("hex")}`,
    event,
    timestamp: now.toISOString(),
    data: payload || {},
  };
  const bodyText = JSON.stringify(bodyObj);
  const sigHeader = signWebhookPayload(hook.secret, bodyText, Math.floor(now.getTime() / 1000));

  let lastStatus = null;
  let lastError = null;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      const response = await safeOutboundFetch(
        hook.url,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "User-Agent": "LeadGlut-Webhooks/1.0",
            "X-LeadGlut-Event": event,
            "X-LeadGlut-Signature": sigHeader,
          },
          body: bodyText,
          signal: AbortSignal.timeout(5000),
        },
        {
          allowHttp: false,
          maxRedirects: 2,
          lookup,
          fetchImpl,
          label: "Webhook URL",
        },
      );
      lastStatus = response.status;
      if (response.ok) {
        return { ok: true, status: response.status, error: null, attempts: attempt };
      }
      lastError = `HTTP ${response.status}`;
    } catch (error) {
      lastError = error instanceof Error ? error.message : "Delivery failed";
    }
    if (attempt < maxAttempts) {
      const waitMs = Math.min(800, computeBackoffWithJitter({ attempt, baseMs: 120, maxDelayMs: 600, jitterRatio: 0.2 }));
      await new Promise((r) => setTimeout(r, waitMs));
    }
  }
  return { ok: false, status: lastStatus, error: lastError || "Delivery failed", attempts: maxAttempts };
}

async function dispatchWorkspaceWebhookEvent({
  db = null,
  mongoDb = null,
  userId,
  event,
  payload = {},
  webhookId = null,
  fetchImpl = globalThis.fetch,
  lookup,
  now = new Date(),
}) {
  const cleanUid = typeof userId === "string" ? userId.trim() : "";
  if (!cleanUid || !EVENT_SET.has(event)) return [];

  const col = mongoDb
    ? mongoDb.collection("workspace_webhooks")
    : isMongoConfigured()
      ? await tryMongoCollection("workspace_webhooks")
      : null;

  let rawHooks = [];
  if (col) {
    const query = webhookId
      ? { _id: webhookId, userId: cleanUid }
      : { userId: cleanUid, active: true, events: event };
    rawHooks = await col.find(query).limit(20).toArray().catch(() => []);
  } else if (db && !isFirestoreQuotaOpen()) {
    const snap = await db.collection("users").doc(cleanUid).collection("webhooks").limit(20).get().catch(() => null);
    if (snap) {
      rawHooks = snap.docs
        .map((d) => ({ id: d.id, ...d.data() }))
        .filter((h) => h.active !== false && (!webhookId || h.id === webhookId) && (webhookId || (Array.isArray(h.events) && h.events.includes(event))));
    }
  }

  const outcomes = [];
  for (const hook of rawHooks) {
    const result = await deliverSingleWebhook({
      hook,
      event,
      payload,
      fetchImpl,
      lookup,
      now,
    });
    outcomes.push({ webhookId: hook.id || hook._id, ...result });

    const patch = {
      lastStatus: result.status,
      lastError: result.error,
      lastDeliveredAt: now,
      updatedAt: now,
    };
    if (col) {
      await col.updateOne({ _id: hook._id || hook.id, userId: cleanUid }, { $set: patch }).catch(() => undefined);
    }
    if (db && !isFirestoreQuotaOpen()) {
      await db.collection("users").doc(cleanUid).collection("webhooks").doc(String(hook.id || hook._id)).set(patch, { merge: true }).catch(() => undefined);
    }
    if (!result.ok && mongoDb) {
      await enqueueDeadLetterJob({
        mongoDb,
        sourceQueue: "outbound_webhooks",
        sourceJobId: `${hook.id}:${Date.now()}`,
        userId: cleanUid,
        payload: { event, webhookId: hook.id, url: hook.url },
        errorMessage: result.error || "Webhook failed",
        attemptCount: result.attempts,
        now,
      }).catch(() => undefined);
    }
  }
  return outcomes;
}

module.exports = {
  ALLOWED_WEBHOOK_EVENTS,
  createWorkspaceWebhook,
  deleteWorkspaceWebhook,
  deliverSingleWebhook,
  dispatchWorkspaceWebhookEvent,
  listWorkspaceWebhooks,
  normalizeWebhookEvents,
  redactWebhook,
  signWebhookPayload,
};
