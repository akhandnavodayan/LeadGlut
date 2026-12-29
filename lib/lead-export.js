"use strict";

const { auditLeadWebsite, stageLabel } = require("./lead-crm");

function formatCellValue(value, options = {}) {
  const raw = value === null || value === undefined ? "" : String(value);
  const compact = raw.replace(/\r\n/g, " ").replace(/[\r\n]/g, " ").trim();
  if (!compact) return "\"\"";

  let safe = compact;
  const isPurePhone = Boolean(options.allowSignedPhone) && /^\+\d{6,16}$/.test(compact.replace(/[\s()-]/g, ""));
  if (!isPurePhone && /^[=+\-@\t\r]/.test(safe)) {
    safe = `'${safe}`;
  }
  return `"${safe.replace(/"/g, "\"\"")}"`;
}

const CSV_HEADERS = [
  "Name",
  "Phone",
  "Email",
  "Instagram",
  "Category",
  "Location",
  "Website",
  "Website Audit",
  "CRM Stage",
  "Follow-Up Date",
  "Last Call Outcome",
  "WhatsApp Status",
  "Last WhatsApp Reply",
  "SMS Status",
  "Email Status",
  "Instagram Status",
  "Assigned To",
  "Notes",
];

function serializeLeadCsvRow(lead) {
  const audit = auditLeadWebsite(lead?.website, lead?.instagram);
  const values = [
    formatCellValue(lead?.name || ""),
    formatCellValue(lead?.phone || "", { allowSignedPhone: true }),
    formatCellValue(lead?.email || ""),
    formatCellValue(lead?.instagram || ""),
    formatCellValue(lead?.category || ""),
    formatCellValue(lead?.location || ""),
    formatCellValue(lead?.website || ""),
    formatCellValue(audit.label),
    formatCellValue(stageLabel(lead?.crmStage || "new")),
    formatCellValue(lead?.followUpAt ? String(lead.followUpAt).slice(0, 16) : ""),
    formatCellValue(lead?.lastCallOutcome || ""),
    formatCellValue(lead?.contactedAt || lead?.contactStatus === "sent" ? "sent" : (lead?.contactStatus || "")),
    formatCellValue(lead?.lastReplyText || ""),
    formatCellValue(lead?.smsSentAt || lead?.smsStatus === "sent" ? "sent" : (lead?.smsStatus || "")),
    formatCellValue(lead?.emailedAt || lead?.emailStatus === "sent" ? "sent" : (lead?.emailStatus || "")),
    formatCellValue(lead?.instagramStatus || ""),
    formatCellValue(lead?.assignedToEmail || lead?.assignedToName || ""),
    formatCellValue(lead?.crmNotes || ""),
  ];
  return values.join(",");
}

/**
 * Yields bounded UTF-8 CSV chunks (`header + chunkSize rows` per step) so huge lead exports
 * stream without building the entire spreadsheet string in RAM.
 */
function* iterateLeadsCsvChunks(leads = [], chunkSize = 100) {
  const safeChunkSize = Math.max(1, Number(chunkSize) || 100);
  const headerLine = `\uFEFF${CSV_HEADERS.map((h) => formatCellValue(h)).join(",")}\r\n`;
  yield headerLine;

  const list = Array.isArray(leads) ? leads : [];
  for (let i = 0; i < list.length; i += safeChunkSize) {
    const slice = list.slice(i, i + safeChunkSize);
    const chunkLines = slice.map((lead) => serializeLeadCsvRow(lead)).join("\r\n");
    if (chunkLines) {
      yield `${chunkLines}\r\n`;
    }
  }
}

function buildLeadsCsv(leads = []) {
  return Array.from(iterateLeadsCsvChunks(leads, Math.max(100, Array.isArray(leads) ? leads.length : 100))).join("");
}

module.exports = {
  CSV_HEADERS,
  buildLeadsCsv,
  formatCellValue,
  iterateLeadsCsvChunks,
  serializeLeadCsvRow,
};
