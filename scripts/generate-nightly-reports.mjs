#!/usr/bin/env node
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";

const require = createRequire(import.meta.url);
const {
  buildNightlyReportPayload,
  persistNightlyReport,
} = require("../lib/nightly-reports");
const { ensureMongoIndexes, mongoDb } = require("../lib/mongo-client");

const dryRun = process.argv.includes("--dry-run");

export async function runNightlyReports({ dryRunMode = dryRun } = {}) {
  if (dryRunMode || !process.env.MONGODB_URI) {
    const sample = buildNightlyReportPayload({
      workspaceOwnerUid: "dry_run_workspace",
      leads: [
        {
          id: "l1",
          name: "Metro Dental",
          category: "Dental Clinics",
          location: "Lucknow, UP",
          contactStatus: "sent",
          whatsappReplied: true,
          crmStage: "replied",
        },
        {
          id: "l2",
          name: "CureMed Pharmacy",
          category: "Medical Stores",
          location: "Pune, MH",
          smsStatus: "sent",
          crmStage: "won",
        },
      ],
      transactions: [{ type: "lead_purchase", amount: -2 }],
    });
    console.log(
      JSON.stringify({
        event: "nightly_report.dry_run",
        dateKey: sample.dateKey,
        funnel: sample.funnel,
        roi: sample.roi,
      }),
    );
    return { generatedCount: 1, sample };
  }

  await ensureMongoIndexes();
  const db = await mongoDb();
  const savedCol = db.collection("saved_leads");
  const txCol = db.collection("wallet_transactions");
  const ownerUids = await savedCol.distinct("userId");

  let generatedCount = 0;
  for (const ownerUid of ownerUids) {
    if (!ownerUid || typeof ownerUid !== "string") continue;
    const [leads, transactions] = await Promise.all([
      savedCol.find({ userId: ownerUid }).batchSize(250).toArray(),
      txCol.find({ uid: ownerUid }).sort({ createdAtMs: -1 }).limit(500).toArray(),
    ]);
    const report = buildNightlyReportPayload({
      workspaceOwnerUid: ownerUid,
      leads,
      transactions,
    });
    await persistNightlyReport(report);
    generatedCount += 1;
  }

  console.log(
    JSON.stringify({
      event: "nightly_report.complete",
      generatedCount,
      generatedAt: new Date().toISOString(),
    }),
  );
  return { generatedCount };
}

const isEntrypoint =
  process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;

if (isEntrypoint) {
  runNightlyReports().catch((error) => {
    console.error(
      JSON.stringify({
        event: "nightly_report.failed",
        message: error instanceof Error ? error.message : String(error),
      }),
    );
    process.exit(1);
  });
}
