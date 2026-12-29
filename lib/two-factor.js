"use strict";

const crypto = require("node:crypto");
const { decryptSecret, encryptSecret } = require("./client-email");
const { isMongoConfigured, tryMongoCollection } = require("./mongo-client");

const BASE32_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
const TWO_FACTOR_COOKIE_NAME = "leadglut_2fa";
const TWO_FACTOR_REFRESH_COOKIE_NAME = "leadglut_2fa_rt";
const TWO_FACTOR_TTL_SECONDS = 7 * 24 * 60 * 60;
const RECENT_AUTH_WINDOW_SECONDS = 300;
const { canonicalEmail, isDisposableEmail } = require("./email-identity");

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

/**
 * Verifies that Firebase ID token `auth_time` is fresh within `maxAgeSec` (default 5 min).
 */
function isRecentAuthTime(
  authTimeSec,
  nowSec = Math.floor(Date.now() / 1000),
  maxAgeSec = RECENT_AUTH_WINDOW_SECONDS,
) {
  const numeric = Number(authTimeSec);
  if (!Number.isFinite(numeric) || numeric <= 0) return false;
  if (numeric > nowSec + 60) return false;
  return nowSec - numeric <= maxAgeSec;
}

function validateCredentialPassword(rawPassword) {
  if (typeof rawPassword !== "string") {
    return { ok: false, error: "Enter a new password." };
  }
  if (rawPassword.length < 8 || rawPassword.length > 128) {
    return { ok: false, error: "New password must be between 8 and 128 characters." };
  }
  if (!/[A-Za-z]/.test(rawPassword) || !/[\d\W_]/.test(rawPassword)) {
    return {
      ok: false,
      error: "Password must include at least one letter and one number or symbol.",
    };
  }
  return { ok: true, password: rawPassword };
}

function validateCredentialEmail(rawEmail, currentEmail) {
  const cleaned = typeof rawEmail === "string" ? rawEmail.trim().toLowerCase() : "";
  if (!cleaned || cleaned.length > 254 || !canonicalEmail(cleaned)) {
    return { ok: false, error: "Enter a valid new email address." };
  }
  if (isDisposableEmail(cleaned)) {
    return { ok: false, error: "Disposable email addresses are not supported." };
  }
  const currentNorm = typeof currentEmail === "string" ? currentEmail.trim().toLowerCase() : "";
  if (currentNorm && cleaned === currentNorm) {
    return { ok: false, error: "Enter a different email address from your current one." };
  }
  return { ok: true, email: cleaned };
}

/**
 * Verifies a fresh TOTP authenticator code, email 2FA challenge code, or single-use recovery code.
 */
async function verifyStepUpTwoFactorChallenge({
  uid,
  code,
  existingRecord,
  twoFactorCol,
  challengesCol,
  now = new Date(),
}) {
  const existing = existingRecord ?? (twoFactorCol
    ? await twoFactorCol.findOne({ uid: String(uid) }).catch(() => null)
    : await getUserTwoFactorRecord(uid));

  if (!existing?.enabled || typeof existing.encryptedSecret !== "string") {
    return { required: false, verified: true, method: null };
  }

  const rawCode = String(code || "").trim();
  if (!rawCode) {
    return { required: true, verified: false, missingCode: true, method: null };
  }

  const secret = decryptTwoFactorSecret(existing.encryptedSecret);
  if (verifyTotpCode(secret, rawCode, { nowMs: now.getTime() })) {
    return { required: true, verified: true, missingCode: false, method: "totp" };
  }

  if (challengesCol && /^\d{6}$/.test(rawCode)) {
    const challenge = await challengesCol.findOne({ _id: String(uid) }).catch(() => null);
    if (
      challenge &&
      typeof challenge.otpHash === "string" &&
      challenge.expiresAt &&
      new Date(challenge.expiresAt).getTime() > now.getTime()
    ) {
      if (hashRecoveryCode(rawCode) === challenge.otpHash) {
        await challengesCol.deleteOne({ _id: String(uid) }).catch(() => undefined);
        return { required: true, verified: true, missingCode: false, method: "email_otp" };
      }
    }
  }

  if (Array.isArray(existing.recoveryHashes)) {
    const candidateHash = hashRecoveryCode(rawCode);
    const matchIndex = existing.recoveryHashes.indexOf(candidateHash);
    if (matchIndex >= 0) {
      if (twoFactorCol) {
        const remaining = existing.recoveryHashes.filter((_, idx) => idx !== matchIndex);
        await twoFactorCol.updateOne(
          { uid: String(uid) },
          { $set: { recoveryHashes: remaining, updatedAt: now } },
        );
      }
      return { required: true, verified: true, missingCode: false, method: "backup_code" };
    }
  }

  return { required: true, verified: false, missingCode: false, method: null };
}

function hashSessionSecret(rawSecret) {
  return crypto.createHash("sha256").update(`rt:${String(rawSecret || "")}`).digest("hex");
}

function parseRefreshCookieToken(cookieValue) {
  if (typeof cookieValue !== "string" || !cookieValue.includes(".")) return null;
  const dotIdx = cookieValue.indexOf(".");
  const familyId = cookieValue.slice(0, dotIdx).trim();
  const secret = cookieValue.slice(dotIdx + 1).trim();
  if (!/^[a-zA-Z0-9_-]{12,64}$/.test(familyId) || !/^[a-zA-Z0-9_-]{24,128}$/.test(secret)) {
    return null;
  }
  return { familyId, secret };
}

