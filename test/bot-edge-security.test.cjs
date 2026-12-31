"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");

const { assessBotRequest, resetBotStrikesForTest } = require("../lib/bot-guard");
const { ContactFormSchema, SendMailSchema, validatePayloadWithSchema } = require("../lib/validation-schemas-core");

test("bot guard silently traps filled honeypots, rapid sub-800ms submissions, and progressively escalates cooldowns", () => {
  resetBotStrikesForTest();
  const baseTime = 1_700_000_000_000;

  // Normal human submission (empty honeypot, typed for > 2s) passes cleanly
  const human = assessBotRequest({
    ip: "198.51.100.44",
    routeKey: "contact",
    honeypot: "",
    formLoadedAt: baseTime - 3500,
    nowMs: baseTime,
  });
  assert.equal(human.allowed, true);

  // Instant submission < 800ms fails
  const tooFast = assessBotRequest({
    ip: "198.51.100.44",
    routeKey: "contact",
    honeypot: "",
    formLoadedAt: baseTime - 120,
    nowMs: baseTime + 100,
  });
  assert.equal(tooFast.allowed, false);
  assert.equal(tooFast.reason, "submitted_too_fast");

  // Filled honeypot increments strike count & hits progressive 429 cooldown after 3 strikes
  const trap1 = assessBotRequest({
    ip: "198.51.100.44",
    routeKey: "contact",
    honeypot: "https://spam-seo-bot.example",
    nowMs: baseTime + 200,
  });
  assert.equal(trap1.allowed, false);
  assert.equal(trap1.reason, "honeypot_filled");

  const trap2 = assessBotRequest({
    ip: "198.51.100.44",
    routeKey: "contact",
    honeypot: "https://spam-seo-bot.example",
    nowMs: baseTime + 300,
  });
  assert.equal(trap2.allowed, false);

  const cooldown = assessBotRequest({
    ip: "198.51.100.44",
    routeKey: "contact",
    honeypot: "",
    formLoadedAt: baseTime - 5000,
    nowMs: baseTime + 400,
  });
  assert.equal(cooldown.allowed, false);
  assert.equal(cooldown.status, 429);
  assert.ok(cooldown.retryAfter >= 15);
  assert.equal(cooldown.reason, "progressive_cooldown");
});

test("ContactFormSchema and SendMailSchema permit optional bot telemetry fields while blocking extra unknown keys", () => {
  const validContact = validatePayloadWithSchema(
    {
      name: "Asha Rao",
      email: "asha@clinic.example",
      subject: "Need pricing",
      message: "Can you share bulk plans for 5 seats?",
      _hp: "",
      _formLoadedAt: Date.now() - 4000,
    },
    ContactFormSchema,
  );
  assert.equal(validContact.ok, true);

  const badExtraKey = validatePayloadWithSchema(
    { email: "user@example.com", type: "reset", isAdmin: true },
    SendMailSchema,
  );
  assert.equal(badExtraKey.ok, false);
});

test("Nginx edge config and security inventory enforce dry-run WAF throttling, loopback isolation, and least privilege", () => {
  const nginxConf = fs.readFileSync(path.join(__dirname, "../scripts/nginx-https.conf"), "utf8");
  assert.match(nginxConf, /server_tokens off;/);
  assert.match(nginxConf, /limit_req_zone \$binary_remote_addr zone=leadglut_auth/);
  assert.match(nginxConf, /limit_req_dry_run on;/);
  assert.match(nginxConf, /location \^~ \/storage\/ \{\s*return 403;/);
  assert.match(nginxConf, /proxy_pass http:\/\/(?:127\.0\.0\.1:3000|leadglut_web_upstream);/);

  const docSrc = fs.readFileSync(path.join(__dirname, "../docs/SECURITY-ACCESS-INVENTORY.md"), "utf8");
  assert.match(docSrc, /Minimum Required Scope/);
  assert.match(docSrc, /Outbound Egress Allowlist/);
  assert.match(docSrc, /127\.0\.0\.1:3000/);
  assert.match(docSrc, /127\.0\.0\.1:3101/);
});
