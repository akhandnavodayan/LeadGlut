"use strict";

const GROWTH_ATTRIBUTION_STORAGE_KEY = "leadglut-growth-attribution";
const PENDING_REFERRAL_STORAGE_KEY = "leadglut-pending-ref";
const SELF_HOSTS = new Set([
  "leadglut.in",
  "www.leadglut.in",
  "webglut.me",
  "www.webglut.me",
  "localhost",
  "127.0.0.1",
]);

function sanitizeAttributionToken(raw, maxLen = 40) {
  if (typeof raw !== "string") return "";
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_.-]+/g, "_")
    .replace(/^[_.-]+|[_.-]+$/g, "")
    .slice(0, maxLen);
  return cleaned;
}

function sanitizeReferralCode(raw) {
  if (typeof raw !== "string") return "";
  const cleaned = raw
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9_-]/g, "")
    .slice(0, 24);
  return cleaned.length >= 3 ? cleaned : "";
}

function sanitizeLandingPath(raw) {
  if (typeof raw !== "string") return "/";
  const trimmed = raw.trim().split(/[?#]/)[0] || "/";
  const withSlash = trimmed.startsWith("/") ? trimmed : `/${trimmed}`;
  return withSlash.replace(/[^a-zA-Z0-9/_-]/g, "").slice(0, 80) || "/";
}

function extractReferrerHost(referrer) {
  if (typeof referrer !== "string" || !referrer.trim()) return "";
  try {
    const parsed = new URL(referrer.trim());
    const host = parsed.hostname.toLowerCase().replace(/^www\./, "");
    if (!host || SELF_HOSTS.has(host)) return "";
    if (host === "l.instagram.com") return "instagram.com";
    if (host === "l.facebook.com" || host === "lm.facebook.com") return "facebook.com";
    return sanitizeAttributionToken(host, 60);
  } catch {
    return "";
  }
}

function inferDefaultSourceForPath(landingPath, referrerHost) {
  const normalizedPath = sanitizeLandingPath(landingPath);
  if (referrerHost) {
    if (referrerHost.includes("instagram")) return "instagram";
    if (referrerHost.includes("youtube") || referrerHost === "youtu.be") return "youtube";
    if (referrerHost.includes("peerlist")) return "peerlist";
    if (referrerHost.includes("producthunt")) return "producthunt";
    if (referrerHost.includes("reddit")) return "reddit";
    if (referrerHost.includes("quora")) return "quora";
    if (referrerHost.includes("linkedin")) return "linkedin";
    if (referrerHost.includes("bing")) return "bing";
    if (referrerHost.includes("google")) return "google";
    return referrerHost;
  }
  if (normalizedPath.startsWith("/tools")) return "tools";
  if (normalizedPath.startsWith("/leads")) return "seo_leads";
  if (normalizedPath.startsWith("/solutions")) return "seo_solutions";
  return "direct";
}

function sanitizeAttributionPayload(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const landingPath = sanitizeLandingPath(raw.landingPath);
  const referrerHost = sanitizeAttributionToken(raw.referrerHost || "", 60);
  const explicitSource = sanitizeAttributionToken(raw.source || "", 40);
  const medium = sanitizeAttributionToken(raw.medium || "", 40);
  const campaign = sanitizeAttributionToken(raw.campaign || "", 48);
  const content = sanitizeAttributionToken(raw.content || "", 48);
  const source = explicitSource || inferDefaultSourceForPath(landingPath, referrerHost);

  return {
    source,
    medium,
    campaign,
    content,
    landingPath,
    referrerHost,
  };
}

function parseGrowthAttributionFromUrl(href, referrer = "") {
  if (typeof href !== "string" || !href.trim()) {
    return { attribution: null, referralCode: "" };
  }
  try {
    const parsed = new URL(href, "https://leadglut.in");
    const landingPath = sanitizeLandingPath(parsed.pathname);
    const referrerHost = extractReferrerHost(referrer);
    const referralCode = sanitizeReferralCode(
      parsed.searchParams.get("ref") || parsed.searchParams.get("referral") || "",
    );
    const explicitSource = sanitizeAttributionToken(
      parsed.searchParams.get("utm_source") || "",
      40,
    );
    const medium = sanitizeAttributionToken(
      parsed.searchParams.get("utm_medium") || "",
      40,
    );
    const campaign = sanitizeAttributionToken(
      parsed.searchParams.get("utm_campaign") || "",
      48,
    );
    const content = sanitizeAttributionToken(
      parsed.searchParams.get("utm_content") || "",
      48,
    );
    const source =
      explicitSource ||
      (referralCode ? "referral" : inferDefaultSourceForPath(landingPath, referrerHost));

    return {
      referralCode,
      attribution: {
        source,
        medium: medium || (referralCode ? "referral" : ""),
        campaign,
        content,
        landingPath,
        referrerHost,
        hasExplicitSignal: Boolean(explicitSource || medium || campaign || referralCode || referrerHost),
      },
    };
  } catch {
    return { attribution: null, referralCode: "" };
  }
}

function readStoredGrowthAttribution() {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(GROWTH_ATTRIBUTION_STORAGE_KEY);
    if (!raw) return null;
    return sanitizeAttributionPayload(JSON.parse(raw));
  } catch {
    return null;
  }
}

function readPendingReferralCode() {
  if (typeof window === "undefined") return "";
  try {
    return sanitizeReferralCode(window.localStorage.getItem(PENDING_REFERRAL_STORAGE_KEY) || "");
  } catch {
    return "";
  }
}

function clearPendingReferralCode() {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.removeItem(PENDING_REFERRAL_STORAGE_KEY);
  } catch {
    // Ignore storage restriction.
  }
}

