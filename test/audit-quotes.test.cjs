"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const {
  buildLeadAuditReport,
  getLeadAuditByToken,
  probeWebsiteSignals,
  runAndSaveLeadAudit,
} = require("../lib/lead-audit");
const {
  buildUpiPaymentUri,
  createWorkspaceQuote,
  getQuoteByToken,
  transitionQuoteStatus,
} = require("../lib/quotes-store");
const { FakeFirestore } = require("./fake-firestore.cjs");

test("website probe blocks internal SSRF URLs and analyzes HTML signals cleanly", async () => {
  const ssrfBlocked = await probeWebsiteSignals("http://127.0.0.1:3000/admin");
  assert.equal(ssrfBlocked.reachable, false);
  assert.equal(ssrfBlocked.blockedBySsrf, true);

  const mockHtml = `<!doctype html><html><head><title>City Dental Lucknow</title><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="description" content="Best dental clinic in Gomti Nagar Lucknow."><link rel="canonical" href="https://citydental.in"></head><body><a href="https://wa.me/919876543210">WhatsApp Us</a></body></html>`;
  const okProbe = await probeWebsiteSignals("https://citydental.in", {
    lookup: async () => [{ address: "93.184.216.34", family: 4 }],
    fetchImpl: async () => new Response(mockHtml, { status: 200, headers: { "content-type": "text/html" } }),
  });
  assert.equal(okProbe.reachable, true);
  assert.equal(okProbe.isHttps, true);
  assert.equal(okProbe.hasViewportMeta, true);
  assert.equal(okProbe.hasTitle, true);
  assert.equal(okProbe.hasMetaDescription, true);
  assert.equal(okProbe.hasWhatsappOrTelCta, true);

  const strongReport = buildLeadAuditReport({
    lead: { name: "City Dental", phone: "9876543210", rating: 4.6, reviews: 40, website: "https://citydental.in" },
    probe: okProbe,
    agency: { businessName: "Webglut" },
  });
  assert.ok(strongReport.score >= 85);

  const noSiteReport = buildLeadAuditReport({
    lead: { name: "Shanti Medical", phone: "9876543210", website: "" },
    probe: { provided: false },
    agency: { businessName: "Webglut" },
  });
  assert.ok(noSiteReport.score < 50);
  assert.match(noSiteReport.issues[0], /No dedicated business website/i);
});

test("runAndSaveLeadAudit persists sanitized public report retrievable by token only", async () => {
  const db = new FakeFirestore();
  const saved = await runAndSaveLeadAudit({
    db,
    userId: "alice",
    leadId: "lead-5",
    lead: { id: "lead-5", name: "Raja Pharma", phone: "+919876543210", location: "Kanpur", website: "" },
    agency: { businessName: "Webglut Studio" },
  });
  assert.ok(saved.token);

  const pub = await getLeadAuditByToken({ db, token: saved.token });
  assert.equal(pub.businessName, "Raja Pharma");
  assert.equal(pub.agencyName, "Webglut Studio");
  assert.equal("userId" in pub, false);
  assert.equal("leadId" in pub, false);
  assert.equal(db.read("users/alice/savedLeads/lead-5").lastAuditToken, saved.token);
});

test("workspace quotes validate UPI/SSRF, enforce tenant isolation, and promote lead to Won on payment", async () => {
  const db = new FakeFirestore();
  db.seed("users/alice/savedLeads/lead-9", { id: "lead-9", name: "Apollo Optical", crmStage: "interested", purchasedAt: new Date() });

  const uri = buildUpiPaymentUri({ upiId: "webglut@okicici", payeeName: "Webglut", amountInr: 2000 });
  assert.match(uri, /^upi:\/\/pay\?/);
  assert.match(uri, /pa=webglut%40okicici/);
  assert.match(uri, /am=2000\.00/);

  await assert.rejects(() =>
    createWorkspaceQuote({
      db,
      userId: "alice",
      leadId: "lead-9",
      title: "Bad link",
      amountInr: 2000,
      paymentLinkUrl: "https://127.0.0.1/pay",
    }),
  );

  const quote = await createWorkspaceQuote({
    db,
    userId: "alice",
    leadId: "lead-9",
    businessName: "Apollo Optical",
    title: "Medical Website + QR Package",
    amountInr: 2500,
    upiId: "webglut@okicici",
    agencyName: "Webglut",
  });
  assert.equal(quote.status, "sent");
  assert.equal(db.read("users/alice/savedLeads/lead-9").activeQuoteStatus, "sent");

  // Bob cannot transition Alice's quote
  await assert.rejects(() =>
    transitionQuoteStatus({ db, userId: "bob", token: quote.token, status: "paid" }),
  );

  const paid = await transitionQuoteStatus({ db, userId: "alice", token: quote.token, status: "paid" });
  assert.equal(paid.status, "paid");
  assert.equal(db.read("users/alice/savedLeads/lead-9").crmStage, "won");
  assert.equal(db.read("users/alice/savedLeads/lead-9").dealValueInr, 2500);

  const publicView = await getQuoteByToken({ db, token: quote.token });
  assert.equal(publicView.status, "paid");
  assert.equal("userId" in publicView, false);
});
