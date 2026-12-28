"use strict";

const CRM_STAGES = [
  { id: "new", label: "New", tone: "neutral" },
  { id: "contacted", label: "Contacted", tone: "info" },
  { id: "replied", label: "Replied", tone: "success" },
  { id: "interested", label: "Interested", tone: "accent" },
  { id: "followup", label: "Follow-up", tone: "warning" },
  { id: "won", label: "Deal Won", tone: "success" },
  { id: "not_interested", label: "Not Interested", tone: "muted" },
];

const CRM_STAGE_SET = new Set(CRM_STAGES.map((stage) => stage.id));

const CALL_OUTCOMES = [
  { id: "connected", label: "Connected" },
  { id: "callback", label: "Callback Requested" },
  { id: "busy", label: "Busy" },
  { id: "no_answer", label: "No Answer" },
  { id: "wrong_number", label: "Wrong Number" },
  { id: "won", label: "Closed / Won" },
];

const CALL_OUTCOME_SET = new Set(CALL_OUTCOMES.map((item) => item.id));

function normalizeCrmStage(value, fallback = "new") {
  if (typeof value !== "string") return fallback;
  const normalized = value.trim().toLowerCase().replace(/[\s-]+/g, "_");
  if (normalized === "follow_up") return "followup";
  if (normalized === "closed_won" || normalized === "deal_won") return "won";
  return CRM_STAGE_SET.has(normalized) ? normalized : fallback;
}

function normalizeCallOutcome(value) {
  if (value === undefined || value === null || value === "") return null;
  if (typeof value !== "string") return null;
  const normalized = value.trim().toLowerCase().replace(/[\s-]+/g, "_");
  return CALL_OUTCOME_SET.has(normalized) ? normalized : null;
}

function sanitizeCrmNotes(value) {
  if (value === undefined) return undefined;
  if (value === null) return "";
  if (typeof value !== "string") return "";
  return value.replace(/\r\n/g, "\n").trim().slice(0, 1500);
}

function normalizeFollowUpIso(value) {
  if (value === undefined) return undefined;
  if (value === null || value === "") return null;
  const ms = new Date(value).getTime();
  if (!Number.isFinite(ms) || ms <= 0) return null;
  return new Date(ms).toISOString();
}

function auditLeadWebsite(website, instagram) {
  const rawWebsite = typeof website === "string" ? website.trim() : "";
  const rawInstagram = typeof instagram === "string" ? instagram.trim() : "";
  if (!rawWebsite) {
    if (rawInstagram) {
      return { tag: "social_only", label: "Social Only" };
    }
    return { tag: "no_website", label: "No Website" };
  }
  const lower = rawWebsite.toLowerCase();
  if (
    lower.includes("instagram.com") ||
    lower.includes("facebook.com") ||
    lower.includes("fb.com") ||
    lower.includes("wa.me") ||
    lower.includes("justdial.com") ||
    lower.includes("indiamart.com") ||
    lower.includes("linktr.ee")
  ) {
    return { tag: "social_only", label: "Directory / Social" };
  }
  return { tag: "has_website", label: "Has Website" };
}

function isFollowUpDue(followUpAt, nowMs = Date.now()) {
  if (!followUpAt) return null;
  const ms = new Date(followUpAt).getTime();
  if (!Number.isFinite(ms) || ms <= 0) return null;
  const nowDate = new Date(nowMs);
  const dueDate = new Date(ms);
  const startOfToday = new Date(nowDate.getFullYear(), nowDate.getMonth(), nowDate.getDate()).getTime();
  const endOfToday = startOfToday + 24 * 60 * 60 * 1000 - 1;
  if (ms < startOfToday || ms <= nowMs - 60_000) return "overdue";
  if (dueDate.getTime() <= endOfToday) return "today";
  return "upcoming";
}

function buildTelHref(rawPhone) {
  if (typeof rawPhone !== "string") return "";
  const trimmed = rawPhone.trim();
  if (!trimmed) return "";
  const digits = trimmed.replace(/\D/g, "");
  if (digits.length < 7) return "";
  if (trimmed.startsWith("+")) return `tel:+${digits}`;
  if (digits.length === 10 && /^[6-9]/.test(digits)) return `tel:+91${digits}`;
  return `tel:+${digits}`;
}

function stageLabel(stageId) {
  const found = CRM_STAGES.find((stage) => stage.id === stageId);
  return found ? found.label : "New";
}

module.exports = {
  CALL_OUTCOMES,
  CRM_STAGES,
  auditLeadWebsite,
  buildTelHref,
  isFollowUpDue,
  normalizeCallOutcome,
  normalizeCrmStage,
  normalizeFollowUpIso,
  sanitizeCrmNotes,
  stageLabel,
};
