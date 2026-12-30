#!/usr/bin/env node
"use strict";

import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const siteRoot = path.resolve(__dirname, "..");

for (const candidate of [
  path.join(siteRoot, ".env.local"),
  path.join(siteRoot, ".env"),
  path.resolve(siteRoot, "..", ".env"),
]) {
  if (existsSync(candidate)) {
    try {
      process.loadEnvFile?.(candidate);
    } catch {
      // Optional env loading
    }
  }
}

const { closeMongoClient, isMongoConfigured, mongoCollection } = require("../lib/mongo-client");
const { archiveColdOutreachHistory, restoreArchivedOutreach } = require("../lib/archive-store");

function parseFlag(name, fallback = null) {
  const prefix = `--${name}=`;
  const match = process.argv.find((arg) => arg.startsWith(prefix));
  if (match) return match.slice(prefix.length);
  return process.argv.includes(`--${name}`) ? true : fallback;
}

async function main() {
  if (!isMongoConfigured()) {
    console.error("MONGODB_URI is not configured. Refusing archive run.");
    process.exitCode = 1;
    return;
  }

  const dryRun = Boolean(parseFlag("dry-run", !process.argv.includes("--apply")));
  const restoreUid = typeof parseFlag("restore-user", "") === "string" ? String(parseFlag("restore-user", "")).trim() : "";
  const days = Number(parseFlag("days", "90")) || 90;
  const batchSize = Number(parseFlag("batch-size", "200")) || 200;

  const [liveCol, archiveCol] = await Promise.all([
    mongoCollection("outreach_history"),
    mongoCollection("outreach_history_archive"),
  ]);

  if (restoreUid) {
    const leadId = typeof parseFlag("lead-id", "") === "string" ? String(parseFlag("lead-id", "")).trim() || null : null;
    const summary = await restoreArchivedOutreach({
      archiveCol,
      liveCol,
      userId: restoreUid,
      leadId,
      dryRun,
    });
    console.log(JSON.stringify({ mode: "restore", ...summary }, null, 2));
    return;
  }

  const summary = await archiveColdOutreachHistory({
    liveCol,
    archiveCol,
    cutoffDays: days,
    batchSize,
    dryRun,
  });
  console.log(JSON.stringify({ mode: "archive", ...summary }, null, 2));
}

main()
  .catch((error) => {
    console.error("Archive script failed:", error?.message || error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await closeMongoClient();
  });
