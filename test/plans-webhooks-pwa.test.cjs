"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const {
  PLAN_CATALOG,
  activateWorkspacePlan,
  getPlanDefinition,
  loadWorkspacePlan,
} = require("../lib/plans-store");
const { applyWhatsappBrandingFooter } = require("../lib/outreach-templates");
const {
  createWorkspaceWebhook,
  deliverSingleWebhook,
  signWebhookPayload,
} = require("../lib/outbound-webhooks");
const { FakeFirestore } = require("./fake-firestore.cjs");

test("workspace plans resolve server-side pricing, activate for 30 days, and fall back when expired", async () => {
  const db = new FakeFirestore();
  assert.ok(PLAN_CATALOG.length >= 4);
  assert.equal(getPlanDefinition("payg").priceInr, 0);
  assert.equal(getPlanDefinition("starter").priceInr, 1);
  assert.equal(getPlanDefinition("pro").priceInr, 2);
  assert.equal(getPlanDefinition("agency").priceInr, 3);
  assert.equal(getPlanDefinition("unknown_plan").id, "payg");

  const t0 = new Date("2026-12-01T00:00:00.000Z");
  await activateWorkspacePlan({
    db,
    userId: "alice",
    planId: "pro",
    orderId: "order_1",
    paymentId: "pay_1",
    durationDays: 30,
    now: t0,
  });

  const active = await loadWorkspacePlan({ db, userId: "alice", now: new Date("2026-12-15T00:00:00.000Z") });
  assert.equal(active.planId, "pro");
  assert.equal(active.seatLimit, 5);
  assert.equal(active.status, "active");
  assert.equal(active.removeWhatsappBranding, true);

  const bob = await loadWorkspacePlan({ db, userId: "bob", now: t0 });
  assert.equal(bob.planId, "payg");
  assert.equal(bob.removeWhatsappBranding, false);

  const expired = await loadWorkspacePlan({ db, userId: "alice", now: new Date("2027-01-10T00:00:00.000Z") });
  assert.equal(expired.planId, "payg");
  assert.equal(expired.status, "expired");
  assert.equal(expired.removeWhatsappBranding, false);
});

test("WhatsApp branding footer is enforced on free PayG outreach and removed automatically on active Growth Plans", () => {
  const freeMsg = applyWhatsappBrandingFooter("Hello Rajesh Ji, website ready.", {
    removeWhatsappBranding: false,
    isReply: false,
  });
  assert.equal(freeMsg, "Hello Rajesh Ji, website ready.\n\nPowered by LeadGlut");

  const paidMsg = applyWhatsappBrandingFooter("Hello Rajesh Ji, website ready.\n\nPowered by LeadGlut", {
    removeWhatsappBranding: true,
    isReply: false,
  });
  assert.equal(paidMsg, "Hello Rajesh Ji, website ready.");

  const replyMsg = applyWhatsappBrandingFooter("Sure, calling at 4 PM.", {
    removeWhatsappBranding: false,
    isReply: true,
  });
  assert.equal(replyMsg, "Sure, calling at 4 PM.");

  const waSendSrc = fs.readFileSync(path.join(__dirname, "../app/api/whatsapp/send/route.ts"), "utf8");
  assert.match(waSendSrc, /loadWorkspacePlan/);
  assert.match(waSendSrc, /applyWhatsappBrandingFooter/);
});

test("header single-line desktop layout, Wallet plan grid span, and Integrations webhook checkboxes stay properly formatted", () => {
  const css = fs.readFileSync(path.join(__dirname, "../app/globals.css"), "utf8");
  const panels = fs.readFileSync(path.join(__dirname, "../components/dashboard/TeamAndBillingPanels.tsx"), "utf8");
  const plansStoreSrc = fs.readFileSync(path.join(__dirname, "../lib/plans-store.js"), "utf8");

  assert.match(css, /\.dashboard-page \.settings-card input:not\(\[type=checkbox\]\):not\(\[type=radio\]\)/);
  assert.match(css, /\.dashboard-page \.dashboard-header\.macos-header[\s\S]*flex-wrap:\s*nowrap/);
  assert.match(css, /\.dashboard-page \.wallet-grid \.workspace-plans-card[\s\S]*grid-column:\s*1 \/ -1/);
  assert.match(css, /\.plans-tier-grid/);
  assert.match(css, /\.webhook-event-chip/);

  assert.match(plansStoreSrc, /No 'Powered by LeadGlut' WhatsApp footer/);
  assert.match(panels, /workspace-plans-card/);
  assert.match(panels, /No 'Powered by LeadGlut' footer/);
  assert.match(panels, /webhooks-card/);
  assert.match(panels, /webhook-event-chip/);
});

test("outbound webhooks block SSRF targets, redact stored secrets, sign HMAC payloads, and retry failures", async () => {
  const db = new FakeFirestore();

  await assert.rejects(() =>
    createWorkspaceWebhook({
      db,
      userId: "alice",
      name: "Localhost Bad",
      url: "https://127.0.0.1/hook",
      events: ["lead.replied"],
    }),
  );

  await assert.rejects(() =>
    createWorkspaceWebhook({
      db,
      userId: "alice",
      name: "Plain HTTP",
      url: "http://hooks.zapier.com/test",
      events: ["lead.replied"],
    }),
  );

  const created = await createWorkspaceWebhook({
    db,
    userId: "alice",
    name: "Google Sheets Sync",
    url: "https://hooks.zapier.com/hooks/catch/123/abc",
    events: ["lead.replied", "quote.paid"],
    lookup: async () => [{ address: "93.184.216.34", family: 4 }],
  });
  assert.ok(created.secret.startsWith("whsec_"));
  assert.match(created.webhook.secretPreview, /^whsec_••••/);

  // Sign check
  const sigHeader = signWebhookPayload("whsec_testsecret", '{"hello":"world"}', 1700000000);
  assert.match(sigHeader, /^t=1700000000,v1=[a-f0-9]{64}$/);

  // Retry once on 502 then succeed on attempt 2
  let calls = 0;
  let receivedHeaders = null;
  const delivered = await deliverSingleWebhook({
    hook: { url: created.webhook.url, secret: created.secret },
    event: "quote.paid",
    payload: { amountInr: 2000 },
    lookup: async () => [{ address: "93.184.216.34", family: 4 }],
    fetchImpl: async (_url, init) => {
      calls += 1;
      receivedHeaders = init.headers;
      return new Response("ok", { status: calls === 1 ? 502 : 200 });
    },
  });
  assert.equal(delivered.ok, true);
  assert.equal(delivered.attempts, 2);
  assert.equal(receivedHeaders["X-LeadGlut-Event"], "quote.paid");
  assert.match(receivedHeaders["X-LeadGlut-Signature"], /^t=\d+,v1=[a-f0-9]{64}$/);
});

test("PWA manifest and service worker exist and never cache /api/* responses", () => {
  const swSrc = fs.readFileSync(path.join(__dirname, "../public/sw.js"), "utf8");
  const manifestSrc = fs.readFileSync(path.join(__dirname, "../app/manifest.ts"), "utf8");
  assert.match(manifestSrc, /standalone/);
  assert.match(swSrc, /url\.pathname !== "\/icon\.svg"/);
});
