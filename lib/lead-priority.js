"use strict";

function isLikelyMobilePhone(rawPhone) {
  const digits = String(rawPhone || "").replace(/\D/g, "");
  if (!digits) return false;
  if (/^91[6-9]\d{9}$/.test(digits) || /^[6-9]\d{9}$/.test(digits)) {
    return true;
  }
  const normalized = String(rawPhone || "").trim();
  if (/^\+[1-9]\d{8,14}$/.test(normalized) && !normalized.startsWith("+91")) {
    return true;
  }
  return false;
}

/**
 * Scores eligible WhatsApp leads so when >limit leads are selected, mobile and fresh uncontacted
 * priority leads are queued first while preserving visual list order for ties.
 */
function selectPriorityWhatsAppLeads(leads, limit = 20) {
  if (!Array.isArray(leads) || leads.length === 0) return [];
  const cap = Math.max(1, Number(limit) || 20);
  const scored = leads.map((lead, index) => {
    let score = 0;
    if (lead?.contactStatus !== "failed") score += 1000;
    if (isLikelyMobilePhone(lead?.phone)) score += 500;
    if (lead?.email) score += 20;
    if (lead?.instagram) score += 20;
    if (lead?.category || lead?.location) score += 10;
    return { lead, index, score };
  });
  scored.sort((a, b) => (b.score !== a.score ? b.score - a.score : a.index - b.index));
  return scored.slice(0, cap).map((entry) => entry.lead);
}

module.exports = {
  isLikelyMobilePhone,
  selectPriorityWhatsAppLeads,
};
