"use strict";

const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { isMongoConfigured, tryMongoCollection } = require("./mongo-client");
const { safeOutboundFetch } = require("./ssrf-guard");

const REDACT_PATTERN = /(bearer\s+[a-z0-9._-]+|rzp_(live|test)_[a-z0-9]+|cfsk_ma_(?:prod|test)_[a-z0-9_]+|password["':=\s]+[^\s,"}]+|secret["':=\s]+[^\s,"}]+|mongodb(?:\+srv)?:\/\/[^\s"']+|[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}|\+91[\s-]?\d{10}|\b\d{10}\b)/gi;
const webhookCooldownMap = new Map();
const seenFingerprintsInMemory = new Set();
let lookupOverrideForTest = null;

function setSsrfLookupForTest(fn) {
  lookupOverrideForTest = typeof fn === "function" ? fn : null;
}

function resolveAppVersion() {
  const fromEnv =
    process.env.APP_VERSION ||
    process.env.NEXT_PUBLIC_APP_VERSION ||
    process.env.VERCEL_GIT_COMMIT_SHA ||
    process.env.GITHUB_SHA ||
    "";
  if (fromEnv && fromEnv.trim()) {
    return fromEnv.trim().slice(0, 32);
  }
  try {
    const pkgPath = path.resolve(__dirname, "..", "package.json");
    const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf8"));
    if (pkg?.version) return String(pkg.version);
  } catch {
    // Fallback below
  }
  return "0.1.0";
}

function scrubErrorText(value, maxLength = 400) {
  let raw = "";
  if (typeof value === "string") {
    raw = value;
  } else if (value instanceof Error) {
    raw = value.message || value.name || "Error";
  } else if (value && typeof value === "object") {
    const nested = value.error && typeof value.error === "object" ? value.error : null;
    const candidate =
      (typeof value.message === "string" && value.message) ||
      (typeof nested?.description === "string" && nested.description) ||
      (typeof nested?.reason === "string" && nested.reason) ||
      (typeof nested?.message === "string" && nested.message) ||
      (typeof value.description === "string" && value.description) ||
      (typeof value.error === "string" && value.error) ||
      "";
    if (candidate) {
      raw = candidate;
    } else {
      try {
        raw = JSON.stringify(value);
      } catch {
        raw = "";
      }
    }
  } else if (value !== undefined && value !== null) {
    raw = String(value);
  }
  if (raw === "[object Object]") raw = "";
  return raw
    .replace(REDACT_PATTERN, "[REDACTED]")
    .slice(0, maxLength);
}

function resetErrorTrackerForTest() {
  webhookCooldownMap.clear();
  seenFingerprintsInMemory.clear();
  lookupOverrideForTest = null;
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
  if (!url || !/^https?:\/\//i.test(url)) return false;
  const lastSent = webhookCooldownMap.get(event.fingerprint) || 0;
  if (!event.isNew && Date.now() - lastSent < 5 * 60 * 1000) return false;
  webhookCooldownMap.set(event.fingerprint, Date.now());
  try {
    await safeOutboundFetch(
      url,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          text: `[LeadGlut ${event.isNew ? "NEW ERROR" : "ALERT"}][v${event.version}][${event.source}] ${event.route}: ${event.message}`,
          ...event,
        }),
        signal: AbortSignal.timeout(4000),
      },
      {
        allowHttp: url.startsWith("https://") ? false : true,
        allowRedirects: false,
        lookup: lookupOverrideForTest || undefined,
        label: "Error alert webhook",
      },
    );
    return true;
  } catch {
    // Alert webhook must never trigger secondary failures.
    return false;
  }
}

async function trackErrorEvent({
  source = "server",
  severity = "error",
  message,
  stack = "",
  route = "",
  statusCode = 500,
  version = "",
  meta = null,
} = {}) {
  const cleanMessage = scrubErrorText(message || "Unknown error", 350);
  if (!cleanMessage) return null;
  const cleanRoute = scrubErrorText(route || "/", 120);
  const cleanStack = scrubErrorText(stack, 1200);
  const cleanVersion = scrubErrorText(version || resolveAppVersion(), 32) || "0.1.0";
  const now = new Date();
  const expiresAt = new Date(now.getTime() + 30 * 24 * 60 * 60 * 1000);
  const fingerprint = buildErrorFingerprint({
    source,
    message: cleanMessage,
    route: cleanRoute,
  });

  let isNew = !seenFingerprintsInMemory.has(fingerprint);
  seenFingerprintsInMemory.add(fingerprint);

  if (isMongoConfigured()) {
    const col = await tryMongoCollection("error_events").catch(() => null);
    if (col) {
      const prev = await col.findOne({ fingerprint }).catch(() => null);
      isNew = !prev || Boolean(prev.resolved);
      await col.updateOne(
        { fingerprint },
        {
          $set: {
            source: String(source),
            severity: String(severity),
            message: cleanMessage,
            stackPreview: cleanStack,
            route: cleanRoute,
            version: cleanVersion,
            lastStatusCode: Number(statusCode || 500),
            resolved: false,
            lastSeenAt: now,
            expiresAt,
            ...(meta && typeof meta === "object"
              ? {
                  meta: Object.fromEntries(
                    Object.entries(meta)
                      .slice(0, 12)
                      .map(([k, v]) => [scrubErrorText(k, 40), scrubErrorText(v, 140)]),
                  ),
                }
              : {}),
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

  if (isNew || severity === "critical" || Number(statusCode) >= 500) {
    void maybeSendAlertWebhook({
      fingerprint,
      isNew,
      version: cleanVersion,
      source: String(source),
      severity: String(severity),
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
    version: String(doc.version || "0.1.0"),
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

async function resolveBulkErrorEvents({ mode = "old_versions", currentVersion = resolveAppVersion() } = {}) {
  if (!isMongoConfigured()) return { matchedCount: 0, modifiedCount: 0 };
  const col = await tryMongoCollection("error_events").catch(() => null);
  if (!col) return { matchedCount: 0, modifiedCount: 0 };
  const cleanMode = mode === "all" ? "all" : "old_versions";
  const cleanVersion = scrubErrorText(currentVersion || resolveAppVersion(), 32) || "0.1.0";
  const filter = cleanMode === "all"
    ? { resolved: { $ne: true } }
    : { resolved: { $ne: true }, version: { $ne: cleanVersion } };
  const res = await col.updateMany(
    filter,
    { $set: { resolved: true, resolvedMode: cleanMode, updatedAt: new Date() } },
  );
  return {
    matchedCount: Number(res?.matchedCount ?? 0),
    modifiedCount: Number(res?.modifiedCount ?? 0),
  };
}

module.exports = {
  buildErrorFingerprint,
  listErrorEvents,
  resetErrorTrackerForTest,
  resolveAppVersion,
  resolveBulkErrorEvents,
  resolveErrorEvent,
  scrubErrorText,
  setSsrfLookupForTest,
  trackErrorEvent,
};
