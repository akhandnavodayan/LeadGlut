"use strict";

const USER_IDLE_TIMEOUT_MS = 30 * 60 * 1000;
const ADMIN_IDLE_TIMEOUT_MS = 10 * 60 * 1000;
const IDLE_WARNING_WINDOW_MS = 60 * 1000;
const DRAFT_TTL_MS = 24 * 60 * 60 * 1000;

const SENSITIVE_KEY_PATTERN = /(password|secret|token|cookie|api[-_]?key|private[-_]?key)/i;

function buildDraftStorageKey(scope, uid) {
  const cleanScope = String(scope || "dashboard").replace(/[^a-z0-9_-]/gi, "");
  const cleanUid = String(uid || "anon").replace(/[^a-zA-Z0-9._-]/g, "");
  return `leadglut-draft:${cleanScope}:${cleanUid}`;
}

function stripSensitiveDraftFields(value) {
  if (value === null || value === undefined) return value;
  if (Array.isArray(value)) {
    return value.slice(0, 100).map((item) => stripSensitiveDraftFields(item));
  }
  if (typeof value === "object") {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      if (SENSITIVE_KEY_PATTERN.test(k)) continue;
      out[k] = stripSensitiveDraftFields(v);
    }
    return out;
  }
  if (typeof value === "string") {
    return value.slice(0, 20_000);
  }
  return value;
}

function serializeDraftRecord(payload, nowMs = Date.now()) {
  const sanitized = stripSensitiveDraftFields(payload || {});
  return JSON.stringify({
    savedAtMs: nowMs,
    expiresAtMs: nowMs + DRAFT_TTL_MS,
    data: sanitized,
  });
}

function parseDraftRecord(rawJson, nowMs = Date.now()) {
  if (typeof rawJson !== "string" || !rawJson.trim()) return null;
  try {
    const parsed = JSON.parse(rawJson);
    if (!parsed || typeof parsed !== "object" || !parsed.data) return null;
    if (typeof parsed.expiresAtMs === "number" && parsed.expiresAtMs <= nowMs) {
      return null;
    }
    return {
      savedAtMs: Number(parsed.savedAtMs || nowMs),
      data: parsed.data,
    };
  } catch {
    return null;
  }
}

function computeIdlePhase({
  lastActivityMs,
  nowMs = Date.now(),
  timeoutMs = USER_IDLE_TIMEOUT_MS,
  warningWindowMs = IDLE_WARNING_WINDOW_MS,
}) {
  const elapsed = Math.max(0, Number(nowMs) - Number(lastActivityMs || nowMs));
  const remainingMs = Math.max(0, timeoutMs - elapsed);
  const remainingSec = Math.ceil(remainingMs / 1000);
  if (elapsed >= timeoutMs) {
    return { phase: "expired", remainingMs: 0, remainingSec: 0 };
  }
  if (remainingMs <= warningWindowMs) {
    return { phase: "warning", remainingMs, remainingSec };
  }
  return { phase: "active", remainingMs, remainingSec };
}

module.exports = {
  ADMIN_IDLE_TIMEOUT_MS,
  DRAFT_TTL_MS,
  IDLE_WARNING_WINDOW_MS,
  USER_IDLE_TIMEOUT_MS,
  buildDraftStorageKey,
  computeIdlePhase,
  parseDraftRecord,
  serializeDraftRecord,
  stripSensitiveDraftFields,
};
