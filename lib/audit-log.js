"use strict";

const crypto = require("node:crypto");
const { isMongoConfigured, tryMongoCollection } = require("./mongo-client");
const { scrubLogData } = require("./structured-logger");

const AUDIT_COLLECTION = "audit_logs";

function canonicalizeValue(value) {
  if (value === null || value === undefined) return null;
  if (value instanceof Date) return value.toISOString();
  if (Array.isArray(value)) return value.map(canonicalizeValue);
  if (typeof value === "object") {
    const out = {};
    for (const key of Object.keys(value).sort()) {
      const next = value[key];
      if (next !== undefined) {
        out[key] = canonicalizeValue(next);
      }
    }
    return out;
  }
  return value;
}

function canonicalStringify(value) {
  return JSON.stringify(canonicalizeValue(value));
}

function sanitizeAuditMetadata(details) {
  if (!details || typeof details !== "object" || Array.isArray(details)) {
    return {};
  }
  const scrubbed = scrubLogData(details);
  if (!scrubbed || typeof scrubbed !== "object" || Array.isArray(scrubbed)) {
    return {};
  }
  return canonicalizeValue(scrubbed);
}

function maskIpForAudit(rawIp) {
  const ip = typeof rawIp === "string" ? rawIp.trim() : "";
  if (!ip) return "";
  if (ip.includes(".")) {
    const parts = ip.split(".");
    if (parts.length === 4) return `${parts[0]}.${parts[1]}.${parts[2]}.0/24`;
  }
  if (ip.includes(":")) {
    const segs = ip.split(":");
    return `${segs.slice(0, 3).join(":")}::/48`;
  }
  return ip.slice(0, 48);
}

function buildHashPayload(entry) {
  return {
    seq: Number(entry.seq || 0),
    ts: String(entry.ts || ""),
    actorUid: String(entry.actorUid || "system"),
    actorRole: String(entry.actorRole || "user"),
    action: String(entry.action || "unknown"),
    targetType: String(entry.targetType || "resource"),
    targetId: String(entry.targetId || ""),
    ip: String(entry.ip || ""),
    status: String(entry.status || "success"),
    details: sanitizeAuditMetadata(entry.details),
    prevHash: String(entry.prevHash || "GENESIS"),
  };
}

function computeAuditEntryHash(entry, options = {}) {
  const secret =
    typeof options.hmacSecret === "string"
      ? options.hmacSecret
      : String(process.env.AUDIT_LOG_HMAC_SECRET || "").trim();
  const payload = canonicalStringify(buildHashPayload(entry));
  if (secret) {
    return crypto.createHmac("sha256", secret).update(payload).digest("hex");
  }
  return crypto.createHash("sha256").update(payload).digest("hex");
}

async function fetchLatestAuditDoc(col) {
  if (!col || typeof col.find !== "function") return null;
  const cursor = col.find({});
  const sorted = typeof cursor?.sort === "function" ? cursor.sort({ seq: -1, createdAt: -1 }) : cursor;
  const limited = typeof sorted?.limit === "function" ? sorted.limit(1) : sorted;
  const docs = await limited.toArray();
  return Array.isArray(docs) && docs.length > 0 ? docs[0] : null;
}

async function appendAuditRecordSerialized(params) {
  const col =
    params.col !== undefined
      ? params.col
      : isMongoConfigured()
        ? await tryMongoCollection(AUDIT_COLLECTION)
        : null;
  if (!col || typeof col.insertOne !== "function") {
    return { recorded: false, reason: "storage_unavailable" };
  }

  const now = params.now instanceof Date ? params.now : new Date();
  const latest = await fetchLatestAuditDoc(col);
  const seq = Number(latest?.seq || 0) + 1;
  const prevHash = typeof latest?.entryHash === "string" && latest.entryHash ? latest.entryHash : "GENESIS";

  const baseEntry = {
    _id: `audit_${seq}_${crypto.randomUUID()}`,
    seq,
    ts: now.toISOString(),
    createdAt: now,
    actorUid: String(params.actorUid || "system").slice(0, 128),
    actorRole: String(params.actorRole || "user").slice(0, 32),
    action: String(params.action || "unknown").slice(0, 120),
    targetType: String(params.targetType || "resource").slice(0, 64),
    targetId: String(params.targetId || "").slice(0, 160),
    ip: maskIpForAudit(params.ip),
    status: String(params.status || "success").slice(0, 32),
    details: sanitizeAuditMetadata(params.details),
    prevHash,
  };
  const secret =
    typeof params.hmacSecret === "string"
      ? params.hmacSecret
      : String(process.env.AUDIT_LOG_HMAC_SECRET || "").trim();
  const entryHash = computeAuditEntryHash(baseEntry, { hmacSecret: secret });
  const record = {
    ...baseEntry,
    algo: secret ? "hmac-sha256" : "sha256",
    entryHash,
  };

  await col.insertOne(record);
  return {
    recorded: true,
    id: record._id,
    seq,
    prevHash,
    entryHash,
  };
}

