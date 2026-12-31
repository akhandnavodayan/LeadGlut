"use strict";

const DEFAULT_FIREBASE_AUTH_DOMAIN = "leadglut.firebaseapp.com";

const SAME_ORIGIN_AUTH_HOSTS = Object.freeze([
  "leadglut.in",
  "www.leadglut.in",
  "staging.leadglut.in",
  "webglut.me",
  "www.webglut.me",
  "webglut.in",
  "www.webglut.in",
  "staging.webglut.me",
]);

function sanitizeAuthDomainValue(raw) {
  if (typeof raw !== "string") return "";
  const stripped = raw
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, "")
    .replace(/\/.*$/, "");
  if (!stripped || !/^[a-z0-9.-]+(?::\d{1,5})?$/.test(stripped)) {
    return "";
  }
  return stripped;
}

/**
 * Resolves Firebase authDomain safely:
 * 1) Explicit NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN when provided.
 * 2) Same-origin verified custom host when NEXT_PUBLIC_FIREBASE_SAME_ORIGIN_AUTH=1
 *    (backed by /__/auth/* proxy + GCP OAuth redirect URIs).
 * 3) Safe Firebase default domain (`leadglut.firebaseapp.com`).
 */
function resolveFirebaseAuthDomain(options = {}) {
  const explicit = sanitizeAuthDomainValue(options.envAuthDomain);
  if (explicit) return explicit;

  const sameOriginEnabled = String(options.sameOriginFlag || "").trim() === "1";
  if (sameOriginEnabled) {
    const cleanHost = sanitizeAuthDomainValue(options.hostname);
    const bareHost = cleanHost.split(":")[0];
    if (bareHost && SAME_ORIGIN_AUTH_HOSTS.includes(bareHost)) {
      return cleanHost;
    }
  }

  return DEFAULT_FIREBASE_AUTH_DOMAIN;
}

module.exports = {
  DEFAULT_FIREBASE_AUTH_DOMAIN,
  SAME_ORIGIN_AUTH_HOSTS,
  sanitizeAuthDomainValue,
  resolveFirebaseAuthDomain,
};
