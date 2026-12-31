"use strict";

const crypto = require("node:crypto");
const { isFirestoreQuotaOpen } = require("./api-errors");
const { isMongoConfigured, tryMongoCollection } = require("./mongo-client");
const { assertSafeOutboundUrl } = require("./ssrf-guard");
const { invalidateCachePrefix } = require("./ttl-cache");

const UPI_RE = /^[a-zA-Z0-9._-]{2,64}@[a-zA-Z0-9.-]{2,64}$/;

function validateUpiId(raw) {
  if (raw === undefined || raw === null || raw === "") return "";
  const clean = String(raw).trim();
  if (!UPI_RE.test(clean)) {
    throw new Error("UPI ID must look like name@okaxis or mobile@ybl.");
  }
  return clean;
}

function buildUpiPaymentUri({ upiId, payeeName, amountInr, note = "Website Proposal" }) {
  const cleanUpi = validateUpiId(upiId);
  if (!cleanUpi) return "";
  const cleanAmount = Number(amountInr);
  if (!Number.isFinite(cleanAmount) || cleanAmount <= 0) return "";
  const params = new URLSearchParams({
    pa: cleanUpi,
    pn: String(payeeName || "Agency").trim().slice(0, 64),
    am: cleanAmount.toFixed(2),
    cu: "INR",
    tn: String(note || "Proposal Payment").trim().slice(0, 50),
  });
  return `upi://pay?${params.toString()}`;
}

function sanitizePublicQuote(quote) {
  if (!quote || typeof quote !== "object") return null;
  return {
    token: String(quote.token || quote._id || ""),
    businessName: String(quote.businessName || "Client"),
    title: String(quote.title || "Project Proposal"),
    amountInr: Number(quote.amountInr ?? 0),
    deliverables: Array.isArray(quote.deliverables) ? quote.deliverables : [],
    notes: typeof quote.notes === "string" ? quote.notes : "",
    upiId: typeof quote.upiId === "string" ? quote.upiId : "",
    upiPayUri: typeof quote.upiPayUri === "string" ? quote.upiPayUri : "",
    paymentLinkUrl: typeof quote.paymentLinkUrl === "string" ? quote.paymentLinkUrl : "",
    agencyName: String(quote.agencyName || "Digital Partner"),
    status: String(quote.status || "sent"),
    expiresAt: quote.expiresAt ? new Date(quote.expiresAt).toISOString() : null,
    paidAt: quote.paidAt ? new Date(quote.paidAt).toISOString() : null,
    createdAt: quote.createdAt ? new Date(quote.createdAt).toISOString() : null,
  };
}

async function createWorkspaceQuote({
  db = null,
  mongoDb = null,
  userId,
  leadId,
  businessName,
  title,
  amountInr,
  deliverables = [],
  upiId = "",
  paymentLinkUrl = "",
  agencyName = "Digital Partner",
  notes = "",
  validDays = 14,
  now = new Date(),
}) {
  const cleanAmount = Math.round(Number(amountInr));
  if (!Number.isFinite(cleanAmount) || cleanAmount < 100 || cleanAmount > 500000) {
    throw new Error("Quote amount must be between ₹100 and ₹5,00,000.");
  }
  const cleanTitle = String(title || "").trim().slice(0, 140);
  if (cleanTitle.length < 3) {
    throw new Error("Quote title must be at least 3 characters.");
  }
  const cleanUpi = validateUpiId(upiId);
  let cleanPaymentUrl = "";
  if (typeof paymentLinkUrl === "string" && paymentLinkUrl.trim()) {
    cleanPaymentUrl = await assertSafeOutboundUrl(paymentLinkUrl.trim(), {
      allowHttp: false,
      label: "Payment link URL",
    });
  }
  if (!cleanUpi && !cleanPaymentUrl) {
    throw new Error("Provide a UPI ID or HTTPS payment link URL so the client can pay.");
  }

  const cleanDeliverables = (Array.isArray(deliverables) ? deliverables : [])
    .map((d) => String(d || "").trim().slice(0, 140))
    .filter(Boolean)
    .slice(0, 10);

  const token = crypto.randomBytes(16).toString("hex");
  const expiresAt = new Date(now.getTime() + Math.max(1, Math.min(60, Number(validDays) || 14)) * 24 * 60 * 60 * 1000);
  const upiPayUri = cleanUpi
    ? buildUpiPaymentUri({
        upiId: cleanUpi,
        payeeName: agencyName,
        amountInr: cleanAmount,
        note: `${businessName || "Lead"} ${cleanTitle}`,
      })
    : "";

  const record = {
    _id: token,
    token,
    userId,
    leadId,
    businessName: String(businessName || "Client").trim().slice(0, 160),
    title: cleanTitle,
    amountInr: cleanAmount,
    deliverables: cleanDeliverables.length > 0 ? cleanDeliverables : ["Mobile-friendly responsive website", "WhatsApp & Google Maps integration", "Counter QR code setup"],
    notes: String(notes || "").trim().slice(0, 600),
    upiId: cleanUpi,
    upiPayUri,
    paymentLinkUrl: cleanPaymentUrl,
    agencyName: String(agencyName || "Digital Partner").trim().slice(0, 100),
    status: "sent",
    expiresAt,
    paidAt: null,
    createdAt: now,
    updatedAt: now,
  };

  const quotesCol = mongoDb
    ? mongoDb.collection("workspace_quotes")
    : isMongoConfigured()
      ? await tryMongoCollection("workspace_quotes")
      : null;
  if (quotesCol) {
    await quotesCol.insertOne(record).catch(() => undefined);
  }

  const savedCol = mongoDb
    ? mongoDb.collection("saved_leads")
    : isMongoConfigured()
      ? await tryMongoCollection("saved_leads")
      : null;
  if (savedCol) {
    await savedCol
      .updateOne(
        { _id: `${userId}:${leadId}`, userId },
        {
          $set: {
            activeQuoteToken: token,
            activeQuoteAmount: cleanAmount,
            activeQuoteStatus: "sent",
            updatedAt: now,
          },
        },
      )
      .catch(() => undefined);
  }

  if (db && !isFirestoreQuotaOpen()) {
    await Promise.all([
      db.collection("users").doc(userId).collection("quotes").doc(token).set(record).catch(() => undefined),
      db.collection("public_quotes").doc(token).set(sanitizePublicQuote(record)).catch(() => undefined),
      db
        .collection("users")
        .doc(userId)
        .collection("savedLeads")
        .doc(leadId)
        .set(
          {
            activeQuoteToken: token,
            activeQuoteAmount: cleanAmount,
            activeQuoteStatus: "sent",
            updatedAt: now,
          },
          { merge: true },
        )
        .catch(() => undefined),
    ]);
  }

  invalidateCachePrefix(`leads:saved:${userId}`);
  return record;
}

