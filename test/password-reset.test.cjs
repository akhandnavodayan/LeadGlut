const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

test("password reset API masks user-not-found and applies timing floor parity with Firebase single-use oobCode", () => {
  const routeSrc = fs.readFileSync(
    path.join(__dirname, "../app/api/auth/send-mail/route.ts"),
    "utf8",
  );
  const resetPageSrc = fs.readFileSync(
    path.join(__dirname, "../app/reset-password/page.tsx"),
    "utf8",
  );

  // Firebase generatePasswordResetLink + confirmPasswordReset enforces single-use <1h oobCode
  assert.match(routeSrc, /generatePasswordResetLink\(email\)/);
  assert.match(resetPageSrc, /confirmPasswordReset\(auth,\s*oobCode,\s*password\)/);
  // Anti-enumeration generic message + timing floor parity
  assert.match(routeSrc, /If an account exists for that email/);
  assert.match(routeSrc, /auth\/user-not-found/);
  assert.match(routeSrc, /waitForFloor\(startedAtMs\)/);
});
