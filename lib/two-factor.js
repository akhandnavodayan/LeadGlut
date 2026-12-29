"use strict";

const crypto = require("node:crypto");
const { decryptSecret, encryptSecret } = require("./client-email");
const { isMongoConfigured, tryMongoCollection } = require("./mongo-client");

const BASE32_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
const TWO_FACTOR_COOKIE_NAME = "leadglut_2fa";
const TWO_FACTOR_TTL_SECONDS = 7 * 24 * 60 * 60;

function base32Encode(buffer) {
  let bits = 0;
  let value = 0;
  let output = "";
  for (const byte of buffer) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      output += BASE32_ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) {
    output += BASE32_ALPHABET[(value << (5 - bits)) & 31];
  }
  return output;
}

function base32Decode(input) {
  const cleaned = String(input || "")
    .toUpperCase()
    .replace(/[^A-Z2-7]/g, "");
  let bits = 0;
  let value = 0;
  const bytes = [];
  for (const ch of cleaned) {
    const idx = BASE32_ALPHABET.indexOf(ch);
    if (idx < 0) continue;
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Buffer.from(bytes);
}

function generateTotpSecret() {
  return base32Encode(crypto.randomBytes(20));
}

function buildOtpAuthUri({ secret, email, issuer = "LeadGlut" }) {
  const accountLabel = encodeURIComponent(String(email || "user"));
  const safeIssuer = encodeURIComponent(String(issuer));
  return `otpauth://totp/${safeIssuer}:${accountLabel}?secret=${encodeURIComponent(secret)}&issuer=${safeIssuer}&algorithm=SHA1&digits=6&period=30`;
}

function generateHotp(secret, counter) {
  const key = base32Decode(secret);
  const counterBuf = Buffer.alloc(8);
  counterBuf.writeBigUInt64BE(BigInt(counter));
  const hmac = crypto.createHmac("sha1", key).update(counterBuf).digest();
  const offset = hmac[hmac.length - 1] & 0x0f;
  const binCode =
    ((hmac[offset] & 0x7f) << 24) |
    ((hmac[offset + 1] & 0xff) << 16) |
    ((hmac[offset + 2] & 0xff) << 8) |
    (hmac[offset + 3] & 0xff);
  return String(binCode % 1_000_000).padStart(6, "0");
}

function verifyTotpCode(secret, code, { nowMs = Date.now(), windowSteps = 1 } = {}) {
  const normalized = String(code || "").replace(/\s+/g, "").trim();
  if (!/^\d{6}$/.test(normalized) || !secret) return false;
  const step = Math.floor(nowMs / 1000 / 30);
  const receivedBuf = Buffer.from(normalized, "utf8");
  for (let delta = -windowSteps; delta <= windowSteps; delta += 1) {
    const candidate = generateHotp(secret, step + delta);
    const candidateBuf = Buffer.from(candidate, "utf8");
    if (
      candidateBuf.length === receivedBuf.length &&
      crypto.timingSafeEqual(candidateBuf, receivedBuf)
    ) {
      return true;
    }
  }
  return false;
}

function generateRecoveryCodes(count = 8) {
  return Array.from({ length: count }, () => {
    const raw = crypto.randomBytes(4).toString("hex").toUpperCase();
    return `${raw.slice(0, 4)}-${raw.slice(4, 8)}`;
  });
}

function hashRecoveryCode(code) {
  const normalized = String(code || "")
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, "");
  return crypto.createHash("sha256").update(normalized).digest("hex");
}

function deriveCookieKey(env = process.env) {
  const rawSecret =
    env.SESSION_SECRET ||
    env.INTEGRATION_ENCRYPTION_KEY ||
    env.FIREBASE_PRIVATE_KEY ||
    (env.NODE_ENV !== "production" ? "leadglut-dev-2fa-cookie-key" : "");
  if (!rawSecret) return null;
  return crypto.createHash("sha256").update(`2fa:${rawSecret}`).digest();
}

function createTwoFactorCookieValue(uid, authTime = 0, env = process.env, nowSec = Math.floor(Date.now() / 1000)) {
  const key = deriveCookieKey(env);
  if (!key || !uid) return null;
  const exp = nowSec + TWO_FACTOR_TTL_SECONDS;
  const payload = `${uid}:${Number(authTime || 0)}:${exp}`;
  const sig = crypto.createHmac("sha256", key).update(payload).digest("base64url");
  return `${payload}:${sig}`;
}

function verifyTwoFactorCookieValue(cookieValue, uid, authTime = 0, env = process.env, nowSec = Math.floor(Date.now() / 1000)) {
  const key = deriveCookieKey(env);
  if (!key || !cookieValue || !uid) return false;
  const parts = String(cookieValue).split(":");
  if (parts.length !== 4) return false;
  const [cookieUid, cookieAuthTime, cookieExp, cookieSig] = parts;
  if (cookieUid !== uid) return false;
  if (Number(cookieAuthTime) !== Number(authTime || 0)) return false;
  const exp = Number(cookieExp);
  if (!Number.isFinite(exp) || exp <= nowSec) return false;
  const expectedSig = crypto
    .createHmac("sha256", key)
    .update(`${cookieUid}:${cookieAuthTime}:${cookieExp}`)
    .digest("base64url");
  const actualBuf = Buffer.from(cookieSig, "utf8");
  const expectedBuf = Buffer.from(expectedSig, "utf8");
  return actualBuf.length === expectedBuf.length && crypto.timingSafeEqual(actualBuf, expectedBuf);
}

async function getUserTwoFactorRecord(uid) {
  if (!uid || !isMongoConfigured()) return null;
  const col = await tryMongoCollection("user_two_factor").catch(() => null);
  if (!col) return null;
  return await col.findOne({ uid: String(uid) }).catch(() => null);
}

async function isTwoFactorEnabledForUser(uid) {
  const doc = await getUserTwoFactorRecord(uid);
  return Boolean(doc?.enabled === true && doc?.encryptedSecret);
}

function encryptTwoFactorSecret(secret) {
  return encryptSecret(secret);
}

function decryptTwoFactorSecret(payload) {
  return decryptSecret(payload);
}

module.exports = {
  TWO_FACTOR_COOKIE_NAME,
  TWO_FACTOR_TTL_SECONDS,
  base32Decode,
  base32Encode,
  buildOtpAuthUri,
  createTwoFactorCookieValue,
  decryptTwoFactorSecret,
  encryptTwoFactorSecret,
  generateHotp,
  generateRecoveryCodes,
  generateTotpSecret,
  getUserTwoFactorRecord,
  hashRecoveryCode,
  isTwoFactorEnabledForUser,
  verifyTotpCode,
  verifyTwoFactorCookieValue,
};
