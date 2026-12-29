"use strict";

const { computeOutreachAnalytics } = require("./analytics");
const { tryMongoCollection } = require("./mongo-client");

function formatUtcDateKey(date = new Date()) {
  return new Date(date).toISOString().slice(0, 10);
}

function buildNightlyReportCsv(report) {
  const headers = [
    "Date",
    "Total Saved Leads",
    "Contacted Leads",
    "WhatsApp Replies",
    "Deals Won",
    "Follow-Ups Due",
    "Spent (INR)",
    "Cost Per Reply (INR)",
    "Cost Per Won (INR)",
  ];
  const row = [
    report.dateKey,
    report.funnel.totalSaved,
    report.funnel.contactedAny,
    report.funnel.repliedCount,
    report.funnel.wonCount,
    report.funnel.followupDueCount,
    report.roi.totalSpentRupees,
    report.roi.costPerReply ?? "",
    report.roi.costPerWon ?? "",
  ];
  return `${headers.join(",")}\r\n${row.join(",")}\r\n`;
}

function buildNightlyReportPayload({
  workspaceOwnerUid,
  leads = [],
  transactions = [],
  now = new Date(),
}) {
  const nowMs = now instanceof Date ? now.getTime() : Date.now();
  const dateKey = formatUtcDateKey(nowMs);
  const analytics = computeOutreachAnalytics({ leads, transactions, nowMs });
  const payload = {
    workspaceOwnerUid: String(workspaceOwnerUid || "").trim(),
    dateKey,
    generatedAt: new Date(nowMs).toISOString(),
    generatedAtMs: nowMs,
    funnel: analytics.funnel,
    channels: analytics.channels,
    roi: analytics.roi,
    topCategories: analytics.topCategories.slice(0, 5),
    topCities: analytics.topCities.slice(0, 5),
  };
  return {
    ...payload,
    csvSummary: buildNightlyReportCsv(payload),
  };
}

async function persistNightlyReport(report) {
  if (!report?.workspaceOwnerUid || !report?.dateKey) return null;
  const col = await tryMongoCollection("nightly_reports");
  if (!col) return null;
  await col.updateOne(
    { workspaceOwnerUid: report.workspaceOwnerUid, dateKey: report.dateKey },
    { $set: report },
    { upsert: true },
  );
  return report;
}

async function loadLatestNightlyReport(workspaceOwnerUid) {
  const owner = String(workspaceOwnerUid || "").trim();
  if (!owner) return null;
  const col = await tryMongoCollection("nightly_reports");
  if (!col) return null;
  return col
    .find({ workspaceOwnerUid: owner }, { projection: { _id: 0 } })
    .sort({ dateKey: -1, generatedAtMs: -1 })
    .limit(1)
    .next();
}

module.exports = {
  buildNightlyReportCsv,
  buildNightlyReportPayload,
  formatUtcDateKey,
  loadLatestNightlyReport,
  persistNightlyReport,
};