function recordAuditEvent(params = {}) {
  const prevChain = globalThis.__leadglutAuditWriteChain || Promise.resolve();
  const run = prevChain
    .catch(() => undefined)
    .then(() => appendAuditRecordSerialized(params))
    .catch((error) => {
      if (params.strict) throw error;
      return { recorded: false, error: error?.message || "audit_write_failed" };
    });
  globalThis.__leadglutAuditWriteChain = run.catch(() => undefined);
  return run;
}

function verifyAuditChain(entries = [], options = {}) {
  const list = Array.isArray(entries)
    ? [...entries].sort((a, b) => Number(a?.seq || 0) - Number(b?.seq || 0))
    : [];
  if (list.length === 0) {
    return { valid: true, count: 0, brokenIndex: null, reason: null };
  }

  const allowWindowStart = Boolean(options.allowWindowStart);
  for (let i = 0; i < list.length; i += 1) {
    const entry = list[i];
    const seq = Number(entry?.seq || 0);
    if (!Number.isInteger(seq) || seq < 1) {
      return { valid: false, count: list.length, brokenIndex: i, reason: "invalid_sequence_number" };
    }
    if (i === 0) {
      if (!allowWindowStart && (seq !== 1 || entry?.prevHash !== "GENESIS")) {
        return { valid: false, count: list.length, brokenIndex: 0, reason: "broken_genesis_link" };
      }
    } else {
      const prev = list[i - 1];
      if (seq !== Number(prev.seq) + 1) {
        return { valid: false, count: list.length, brokenIndex: i, reason: "missing_sequence_gap" };
      }
      if (entry.prevHash !== prev.entryHash) {
        return { valid: false, count: list.length, brokenIndex: i, reason: "prev_hash_mismatch" };
      }
    }

    const expectedHash = computeAuditEntryHash(entry, options);
    if (entry.entryHash !== expectedHash) {
      return { valid: false, count: list.length, brokenIndex: i, reason: "entry_hash_tampered" };
    }
  }

  return { valid: true, count: list.length, brokenIndex: null, reason: null };
}

async function listAuditLogs(options = {}) {
  const limit = Math.max(1, Math.min(200, Number(options.limit || 50)));
  const col =
    options.col !== undefined
      ? options.col
      : isMongoConfigured()
        ? await tryMongoCollection(AUDIT_COLLECTION)
        : null;
  if (!col || typeof col.find !== "function") {
    return {
      entries: [],
      integrity: { valid: true, count: 0, brokenIndex: null, reason: null },
    };
  }
  const cursor = col.find({});
  const sorted = typeof cursor?.sort === "function" ? cursor.sort({ seq: -1, createdAt: -1 }) : cursor;
  const limited = typeof sorted?.limit === "function" ? sorted.limit(limit) : sorted;
  const raw = await limited.toArray();
  const docs = Array.isArray(raw) ? raw : [];
  const lowestSeq = docs.reduce((min, doc) => Math.min(min, Number(doc?.seq || Infinity)), Infinity);
  const integrity = verifyAuditChain(docs, {
    allowWindowStart: lowestSeq > 1,
    hmacSecret: options.hmacSecret,
  });

  const entries = [...docs]
    .sort((a, b) => Number(b?.seq || 0) - Number(a?.seq || 0))
    .map((doc) => ({
      id: String(doc._id || ""),
      seq: Number(doc.seq || 0),
      ts: String(doc.ts || ""),
      actorUid: String(doc.actorUid || ""),
      actorRole: String(doc.actorRole || "user"),
      action: String(doc.action || ""),
      targetType: String(doc.targetType || ""),
      targetId: String(doc.targetId || ""),
      ip: String(doc.ip || ""),
      status: String(doc.status || "success"),
      details: doc.details && typeof doc.details === "object" ? doc.details : {},
      prevHash: String(doc.prevHash || ""),
      entryHash: String(doc.entryHash || ""),
    }));

  return { entries, integrity };
}

module.exports = {
  AUDIT_COLLECTION,
  computeAuditEntryHash,
  listAuditLogs,
  maskIpForAudit,
  recordAuditEvent,
  sanitizeAuditMetadata,
  verifyAuditChain,
};
