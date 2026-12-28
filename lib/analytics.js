"use strict";

const { auditLeadWebsite, isFollowUpDue, normalizeCrmStage } = require("./lead-crm");

function pct(part, total) {
  if (!total || total <= 0) return 0;
  return Math.round((part / total) * 100);
}

function normalizeBucketLabel(raw, fallback) {
  if (typeof raw !== "string") return fallback;
  const cleaned = raw.trim();
  return cleaned || fallback;
}

function computeOutreachAnalytics({ leads = [], transactions = [], nowMs = Date.now() }) {
  const safeLeads = Array.isArray(leads) ? leads : [];
  const safeTx = Array.isArray(transactions) ? transactions : [];

  let contactedAny = 0;
  let repliedCount = 0;
  let interestedCount = 0;
  let wonCount = 0;
  let noWebsiteCount = 0;
  let socialOnlyCount = 0;

  const channels = {
    whatsapp: { sent: 0, inProgress: 0, failed: 0, replied: 0 },
    sms: { sent: 0, inProgress: 0, failed: 0 },
    email: { sent: 0, inProgress: 0, failed: 0 },
    instagram: { sent: 0, inProgress: 0, failed: 0 },
  };

  const categoryMap = new Map();
  const cityMap = new Map();
  const dueFollowUps = [];

  for (const lead of safeLeads) {
    if (!lead || typeof lead !== "object") continue;
    const stage = normalizeCrmStage(
      lead.crmStage || (lead.whatsappReplied ? "replied" : (lead.contactedAt || lead.contactStatus === "sent" || lead.smsSentAt || lead.emailedAt ? "contacted" : "new")),
    );

    const waSent = Boolean(lead.contactedAt || lead.contactStatus === "sent");
    const waActive = !waSent && Boolean(lead.contactInProgress || ["queued", "running", "retrying", "sending"].includes(String(lead.contactStatus || "")));
    const waFailed = !waSent && !waActive && (lead.contactStatus === "failed" || lead.contactStatus === "uncertain");
    const smsSent = Boolean(lead.smsSentAt || lead.smsStatus === "sent");
    const smsActive = !smsSent && Boolean(lead.smsInProgress || ["queued", "running", "retrying", "sending"].includes(String(lead.smsStatus || "")));
    const smsFailed = !smsSent && !smsActive && (lead.smsStatus === "failed" || lead.smsStatus === "uncertain");
    const emailSent = Boolean(lead.emailedAt || lead.emailStatus === "sent");
    const emailFailed = !emailSent && lead.emailStatus === "failed";
    const igSent = Boolean(lead.instagramFollowedAt || ["followed", "requested"].includes(String(lead.instagramStatus || "")));
    const igActive = !igSent && Boolean(lead.instagramInProgress || ["queued", "running", "retrying", "sending"].includes(String(lead.instagramStatus || "")));
    const igFailed = !igSent && !igActive && lead.instagramStatus === "failed";

    if (waSent) channels.whatsapp.sent += 1;
    else if (waActive) channels.whatsapp.inProgress += 1;
    else if (waFailed) channels.whatsapp.failed += 1;

    if (smsSent) channels.sms.sent += 1;
    else if (smsActive) channels.sms.inProgress += 1;
    else if (smsFailed) channels.sms.failed += 1;

    if (emailSent) channels.email.sent += 1;
    else if (emailFailed) channels.email.failed += 1;

    if (igSent) channels.instagram.sent += 1;
    else if (igActive) channels.instagram.inProgress += 1;
    else if (igFailed) channels.instagram.failed += 1;

    const isReplied = Boolean(lead.whatsappReplied || stage === "replied");
    if (isReplied) {
      repliedCount += 1;
      channels.whatsapp.replied += 1;
    }
    if (waSent || smsSent || emailSent || igSent || stage !== "new") {
      contactedAny += 1;
    }
    if (stage === "interested" || stage === "followup") {
      interestedCount += 1;
    }
    if (stage === "won") {
      wonCount += 1;
    }

    const audit = auditLeadWebsite(lead.website, lead.instagram);
    if (audit.tag === "no_website") noWebsiteCount += 1;
    else if (audit.tag === "social_only") socialOnlyCount += 1;

    const dueStatus = isFollowUpDue(lead.followUpAt, nowMs);
    if (dueStatus === "overdue" || dueStatus === "today") {
      dueFollowUps.push({
        id: String(lead.id || ""),
        name: String(lead.name || "Unnamed lead"),
        phone: lead.phone || null,
        category: lead.category || null,
        location: lead.location || null,
        crmStage: stage,
        followUpAt: lead.followUpAt,
        dueStatus,
        crmNotes: lead.crmNotes || "",
      });
    }

    const catKey = normalizeBucketLabel(lead.category, "Uncategorized");
    const catRow = categoryMap.get(catKey) || { name: catKey, total: 0, contacted: 0, replied: 0, won: 0 };
    catRow.total += 1;
    if (waSent || smsSent || emailSent || igSent) catRow.contacted += 1;
    if (isReplied) catRow.replied += 1;
    if (stage === "won") catRow.won += 1;
    categoryMap.set(catKey, catRow);

    const rawCity = String(lead.location || "").split(",").pop()?.trim() || lead.location || "India";
    const cityKey = normalizeBucketLabel(rawCity, "India");
    const cityRow = cityMap.get(cityKey) || { name: cityKey, total: 0, contacted: 0, replied: 0, won: 0 };
    cityRow.total += 1;
    if (waSent || smsSent || emailSent || igSent) cityRow.contacted += 1;
    if (isReplied) cityRow.replied += 1;
    if (stage === "won") cityRow.won += 1;
    cityMap.set(cityKey, cityRow);
  }

  let totalSpentRupees = 0;
  let totalTopupRupees = 0;
  for (const tx of safeTx) {
    if (!tx || typeof tx !== "object") continue;
    const amt = Number(tx.amount ?? 0);
    if (!Number.isFinite(amt)) continue;
    if (tx.type === "lead_purchase" || tx.type === "discovery_search") {
      totalSpentRupees += Math.abs(amt);
    } else if (amt > 0 && ["topup", "razorpay_topup", "wallet_topup"].includes(String(tx.type || ""))) {
      totalTopupRupees += amt;
    }
  }

  dueFollowUps.sort((a, b) => new Date(a.followUpAt).getTime() - new Date(b.followUpAt).getTime());

  const totalSaved = safeLeads.length;
  const topCategories = [...categoryMap.values()]
    .sort((a, b) => b.won - a.won || b.replied - a.replied || b.total - a.total)
    .slice(0, 8);
  const topCities = [...cityMap.values()]
    .sort((a, b) => b.won - a.won || b.replied - a.replied || b.total - a.total)
    .slice(0, 8);

  return {
    funnel: {
      totalSaved,
      contactedAny,
      repliedCount,
      interestedCount,
      wonCount,
      noWebsiteCount,
      socialOnlyCount,
      followupDueCount: dueFollowUps.length,
      contactRatePct: pct(contactedAny, totalSaved),
      replyRatePct: pct(repliedCount, contactedAny),
      winRatePct: pct(wonCount, contactedAny || totalSaved),
    },
    channels: {
      whatsapp: {
        ...channels.whatsapp,
        deliveryRatePct: pct(channels.whatsapp.sent, channels.whatsapp.sent + channels.whatsapp.failed),
      },
      sms: {
        ...channels.sms,
        deliveryRatePct: pct(channels.sms.sent, channels.sms.sent + channels.sms.failed),
      },
      email: {
        ...channels.email,
        deliveryRatePct: pct(channels.email.sent, channels.email.sent + channels.email.failed),
      },
      instagram: {
        ...channels.instagram,
        deliveryRatePct: pct(channels.instagram.sent, channels.instagram.sent + channels.instagram.failed),
      },
    },
    roi: {
      totalSpentRupees: Math.round(totalSpentRupees * 100) / 100,
      totalTopupRupees: Math.round(totalTopupRupees * 100) / 100,
      avgCostPerSavedLead: totalSaved > 0 ? Math.round((totalSpentRupees / totalSaved) * 100) / 100 : 0,
      costPerReply: repliedCount > 0 ? Math.round((totalSpentRupees / repliedCount) * 100) / 100 : null,
      costPerWon: wonCount > 0 ? Math.round((totalSpentRupees / wonCount) * 100) / 100 : null,
    },
    topCategories,
    topCities,
    dueFollowUps: dueFollowUps.slice(0, 20),
  };
}

module.exports = {
  computeOutreachAnalytics,
};