async function issueRotatingSessionToken({ uid, sessionsCol, now = new Date() }) {
  if (!uid || !sessionsCol) return null;
  const familyId = crypto.randomBytes(16).toString("base64url");
  const secret = crypto.randomBytes(32).toString("base64url");
  const tokenHash = hashSessionSecret(secret);
  const expiresAt = new Date(now.getTime() + TWO_FACTOR_TTL_SECONDS * 1000);
  await sessionsCol.updateOne(
    { _id: familyId },
    {
      $set: {
        _id: familyId,
        uid: String(uid),
        currentTokenHash: tokenHash,
        usedTokenHashes: [],
        revokedAt: null,
        createdAt: now,
        updatedAt: now,
        expiresAt,
      },
    },
    { upsert: true },
  );
  return { familyId, cookieValue: `${familyId}.${secret}`, expiresAt };
}

/**
 * Rotates a single-use refresh token and revokes the entire session family if an
 * already-consumed token reappears (refresh token reuse / theft signal).
 */
async function rotateRefreshSessionToken({
  cookieValue,
  expectedUid = null,
  sessionsCol,
  auth = null,
  now = new Date(),
}) {
  if (!sessionsCol) {
    return { ok: false, status: 503, code: "SESSION_STORE_UNAVAILABLE", error: "Session store unavailable." };
  }
  const parsed = parseRefreshCookieToken(cookieValue);
  if (!parsed) {
    return { ok: false, status: 401, code: "INVALID_REFRESH_TOKEN", error: "Invalid session token." };
  }

  const record = await sessionsCol.findOne({ _id: parsed.familyId }).catch(() => null);
  if (!record || typeof record.uid !== "string") {
    return { ok: false, status: 401, code: "SESSION_NOT_FOUND", error: "Session not found or expired." };
  }
  if (expectedUid && record.uid !== expectedUid) {
    return { ok: false, status: 403, code: "SESSION_UID_MISMATCH", error: "Session belongs to another user." };
  }
  if (record.revokedAt || (record.expiresAt && new Date(record.expiresAt).getTime() <= now.getTime())) {
    return { ok: false, status: 401, code: "SESSION_REVOKED", error: "Session expired or revoked. Please sign in again." };
  }

  const incomingHash = hashSessionSecret(parsed.secret);
  const currentHash = typeof record.currentTokenHash === "string" ? record.currentTokenHash : "";
  const usedHashes = Array.isArray(record.usedTokenHashes) ? record.usedTokenHashes : [];

  const matchesCurrent = Boolean(
    currentHash &&
    currentHash.length === incomingHash.length &&
    crypto.timingSafeEqual(Buffer.from(currentHash, "utf8"), Buffer.from(incomingHash, "utf8")),
  );

  if (!matchesCurrent) {
    const reuseDetected = usedHashes.includes(incomingHash);
    if (reuseDetected) {
      await sessionsCol.updateOne(
        { _id: parsed.familyId },
        {
          $set: {
            revokedAt: now,
            revokedReason: "refresh_token_reuse_detected",
            currentTokenHash: null,
            updatedAt: now,
          },
        },
      );
      if (auth && typeof auth.revokeRefreshTokens === "function") {
        await auth.revokeRefreshTokens(record.uid).catch(() => undefined);
      }
      return {
        ok: false,
        reuseDetected: true,
        uid: record.uid,
        status: 401,
        code: "REFRESH_TOKEN_REUSE",
        error: "Session terminated because a previously used refresh token was replayed. Please sign in again.",
      };
    }
    return { ok: false, status: 401, code: "INVALID_REFRESH_TOKEN", error: "Invalid refresh token." };
  }

  const nextSecret = crypto.randomBytes(32).toString("base64url");
  const nextHash = hashSessionSecret(nextSecret);
  const nextUsed = [...usedHashes.slice(-24), currentHash];
  const nextExpiresAt = new Date(now.getTime() + TWO_FACTOR_TTL_SECONDS * 1000);

  await sessionsCol.updateOne(
    { _id: parsed.familyId, currentTokenHash: currentHash },
    {
      $set: {
        currentTokenHash: nextHash,
        usedTokenHashes: nextUsed,
        updatedAt: now,
        expiresAt: nextExpiresAt,
      },
    },
  );

  return {
    ok: true,
    uid: record.uid,
    familyId: parsed.familyId,
    cookieValue: `${parsed.familyId}.${nextSecret}`,
    expiresAt: nextExpiresAt,
  };
}

async function revokeSessionTokenFamily({ cookieValue, sessionsCol, now = new Date() }) {
  const parsed = parseRefreshCookieToken(cookieValue);
  if (!parsed || !sessionsCol) return false;
  await sessionsCol.updateOne(
    { _id: parsed.familyId },
    { $set: { revokedAt: now, revokedReason: "logout", currentTokenHash: null, updatedAt: now } },
  ).catch(() => undefined);
  return true;
}

module.exports = {
  RECENT_AUTH_WINDOW_SECONDS,
  TWO_FACTOR_COOKIE_NAME,
  TWO_FACTOR_REFRESH_COOKIE_NAME,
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
  isRecentAuthTime,
  isTwoFactorEnabledForUser,
  issueRotatingSessionToken,
  parseRefreshCookieToken,
  revokeSessionTokenFamily,
  rotateRefreshSessionToken,
  validateCredentialEmail,
  validateCredentialPassword,
  verifyStepUpTwoFactorChallenge,
  verifyTotpCode,
  verifyTwoFactorCookieValue,
};
