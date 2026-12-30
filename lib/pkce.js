"use strict";

const crypto = require("node:crypto");

const MIN_VERIFIER_LENGTH = 43;
const MAX_VERIFIER_LENGTH = 128;
const PKCE_CHAR_PATTERN = /^[A-Za-z0-9._~-]+$/;

function generateCodeVerifier(byteLength = 32) {
  const safeBytes = Math.max(32, Math.min(96, Math.round(Number(byteLength) || 32)));
  return crypto.randomBytes(safeBytes).toString("base64url");
}

function isValidCodeVerifier(verifier) {
  if (typeof verifier !== "string") return false;
  if (verifier.length < MIN_VERIFIER_LENGTH || verifier.length > MAX_VERIFIER_LENGTH) {
    return false;
  }
  return PKCE_CHAR_PATTERN.test(verifier);
}

function deriveCodeChallengeS256(verifier) {
  if (!isValidCodeVerifier(verifier)) {
    throw new Error("Invalid PKCE code_verifier format or length (must be 43-128 RFC 7636 chars).");
  }
  return crypto.createHash("sha256").update(verifier, "ascii").digest("base64url");
}

function verifyPkceChallenge({ codeVerifier, expectedChallenge, method = "S256" } = {}) {
  if (String(method || "").toUpperCase() !== "S256") {
    return { ok: false, reason: "PKCE_UNSUPPORTED_METHOD" };
  }
  if (!isValidCodeVerifier(codeVerifier)) {
    return { ok: false, reason: "PKCE_VERIFIER_INVALID" };
  }
  if (typeof expectedChallenge !== "string" || expectedChallenge.length < 32) {
    return { ok: false, reason: "PKCE_CHALLENGE_MISSING" };
  }
  const actual = deriveCodeChallengeS256(codeVerifier);
  const a = Buffer.from(actual, "utf8");
  const b = Buffer.from(expectedChallenge, "utf8");
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return { ok: false, reason: "PKCE_VERIFIER_MISMATCH" };
  }
  return { ok: true, method: "S256" };
}

function createPkcePair() {
  const codeVerifier = generateCodeVerifier(32);
  const codeChallenge = deriveCodeChallengeS256(codeVerifier);
  return {
    codeVerifier,
    codeChallenge,
    codeChallengeMethod: "S256",
  };
}

module.exports = {
  MAX_VERIFIER_LENGTH,
  MIN_VERIFIER_LENGTH,
  createPkcePair,
  deriveCodeChallengeS256,
  generateCodeVerifier,
  isValidCodeVerifier,
  verifyPkceChallenge,
};
