"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");

test("auth logout endpoint clears 2FA cookie with HttpOnly, SameSite, Secure and triggers across all signOut flows", () => {
  const root = path.resolve(__dirname, "..");
  const logoutSrc = fs.readFileSync(path.join(root, "app/api/auth/logout/route.ts"), "utf8");
  assert.match(logoutSrc, /httpOnly:\s*true/);
  assert.match(logoutSrc, /sameSite:\s*"lax"/);
  assert.match(logoutSrc, /secure:\s*process\.env\.NODE_ENV === "production"/);
  assert.match(logoutSrc, /maxAge:\s*0/);

  const twoFactorSrc = fs.readFileSync(path.join(root, "app/api/auth/two-factor/route.ts"), "utf8");
  assert.match(twoFactorSrc, /httpOnly:\s*true/);
  assert.match(twoFactorSrc, /sameSite:\s*"lax"/);
  assert.match(twoFactorSrc, /maxAge:\s*0/);

  for (const file of ["components/DashboardClient.tsx", "components/pages/HomeClient.tsx", "app/admin/page.tsx"]) {
    const src = fs.readFileSync(path.join(root, file), "utf8");
    assert.match(src, /\/api\/auth\/logout/, `Missing server logout cookie cleanup in ${file}`);
  }
});
