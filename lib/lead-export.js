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

function buildLeadsCsv(leads = []) {
  const headers = [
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

  const rows = [headers.map((h) => formatCellValue(h)).join(",")];

  for (const lead of leads) {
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
    rows.push(values.join(","));
  }

  return `\uFEFF${rows.join("\r\n")}\r\n`;
}

module.exports = {
  buildLeadsCsv,
  formatCellValue,
};
