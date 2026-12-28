"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const { isAdminEmail, isVerifiedAdmin } = require("../lib/admin-access");

test("admin allowlist is case-insensitive and requires a verified email", () => {
  const env = { ADMIN_EMAILS: "Admin@example.com, owner@example.com " };

  assert.equal(isAdminEmail("ADMIN@example.com", env), true);
  assert.equal(isVerifiedAdmin({ email: "Admin@example.com", email_verified: true }, env), true);
  assert.equal(isVerifiedAdmin({ email: "Admin@example.com", email_verified: false }, env), false);
  assert.equal(isVerifiedAdmin({ email: "other@example.com", email_verified: true }, env), false);
  assert.equal(isVerifiedAdmin(null, env), false);
});
