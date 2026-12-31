"use strict";

function normalizePrivateKeyString(rawKey) {
  if (typeof rawKey !== "string") return rawKey;
  return rawKey
    .trim()
    .replace(/^"/, "")
    .replace(/"$/, "")
    .replace(/\\n/g, "\n")
    .replace(/\r\n/g, "\n")
    .trim();
}

function parseFirebaseServiceAccountJson(rawJson) {
  if (typeof rawJson !== "string" || !rawJson.trim()) {
    throw new Error("FIREBASE_SERVICE_ACCOUNT_JSON is empty.");
  }
  const trimmed = rawJson.trim();
  const parsed = JSON.parse(trimmed);
  if (!parsed || typeof parsed !== "object") {
    throw new Error("FIREBASE_SERVICE_ACCOUNT_JSON must decode to an object.");
  }
  if (typeof parsed.private_key === "string") {
    parsed.private_key = normalizePrivateKeyString(parsed.private_key);
  }
  if (typeof parsed.privateKey === "string") {
    parsed.privateKey = normalizePrivateKeyString(parsed.privateKey);
  }
  return parsed;
}

module.exports = {
  normalizePrivateKeyString,
  parseFirebaseServiceAccountJson,
};
