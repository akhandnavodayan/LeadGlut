"use strict";

const { AsyncLocalStorage } = require("node:async_hooks");
const crypto = require("node:crypto");

const requestContextStorage = new AsyncLocalStorage();

const SENSITIVE_KEY_PATTERN =
  /^(?:password|newPassword|currentPassword|pass|secret|apiKey|apikey|token|idToken|accessToken|refreshToken|authToken|cookie|cookies|session|sessionCookie|encryptedPassword|encryptedSecret|encryptedKey|privateKey|signature|razorpay_signature|authorization|otp|recoveryCode|email|to|from|phone|phoneNumber|phoneE164|mobile)$/i;

const SENSITIVE_SUBKEY_PATTERN =
  /(?:password|secret|token|cookie|session|private_?key|api_?key|credential|authorization)/i;

const SAFE_META_KEYS = new Set([
  "hasPassword",
  "hasToken",
  "phoneVerified",
  "twoFactorEnabled",
  "recoveryCodesRemaining",
  "tokenExpired",
  "quotaExceeded",
]);

function normalizeRequestId(rawValue) {
  if (typeof rawValue !== "string") return "";
  const trimmed = rawValue.trim();
  if (/^[a-zA-Z0-9._-]{8,64}$/.test(trimmed)) {
    return trimmed;
  }
  return "";
}

function resolveRequestId(headersOrRequest) {
  try {
    const headers = headersOrRequest?.headers || headersOrRequest;
    if (headers && typeof headers.get === "function") {
      return normalizeRequestId(headers.get("x-request-id")) || crypto.randomUUID();
    }
    if (headers && typeof headers === "object") {
      return normalizeRequestId(headers["x-request-id"] || headers["X-Request-Id"]) || crypto.randomUUID();
    }
  } catch {
    // Fall back to fresh UUID
  }
  return crypto.randomUUID();
}

function getRequestContext() {
  return requestContextStorage.getStore() || null;
}

function getRequestId() {
  return getRequestContext()?.requestId || null;
}

function runWithRequestContext(context, fn) {
  const previous = getRequestContext() || {};
  const merged = {
    ...previous,
    ...context,
    requestId: normalizeRequestId(context?.requestId) || previous.requestId || crypto.randomUUID(),
    deadlineAtMs:
      typeof context?.deadlineAtMs === "number"
        ? context.deadlineAtMs
        : previous.deadlineAtMs,
    abortSignal: context?.abortSignal || previous.abortSignal,
  };
  return requestContextStorage.run(merged, fn);
}

function propagateRequestHeaders(headers = {}) {
  const merged = { ...headers };
  const ctx = getRequestContext();
  if (ctx?.requestId && !merged["x-request-id"] && !merged["X-Request-Id"]) {
    merged["x-request-id"] = ctx.requestId;
  }
  if (ctx?.traceparent && !merged.traceparent) {
    merged.traceparent = ctx.traceparent;
  }
  return merged;
}

function scrubString(value) {
  return String(value || "")
    .replace(/Bearer\s+[A-Za-z0-9._~+/=-]{8,}/gi, "Bearer [REDACTED]")
    .replace(/mongodb(?:\+srv)?:\/\/[^/\s]+@/gi, "mongodb://[REDACTED]@")
    .replace(/eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{6,}/g, "[REDACTED_JWT]")
    .replace(/\b(?:rzp_(?:live|test)_[A-Za-z0-9]{8,}|AIza[0-9A-Za-z_-]{20,}|sk_(?:live|test)_[A-Za-z0-9]{12,}|whsec_[A-Za-z0-9]{12,})\b/g, "[REDACTED_SECRET]")
    .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, "[REDACTED_EMAIL]")
    .replace(/(?:\+91[\s-]?)?\b[6-9]\d{9}\b|\+\d{8,15}/g, "[REDACTED_PHONE]")
    .replace(/\r?\n/g, " ")
    .slice(0, 600);
}

function scrubLogData(value, seen = new WeakSet(), depth = 0) {
  if (value === null || value === undefined) return value;
  if (typeof value === "boolean" || typeof value === "number") return Number.isFinite(value) || typeof value === "boolean" ? value : null;
  if (typeof value === "bigint") return String(value);
  if (typeof value === "string") return scrubString(value);
  if (value instanceof Date) return value.toISOString();
  if (depth >= 5) return "[Truncated]";

  if (value instanceof Error) {
    const out = {
      name: String(value.name || "Error"),
      message: scrubString(value.message || ""),
    };
    if ("code" in value && (typeof value.code === "string" || typeof value.code === "number")) {
      out.code = value.code;
    }
    if ("status" in value && typeof value.status === "number") {
      out.status = value.status;
    }
    return out;
  }

  if (typeof value !== "object") return scrubString(value);
  if (seen.has(value)) return "[Circular]";
  seen.add(value);

  if (Array.isArray(value)) {
    return value.slice(0, 20).map((item) => scrubLogData(item, seen, depth + 1));
  }

  const out = {};
  for (const [key, raw] of Object.entries(value).slice(0, 40)) {
    if (SAFE_META_KEYS.has(key)) {
      out[key] = raw;
      continue;
    }
    if (SENSITIVE_KEY_PATTERN.test(key) || SENSITIVE_SUBKEY_PATTERN.test(key)) {
      out[key] = "[REDACTED]";
      continue;
    }
    out[key] = scrubLogData(raw, seen, depth + 1);
  }
  return out;
}

function createLogger(service = "leadglut-web", writer = null) {
  const defaultWriter = (level, line) => {
    const stream = level === "error" || level === "warn" ? process.stderr : process.stdout;
    stream.write(`${line}\n`);
  };
  const emitLine = typeof writer === "function" ? writer : defaultWriter;

  function log(level, event, fields = {}) {
    const ctx = getRequestContext();
    const safeLevel = level === "warn" || level === "error" || level === "debug" ? level : "info";
    const scrubbedFields =
      fields && typeof fields === "object" && !(fields instanceof Error)
        ? scrubLogData(fields)
        : fields !== undefined
          ? { detail: scrubLogData(fields) }
          : {};

    const payload = {
      ts: new Date().toISOString(),
      level: safeLevel,
      service,
      event: String(event || "app.log").replace(/\s+/g, "_").slice(0, 120),
      requestId: ctx?.requestId || "system",
      ...(ctx?.traceId ? { traceId: ctx.traceId } : {}),
      ...(ctx?.route && scrubbedFields.route === undefined ? { route: ctx.route } : {}),
      ...(scrubbedFields && typeof scrubbedFields === "object" ? scrubbedFields : {}),
    };

    const line = JSON.stringify(payload);
    emitLine(safeLevel, line);
    return payload;
  }

  return {
    log,
    debug: (event, fields) => log("debug", event, fields),
    info: (event, fields) => log("info", event, fields),
    warn: (event, fields) => log("warn", event, fields),
    error: (event, fields) => log("error", event, fields),
  };
}

const logger = createLogger("leadglut-web");

module.exports = {
  createLogger,
  getRequestContext,
  getRequestId,
  logger,
  normalizeRequestId,
  propagateRequestHeaders,
  resolveRequestId,
  runWithRequestContext,
  scrubLogData,
  scrubString,
};
