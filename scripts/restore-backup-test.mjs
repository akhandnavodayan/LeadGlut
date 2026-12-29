#!/usr/bin/env node
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { MongoClient } from "mongodb";

const require = createRequire(import.meta.url);
const {
  assertSafeRestoreTarget,
  parseBackupArchive,
} = require("../lib/backup-utils");

const args = process.argv.slice(2).filter((arg) => arg !== "--");
const force = args.includes("--force");
const archiveArg = args.find((arg) => !arg.startsWith("--"));

if (!archiveArg) {
  console.error("Usage: node scripts/restore-backup-test.mjs <path-to-backup.ejson.gz>");
  process.exit(1);
}

const uri = process.env.MONGODB_URI?.trim() || "";
const targetDbName = process.env.MONGODB_RESTORE_TEST_DB?.trim() || "leadglut_restore_test";
if (!uri) {
  console.error("MONGODB_URI is required.");
  process.exit(1);
}

async function main() {
  const startedAtMs = Date.now();
  const archivePath = path.resolve(archiveArg);
  const buffer = fs.readFileSync(archivePath);
  const actualSha = crypto.createHash("sha256").update(buffer).digest("hex");
  const manifestPath = `${archivePath}.sha256`;
  if (fs.existsSync(manifestPath)) {
    const expectedSha = fs.readFileSync(manifestPath, "utf8").trim().split(/\s+/)[0];
    if (expectedSha && expectedSha !== actualSha) {
      throw new Error(`Checksum mismatch for ${archivePath}`);
    }
  }

  const parsed = parseBackupArchive(buffer);
  assertSafeRestoreTarget({
    sourceDb: parsed.dbName,
    targetDb: targetDbName,
    force,
  });

  const client = new MongoClient(uri, {
    maxPoolSize: 4,
    serverSelectionTimeoutMS: 8000,
  });
  await client.connect();
  try {
    const targetDb = client.db(targetDbName);
    const verifiedCounts = {};
    for (const [colName, docs] of Object.entries(parsed.collections)) {
      if (!Array.isArray(docs)) continue;
      const col = targetDb.collection(colName);
      await col.deleteMany({});
      if (docs.length > 0) {
        await col.insertMany(docs, { ordered: false });
      }
      verifiedCounts[colName] = await col.countDocuments();
    }

    const durationMs = Math.max(1, Date.now() - startedAtMs);
    console.log(
      JSON.stringify({
        event: "backup.restore_verified",
        sourceDb: parsed.dbName,
        targetDb: targetDbName,
        sha256: actualSha,
        expectedTotalDocs: parsed.totalDocs,
        verifiedTotalDocs: Object.values(verifiedCounts).reduce((a, b) => a + b, 0),
        durationMs,
        durationSec: Number((durationMs / 1000).toFixed(3)),
        collections: verifiedCounts,
      }),
    );
  } finally {
    await client.close();
  }
}

main().catch((err) => {
  console.error(
    JSON.stringify({
      event: "backup.restore_failed",
      message: err instanceof Error ? err.message : String(err),
    }),
  );
  process.exit(1);
});