function captureBrowserGrowthAttribution(hrefOverride, referrerOverride) {
  if (typeof window === "undefined") return { attribution: null, referralCode: "" };
  const href = hrefOverride || window.location.href;
  const referrer = typeof referrerOverride === "string" ? referrerOverride : document.referrer || "";
  const parsed = parseGrowthAttributionFromUrl(href, referrer);

  try {
    if (parsed.referralCode) {
      window.localStorage.setItem(PENDING_REFERRAL_STORAGE_KEY, parsed.referralCode);
    }
    const existing = readStoredGrowthAttribution();
    if (parsed.attribution) {
      const shouldWrite =
        !existing ||
        existing.source === "direct" ||
        parsed.attribution.hasExplicitSignal;
      if (shouldWrite) {
        const cleanPayload = sanitizeAttributionPayload(parsed.attribution);
        if (cleanPayload) {
          window.localStorage.setItem(
            GROWTH_ATTRIBUTION_STORAGE_KEY,
            JSON.stringify(cleanPayload),
          );
        }
      }
    }
  } catch {
    // Ignore storage restriction.
  }

  return parsed;
}

function buildGrowthShareUrl(origin, code, source = "whatsapp") {
  const base = typeof origin === "string" && origin.trim() ? origin.trim().replace(/\/$/, "") : "https://leadglut.in";
  const cleanCode = sanitizeReferralCode(code);
  const cleanSource = sanitizeAttributionToken(source, 32) || "whatsapp";
  const params = new URLSearchParams();
  if (cleanCode) params.set("ref", cleanCode);
  params.set("utm_source", cleanSource);
  params.set("utm_medium", "referral");
  return `${base}/?${params.toString()}`;
}

module.exports = {
  GROWTH_ATTRIBUTION_STORAGE_KEY,
  PENDING_REFERRAL_STORAGE_KEY,
  buildGrowthShareUrl,
  captureBrowserGrowthAttribution,
  clearPendingReferralCode,
  extractReferrerHost,
  inferDefaultSourceForPath,
  parseGrowthAttributionFromUrl,
  readPendingReferralCode,
  readStoredGrowthAttribution,
  sanitizeAttributionPayload,
  sanitizeAttributionToken,
  sanitizeLandingPath,
  sanitizeReferralCode,
};
