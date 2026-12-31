"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const { pathToFileURL } = require("node:url");

const { verifySameOriginCsrf } = require("../lib/csrf");
const { resolveFirebaseAuthDomain } = require("../lib/firebase-auth-config");
const { resolveRpContext } = require("../lib/webauthn");
const { execFileSync } = require("node:child_process");
const os = require("node:os");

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

test("switch-primary-domain.sh updates URL env keys cleanly without modifying secrets", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "leadglut-switch-"));
  const envPath = path.join(tmpDir, ".env");
  fs.writeFileSync(
    envPath,
    [
      "NODE_ENV=production",
      "APP_URL=https://www.webglut.me",
      "NEXT_PUBLIC_WHATSAPP_SERVER_URL=https://www.webglut.me",
      "FRONTEND_ORIGINS=https://www.webglut.me,https://webglut.me",
      "RAZORPAY_KEY_SECRET=keep-me-secret",
      "AUTH_EMAIL_FROM=contact@webglut.in",
    ].join("\n") + "\n",
  );

  try {
    execFileSync(
      "bash",
      [path.join(__dirname, "../scripts/switch-primary-domain.sh"), "https://leadglut.in"],
      {
        env: {
          ...process.env,
          ROOT_DIR: tmpDir,
          ENV_FILE: envPath,
          TARGET_PM2_APP: "none",
          SKIP_HTTPS_CHECK: "1",
        },
        encoding: "utf8",
      },
    );
    const updated = fs.readFileSync(envPath, "utf8");
    assert.match(updated, /^APP_URL=https:\/\/leadglut\.in$/m);
    assert.match(updated, /^NEXT_PUBLIC_WHATSAPP_SERVER_URL=https:\/\/leadglut\.in$/m);
    assert.match(updated, /^FRONTEND_ORIGINS=https:\/\/leadglut\.in,https:\/\/www\.leadglut\.in,https:\/\/www\.webglut\.me,https:\/\/webglut\.me$/m);
    assert.match(updated, /^RAZORPAY_KEY_SECRET=keep-me-secret$/m);
    assert.match(updated, /^AUTH_EMAIL_FROM=contact@webglut\.in$/m);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("apply-leadglut-in-ssl.sh contains isolated certbot webroot flow and never uses duplicate ipv6only=on", () => {
  const sslScript = fs.readFileSync(
    path.join(__dirname, "../scripts/apply-leadglut-in-ssl.sh"),
    "utf8",
  );
  assert.match(sslScript, /certonly[\s\S]*--cert-name "\$TARGET_DOMAIN"/);
  assert.match(sslScript, /listen \[::\]:443 ssl http2 ipv6only=on;[\s\S]*listen \[::\]:443 ssl http2;/);
  assert.equal((sslScript.match(/ipv6only=on/g) || []).length, 1);
  assert.doesNotMatch(sslScript, /leadglut-whatsapp/);
});

test("primary mail, audit, uptime, and CI defaults point to https://leadglut.in", () => {
  const uptimeSrc = fs.readFileSync(path.join(__dirname, "../.github/workflows/uptime-monitor.yml"), "utf8");
  const ciSrc = fs.readFileSync(path.join(__dirname, "../.github/workflows/ci.yml"), "utf8");
  const probeSrc = fs.readFileSync(path.join(__dirname, "../scripts/external-uptime-probe.mjs"), "utf8");
  const mailerSrc = fs.readFileSync(path.join(__dirname, "../lib/team-invite-mailer.ts"), "utf8");
  const sendMailSrc = fs.readFileSync(path.join(__dirname, "../app/api/auth/send-mail/route.ts"), "utf8");
  const layoutSrc = fs.readFileSync(path.join(__dirname, "../app/layout.tsx"), "utf8");

  assert.match(uptimeSrc, /https:\/\/leadglut\.in\/api\/health\/live/);
  assert.match(ciSrc, /NEXT_PUBLIC_SITE_URL:\s*"https:\/\/leadglut\.in"/);
  assert.match(probeSrc, /https:\/\/leadglut\.in\/api\/health\/live/);
  assert.match(mailerSrc, /https:\/\/leadglut\.in/);
  assert.match(sendMailSrc, /https:\/\/leadglut\.in/);
  assert.match(layoutSrc, /metadataBase:/);
});
