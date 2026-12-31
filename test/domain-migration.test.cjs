"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const { pathToFileURL } = require("node:url");

const { verifySameOriginCsrf } = require("../lib/csrf");
const { resolveFirebaseAuthDomain } = require("../lib/firebase-auth-config");
const { resolveRpContext } = require("../lib/webauthn");

test("CSRF, WebAuthn RP ID, and Firebase same-origin auth accept leadglut.in and www.leadglut.in alongside webglut.me", () => {
  const apexCsrf = verifySameOriginCsrf({
    method: "POST",
    pathname: "/api/wallet/initialize",
    headers: { host: "leadglut.in", origin: "https://leadglut.in" },
  });
  assert.equal(apexCsrf.allowed, true);

  const wwwCsrf = verifySameOriginCsrf({
    method: "POST",
    pathname: "/api/leads/purchase",
    headers: { host: "www.leadglut.in", origin: "https://www.leadglut.in" },
  });
  assert.equal(wwwCsrf.allowed, true);

  const crossCsrf = verifySameOriginCsrf({
    method: "POST",
    pathname: "/api/leads/purchase",
    headers: { host: "leadglut.in", origin: "https://evil.example" },
  });
  assert.equal(crossCsrf.allowed, false);

  const rpApex = resolveRpContext({ host: "leadglut.in" });
  assert.equal(rpApex.rpId, "leadglut.in");
  assert.ok(rpApex.allowedOrigins.includes("https://leadglut.in"));
  assert.ok(rpApex.allowedOrigins.includes("https://www.leadglut.in"));

  const rpWww = resolveRpContext({ host: "www.leadglut.in" });
  assert.equal(rpWww.rpId, "leadglut.in");

  assert.equal(
    resolveFirebaseAuthDomain({ hostname: "leadglut.in", sameOriginFlag: "1" }),
    "leadglut.in",
  );
  assert.equal(
    resolveFirebaseAuthDomain({ hostname: "www.leadglut.in", sameOriginFlag: "1" }),
    "www.leadglut.in",
  );
});

test("Referral share link, staging prod-guards, Nginx template, and domain cutover checker support leadglut.in", async () => {
  const panelsSrc = fs.readFileSync(
    path.join(__dirname, "../components/dashboard/TeamAndBillingPanels.tsx"),
    "utf8",
  );
  assert.doesNotMatch(panelsSrc, /https:\/\/www\.webglut\.me\/\?ref=/);
  assert.match(panelsSrc, /window\.location\?\.origin/);

  const nginxSrc = fs.readFileSync(
    path.join(__dirname, "../scripts/nginx-https.conf"),
    "utf8",
  );
  assert.match(nginxSrc, /server_name[^\n]*leadglut\.in\s+www\.leadglut\.in/);

  const { assertSafeChaosTarget } = await import(
    pathToFileURL(path.join(__dirname, "../scripts/chaos-test-staging.mjs")).href
  );
  const { assertSafeLoadTestTarget } = await import(
    pathToFileURL(path.join(__dirname, "../scripts/load-test-staging.mjs")).href
  );
  assert.throws(() => assertSafeChaosTarget("https://leadglut.in"), /production host/i);
  assert.throws(() => assertSafeLoadTestTarget("https://www.leadglut.in/api/health"), /live production host/i);

  const { checkDomainDns, checkDomainHttps } = await import(
    pathToFileURL(path.join(__dirname, "../scripts/verify-domain-cutover.mjs")).href
  );
  const dnsOk = await checkDomainDns({
    domain: "leadglut.in",
    expectedIp: "98.70.48.223",
    resolve4: async () => ["98.70.48.223"],
  });
  assert.equal(dnsOk.allMatched, true);

  const dnsMissing = await checkDomainDns({
    domain: "leadglut.in",
    expectedIp: "98.70.48.223",
    resolve4: async () => {
      throw new Error("queryA ENOTFOUND");
    },
  });
  assert.equal(dnsMissing.allMatched, false);

  const httpsOk = await checkDomainHttps({
    origins: ["https://leadglut.in"],
    fetchImpl: async () => new Response(JSON.stringify({ ok: true }), { status: 200 }),
  });
  assert.equal(httpsOk.allHealthy, true);
});
