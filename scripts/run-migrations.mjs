#!/usr/bin/env node
import path from "node:path";
import { createRequire } from "node:module";
import { MongoClient } from "mongodb";

const require = createRequire(import.meta.url);
const { loadMigrationFiles, runOrderedMigrations } = require("../lib/migrations-runner");

const dryRun = process.argv.includes("--dry-run");
const testCopy = process.argv.includes("--test-copy");
const applyLive = process.argv.includes("--apply-live");
const migrationsDir = path.resolve(process.cwd(), "migrations");

async function main() {
  if (dryRun) {
    const files = loadMigrationFiles(migrationsDir);
    console.log(
      JSON.stringify({
        event: "migrations.dry_run",
        migrations: files.map((f) => ({ version: f.version, description: f.description, checksumSha256: f.checksumSha256 })),
      }, null, 2),
    );
    return;
  }

  const uri = process.env.MONGODB_URI?.trim() || "";
  if (!uri) {
    console.error("MONGODB_URI is required unless running --dry-run.");
    process.exit(1);
  }

  const liveDb = process.env.MONGODB_DB?.trim() || "leadglut";
  const targetDb = testCopy
    ? (process.env.MONGODB_MIGRATION_TEST_DB?.trim() || "leadglut_migration_test")
    : liveDb;

  if (targetDb === liveDb && !applyLive) {
    console.error(
      `Refusing to migrate live DB "${liveDb}" without --apply-live. Run with --test-copy first.`,
    );
    process.exit(1);
  }

  const client = new MongoClient(uri, { maxPoolSize: 2, serverSelectionTimeoutMS: 8000 });
  await client.connect();
  try {
    const res = await runOrderedMigrations({ db: client.db(targetDb), migrationsDir });
    console.log(JSON.stringify({ event: "migrations.complete", targetDb, ...res }, null, 2));
  } finally {
    await client.close();
  }
}

main().catch((err) => {
  console.error(JSON.stringify({ event: "migrations.failed", message: err?.message || String(err) }));
  process.exit(1);
});
