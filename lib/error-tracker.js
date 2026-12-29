"use strict";

const crypto = require("node:crypto");
const { isMongoConfigured, tryMongoCollection } = require("./mongo-client");

const REDACT_PATTERN = /(bearer\s+[a-z0-9._-]+|rzp_(live|test)_[a-z0-9]+|password["':=\s]+[^\s,"}]+|secret["':=\s]+[^\s,"}]+|mongodb(?:\+srv)?:\/\/[^\s"']+)/gi;
const webhookCooldownMap = new Map();

function scrubErrorText(value, maxLength = 400) {
  return String(value || "")
    .replace(REDACT_PATTERN, "[REDACTED]")
    .slice(0, maxLength);
}

function buildErrorFingerprint({ source = "server", message = "", route = "" }) {
  const normalizedMessage = scrubErrorText(message, 180)
    .replace(/[0-9a-f]{8,}/gi, "<id>")
    .replace(/\d+/g, "<n>");
  return crypto
    .createHash("sha256")
    .update(`${source}|${route}|${normalizedMessage}`)
    .digest("hex")
    .slice(0, 24);
}

async function maybeSendAlertWebhook(event) {
  const url = typeof process.env.ERROR_ALERT_WEBHOOK_URL === "string"
    ? process.env.ERROR_ALERT_WEBHOOK_URL.trim()
    : "";
  if (!url || !/^https?:\/\//i.test(url)) return;
  const lastSent = webhookCooldownMap.get(event.fingerprint) || 0;
  if (Date.now() - lastSent < 5 * 60 * 1000) return;
  webhookCooldownMap.set(event.fingerprint, Date.now());
  try {
    await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        text: `[LeadGlut Error][${event.source}] ${event.route}: ${event.message}`,
        ...event,
      }),
      signal: AbortSignal.timeout(4000),
    });
  } catch {
    // Alert webhook must never trigger secondary failures.
  }
}

async function trackErrorEvent({
  source = "server",
  severity = "error",
  message,
  stack = "",
  route = "",
  uid = null,
  statusCode = 500,
  meta = null,
} = {}) {
  const cleanMessage = scrubErrorText(message || "Unknown error", 350);
  if (!cleanMessage) return null;
  const cleanRoute = scrubErrorText(route || "/", 120);
  const cleanStack = scrubErrorText(stack, 1200);
  const now = new Date();
  const expiresAt = new Date(now.getTime() + 30 * 24 * 60 * 60 * 1000);
  const fingerprint = buildErrorFingerprint({
    source,
    message: cleanMessage,
    route: cleanRoute,
  });

  if (isMongoConfigured()) {
    const col = await tryMongoCollection("error_events").catch(() => null);
    if (col) {
      await col.updateOne(
        { fingerprint },
        {
          $set: {
            source: String(source),
            severity: String(severity),
            message: cleanMessage,
            stackPreview: cleanStack,
            route: cleanRoute,
            lastStatusCode: Number(statusCode || 500),
            lastUid: uid ? String(uid).slice(0, 64) : null,
            resolved: false,
            lastSeenAt: now,
            expiresAt,
            ...(meta && typeof meta === "object" ? { meta } : {}),
          },
          $inc: { count: 1 },
          $setOnInsert: {
            fingerprint,
            firstSeenAt: now,
            createdAt: now,
          },
        },
        { upsert: true },
      ).catch(() => undefined);
    }
  }

  if (severity === "critical" || Number(statusCode) >= 500) {
    void maybeSendAlertWebhook({
      fingerprint,
      source,
      severity,
      route: cleanRoute,
      message: cleanMessage,
      statusCode: Number(statusCode || 500),
      at: now.toISOString(),
    });
  }

  return fingerprint;
}

async function listErrorEvents(limit = 50) {
  if (!isMongoConfigured()) return [];
  const col = await tryMongoCollection("error_events").catch(() => null);
  if (!col) return [];
  const docs = await col
    .find({})
    .sort({ resolved: 1, lastSeenAt: -1 })
    .limit(Math.max(1, Math.min(100, Number(limit) || 50)))
    .toArray()
    .catch(() => []);
  return docs.map((doc) => ({
    id: String(doc.fingerprint || doc._id || ""),
    fingerprint: String(doc.fingerprint || doc._id || ""),
    source: String(doc.source || "server"),
    severity: String(doc.severity || "error"),
    message: String(doc.message || ""),
    stackPreview: String(doc.stackPreview || ""),
    route: String(doc.route || "/"),
    count: Number(doc.count ?? 1),
    resolved: Boolean(doc.resolved),
    lastStatusCode: Number(doc.lastStatusCode ?? 500),
    firstSeenAt: doc.firstSeenAt ? new Date(doc.firstSeenAt).toISOString() : null,
    lastSeenAt: doc.lastSeenAt ? new Date(doc.lastSeenAt).toISOString() : null,
  }));
}

async function resolveErrorEvent(fingerprint, resolved = true) {
  if (!fingerprint || !isMongoConfigured()) return false;
  const col = await tryMongoCollection("error_events").catch(() => null);
  if (!col) return false;
  const res = await col.updateOne(
    { fingerprint: String(fingerprint).trim() },
    { $set: { resolved: Boolean(resolved), updatedAt: new Date() } },
  );
  return res.matchedCount > 0;
}

module.exports = {
  buildErrorFingerprint,
  listErrorEvents,
  resolveErrorEvent,
  scrubErrorText,
  trackErrorEvent,
};
