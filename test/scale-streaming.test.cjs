const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const zlib = require("node:zlib");
const { Readable } = require("node:stream");
const { pipeline } = require("node:stream/promises");
const { pathToFileURL } = require("node:url");

const SITE_DIR = path.resolve(__dirname, "..");

test("#20 CSV export streams UTF-8 BOM and bounded chunks via ReadableStream", async () => {
  const { iterateLeadsCsvChunks, buildLeadsCsv } = require("../lib/lead-export");
  const sampleLeads = Array.from({ length: 5 }, (_, idx) => ({
    id: `l-${idx}`,
    name: `Clinic ${idx}`,
    phone: `+91987654321${idx}`,
    category: "Dental",
    location: "Lucknow",
  }));

  const chunks = Array.from(iterateLeadsCsvChunks(sampleLeads, 2));
  assert.equal(chunks.length, 4, "1 header chunk + 3 bounded row chunks (2, 2, 1)");
  assert.ok(chunks[0].startsWith("\uFEFF"), "Starts with UTF-8 BOM");
  assert.equal(chunks.join(""), buildLeadsCsv(sampleLeads));

  const exportRoute = fs.readFileSync(
    path.join(SITE_DIR, "app/api/leads/export/route.ts"),
    "utf8",
  );
  assert.match(exportRoute, /new ReadableStream<Uint8Array>/);
  assert.match(exportRoute, /iterateLeadsCsvChunks/);
});

test("#20 NDJSON streaming backup & gunzip restore preserve EJSON types without full in-memory array", async () => {
  const {
    BACKUP_FILE_PATTERN,
    serializeNdjsonHeader,
    serializeNdjsonDoc,
    parseNdjsonLine,
    assertSafeRestoreTarget,
  } = require("../lib/backup-utils");

  assert.ok(BACKUP_FILE_PATTERN.test("leadglut-backup-leadglut-2026-12-29.ndjson.gz"));
  assert.throws(() => assertSafeRestoreTarget({ sourceDb: "leadglut", targetDb: "leadglut" }));

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "leadglut-ndjson-"));
  const outPath = path.join(tmpDir, "leadglut-backup-test.ndjson.gz");

  async function* genLines() {
    yield serializeNdjsonHeader({ dbName: "leadglut" });
    yield serializeNdjsonDoc("saved_leads", {
      _id: "doc_1",
      userId: "u1",
      purchasedAt: new Date("2026-06-01T00:00:00.000Z"),
    });
    yield serializeNdjsonDoc("wallet_accounts", {
      _id: "u1",
      walletBalancePaise: 50000,
    });
  }

  await pipeline(Readable.from(genLines()), zlib.createGzip(), fs.createWriteStream(outPath));
  const gunzipped = zlib.gunzipSync(fs.readFileSync(outPath)).toString("utf8").trim().split("\n");
  assert.equal(gunzipped.length, 3);
  const header = parseNdjsonLine(gunzipped[0]);
  const doc1 = parseNdjsonLine(gunzipped[1]);
  assert.equal(header.__meta, true);
  assert.equal(header.format, "leadglut-ndjson-v1");
  assert.equal(doc1.c, "saved_leads");
  assert.ok(doc1.d.purchasedAt instanceof Date);

  const backupScript = fs.readFileSync(path.join(SITE_DIR, "scripts/backup-mongodb.mjs"), "utf8");
  const restoreScript = fs.readFileSync(path.join(SITE_DIR, "scripts/restore-backup-test.mjs"), "utf8");
  assert.match(backupScript, /batchSize\(/);
  assert.match(backupScript, /colName\.endsWith\("\.chunks"\)/);
  assert.match(restoreScript, /parsed\.c\.endsWith\("\.chunks"\)/);
  assert.match(restoreScript, /restoreStreamingNdjsonArchive/);
});

test("#21 SSE frames serialize/parse incrementally and DashboardClient replaces QR setInterval polling", async () => {
  const ssePath = path.join(SITE_DIR, "lib/sse-events.ts");
  const { formatSseFrame, parseSseChunks } = await import(pathToFileURL(ssePath).href);

  const frame1 = formatSseFrame("whatsapp_status", { state: "qr", linked: false }, "1");
  const frame2 = formatSseFrame("sms_status", { state: "ready", remainingToday: 97 });
  const combined = `: keep-alive\n\n${frame1}${frame2.slice(0, 14)}`;

  const pass1 = parseSseChunks(combined);
  assert.equal(pass1.messages.length, 1);
  assert.equal(pass1.messages[0].event, "whatsapp_status");
  assert.deepEqual(pass1.messages[0].data, { state: "qr", linked: false });
  assert.ok(pass1.remainder.length > 0);

  const pass2 = parseSseChunks(pass1.remainder + frame2.slice(14));
  assert.equal(pass2.messages.length, 1);
  assert.equal(pass2.messages[0].event, "sms_status");
  assert.equal(pass2.messages[0].data.remainingToday, 97);

  const streamRoute = fs.readFileSync(
    path.join(SITE_DIR, "app/api/events/stream/route.ts"),
    "utf8",
  );
  assert.match(streamRoute, /text\/event-stream/);
  assert.match(streamRoute, /withApiRoute\("\/api\/events\/stream"/);
  assert.match(streamRoute, /enforceRateLimit/);

  const dashSrc = fs.readFileSync(path.join(SITE_DIR, "components/DashboardClient.tsx"), "utf8");
  assert.match(dashSrc, /connectWorkspaceSse/);
  assert.match(dashSrc, /channels=whatsapp&start=1/);
  assert.match(dashSrc, /channels=sms&start=1/);
});

test("#22 Nightly report generator builds KPI summary + CSV and surfaces alerts when ready", async () => {
  const { buildNightlyReportPayload } = require("../lib/nightly-reports");
  const report = buildNightlyReportPayload({
    workspaceOwnerUid: "owner_1",
    leads: [
      { id: "1", contactStatus: "sent", whatsappReplied: true, crmStage: "replied" },
      { id: "2", smsStatus: "sent", crmStage: "won" },
    ],
    transactions: [{ type: "lead_purchase", amount: -2 }],
    now: new Date("2026-12-29T02:00:00.000Z"),
  });

  assert.equal(report.dateKey, "2026-12-29");
  assert.equal(report.funnel.totalSaved, 2);
  assert.equal(report.funnel.wonCount, 1);
  assert.equal(report.roi.totalSpentRupees, 2);
  assert.match(report.csvSummary, /2026-12-29,2,2,1,1/);

  const alertsRoute = fs.readFileSync(path.join(SITE_DIR, "app/api/alerts/route.ts"), "utf8");
  const analyticsRoute = fs.readFileSync(path.join(SITE_DIR, "app/api/analytics/route.ts"), "utf8");
  assert.match(alertsRoute, /Nightly workspace report ready/);
  assert.match(analyticsRoute, /latestNightlyReport/);
});

test("#23 Cloud budget guide documents 50/80/100% thresholds and hard-stop vs email-only behavior", () => {
  const guide = fs.readFileSync(path.join(SITE_DIR, "docs/CLOUD-BUDGET-ALERTS.md"), "utf8");
  assert.match(guide, /50%/);
  assert.match(guide, /80%/);
  assert.match(guide, /100%/);
  assert.match(guide, /Hard stop/i);
  assert.match(guide, /Email-only/i);
  assert.match(guide, /Azure for Students/);
  assert.match(guide, /MongoDB Atlas/);
  assert.match(guide, /Firebase/);
});
