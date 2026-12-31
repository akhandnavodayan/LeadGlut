"use strict";

const crypto = require("node:crypto");
const { isFirestoreQuotaOpen } = require("./api-errors");
const { auditLeadWebsite } = require("./lead-crm");
const { isMongoConfigured, tryMongoCollection } = require("./mongo-client");
const { SsrfBlockedError, safeOutboundFetch } = require("./ssrf-guard");

const MAX_AUDIT_HTML_BYTES = 64 * 1024;

function normalizeAuditUrlInput(rawUrl) {
  const clean = typeof rawUrl === "string" ? rawUrl.trim() : "";
  if (!clean) return "";
  if (/^https?:\/\//i.test(clean)) return clean;
  if (/^[a-z0-9.-]+\.[a-z]{2,}(?:\/.*)?$/i.test(clean)) {
    return `https://${clean}`;
  }
  return clean;
}

async function readBoundedText(response, maxBytes = MAX_AUDIT_HTML_BYTES) {
  if (!response?.body || typeof response.body.getReader !== "function") {
    if (typeof response?.text === "function") {
      const txt = await response.text().catch(() => "");
      return String(txt).slice(0, maxBytes);
    }
    return "";
  }
  const reader = response.body.getReader();
  const chunks = [];
  let total = 0;
  try {
    while (total < maxBytes) {
      const { value, done } = await reader.read();
      if (done || !value) break;
      const slice = total + value.byteLength > maxBytes ? value.subarray(0, maxBytes - total) : value;
      chunks.push(slice);
      total += slice.byteLength;
      if (total >= maxBytes) break;
    }
  } finally {
    await reader.cancel().catch(() => undefined);
  }
  return Buffer.concat(chunks.map((c) => Buffer.from(c))).toString("utf8");
}

function analyzeHtmlMetadata(html) {
  const source = typeof html === "string" ? html : "";
  const titleMatch = source.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  const title = titleMatch ? titleMatch[1].replace(/\s+/g, " ").trim().slice(0, 120) : "";
  const hasViewportMeta = /<meta[^>]+name=["']?viewport["']?[^>]*>/i.test(source);
  const hasMetaDescription = /<meta[^>]+name=["']?description["']?[^>]+content=["'][^"']{10,}/i.test(source);
  const hasWhatsappOrTelCta =
    /(?:wa\.me\/|api\.whatsapp\.com|whatsapp:\/\/|href=["']tel:)/i.test(source);
  return {
    title,
    hasTitle: title.length >= 3,
    hasViewportMeta,
    hasMetaDescription,
    hasWhatsappOrTelCta,
  };
}

async function probeWebsiteSignals(rawUrl, { fetchImpl = globalThis.fetch, lookup } = {}) {
  const normalized = normalizeAuditUrlInput(rawUrl);
  if (!normalized) {
    return {
      provided: false,
      reachable: false,
      blockedBySsrf: false,
      statusCode: null,
      finalUrl: null,
      isHttps: false,
      latencyMs: null,
      title: "",
      hasTitle: false,
      hasViewportMeta: false,
      hasMetaDescription: false,
      hasWhatsappOrTelCta: false,
      error: null,
    };
  }

  const startedAt = Date.now();
  try {
    const response = await safeOutboundFetch(
      normalized,
      {
        method: "GET",
        headers: {
          "User-Agent": "LeadGlut-AuditBot/1.0 (+https://leadglut.in)",
          Accept: "text/html,application/xhtml+xml;q=0.9,*/*;q=0.5",
        },
        signal: AbortSignal.timeout(5500),
      },
      {
        allowHttp: true,
        maxRedirects: 3,
        lookup,
        fetchImpl,
        label: "Lead website URL",
      },
    );
    const latencyMs = Math.max(1, Date.now() - startedAt);
    const finalUrl = response.url || normalized;
    const isHttps = String(finalUrl).toLowerCase().startsWith("https://");
    const html = await readBoundedText(response, MAX_AUDIT_HTML_BYTES);
    const meta = analyzeHtmlMetadata(html);
    return {
      provided: true,
      reachable: response.status >= 200 && response.status < 400,
      blockedBySsrf: false,
      statusCode: response.status,
      finalUrl,
      isHttps,
      latencyMs,
      ...meta,
      error: response.status >= 400 ? `HTTP ${response.status}` : null,
    };
  } catch (error) {
    const blocked = error instanceof SsrfBlockedError || error?.name === "SsrfBlockedError";
    return {
      provided: true,
      reachable: false,
      blockedBySsrf: blocked,
      statusCode: null,
      finalUrl: normalized,
      isHttps: normalized.toLowerCase().startsWith("https://"),
      latencyMs: Math.max(1, Date.now() - startedAt),
      title: "",
      hasTitle: false,
      hasViewportMeta: false,
      hasMetaDescription: false,
      hasWhatsappOrTelCta: false,
      error: blocked ? error.message : "Website did not respond cleanly within 5.5s.",
    };
  }
}

function buildLeadAuditReport({ lead = {}, probe = null, agency = {}, now = new Date() } = {}) {
  const name = String(lead.name || "Business").trim();
  const category = String(lead.category || lead.work || "").trim();
  const location = String(lead.location || "").trim();
  const website = String(lead.website || "").trim();
  const instagram = String(lead.instagram || "").trim();
  const phone = String(lead.phone || "").trim();
  const siteClassification = auditLeadWebsite(website, instagram);

  const rating = Number(lead.rating);
  const hasRating = Number.isFinite(rating) && rating > 0;
  const reviews = Number(lead.reviews ?? lead.reviewCount);
  const hasReviews = Number.isFinite(reviews) && reviews >= 0;

  let score = 20; // Baseline GMB / listing existence
  const issues = [];
  const recommendations = [];
  const checks = [];

  if (siteClassification.tag === "no_website") {
    issues.push("No dedicated business website is linked on Google Maps.");
    recommendations.push("Launch a mobile-first website with instant WhatsApp inquiry & location map.");
    checks.push({ label: "Dedicated Website", passed: false, detail: "Missing" });
  } else if (siteClassification.tag === "social_only") {
    score += 15;
    issues.push("Listing relies only on a social/directory link instead of an owned website.");
    recommendations.push("Add an owned domain website so local Google searches convert directly.");
    checks.push({ label: "Dedicated Website", passed: false, detail: "Social / Directory only" });
  } else if (probe?.provided) {
    if (probe.reachable) {
      score += 20;
      checks.push({
        label: "Website Availability",
        passed: true,
        detail: `HTTP ${probe.statusCode || 200} (${probe.latencyMs || 0} ms)`,
      });
    } else {
      issues.push(probe.error || "Linked website failed to load cleanly.");
      recommendations.push("Fix downtime/SSL errors so customers never hit an unreachable page.");
      checks.push({ label: "Website Availability", passed: false, detail: probe.error || "Unreachable" });
    }

    if (probe.isHttps) {
      score += 15;
      checks.push({ label: "HTTPS SSL Security", passed: true, detail: "Active" });
    } else {
      issues.push("Website opens over insecure HTTP (browser shows Not Secure warning).");
      recommendations.push("Install free HTTPS SSL to improve Google rank and visitor trust.");
      checks.push({ label: "HTTPS SSL Security", passed: false, detail: "Missing SSL" });
    }

    if (probe.hasViewportMeta) {
      score += 15;
      checks.push({ label: "Mobile Viewport", passed: true, detail: "Mobile-ready" });
    } else if (probe.reachable) {
      issues.push("Missing mobile viewport tag — site layout zooms out on smartphones.");
      recommendations.push("Upgrade to a responsive mobile layout for 80%+ phone visitors.");
      checks.push({ label: "Mobile Viewport", passed: false, detail: "Desktop-only scaling" });
    }

    if (probe.hasTitle && probe.hasMetaDescription) {
      score += 12;
      checks.push({ label: "Google SEO Title & Meta", passed: true, detail: probe.title || "Present" });
    } else if (probe.reachable) {
      issues.push("Missing SEO title or meta description for local search visibility.");
      recommendations.push("Add city + category SEO keywords to capture Google 'near me' searches.");
      checks.push({ label: "Google SEO Title & Meta", passed: false, detail: "Incomplete metadata" });
    }

    if (probe.hasWhatsappOrTelCta) {
      score += 10;
      checks.push({ label: "1-Tap WhatsApp / Call CTA", passed: true, detail: "Detected" });
    } else if (probe.reachable) {
      issues.push("No instant WhatsApp chat or tap-to-call button detected on landing page.");
      recommendations.push("Add a sticky WhatsApp + Call button above the fold to capture leads fast.");
      checks.push({ label: "1-Tap WhatsApp / Call CTA", passed: false, detail: "Not detected" });
    }

    if (typeof probe.latencyMs === "number" && probe.latencyMs > 2200) {
      issues.push(`Slow server load time (${probe.latencyMs} ms).`);
      recommendations.push("Optimize images and caching for sub-1s mobile loading.");
    }
  }

  if (phone) {
    score += 4;
    checks.push({ label: "Contact Phone Listed", passed: true, detail: "Verified on listing" });
  } else {
    issues.push("Contact number is missing on business listing.");
  }

  if (hasRating && rating >= 4.0) {
    score += 4;
    checks.push({
      label: "Google Rating & Reviews",
      passed: true,
      detail: `${rating.toFixed(1)}★${hasReviews ? ` (${reviews} reviews)` : ""}`,
    });
  } else if (hasRating) {
    issues.push(`Customer rating (${rating.toFixed(1)}★) can hurt conversions without a review strategy.`);
    recommendations.push("Place a counter QR review & website card to collect 5★ customer feedback.");
    checks.push({ label: "Google Rating & Reviews", passed: false, detail: `${rating.toFixed(1)}★` });
  }

  const clampedScore = Math.max(10, Math.min(100, Math.round(score)));
  const grade = clampedScore >= 80 ? "Strong" : clampedScore >= 55 ? "Needs Optimization" : "High Opportunity";

  return {
    businessName: name,
    category: category || null,
    location: location || null,
    website: website || null,
    instagram: instagram || null,
    score: clampedScore,
    grade,
    checks,
    issues: issues.slice(0, 5),
    recommendations: recommendations.slice(0, 4),
    agencyName: String(agency.businessName || agency.displayName || "Digital Partner").trim(),
    agencyPhone: agency.phone ? String(agency.phone).trim() : null,
    auditedAt: now.toISOString(),
  };
}

function sanitizePublicAuditReport(audit) {
  if (!audit || typeof audit !== "object") return null;
  return {
    token: String(audit.token || audit._id || ""),
    businessName: String(audit.businessName || "Business"),
    category: audit.category || null,
    location: audit.location || null,
    website: audit.website || null,
    score: Number(audit.score ?? 0),
    grade: String(audit.grade || "Audit"),
    checks: Array.isArray(audit.checks) ? audit.checks : [],
    issues: Array.isArray(audit.issues) ? audit.issues : [],
    recommendations: Array.isArray(audit.recommendations) ? audit.recommendations : [],
    agencyName: String(audit.agencyName || "Digital Partner"),
    agencyPhone: audit.agencyPhone || null,
    auditedAt: audit.auditedAt ? new Date(audit.auditedAt).toISOString() : null,
  };
}

async function runAndSaveLeadAudit({
  db = null,
  mongoDb = null,
  userId,
  leadId,
  lead,
  overrideUrl = "",
  agency = {},
  fetchImpl = globalThis.fetch,
  lookup,
  now = new Date(),
}) {
  const effectiveLead = overrideUrl ? { ...lead, website: overrideUrl } : lead;
  const probe = await probeWebsiteSignals(effectiveLead?.website || "", { fetchImpl, lookup });
  const report = buildLeadAuditReport({ lead: effectiveLead, probe, agency, now });
  const token = crypto.randomBytes(16).toString("hex");
  const record = {
    _id: token,
    token,
    userId,
    leadId,
    ...report,
    createdAt: now,
    updatedAt: now,
  };

  const auditsCol = mongoDb
    ? mongoDb.collection("lead_audits")
    : isMongoConfigured()
      ? await tryMongoCollection("lead_audits")
      : null;
  if (auditsCol) {
    await auditsCol.insertOne(record).catch(() => undefined);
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
            lastAuditToken: token,
            lastAuditScore: report.score,
            lastAuditAt: now,
            updatedAt: now,
          },
        },
      )
      .catch(() => undefined);
  }

  if (db && !isFirestoreQuotaOpen()) {
    await Promise.all([
      db.collection("users").doc(userId).collection("audits").doc(token).set(record).catch(() => undefined),
      db.collection("public_audits").doc(token).set(sanitizePublicAuditReport(record)).catch(() => undefined),
      db
        .collection("users")
        .doc(userId)
        .collection("savedLeads")
        .doc(leadId)
        .set(
          {
            lastAuditToken: token,
            lastAuditScore: report.score,
            lastAuditAt: now,
            updatedAt: now,
          },
          { merge: true },
        )
        .catch(() => undefined),
    ]);
  }

  return record;
}

async function getLeadAuditByToken({ db = null, mongoDb = null, token }) {
  const clean = typeof token === "string" ? token.trim().toLowerCase() : "";
  if (!/^[a-f\d]{16,64}$/.test(clean)) return null;

  const auditsCol = mongoDb
    ? mongoDb.collection("lead_audits")
    : isMongoConfigured()
      ? await tryMongoCollection("lead_audits")
      : null;
  if (auditsCol) {
    const doc = await auditsCol.findOne({ _id: clean }).catch(() => null);
    if (doc) return sanitizePublicAuditReport(doc);
  }

  if (db && !isFirestoreQuotaOpen()) {
    const snap = await db.collection("public_audits").doc(clean).get().catch(() => null);
    if (snap?.exists) return sanitizePublicAuditReport(snap.data());
  }
  return null;
}

module.exports = {
  MAX_AUDIT_HTML_BYTES,
  analyzeHtmlMetadata,
  buildLeadAuditReport,
  getLeadAuditByToken,
  normalizeAuditUrlInput,
  probeWebsiteSignals,
  runAndSaveLeadAudit,
  sanitizePublicAuditReport,
};
