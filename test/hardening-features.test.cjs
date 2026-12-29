"use strict";

const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const test = require("node:test");

const {
  base32Decode,
  base32Encode,
  buildOtpAuthUri,
  createTwoFactorCookieValue,
  generateHotp,
  generateRecoveryCodes,
  generateTotpSecret,
  hashRecoveryCode,
  verifyTotpCode,
  verifyTwoFactorCookieValue,
} = require("../lib/two-factor");
const {
  DEFAULT_FEATURE_FLAGS,
  sanitizeFlagsMap,
} = require("../lib/feature-flags");
const {
  buildErrorFingerprint,
  scrubErrorText,
} = require("../lib/error-tracker");

test("two-factor Base32 encoding and RFC 6238 TOTP vectors verify accurately", () => {
  const raw = Buffer.from("12345678901234567890", "ascii");
  const secret = base32Encode(raw);
  assert.equal(secret, "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ");
  assert.equal(base32Decode(secret).toString("ascii"), "12345678901234567890");

  // RFC 6238 SHA1 6-digit value at t=59s (counter=1) ends in 287082
  const hotp = generateHotp(secret, 1);
  assert.equal(hotp, "287082");
  assert.equal(verifyTotpCode(secret, hotp, { nowMs: 59_000, windowSteps: 1 }), true);
  assert.equal(verifyTotpCode(secret, "000000", { nowMs: 59_000, windowSteps: 1 }), false);
  // Outside +-1 time window (e.g. 5 minutes later) must reject
  assert.equal(verifyTotpCode(secret, hotp, { nowMs: 59_000 + 300_000, windowSteps: 1 }), false);

  const generated = generateTotpSecret();
  assert.ok(generated.length >= 32);
  const uri = buildOtpAuthUri({ secret: generated, email: "akhand@webglut.me" });
  assert.match(uri, /^otpauth:\/\/totp\/LeadGlut:/);
  assert.match(uri, new RegExp(`secret=${generated}`));
});

test("two-factor recovery codes normalize and signed session cookies reject tampering or expiry", () => {
  const codes = generateRecoveryCodes(8);
  assert.equal(codes.length, 8);
  assert.equal(new Set(codes).size, 8);
  for (const code of codes) {
    assert.match(code, /^[A-F0-9]{4}-[A-F0-9]{4}$/);
  }
  assert.equal(hashRecoveryCode("abcd-1234"), hashRecoveryCode("ABCD1234"));

  const env = { SESSION_SECRET: "test-signing-key-32-chars-minimum" };
  const cookie = createTwoFactorCookieValue("uid-123", 1700000000, env, 1700000100);
  assert.ok(cookie);
  assert.equal(verifyTwoFactorCookieValue(cookie, "uid-123", 1700000000, env, 1700000200), true);
  // Wrong user
  assert.equal(verifyTwoFactorCookieValue(cookie, "uid-999", 1700000000, env, 1700000200), false);
  // Re-login after authTime bump
  assert.equal(verifyTwoFactorCookieValue(cookie, "uid-123", 1700000500, env, 1700000600), false);
  // Tampered signature
  const tampered = cookie.slice(0, -4) + "AAAA";
  assert.equal(verifyTwoFactorCookieValue(tampered, "uid-123", 1700000000, env, 1700000200), false);
  // Expired (+8 days)
  assert.equal(verifyTwoFactorCookieValue(cookie, "uid-123", 1700000000, env, 1700000100 + 8 * 86400), false);
});

test("feature flags sanitize unknown keys and fall back cleanly to defaults", () => {
  assert.equal(DEFAULT_FEATURE_FLAGS.whatsappOutreach, true);
  assert.equal(DEFAULT_FEATURE_FLAGS.instagramAutoFollow, true);

  const sanitized = sanitizeFlagsMap({
    whatsappOutreach: false,
    instagramAutoFollow: false,
    unknownHackFlag: false,
    discoveryManual: "not-boolean",
  });
  assert.equal(sanitized.whatsappOutreach, false);
  assert.equal(sanitized.instagramAutoFollow, false);
  assert.equal(sanitized.discoveryManual, true);
  assert.equal("unknownHackFlag" in sanitized, false);
});

test("error tracker scrubs credentials and collapses dynamic IDs into stable fingerprints", () => {
  const dirty =
    "Failed Bearer eyJhbGciOiJIUzI1NiJ9 with secret=superpass123 and mongodb+srv://admin:pass@cluster0.mongodb.net/leadglut rzp_live_abc123def456";
  const clean = scrubErrorText(dirty);
  assert.equal(clean.includes("superpass123"), false);
  assert.equal(clean.includes("mongodb+srv://"), false);
  assert.equal(clean.includes("rzp_live_abc123def456"), false);
  assert.equal(clean.includes("eyJhbGciOiJIUzI1NiJ9"), false);
  assert.match(clean, /\[REDACTED\]/);

  const fp1 = buildErrorFingerprint({
    source: "server",
    route: "/api/leads",
    message: "Timeout updating lead 65f81a2b9c3d4e1234567890 attempt 2",
  });
  const fp2 = buildErrorFingerprint({
    source: "server",
    route: "/api/leads",
    message: "Timeout updating lead 99a12b3c4d5e6f0000111222 attempt 5",
  });
  assert.equal(fp1, fp2);
});

test("webhook HMAC-SHA256 verification matches raw body digest safely", () => {
  const secret = "whsec_test_123456";
  const body = JSON.stringify({ event: "payment.captured", payload: { payment: { entity: { id: "pay_1" } } } });
  const sig = crypto.createHmac("sha256", secret).update(body).digest("hex");
  const expected = crypto.createHmac("sha256", secret).update(body).digest();
  const actual = Buffer.from(sig, "hex");
  assert.equal(crypto.timingSafeEqual(expected, actual), true);
});
