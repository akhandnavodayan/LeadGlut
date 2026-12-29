"use strict";

const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const zlib = require("node:zlib");
const { BSON } = require("mongodb");
const EJSON = BSON.EJSON;

const BACKUP_FILE_PATTERN = /^leadglut-backup-.*\.(ejson|ndjson|archive)\.gz$/i;

function serializeNdjsonHeader({ dbName, createdAt = new Date().toISOString() }) {
  return `${EJSON.stringify(
    {
      __meta: true,
      version: 2,
      format: "leadglut-ndjson-v1",
      dbName: String(dbName || "leadglut"),
      createdAt,
    },
    { relaxed: false },
  )}\n`;
}

function serializeNdjsonDoc(collection, doc) {
  return `${EJSON.stringify({ c: collection, d: doc }, { relaxed: false })}\n`;
}

function parseNdjsonLine(line) {
  const trimmed = String(line || "").trim();
  if (!trimmed) return null;
  return EJSON.parse(trimmed, { relaxed: false });
}

function serializeDatabaseSnapshot({
  dbName,
  collections,
  createdAt = new Date().toISOString(),
}) {
  const collectionCounts = {};
  let totalDocs = 0;
  for (const [name, docs] of Object.entries(collections || {})) {
    const arr = Array.isArray(docs) ? docs : [];
    collectionCounts[name] = arr.length;
    totalDocs += arr.length;
  }

  const payload = {
    version: 1,
    format: "leadglut-ejson-v1",
    dbName: String(dbName || "leadglut"),
    createdAt,
    totalDocs,
    collectionCounts,
    collections,
  };

  const json = EJSON.stringify(payload, { relaxed: false });
  const gzipped = zlib.gzipSync(Buffer.from(json, "utf8"), { level: 9 });
  const sha256 = crypto.createHash("sha256").update(gzipped).digest("hex");

  return {
    buffer: gzipped,
    sha256,
    bytes: gzipped.length,
    totalDocs,
    collectionCounts,
  };
}

function parseBackupArchive(gzippedBuffer) {
  if (!Buffer.isBuffer(gzippedBuffer) || gzippedBuffer.length === 0) {
    throw new Error("Backup archive is empty.");
  }
  const raw = zlib.gunzipSync(gzippedBuffer).toString("utf8");
  const parsed = EJSON.parse(raw, { relaxed: false });
  if (!parsed || typeof parsed !== "object" || !parsed.collections || typeof parsed.collections !== "object") {
    throw new Error("Backup archive format is invalid.");
  }
  const collectionCounts = {};
  let totalDocs = 0;
  for (const [name, docs] of Object.entries(parsed.collections)) {
    const len = Array.isArray(docs) ? docs.length : 0;
    collectionCounts[name] = len;
    totalDocs += len;
  }
  return {
    version: Number(parsed.version || 1),
    dbName: String(parsed.dbName || ""),
    createdAt: String(parsed.createdAt || ""),
    totalDocs,
    collectionCounts,
    collections: parsed.collections,
  };
}

function assertSafeRestoreTarget({ sourceDb, targetDb, force = false }) {
  const cleanTarget = String(targetDb || "").trim();
  const cleanSource = String(sourceDb || "").trim();
  if (!cleanTarget) {
    throw new Error("Target database name is required for restore.");
  }
  if (!force && (cleanTarget === cleanSource || cleanTarget === "leadglut")) {
    throw new Error(
      `Refusing to restore directly into live database "${cleanTarget}". Use a separate test database (e.g. "leadglut_restore_test") or pass --force.`,
    );
  }
  return cleanTarget;
}

function pruneExpiredBackups(backupDir, retentionDays = 14, nowMs = Date.now()) {
  if (!fs.existsSync(backupDir)) return [];
  const maxAgeMs = Math.max(1, Number(retentionDays) || 14) * 24 * 60 * 60 * 1000;
  const entries = fs
    .readdirSync(backupDir, { withFileTypes: true })
    .filter((entry) => entry.isFile() && BACKUP_FILE_PATTERN.test(entry.name))
    .map((entry) => {
      const fullPath = path.join(backupDir, entry.name);
      const stat = fs.statSync(fullPath);
      return { name: entry.name, fullPath, mtimeMs: stat.mtimeMs };
    })
    .sort((a, b) => b.mtimeMs - a.mtimeMs);

  // Never delete the newest archive even if it is old.
  const removed = [];
  for (let i = 1; i < entries.length; i += 1) {
    const item = entries[i];
    if (nowMs - item.mtimeMs > maxAgeMs) {
      fs.unlinkSync(item.fullPath);
      const manifestPath = `${item.fullPath}.sha256`;
      if (fs.existsSync(manifestPath)) {
        fs.unlinkSync(manifestPath);
      }
      removed.push(item.name);
    }
  }
  return removed;
}

function buildAzureBlobUploadUrl(containerSasUrl, fileName) {
  const parsed = new URL(String(containerSasUrl || "").trim());
  if (parsed.protocol !== "https:") {
    throw new Error("BACKUP_AZURE_BLOB_SAS_URL must use https://");
  }
  const cleanFile = encodeURIComponent(path.basename(fileName));
  const basePath = parsed.pathname.replace(/\/+$/, "");
  parsed.pathname = `${basePath}/${cleanFile}`;
  return parsed.toString();
}

function resolveOffsiteTarget(env = process.env) {
  const s3Bucket = typeof env.BACKUP_S3_BUCKET === "string" ? env.BACKUP_S3_BUCKET.trim() : "";
  const azureSas = typeof env.BACKUP_AZURE_BLOB_SAS_URL === "string"
    ? env.BACKUP_AZURE_BLOB_SAS_URL.trim()
    : "";
  if (s3Bucket) return "s3";
  if (azureSas) return "azure_blob";
  return "none";
}

module.exports = {
  BACKUP_FILE_PATTERN,
  assertSafeRestoreTarget,
  buildAzureBlobUploadUrl,
  parseBackupArchive,
  parseNdjsonLine,
  pruneExpiredBackups,
  resolveOffsiteTarget,
  serializeDatabaseSnapshot,
  serializeNdjsonDoc,
  serializeNdjsonHeader,
};
