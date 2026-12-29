"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { ObjectId } = require("mongodb");

const {
  assertSafeRestoreTarget,
  buildAzureBlobUploadUrl,
  parseBackupArchive,
  pruneExpiredBackups,
  resolveOffsiteTarget,
  serializeDatabaseSnapshot,
} = require("../lib/backup-utils");

test("backup snapshot serializes EJSON types losslessly into gzip and verifies roundtrip", () => {
  const sampleId = new ObjectId();
  const sampleDate = new Date("2026-12-29T00:00:00.000Z");

  const snap = serializeDatabaseSnapshot({
    dbName: "leadglut",
    collections: {
      wallet_accounts: [{ _id: sampleId, uid: "u1", walletBalancePaise: 50000, updatedAt: sampleDate }],
      leads: [{ _id: "lead-1", phone: "+919876543210", buyerUid: "u1" }],
    },
  });

  assert.ok(Buffer.isBuffer(snap.buffer));
  assert.equal(snap.totalDocs, 2);
  assert.equal(snap.sha256.length, 64);

  const restored = parseBackupArchive(snap.buffer);
  assert.equal(restored.dbName, "leadglut");
  assert.equal(restored.totalDocs, 2);
  assert.equal(restored.collectionCounts.wallet_accounts, 1);
  assert.equal(restored.collectionCounts.leads, 1);
  assert.equal(restored.collections.wallet_accounts[0]._id.toString(), sampleId.toString());
  assert.equal(restored.collections.wallet_accounts[0].updatedAt.toISOString(), sampleDate.toISOString());
});

test("restore guard refuses overwriting live database unless --force is set", () => {
  assert.throws(
    () => assertSafeRestoreTarget({ sourceDb: "leadglut", targetDb: "leadglut" }),
    /Refusing to restore directly into live database/,
  );
  assert.throws(
    () => assertSafeRestoreTarget({ sourceDb: "leadglut_staging", targetDb: "leadglut_staging" }),
    /Refusing to restore directly into live database/,
  );
  assert.equal(
    assertSafeRestoreTarget({ sourceDb: "leadglut", targetDb: "leadglut_restore_test" }),
    "leadglut_restore_test",
  );
});

test("pruneExpiredBackups deletes stale archives while always keeping the newest backup", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "leadglut-bak-"));
  try {
    const newest = path.join(dir, "leadglut-backup-leadglut-2026-12-29.ejson.gz");
    const older = path.join(dir, "leadglut-backup-leadglut-2026-11-01.ejson.gz");
    const olderSha = `${older}.sha256`;
    fs.writeFileSync(newest, "new");
    fs.writeFileSync(older, "old");
    fs.writeFileSync(olderSha, "deadbeef");

    const nowMs = Date.now();
    const oldTime = new Date(nowMs - 20 * 24 * 60 * 60 * 1000);
    fs.utimesSync(older, oldTime, oldTime);
    fs.utimesSync(newest, new Date(nowMs - 1000), new Date(nowMs - 1000));

    const removed = pruneExpiredBackups(dir, 14, nowMs);
    assert.deepEqual(removed, ["leadglut-backup-leadglut-2026-11-01.ejson.gz"]);
    assert.equal(fs.existsSync(newest), true);
    assert.equal(fs.existsSync(older), false);
    assert.equal(fs.existsSync(olderSha), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("offsite upload helpers detect S3 or Azure Blob SAS safely", () => {
  assert.equal(resolveOffsiteTarget({}), "none");
  assert.equal(resolveOffsiteTarget({ BACKUP_S3_BUCKET: "my-bucket" }), "s3");
  assert.equal(
    resolveOffsiteTarget({ BACKUP_AZURE_BLOB_SAS_URL: "https://acct.blob.core.windows.net/bak?sv=2022" }),
    "azure_blob",
  );
  assert.equal(
    buildAzureBlobUploadUrl("https://acct.blob.core.windows.net/backups?sv=2022&sig=abc", "dump.ejson.gz"),
    "https://acct.blob.core.windows.net/backups/dump.ejson.gz?sv=2022&sig=abc",
  );
});

test("backup cron script, timed restore output, and runbook are present and valid", () => {
  const webRoot = path.resolve(__dirname, "..");
  const repoParent = path.resolve(webRoot, "..");
  const dailyScript = path.join(repoParent, "scripts", "daily-backup.sh");
  const restoreScript = path.join(webRoot, "scripts", "restore-backup-test.mjs");
  const runbook = path.join(webRoot, "docs", "BACKUP-RESTORE-RUNBOOK.md");

  assert.equal(fs.existsSync(dailyScript), true);
  assert.equal(fs.existsSync(restoreScript), true);
  assert.equal(fs.existsSync(runbook), true);

  const dailySrc = fs.readFileSync(dailyScript, "utf8");
  assert.match(dailySrc, /--install-cron/);
  assert.match(dailySrc, /backup-mongodb\.mjs/);

  const restoreSrc = fs.readFileSync(restoreScript, "utf8");
  assert.match(restoreSrc, /durationMs/);
  assert.match(restoreSrc, /durationSec/);

  const runbookText = fs.readFileSync(runbook, "utf8");
  assert.match(runbookText, /leadglut_restore_test/);
});
