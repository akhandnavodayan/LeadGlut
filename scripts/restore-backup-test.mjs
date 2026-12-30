#!/usr/bin/env node
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";
import zlib from "node:zlib";
import { createRequire } from "node:module";
import { MongoClient } from "mongodb";

const require = createRequire(import.meta.url);
const {
  assertSafeRestoreTarget,
  parseBackupArchive,
  parseNdjsonLine,
} = require("../lib/backup-utils");

const args = process.argv.slice(2).filter((arg) => arg !== "--");
const force = args.includes("--force");
const archiveArg = args.find((arg) => !arg.startsWith("--"));

const isCliEntry = Boolean(
  process.argv[1] && path.basename(process.argv[1]) === "restore-backup-test.mjs",
);

if (!archiveArg && isCliEntry) {
  console.error("Usage: node scripts/restore-backup-test.mjs <path-to-backup.{ndjson|ejson}.gz>");
  process.exit(1);
}

export function computeFileSha256(filePath) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash("sha256");
    const stream = fs.createReadStream(filePath);
    stream.on("data", (chunk) => hash.update(chunk));
    stream.on("end", () => resolve(hash.digest("hex")));
    stream.on("error", reject);
  });
}

export async function restoreStreamingNdjsonArchive(archivePath, client, targetDbName, forceRestore) {
  const gunzip = fs.createReadStream(archivePath).pipe(zlib.createGunzip());
  const rl = readline.createInterface({ input: gunzip, crlfDelay: Infinity });

  let sourceDb = "";
  let totalDocs = 0;
  let checkedSafety = false;
  const clearedCollections = new Set();
  const batchByCollection = new Map();
  const verifiedCounts = {};

  const flushBatch = async (db, colName) => {
    const pending = batchByCollection.get(colName);
    if (!pending || pending.length === 0) return;
    batchByCollection.set(colName, []);
    await db.collection(colName).insertMany(pending, { ordered: false });
  };

  let targetDb = null;
  for await (const line of rl) {
    const parsed = parseNdjsonLine(line);
    if (!parsed) continue;
    if (parsed.__meta) {
      sourceDb = String(parsed.dbName || "");
      assertSafeRestoreTarget({ sourceDb, targetDb: targetDbName, force: forceRestore });
      checkedSafety = true;
      targetDb = client.db(targetDbName);
      continue;
    }
    if (!checkedSafety) {
      assertSafeRestoreTarget({ sourceDb, targetDb: targetDbName, force: forceRestore });
      checkedSafety = true;
      targetDb = client.db(targetDbName);
    }
    if (typeof parsed.c === "string" && parsed.d && targetDb) {
      if (!clearedCollections.has(parsed.c)) {
        clearedCollections.add(parsed.c);
        await targetDb.collection(parsed.c).deleteMany({});
      }
      const list = batchByCollection.get(parsed.c) || [];
      list.push(parsed.d);
      totalDocs += 1;
      batchByCollection.set(parsed.c, list);
      const flushLimit = parsed.c.endsWith(".chunks") ? 15 : 250;
      if (list.length >= flushLimit) {
        await flushBatch(targetDb, parsed.c);
      }
    }
  }

  if (targetDb) {
    for (const colName of clearedCollections) {
      await flushBatch(targetDb, colName);
      verifiedCounts[colName] = await targetDb.collection(colName).countDocuments();
    }
  }

  return { sourceDb, totalDocs, verifiedCounts };
}

async function main() {
  const uri = process.env.MONGODB_URI?.trim() || "";
  const targetDbName = process.env.MONGODB_RESTORE_TEST_DB?.trim() || "leadglut_restore_test";
  if (!uri) {
    console.error("MONGODB_URI is required.");
    process.exit(1);
  }

  const startedAtMs = Date.now();
  const archivePath = path.resolve(archiveArg);
  const actualSha = await computeFileSha256(archivePath);
  const manifestPath = `${archivePath}.sha256`;
  if (fs.existsSync(manifestPath)) {
    const expectedSha = fs.readFileSync(manifestPath, "utf8").trim().split(/\s+/)[0];
    if (expectedSha && expectedSha !== actualSha) {
      throw new Error(`Checksum mismatch for ${archivePath}`);
    }
  }

  const client = new MongoClient(uri, {
    maxPoolSize: 4,
    serverSelectionTimeoutMS: 8000,
    socketTimeoutMS: 120_000,
  });
  await client.connect();

  try {
    let summary;
    if (archivePath.endsWith(".ndjson.gz")) {
      summary = await restoreStreamingNdjsonArchive(archivePath, client, targetDbName, force);
    } else {
      const buffer = fs.readFileSync(archivePath);
      const parsed = parseBackupArchive(buffer);
      assertSafeRestoreTarget({
        sourceDb: parsed.dbName,
        targetDb: targetDbName,
        force,
      });
      const targetDb = client.db(targetDbName);
      const verifiedCounts = {};
      for (const [colName, docs] of Object.entries(parsed.collections)) {
        if (!Array.isArray(docs)) continue;
        const col = targetDb.collection(colName);
        await col.deleteMany({});
        for (let i = 0; i < docs.length; i += 250) {
          await col.insertMany(docs.slice(i, i + 250), { ordered: false });
        }
        verifiedCounts[colName] = await col.countDocuments();
      }
      summary = {
        sourceDb: parsed.dbName,
        totalDocs: parsed.totalDocs,
        verifiedCounts,
      };
    }

    const durationMs = Math.max(1, Date.now() - startedAtMs);
    console.log(
      JSON.stringify({
        event: "backup.restore_verified",
        sourceDb: summary.sourceDb,
        targetDb: targetDbName,
        sha256: actualSha,
        expectedTotalDocs: summary.totalDocs,
        verifiedTotalDocs: Object.values(summary.verifiedCounts).reduce((a, b) => a + b, 0),
        durationMs,
        durationSec: Number((durationMs / 1000).toFixed(3)),
        collections: summary.verifiedCounts,
      }),
    );
  } finally {
    await client.close();
  }
}

if (archiveArg && isCliEntry) {
  main().catch((err) => {
    console.error(
      JSON.stringify({
        event: "backup.restore_failed",
        message: err instanceof Error ? err.message : String(err),
      }),
    );
    process.exit(1);
  });
}
