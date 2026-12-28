"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const {
  QUOTA_EXCEEDED_USER_MESSAGE,
  isQuotaExceededError,
  resolveApiError,
  sanitizeErrorMessage,
} = require("../lib/api-errors");

test("isQuotaExceededError detects gRPC code 8 and quota messages including causes", () => {
  assert.equal(isQuotaExceededError(Object.assign(new Error("8 RESOURCE_EXHAUSTED: Quota exceeded."), { code: 8 })), true);
  assert.equal(isQuotaExceededError(new Error("8 RESOURCE_EXHAUSTED: Quota exceeded.")), true);
  assert.equal(isQuotaExceededError({ code: "resource-exhausted", message: "limit" }), true);
  assert.equal(isQuotaExceededError({ cause: new Error("Quota exceeded on project") }), true);
  assert.equal(isQuotaExceededError(new Error("Network timeout")), false);
});

test("resolveApiError sanitizes quota errors to 503 QUOTA_EXCEEDED and preserves auth/account statuses", () => {
  const quotaErr = Object.assign(new Error("8 RESOURCE_EXHAUSTED: Quota exceeded."), { code: 8 });
  const resolvedQuota = resolveApiError(quotaErr, "Fallback");
  assert.equal(resolvedQuota.status, 503);
  assert.equal(resolvedQuota.code, "QUOTA_EXCEEDED");
  assert.equal(resolvedQuota.quotaExceeded, true);
  assert.equal(resolvedQuota.error, QUOTA_EXCEEDED_USER_MESSAGE);
  assert.equal(resolvedQuota.error.includes("RESOURCE_EXHAUSTED"), false);

  const missingToken = resolveApiError(new Error("Missing Firebase authorization token."), "Auth failed");
  assert.equal(missingToken.status, 401);
  assert.equal(missingToken.quotaExceeded, false);

  const blocked = resolveApiError(new Error("This account is currently blocked."), "Blocked");
  assert.equal(blocked.status, 403);

  assert.equal(
    sanitizeErrorMessage("8 RESOURCE_EXHAUSTED: Quota exceeded.", "Fallback"),
    QUOTA_EXCEEDED_USER_MESSAGE,
  );
});
