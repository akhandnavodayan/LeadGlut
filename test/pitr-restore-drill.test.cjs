"use strict";

const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const zlib = require("node:zlib");
const { pathToFileURL } = require("node:url");

const { assertSafeRestoreTarget, serializeNdjsonDoc } = require("../lib/backup-utils");

test("streaming NDJSON restore drill restores snapshot into an isolated NEW database cleanly with timing and checksums", async () => {
  const { computeFileSha256, restoreStreamingNdjsonArchive } = await import(
    pathToFileURL(path.join(__dirname, "../scripts/restore-backup-test.mjs")).href
  );

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "leadglut-pitr-drill-"));
  const archivePath = path.join(tmpDir, "leadglut-backup-leadglut-2026-12-30.ndjson.gz");

  try {
    const lines = [
      JSON.stringify({ __meta: true, dbName: "leadglut", createdAt: "2026-12-30T02:00:00.000Z" }),
      serializeNdjsonDoc("wallet_accounts", { _id: "u-alice", walletBalancePaise: 25000, updatedAt: new Date("2026-12-30T01:00:00.000Z") }),
      serializeNdjsonDoc("saved_leads", { _id: "sl-1", userId: "u-alice", businessName: "Apex Clinic" }),
      serializeNdjsonDoc("saved_leads", { _id: "sl-2", userId: "u-alice", businessName: "Bajaj Pharmacy" }),
    ];
    const gz = zlib.gzipSync(Buffer.from(`${lines.join("\n")}\n`, "utf8"));
    fs.writeFileSync(archivePath, gz);

    const sha = await computeFileSha256(archivePath);
    assert.equal(sha.length, 64);

    // Prepare isolated DB store holding both live `leadglut` and target NEW DB `leadglut_restore_drill_new`
    const dbStores = new Map([
      ["leadglut", new Map([["wallet_accounts", [{ _id: "u-live", walletBalancePaise: 99999 }]]])],
    ]);
    const fakeClient = {
      db(dbName) {
        if (!dbStores.has(dbName)) dbStores.set(dbName, new Map());
        const cols = dbStores.get(dbName);
        return {
          collection(colName) {
            if (!cols.has(colName)) cols.set(colName, []);
            return {
              async deleteMany() {
                cols.set(colName, []);
              },
              async insertMany(docs) {
                cols.get(colName).push(...docs);
              },
              async countDocuments() {
                return cols.get(colName).length;
              },
            };
          },
        };
      },
    };

    // Trying to restore over live `leadglut` MUST abort immediately before any writes
    await assert.rejects(
      () => restoreStreamingNdjsonArchive(archivePath, fakeClient, "leadglut", false),
      /Refusing to restore directly into live database/,
    );
    assert.equal(dbStores.get("leadglut").get("wallet_accounts")[0].walletBalancePaise, 99999);

    // Restoring into NEW isolated DB succeeds & preserves live `leadglut` untouched
    const startedMs = performance.now();
    const res = await restoreStreamingNdjsonArchive(
      archivePath,
      fakeClient,
      "leadglut_restore_drill_20261230",
      false,
    );
    const elapsedMs = performance.now() - startedMs;

    assert.equal(res.sourceDb, "leadglut");
    assert.equal(res.totalDocs, 3);
    assert.deepEqual(res.verifiedCounts, { wallet_accounts: 1, saved_leads: 2 });
    assert.ok(elapsedMs < 5000);
    assert.equal(dbStores.get("leadglut").get("wallet_accounts")[0]._id, "u-live");
    assert.equal(dbStores.get("leadglut_restore_drill_20261230").get("saved_leads").length, 2);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("BACKUP-RESTORE-RUNBOOK documents Atlas M0 free-tier PITR status, RPO/RTO, and new-DB drill steps", () => {
  assert.equal(
    assertSafeRestoreTarget({ sourceDb: "leadglut", targetDb: "leadglut_restore_drill_test" }),
    "leadglut_restore_drill_test",
  );
  const doc = fs.readFileSync(
    path.join(__dirname, "../docs/BACKUP-RESTORE-RUNBOOK.md"),
    "utf8",
  );
  assert.match(doc, /Atlas M0 Free Tier/i);
  assert.match(doc, /leadglut_restore_drill/);
  assert.match(doc, /RPO <= 24h/i);
  assert.match(doc, /RTO <= 1h/i);
});
