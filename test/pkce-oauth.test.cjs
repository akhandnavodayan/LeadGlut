const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const {
  MAX_VERIFIER_LENGTH,
  MIN_VERIFIER_LENGTH,
  createPkcePair,
  deriveCodeChallengeS256,
  generateCodeVerifier,
  verifyPkceChallenge,
} = require("../lib/pkce");

test("PKCE S256 generates unique random verifiers and refuses missing, short, plain, or wrong verifiers", () => {
  const pair1 = createPkcePair();
  const pair2 = createPkcePair();

  assert.notEqual(pair1.codeVerifier, pair2.codeVerifier);
  assert.equal(pair1.codeChallengeMethod, "S256");
  assert.ok(pair1.codeVerifier.length >= MIN_VERIFIER_LENGTH);
  assert.ok(pair1.codeVerifier.length <= MAX_VERIFIER_LENGTH);
  assert.equal(pair1.codeChallenge, deriveCodeChallengeS256(pair1.codeVerifier));

  // Matching verifier accepted
  assert.deepEqual(
    verifyPkceChallenge({
      codeVerifier: pair1.codeVerifier,
      expectedChallenge: pair1.codeChallenge,
      method: "S256",
    }),
    { ok: true, method: "S256" },
  );

  // Wrong verifier refused
  assert.deepEqual(
    verifyPkceChallenge({
      codeVerifier: pair2.codeVerifier,
      expectedChallenge: pair1.codeChallenge,
      method: "S256",
    }),
    { ok: false, reason: "PKCE_VERIFIER_MISMATCH" },
  );

  // Missing or empty verifier refused
  assert.deepEqual(
    verifyPkceChallenge({
      codeVerifier: "",
      expectedChallenge: pair1.codeChallenge,
      method: "S256",
    }),
    { ok: false, reason: "PKCE_VERIFIER_INVALID" },
  );
  assert.deepEqual(
    verifyPkceChallenge({
      expectedChallenge: pair1.codeChallenge,
      method: "S256",
    }),
    { ok: false, reason: "PKCE_VERIFIER_INVALID" },
  );

  // Plain downgrade refused
  assert.deepEqual(
    verifyPkceChallenge({
      codeVerifier: pair1.codeVerifier,
      expectedChallenge: pair1.codeVerifier,
      method: "plain",
    }),
    { ok: false, reason: "PKCE_UNSUPPORTED_METHOD" },
  );
  assert.equal(generateCodeVerifier(32).length >= 43, true);
});

test("OAuth social logins delegate exclusively to Firebase Auth SDK without unguarded raw OAuth callback routes", () => {
  const apiDir = path.join(__dirname, "../app/api");
  const routeEntries = fs.readdirSync(apiDir, { recursive: true });
  for (const rel of routeEntries) {
    const normalized = String(rel).replace(/\\/g, "/");
    assert.doesNotMatch(
      normalized,
      /(oauth|callback).*route\.ts$/i,
      "No unguarded custom OAuth callback route should bypass Firebase Identity Toolkit PKCE/state exchange",
    );
  }

  const pageSrc = fs.readFileSync(path.join(__dirname, "../components/pages/HomeClient.tsx"), "utf8");
  assert.match(pageSrc, /createGoogleAuthProvider\(\)/);
  assert.match(pageSrc, /createFacebookAuthProvider\(\)/);
  assert.match(pageSrc, /signInWithSocialPopup\(provider\)/);

  const firebaseSrc = fs.readFileSync(path.join(__dirname, "../lib/firebase.ts"), "utf8");
  assert.match(firebaseSrc, /new GoogleAuthProvider\(\)/);
  assert.match(firebaseSrc, /new FacebookAuthProvider\(\)/);
  assert.match(firebaseSrc, /signInWithPopup\(auth, provider, browserPopupRedirectResolver\)/);

  const authApiSrc = fs.readFileSync(path.join(__dirname, "../lib/api-auth.ts"), "utf8");
  assert.match(authApiSrc, /verifyIdToken\(/);
});
