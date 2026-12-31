"use strict";

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);
const WEBHOOK_EXEMPT_PATHS = new Set(["/api/razorpay/webhook", "/api/csp-report"]);
const COOKIE_MUTATING_PATHS = new Set([
  "/api/auth/logout",
  "/api/auth/two-factor",
  "/api/auth/credentials",
  "/api/auth/sessions",
  "/api/auth/passkey",
]);

function normalizeOrigin(rawUrl) {
  if (typeof rawUrl !== "string" || !rawUrl.trim()) return null;
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    return parsed.origin.toLowerCase();
  } catch {
    return null;
  }
}

function resolveAllowedOrigins(headers, extraAllowedOrigins = []) {
  const allowed = new Set();
  const hostHeader = (
    headers?.get?.("x-forwarded-host") ||
    headers?.get?.("host") ||
    headers?.["x-forwarded-host"] ||
    headers?.host ||
    ""
  )
    .toString()
    .split(",")[0]
    .trim()
    .toLowerCase();

  if (hostHeader) {
    const protoHeader = (
      headers?.get?.("x-forwarded-proto") ||
      headers?.["x-forwarded-proto"] ||
      "https"
    )
      .toString()
      .split(",")[0]
      .trim()
      .toLowerCase();
    allowed.add(`${protoHeader === "http" ? "http" : "https"}://${hostHeader}`);
    allowed.add(`https://${hostHeader}`);
    allowed.add(`http://${hostHeader}`);
  }

  for (const envUrl of [
    process.env.APP_URL,
    process.env.APP_BASE_URL,
    process.env.NEXT_PUBLIC_SITE_URL,
    "https://leadglut.in",
    "https://www.leadglut.in",
    "https://webglut.me",
    "https://www.webglut.me",
    "https://webglut.in",
    "https://www.webglut.in",
    "http://localhost:3000",
    "http://127.0.0.1:3000",
    ...(Array.isArray(extraAllowedOrigins) ? extraAllowedOrigins : []),
  ]) {
    const origin = normalizeOrigin(envUrl);
    if (origin) allowed.add(origin);
  }
  return allowed;
}

function readHeader(headers, name) {
  if (!headers) return "";
  if (typeof headers.get === "function") {
    return String(headers.get(name) || "").trim();
  }
  const lower = name.toLowerCase();
  for (const [k, v] of Object.entries(headers)) {
    if (k.toLowerCase() === lower) return String(v || "").trim();
  }
  return "";
}

/**
 * Enforces same-origin CSRF validation for state-changing requests that rely on
 * browser cookies or mutate auth session cookies.
 */
function verifySameOriginCsrf({
  method = "GET",
  pathname = "/",
  headers,
  allowedOrigins = [],
} = {}) {
  const upperMethod = String(method || "GET").toUpperCase();
  if (SAFE_METHODS.has(upperMethod)) {
    return { allowed: true, reason: "safe_method" };
  }

  const cleanPath = String(pathname || "/").split("?")[0];
  if (WEBHOOK_EXEMPT_PATHS.has(cleanPath)) {
    return { allowed: true, reason: "signed_webhook_exempt" };
  }

  const cookieHeader = readHeader(headers, "cookie");
  const isCookieEndpoint = COOKIE_MUTATING_PATHS.has(cleanPath);
  const authHeader = readHeader(headers, "authorization");
  const apiKeyHeader = readHeader(headers, "x-api-key");

  // Non-cookie server/Bearer API requests without ambient browser cookies are not CSRF-vulnerable.
  if (!cookieHeader && !isCookieEndpoint && (authHeader || apiKeyHeader)) {
    return { allowed: true, reason: "stateless_token" };
  }

  const secFetchSite = readHeader(headers, "sec-fetch-site").toLowerCase();
  if (secFetchSite === "cross-site") {
    return {
      allowed: false,
      status: 403,
      code: "CSRF_CROSS_SITE_BLOCKED",
      error: "Cross-site state-changing request blocked.",
    };
  }

  const rawOrigin = readHeader(headers, "origin");
  const rawReferer = readHeader(headers, "referer");
  const requestOrigin = normalizeOrigin(rawOrigin) || normalizeOrigin(rawReferer);
  const allowedSet = resolveAllowedOrigins(headers, allowedOrigins);

  if (requestOrigin) {
    if (!allowedSet.has(requestOrigin)) {
      return {
        allowed: false,
        status: 403,
        code: "CSRF_ORIGIN_MISMATCH",
        error: "Request origin is not permitted for this action.",
      };
    }
    return { allowed: true, reason: "origin_matched", origin: requestOrigin };
  }

  // If a browser sent cookies (or hit a cookie-mutating route) with neither Origin nor Referer:
  // allow same-origin/none Sec-Fetch-Site or explicit non-browser clients without cookies; block suspicious cookie-only POSTs when sec-fetch-mode is navigate/cors.
  const secFetchMode = readHeader(headers, "sec-fetch-mode").toLowerCase();
  if ((cookieHeader || isCookieEndpoint) && secFetchSite && secFetchSite !== "same-origin" && secFetchSite !== "none") {
    return {
      allowed: false,
      status: 403,
      code: "CSRF_FETCH_METADATA_BLOCKED",
      error: "Missing valid same-origin header for cookie-authenticated request.",
    };
  }
  if (cookieHeader && secFetchMode === "navigate") {
    return {
      allowed: false,
      status: 403,
      code: "CSRF_NAVIGATION_POST_BLOCKED",
      error: "Cross-context navigation POST blocked.",
    };
  }

  return { allowed: true, reason: "no_cross_origin_signal" };
}

module.exports = {
  COOKIE_MUTATING_PATHS,
  WEBHOOK_EXEMPT_PATHS,
  verifySameOriginCsrf,
};
