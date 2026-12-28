"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");

const {
  normalizePhoneToE164,
  formatPhoneForDisplay,
  normalizeOtpCode,
  isValidOtpCode,
  extractFirebaseAuthCode,
  formatPhoneAuthError,
} = require("../lib/phone-identity");

test("normalizes and formats Indian phone numbers cleanly", () => {
  assert.equal(normalizePhoneToE164("9876543210"), "+919876543210");
  assert.equal(normalizePhoneToE164("0 98765-43210"), "+919876543210");
  assert.equal(formatPhoneForDisplay("9876543210"), "+91 98765 43210");
  assert.equal(formatPhoneForDisplay("+919876543210"), "+91 98765 43210");
  assert.equal(normalizePhoneToE164("+1 415 555 0100"), null);
});

test("normalizes and validates 6-digit OTP inputs", () => {
  assert.equal(normalizeOtpCode("12 34-5678"), "123456");
  assert.equal(isValidOtpCode("123456"), true);
  assert.equal(isValidOtpCode("12 34 56"), true);
  assert.equal(isValidOtpCode("12345"), false);
});

test("maps Firebase Phone Auth error codes into actionable messages", () => {
  assert.equal(
    extractFirebaseAuthCode({ code: "auth/invalid-verification-code" }),
    "auth/invalid-verification-code",
  );
  assert.equal(
    extractFirebaseAuthCode(new Error("Firebase: Error (auth/unauthorized-domain).")),
    "auth/unauthorized-domain",
  );
  assert.match(
    formatPhoneAuthError({ code: "auth/billing-not-enabled" }),
    /billing enabled/i,
  );
  assert.match(
    formatPhoneAuthError(new Error("Firebase: Error (auth/captcha-check-failed).")),
    /Security check failed/i,
  );
  assert.match(
    formatPhoneAuthError(new Error("Firebase: Error (auth/code-expired).")),
    /expired/i,
  );
  assert.match(
    formatPhoneAuthError(new Error("8 RESOURCE_EXHAUSTED: Quota exceeded.")),
    /database limits/i,
  );
});
