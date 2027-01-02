"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");

const {
  auditLeadWebsite,
  buildTelHref,
  isFollowUpDue,
  normalizeCallOutcome,
  normalizeCrmStage,
  sanitizeCrmNotes,
} = require("../lib/lead-crm");
const {
  normalizeTemplatePayload,
  pickBestTemplateForLead,
  renderOutreachTemplate,
} = require("../lib/outreach-templates");
const { buildLeadsCsv, formatCellValue } = require("../lib/lead-export");
const { computeOutreachAnalytics } = require("../lib/analytics");
const { calculateGstBreakup, renderGstInvoiceHtml, validateGstin } = require("../lib/invoice");
const { generateReferralCode, normalizeReferralCode } = require("../lib/referral");
const { isWithinSendWindow, normalizeOutreachAutomationSettings } = require("../lib/sequence-config");

test("lead-crm normalizes stages, call outcomes, website audit, tel links, and follow-up dates", () => {
  assert.equal(normalizeCrmStage("Follow-Up"), "followup");
  assert.equal(normalizeCrmStage("Deal Won"), "won");
  assert.equal(normalizeCrmStage("unknown"), "new");

  assert.equal(normalizeCallOutcome("No Answer"), "no_answer");
  assert.equal(normalizeCallOutcome("bad_value"), null);

  assert.equal(auditLeadWebsite(null, null).tag, "no_website");
  assert.equal(auditLeadWebsite(null, "@clinic").tag, "social_only");
  assert.equal(auditLeadWebsite("https://instagram.com/shop", null).tag, "social_only");
  assert.equal(auditLeadWebsite("https://acmeclinic.in", null).tag, "has_website");

  assert.equal(buildTelHref("9876543210"), "tel:+919876543210");
  assert.equal(buildTelHref("+91 91150 25412"), "tel:+919115025412");
  assert.equal(sanitizeCrmNotes("  Follow up tomorrow  "), "Follow up tomorrow");

  const now = new Date("2026-12-28T10:00:00.000Z").getTime();
  assert.equal(isFollowUpDue("2026-12-27T10:00:00.000Z", now), "overdue");
  assert.equal(isFollowUpDue("2026-12-28T12:00:00.000Z", now), "today");
  assert.equal(isFollowUpDue("2026-12-30T10:00:00.000Z", now), "upcoming");
});

test("outreach-templates validates, renders placeholders, and matches category", () => {
  const valid = normalizeTemplatePayload({
    name: "Medical Compliance",
    categoryTag: "Medical",
    channel: "whatsapp",
    body: "Namaste <B_Name> (<Category>) in <Location>",
    isDefault: true,
  });
  assert.equal(valid.ok, true);
  assert.equal(valid.template.categoryTag, "medical");

  const rendered = renderOutreachTemplate(
    valid.template.body,
    { name: "Shiva Medical", location: "Lucknow", category: "Medical" },
    { signature: "Powered by LeadGlut" },
  );
  assert.match(rendered, /Namaste Shiva Medical \(Medical\) in Lucknow/);
  assert.match(rendered, /Powered by LeadGlut$/);

  const picked = pickBestTemplateForLead(
    [
      { id: "1", name: "Default", categoryTag: "general", channel: "whatsapp", body: "hi", isDefault: true },
      valid.template,
    ],
    "whatsapp",
    "Medical Stores",
  );
  assert.equal(picked?.id, valid.template.id);
});

