"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const { scanRepositorySecrets, scanTextForSecrets } = require("../lib/secret-scanner");

test("secret scanner flags live tokens, private keys, DB password URIs, and unauthorized Google API keys", () => {
  const samplePem = ["-----BEGIN ", "PRIVATE KEY-----"].join("");
  const sampleRzp = ["rzp_live_", "RealProdKey9988"].join("");
  const sampleGhp = ["ghp_", "A1B2C3D4E5F6G7H8I9J0K1L2"].join("");
  const sampleMongo = ["mongodb+srv://produser:", "Str0ngPass99@cluster0.mongodb.net/prod"].join("");
  const sampleGoogleKey = ["AIzaSy", "NotTheFirebasePublicKey1234567890"].join("");

  const combined = [
    samplePem,
    sampleRzp,
    sampleGhp,
    sampleMongo,
    sampleGoogleKey,
  ].join("\n");

  const detected = scanTextForSecrets(combined, "src/leaked.ts");
  const ruleIds = new Set(detected.map((d) => d.ruleId));
  assert.ok(ruleIds.has("private_key_pem"));
  assert.ok(ruleIds.has("razorpay_live_key"));
  assert.ok(ruleIds.has("github_pat"));
  assert.ok(ruleIds.has("mongodb_uri_credentials"));
  assert.ok(ruleIds.has("google_service_account_secret"));
});

test("repository secret scan passes across tracked files, commit history, built chunks, and wires pre-commit hook + CI", () => {
  const repoDir = path.resolve(__dirname, "..");
  const result = scanRepositorySecrets({
    repoDir,
    scanHistory: true,
    historyLimit: 100,
    scanBuiltBundles: true,
  });
  assert.equal(
    result.clean,
    true,
    `Unexpected secret findings: ${JSON.stringify(result.findings)}`,
  );
  assert.ok(result.filesScanned >= 100);
  assert.ok(result.commitsScanned >= 10);

  const hookSrc = fs.readFileSync(path.join(repoDir, ".githooks/pre-commit"), "utf8");
  assert.match(hookSrc, /secret-scan\.mjs"? --staged/);

  const ciSrc = fs.readFileSync(path.join(repoDir, ".github/workflows/ci.yml"), "utf8");
  assert.match(ciSrc, /npm run secret:scan/);
});
