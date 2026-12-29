"use strict";

const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");

function loadMigrationFiles(migrationsDir) {
  if (!fs.existsSync(migrationsDir)) return [];
  return fs
    .readdirSync(migrationsDir, { withFileTypes: true })
    .filter((entry) => entry.isFile() && /^\d{4}_[a-zA-Z0-9_-]+\.(js|cjs)$/.test(entry.name))
    .map((entry) => {
      const fullPath = path.join(migrationsDir, entry.name);
      const source = fs.readFileSync(fullPath, "utf8");
      const checksumSha256 = crypto.createHash("sha256").update(source).digest("hex");
      const mod = require(fullPath);
      return {
        version: entry.name.replace(/\.(js|cjs)$/, ""),
        fileName: entry.name,
        description: String(mod.description || entry.name),
        checksumSha256,
        up: mod.up,
      };
    })
    .sort((a, b) => a.version.localeCompare(b.version));
}

async function runOrderedMigrations({
  db,
  migrationsDir,
  dryRun = false,
  now = new Date(),
}) {
  const migrations = loadMigrationFiles(migrationsDir);
  const col = db.collection("schema_migrations");
  const appliedDocs = await col.find({}).toArray();
  const appliedByVersion = new Map(appliedDocs.map((d) => [String(d._id || d.version), d]));

  const appliedNow = [];
  const skipped = [];

  for (const mig of migrations) {
    const existing = appliedByVersion.get(mig.version);
    if (existing) {
      if (existing.checksumSha256 && existing.checksumSha256 !== mig.checksumSha256) {
        throw new Error(
          `Migration "${mig.version}" was modified after being applied. Create a new numbered migration instead.`,
        );
      }
      skipped.push(mig.version);
      continue;
    }

    if (dryRun) {
      appliedNow.push(mig.version);
      continue;
    }

    if (typeof mig.up !== "function") {
      throw new Error(`Migration "${mig.version}" is missing an async up(db) export.`);
    }
    await mig.up(db);
    await col.updateOne(
      { _id: mig.version },
      {
        $set: {
          _id: mig.version,
          version: mig.version,
          fileName: mig.fileName,
          description: mig.description,
          checksumSha256: mig.checksumSha256,
          appliedAt: now,
        },
      },
      { upsert: true },
    );
    appliedNow.push(mig.version);
  }

  return {
    totalDiscovered: migrations.length,
    appliedNow,
    skipped,
    dryRun,
  };
}

module.exports = {
  loadMigrationFiles,
  runOrderedMigrations,
};