test("lead-export builds UTF-8 BOM CSV and prevents formula injection safely", () => {
  assert.equal(formatCellValue("=CMD|' /C calc'!A0"), "\"'=CMD|' /C calc'!A0\"");
  assert.equal(formatCellValue("@SUM(1,2)"), "\"'@SUM(1,2)\"");
  assert.equal(formatCellValue("+919876543210", { allowSignedPhone: true }), "\"+919876543210\"");

  const csv = buildLeadsCsv([
    {
      id: "l1",
      name: "Gupta Pharmacy",
      phone: "+919876543210",
      email: "owner@gupta.in",
      category: "Medical",
      location: "Lucknow",
      crmStage: "replied",
      lastReplyText: "Send price list",
      crmNotes: "=badFormula()",
    },
  ]);
  assert.equal(csv.startsWith("\uFEFF"), true);
  assert.match(csv, /Gupta Pharmacy/);
  assert.match(csv, /\+919876543210/);
  assert.match(csv, /'=badFormula\(\)/);
});

test("analytics computes funnel, channel delivery rates, ROI, and due followups", () => {
  const nowMs = new Date("2026-12-28T10:00:00.000Z").getTime();
  const result = computeOutreachAnalytics({
    leads: [
      {
        id: "a1",
        name: "A1 Medical",
        category: "Medical",
        location: "Lucknow",
        contactedAt: "2026-12-27T10:00:00.000Z",
        whatsappReplied: true,
        crmStage: "replied",
        followUpAt: "2026-12-27T09:00:00.000Z",
      },
      {
        id: "a2",
        name: "A2 Dental",
        category: "Dental",
        location: "Delhi",
        smsStatus: "sent",
        smsSentAt: "2026-12-28T08:00:00.000Z",
        crmStage: "won",
        website: "https://a2dental.in",
      },
    ],
    transactions: [
      { type: "topup", amount: 500 },
      { type: "lead_purchase", amount: -100 },
    ],
    nowMs,
  });

  assert.equal(result.funnel.totalSaved, 2);
  assert.equal(result.funnel.contactedAny, 2);
  assert.equal(result.funnel.repliedCount, 1);
  assert.equal(result.funnel.wonCount, 1);
  assert.equal(result.roi.totalSpentRupees, 100);
  assert.equal(result.roi.costPerReply, 100);
  assert.equal(result.dueFollowUps.length, 1);
  assert.equal(result.dueFollowUps[0].dueStatus, "overdue");
});

test("invoice, referral, and sequence-config helpers validate and compute accurately", () => {
  assert.equal(validateGstin("09aabcu9603r1zm"), "09AABCU9603R1ZM");
  assert.ok(validateGstin("BADGSTIN")?.error);

  const gst = calculateGstBreakup(11800, 18);
  assert.equal(gst.taxablePaise, 10000);
  assert.equal(gst.gstPaise, 1800);
  assert.equal(gst.cgstPaise + gst.sgstPaise, 1800);

  const html = renderGstInvoiceHtml({
    invoiceNumber: "LG-INV-1234",
    amountPaise: 11800,
    buyerName: "<script>alert(1)</script>",
  });
  assert.doesNotMatch(html, /<script>/);
  assert.match(html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);

  const upiHtml = renderGstInvoiceHtml({
    invoiceNumber: "LG-INV-39840076",
    orderId: "manual_upi:413439840076",
    paymentId: "manual_upi_utr:413439840076",
    paymentMethod: "manual_upi",
    amountPaise: 100,
  });
  assert.match(upiHtml, /Paid via UPI/);
  assert.doesNotMatch(upiHtml, /Paid via Razorpay/);
  assert.match(upiHtml, /413439840076/);

  const refCode = generateReferralCode("user_abc");
  assert.match(refCode, /^LG[A-F0-9]{6}$/);
  assert.equal(normalizeReferralCode(` ${refCode.toLowerCase()} `), refCode);

  const cfg = normalizeOutreachAutomationSettings({
    respectSendWindow: true,
    sendWindowStartHour: 9,
    sendWindowEndHour: 18,
  });
  // 06:00 UTC = 11:30 IST (inside 9..18)
  assert.equal(isWithinSendWindow(cfg, new Date("2026-12-28T06:00:00.000Z")), true);
  // 16:00 UTC = 21:30 IST (outside 9..18)
  assert.equal(isWithinSendWindow(cfg, new Date("2026-12-28T16:00:00.000Z")), false);
});
