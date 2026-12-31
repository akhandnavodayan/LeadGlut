"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");

const {
  DEFAULT_FIREBASE_AUTH_DOMAIN,
  resolveFirebaseAuthDomain,
  sanitizeAuthDomainValue,
} = require("../lib/firebase-auth-config");
const {
  isPopupBlockedCode,
  isPopupDismissedCode,
  mapSocialAuthError,
} = require("../lib/auth-error-copy");

const ROOT = path.resolve(__dirname, "..");

test("resolveFirebaseAuthDomain keeps safe default and only switches to whitelisted same-origin hosts when enabled", () => {
  assert.equal(resolveFirebaseAuthDomain({}), DEFAULT_FIREBASE_AUTH_DOMAIN);
  assert.equal(
    resolveFirebaseAuthDomain({ hostname: "webglut.me", sameOriginFlag: "0" }),
    DEFAULT_FIREBASE_AUTH_DOMAIN,
  );
  assert.equal(
    resolveFirebaseAuthDomain({ hostname: "webglut.me", sameOriginFlag: "1" }),
    "webglut.me",
  );
  assert.equal(
    resolveFirebaseAuthDomain({ hostname: "www.webglut.me", sameOriginFlag: "1" }),
    "www.webglut.me",
  );
  assert.equal(
    resolveFirebaseAuthDomain({ hostname: "localhost:3000", sameOriginFlag: "1" }),
    DEFAULT_FIREBASE_AUTH_DOMAIN,
  );
  assert.equal(
    resolveFirebaseAuthDomain({ hostname: "98.70.48.223", sameOriginFlag: "1" }),
    DEFAULT_FIREBASE_AUTH_DOMAIN,
  );
  assert.equal(
    resolveFirebaseAuthDomain({
      hostname: "localhost:3000",
      envAuthDomain: "https://auth.webglut.me/path",
    }),
    "auth.webglut.me",
  );
  assert.equal(sanitizeAuthDomainValue("javascript:alert(1)"), "");
});

test("social popup error helper classifies closed/cancelled popups cleanly without blocking retry", () => {
  assert.equal(isPopupDismissedCode("auth/popup-closed-by-user"), true);
  assert.equal(isPopupDismissedCode("auth/cancelled-popup-request"), true);
  assert.equal(isPopupDismissedCode("auth/popup-blocked"), false);

  assert.equal(isPopupBlockedCode("auth/popup-blocked"), true);
  assert.equal(isPopupBlockedCode("auth/popup-closed-by-user"), false);

  assert.match(
    mapSocialAuthError("auth/popup-closed-by-user", "Google"),
    /popup was closed before completing/i,
  );
  assert.match(
    mapSocialAuthError("auth/popup-blocked", "Google"),
    /Allow popups for this site/i,
  );
  assert.equal(
    mapSocialAuthError("auth/unknown", "Google", "Custom fallback"),
    "Custom fallback",
  );
});

test("Google login flows use popup with select_account, never signInWithRedirect, and expose same-origin /__/auth/ proxy", () => {
  const firebaseTs = fs.readFileSync(path.join(ROOT, "lib/firebase.ts"), "utf8");
  assert.match(firebaseTs, /prompt:\s*"select_account"/);
  assert.match(firebaseTs, /browserPopupRedirectResolver/);
  assert.doesNotMatch(firebaseTs, /signInWithRedirect/);

  for (const rel of [
    "components/pages/HomeClient.tsx",
    "components/DashboardClient.tsx",
    "components/dashboard/TwoFactorPanels.tsx",
    "app/admin/page.tsx",
  ]) {
    const src = fs.readFileSync(path.join(ROOT, rel), "utf8");
    assert.doesNotMatch(src, /signInWithRedirect|getRedirectResult/, `${rel} must not use full-page redirect auth`);
    assert.match(src, /createGoogleAuthProvider/, `${rel} must use createGoogleAuthProvider`);
  }

  const nextConfig = fs.readFileSync(path.join(ROOT, "next.config.ts"), "utf8");
  assert.match(nextConfig, /\/__\/auth\/:path\*/);
  assert.match(nextConfig, /\/__\/firebase\/:path\*/);
  assert.match(nextConfig, /Cross-Origin-Opener-Policy/);
  assert.match(nextConfig, /same-origin-allow-popups/);

  const nginxConf = fs.readFileSync(path.join(ROOT, "scripts/nginx-https.conf"), "utf8");
  assert.match(nginxConf, /location\s+\^~\s+\/__\/auth\//);
  assert.match(nginxConf, /location\s+\^~\s+\/__\/firebase\//);
});

test("auth modals group social and Passkey CTAs inside auth-provider-stack with uniform spacing", () => {
  const home = fs.readFileSync(path.join(ROOT, "components/pages/HomeClient.tsx"), "utf8");
  const dashboard = fs.readFileSync(path.join(ROOT, "components/DashboardClient.tsx"), "utf8");
  const css = fs.readFileSync(path.join(ROOT, "app/globals.css"), "utf8");

  assert.match(home, /className="auth-provider-stack"/);
  assert.match(home, /className="google-button passkey-button"/);
  assert.match(dashboard, /className="auth-provider-stack"/);
  assert.match(dashboard, /className="google-button passkey-button"/);

  assert.match(css, /\.auth-provider-stack\{display:flex;flex-direction:column;gap:10px/);
  assert.match(css, /\.auth-modal \.auth-provider-stack > button\{margin-top:0\}/);
  assert.match(css, /\.facebook-button\+\.passkey-button/);
  assert.match(css, /\.passkey-button\{border:1px solid/);
});
