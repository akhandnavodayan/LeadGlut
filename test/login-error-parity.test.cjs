const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const {
  AUTH_TIMING_FLOOR_MS,
  UNIFORM_LOGIN_ERROR_MESSAGE,
  mapSignInAuthError,
  waitForAuthTimingFloor,
} = require("../lib/auth-error-copy");

test("login error text and timing floor are identical whether email exists or not", async () => {
  const notFound = mapSignInAuthError("auth/user-not-found");
  const wrongPassword = mapSignInAuthError("auth/wrong-password");
  const invalidCredential = mapSignInAuthError("auth/invalid-credential");

  assert.equal(notFound, UNIFORM_LOGIN_ERROR_MESSAGE);
  assert.equal(wrongPassword, UNIFORM_LOGIN_ERROR_MESSAGE);
  assert.equal(invalidCredential, UNIFORM_LOGIN_ERROR_MESSAGE);

  const t1 = Date.now();
  await waitForAuthTimingFloor(t1, 80);
  const elapsed = Date.now() - t1;
  assert.ok(elapsed >= 70, `expected >= 70ms timing floor, got ${elapsed}ms`);
  assert.equal(AUTH_TIMING_FLOOR_MS >= 300, true);
});

test("no UI login form exposes user-not-found enumeration copy", () => {
  const home = fs.readFileSync(path.join(__dirname, "../components/pages/HomeClient.tsx"), "utf8");
  const dashboard = fs.readFileSync(
    path.join(__dirname, "../components/DashboardClient.tsx"),
    "utf8",
  );
  assert.doesNotMatch(home, /No account exists for this email/);
  assert.doesNotMatch(dashboard, /No account exists for this email/);
  assert.match(home, /mapSignInAuthError/);
  assert.match(home, /waitForAuthTimingFloor/);
  assert.match(dashboard, /mapSignInAuthError/);
  assert.match(dashboard, /waitForAuthTimingFloor/);
});
