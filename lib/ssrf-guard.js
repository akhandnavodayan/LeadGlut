"use strict";

const dns = require("node:dns").promises;
const net = require("node:net");

class SsrfBlockedError extends Error {
  constructor(message, code = "SSRF_BLOCKED") {
    super(message);
    this.name = "SsrfBlockedError";
    this.code = code;
    this.status = 400;
  }
}

function isPrivateOrReservedIp(address) {
  const ip = String(address || "").trim().toLowerCase();
  if (!ip) return true;
  if (
    ip === "::" ||
    ip === "::1" ||
    ip.startsWith("fe80:") ||
    ip.startsWith("fe9") ||
    ip.startsWith("fea") ||
    ip.startsWith("feb") ||
    ip.startsWith("fc") ||
    ip.startsWith("fd") ||
    ip.startsWith("ff")
  ) {
    return true;
  }
  const normalizedV4 = ip.startsWith("::ffff:") ? ip.slice("::ffff:".length) : ip;
  if (net.isIPv4(normalizedV4)) {
    const parts = normalizedV4.split(".").map((segment) => Number.parseInt(segment, 10));
    if (parts.length !== 4 || parts.some((n) => !Number.isFinite(n))) return true;
    const [a, b] = parts;
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT 100.64.0.0/10
    if (a === 169 && b === 254) return true; // Link-local / cloud metadata 169.254.169.254
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 0 && (parts[2] === 0 || parts[2] === 2)) return true;
    if (a === 192 && b === 168) return true;
    if (a === 198 && (b === 18 || b === 19)) return true;
    if (a >= 224) return true; // Multicast & reserved
    return false;
  }
  return !net.isIPv6(ip);
}

function isPrivateHostname(hostname) {
  const normalized = String(hostname || "").trim().toLowerCase().replace(/\.$/, "");
  if (!normalized) return true;
  if (
    normalized === "localhost" ||
    normalized.endsWith(".localhost") ||
    normalized.endsWith(".local") ||
    normalized.endsWith(".internal") ||
    normalized === "metadata.google.internal" ||
    normalized === "metadata"
  ) {
    return true;
  }
  const strippedBrackets =
    normalized.startsWith("[") && normalized.endsWith("]")
      ? normalized.slice(1, -1)
      : normalized;
  if (net.isIP(strippedBrackets) > 0) {
    return isPrivateOrReservedIp(strippedBrackets);
  }
  return false;
}

async function assertSafeOutboundUrl(
  rawUrl,
  {
    allowHttp = false,
    lookup = dns.lookup,
    label = "Outbound URL",
  } = {},
) {
  const text = String(rawUrl || "").trim();
  let parsed;
  try {
    parsed = new URL(text);
  } catch {
    throw new SsrfBlockedError(`${label} must be a valid URL.`);
  }
  const allowedProtocols = allowHttp ? new Set(["http:", "https:"]) : new Set(["https:"]);
  if (!allowedProtocols.has(parsed.protocol)) {
    throw new SsrfBlockedError(
      allowHttp
        ? `${label} must use http:// or https://.`
        : `${label} must use https://.`,
    );
  }
  if (parsed.username || parsed.password) {
    throw new SsrfBlockedError(`Do not embed credentials inside the ${label}.`);
  }

  const hostRaw = parsed.hostname.toLowerCase();
  const host = hostRaw.startsWith("[") && hostRaw.endsWith("]")
    ? hostRaw.slice(1, -1)
    : hostRaw;
  if (!host || isPrivateHostname(host)) {
    throw new SsrfBlockedError(`Private or local hostnames are not allowed for ${label}.`);
  }

  if (net.isIP(host)) {
    if (isPrivateOrReservedIp(host)) {
      throw new SsrfBlockedError(`Private or internal IP addresses are not allowed for ${label}.`);
    }
    return parsed.href;
  }

  let resolved;
  try {
    resolved = await lookup(host, { all: true });
  } catch {
    throw new SsrfBlockedError(`Could not resolve hostname "${host}".`);
  }

  const addresses = Array.isArray(resolved) ? resolved : [resolved];
  if (!addresses.length) {
    throw new SsrfBlockedError(`Could not resolve hostname "${host}".`);
  }
  for (const item of addresses) {
    const ip = typeof item === "string" ? item : item?.address;
    if (isPrivateOrReservedIp(ip)) {
      throw new SsrfBlockedError(`${label} hostname resolves to a private network address.`);
    }
  }
  return parsed.href;
}

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

async function safeOutboundFetch(
  rawUrl,
  init = {},
  {
    allowHttp = false,
    allowRedirects = true,
    maxRedirects = 5,
    lookup = dns.lookup,
    fetchImpl = globalThis.fetch,
    label = "Outbound URL",
  } = {},
) {
  if (typeof fetchImpl !== "function") {
    throw new SsrfBlockedError("Fetch runtime is unavailable.");
  }

  let currentUrl = await assertSafeOutboundUrl(rawUrl, { allowHttp, lookup, label });
  let currentInit = { ...init, redirect: "manual" };

  for (let hop = 0; hop <= maxRedirects; hop += 1) {
    const response = await fetchImpl(currentUrl, currentInit);
    if (!REDIRECT_STATUSES.has(response.status)) {
      return response;
    }

    const location = response.headers?.get?.("location") || "";
    if (!allowRedirects || !location) {
      throw new SsrfBlockedError(
        `Unexpected HTTP redirect (${response.status}) refused for ${label}.`,
        "SSRF_REDIRECT_BLOCKED",
      );
    }
    if (hop >= maxRedirects) {
      throw new SsrfBlockedError(`Too many redirects (>${maxRedirects}) for ${label}.`, "SSRF_TOO_MANY_REDIRECTS");
    }

    const nextTarget = new URL(location, currentUrl).href;
    const nextOrigin = new URL(nextTarget).origin;
    const prevOrigin = new URL(currentUrl).origin;
    currentUrl = await assertSafeOutboundUrl(nextTarget, { allowHttp, lookup, label });

    const nextHeaders = new Headers(currentInit.headers || {});
    if (nextOrigin !== prevOrigin) {
      nextHeaders.delete("authorization");
      nextHeaders.delete("x-api-key");
      nextHeaders.delete("cookie");
    }

    const method = String(currentInit.method || "GET").toUpperCase();
    if (response.status === 303 || ((response.status === 301 || response.status === 302) && method === "POST")) {
      currentInit = {
        ...currentInit,
        method: "GET",
        body: undefined,
        headers: nextHeaders,
        redirect: "manual",
      };
    } else {
      currentInit = {
        ...currentInit,
        headers: nextHeaders,
        redirect: "manual",
      };
    }
  }

  throw new SsrfBlockedError(`Redirect validation exhausted for ${label}.`, "SSRF_REDIRECT_BLOCKED");
}

module.exports = {
  REDIRECT_STATUSES,
  SsrfBlockedError,
  assertSafeOutboundUrl,
  isPrivateHostname,
  isPrivateOrReservedIp,
  safeOutboundFetch,
};