async function transitionQuoteStatus({
  db = null,
  mongoDb = null,
  userId,
  token,
  status,
  now = new Date(),
}) {
  const cleanToken = typeof token === "string" ? token.trim().toLowerCase() : "";
  if (!/^[a-f\d]{16,64}$/.test(cleanToken)) {
    throw new Error("Valid quote token is required.");
  }
  const cleanStatus = status === "paid" ? "paid" : "declined";

  const quotesCol = mongoDb
    ? mongoDb.collection("workspace_quotes")
    : isMongoConfigured()
      ? await tryMongoCollection("workspace_quotes")
      : null;

  let quoteDoc = null;
  if (quotesCol) {
    quoteDoc = await quotesCol.findOne({ _id: cleanToken, userId }).catch(() => null);
    if (quoteDoc) {
      await quotesCol
        .updateOne(
          { _id: cleanToken, userId },
          {
            $set: {
              status: cleanStatus,
              ...(cleanStatus === "paid" ? { paidAt: now } : {}),
              updatedAt: now,
            },
          },
        )
        .catch(() => undefined);
    }
  }

  if (!quoteDoc && db && !isFirestoreQuotaOpen()) {
    const snap = await db.collection("users").doc(userId).collection("quotes").doc(cleanToken).get().catch(() => null);
    if (snap?.exists) {
      quoteDoc = snap.data();
      await db
        .collection("users")
        .doc(userId)
        .collection("quotes")
        .doc(cleanToken)
        .set(
          { status: cleanStatus, ...(cleanStatus === "paid" ? { paidAt: now } : {}), updatedAt: now },
          { merge: true },
        )
        .catch(() => undefined);
    }
  }

  if (!quoteDoc) {
    throw new Error("Proposal quote was not found for this workspace.");
  }

  const leadId = String(quoteDoc.leadId || "");
  const savedCol = mongoDb
    ? mongoDb.collection("saved_leads")
    : isMongoConfigured()
      ? await tryMongoCollection("saved_leads")
      : null;
  if (leadId && savedCol) {
    await savedCol
      .updateOne(
        { _id: `${userId}:${leadId}`, userId },
        {
          $set: {
            activeQuoteStatus: cleanStatus,
            ...(cleanStatus === "paid"
              ? { crmStage: "won", dealValueInr: Number(quoteDoc.amountInr ?? 0) }
              : {}),
            updatedAt: now,
          },
        },
      )
      .catch(() => undefined);
  }

  if (db && !isFirestoreQuotaOpen()) {
    const publicPatch = {
      status: cleanStatus,
      ...(cleanStatus === "paid" ? { paidAt: now.toISOString() } : {}),
    };
    await db.collection("public_quotes").doc(cleanToken).set(publicPatch, { merge: true }).catch(() => undefined);
    if (leadId) {
      await db
        .collection("users")
        .doc(userId)
        .collection("savedLeads")
        .doc(leadId)
        .set(
          {
            activeQuoteStatus: cleanStatus,
            ...(cleanStatus === "paid"
              ? { crmStage: "won", dealValueInr: Number(quoteDoc.amountInr ?? 0) }
              : {}),
            updatedAt: now,
          },
          { merge: true },
        )
        .catch(() => undefined);
    }
  }

  invalidateCachePrefix(`leads:saved:${userId}`);
  return sanitizePublicQuote({ ...quoteDoc, status: cleanStatus, ...(cleanStatus === "paid" ? { paidAt: now } : {}) });
}

async function getQuoteByToken({ db = null, mongoDb = null, token }) {
  const clean = typeof token === "string" ? token.trim().toLowerCase() : "";
  if (!/^[a-f\d]{16,64}$/.test(clean)) return null;

  const quotesCol = mongoDb
    ? mongoDb.collection("workspace_quotes")
    : isMongoConfigured()
      ? await tryMongoCollection("workspace_quotes")
      : null;
  if (quotesCol) {
    const doc = await quotesCol.findOne({ _id: clean }).catch(() => null);
    if (doc) return sanitizePublicQuote(doc);
  }
  if (db && !isFirestoreQuotaOpen()) {
    const snap = await db.collection("public_quotes").doc(clean).get().catch(() => null);
    if (snap?.exists) return sanitizePublicQuote(snap.data());
  }
  return null;
}

module.exports = {
  buildUpiPaymentUri,
  createWorkspaceQuote,
  getQuoteByToken,
  sanitizePublicQuote,
  transitionQuoteStatus,
  validateUpiId,
};
