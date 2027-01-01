"use strict";

const crypto = require("node:crypto");
const { isFirestoreQuotaOpen, isQuotaExceededError, runFirestoreWithGuard } = require("./api-errors");
const { isMongoConfigured, MongoStoreError, tryMongoCollection } = require("./mongo-client");
const { normalizePhoneToE164 } = require("./phone-identity");
const { runWithTimeout } = require("./timeout");
const { findMongoWalletAccountByPhone, syncWalletAccountToMongo } = require("./wallet-mongo");
const { findVerifiedPhoneOwner, hashValue } = require("./whatsapp-phone-verification");

const PHONE_VERIFY_OTP_COLLECTION = "phone_verification_otps";
const PHONE_VERIFY_OTP_RE = /^\d{6}$/;
const PHONE_VERIFY_OTP_TTL_MS = 10 * 60 * 1000;
const PHONE_VERIFY_OTP_COOLDOWN_MS = 60 * 1000;
const PHONE_VERIFY_OTP_MAX_ATTEMPTS = 5;

class PhoneVerifyOtpError extends Error {
  constructor(message, status = 400, code = "PHONE_OTP_ERROR", extra = {}) {
    super(message);
    this.name = "PhoneVerifyOtpError";
    this.status = status;
    this.code = code;
    Object.assign(this, extra);
  }
}

function generatePhoneVerifyOtp() {
  return String(crypto.randomInt(100_000, 1_000_000));
}

function resolveHmacKey(env = process.env) {
  const configured = String(
    env.PHONE_OTP_HMAC_SECRET || env.PHONE_LOGIN_OTP_SECRET || env.NEXTAUTH_SECRET || "",
  ).trim();
  return configured || "leadglut-phone-verify-v1";
}

function hashPhoneVerifyOtp({ uid, phoneE164, otp, env = process.env }) {
  return crypto
    .createHmac("sha256", resolveHmacKey(env))
    .update(`leadglut-phone-verify:${String(uid || "").trim()}:${String(phoneE164 || "").trim()}:${String(otp || "").trim()}`)
    .digest("hex");
}

function isTimingSafeEqualHex(aHex, bHex) {
  if (typeof aHex !== "string" || typeof bHex !== "string" || !aHex || aHex.length !== bHex.length) {
    return false;
  }
  const aBuf = Buffer.from(aHex, "utf8");
  const bBuf = Buffer.from(bHex, "utf8");
  return aBuf.length === bBuf.length && crypto.timingSafeEqual(aBuf, bBuf);
}

function unwrapFindOneAndUpdate(result) {
  if (!result || typeof result !== "object") return null;
  if ("value" in result && !("_id" in result)) {
    return result.value || null;
  }
  return result;
}

function toMs(value) {
  if (!value) return 0;
  if (value && typeof value === "object" && typeof value.toDate === "function") {
    return value.toDate().getTime();
  }
  const t = new Date(value).getTime();
  return Number.isFinite(t) ? t : 0;
}

async function getPhoneOtpCollectionOrThrow() {
  if (!isMongoConfigured()) return null;
  const col = await tryMongoCollection(PHONE_VERIFY_OTP_COLLECTION);
  if (!col) {
    throw new MongoStoreError(
      "Database is temporarily unreachable. Please retry shortly.",
      503,
      "MONGODB_UNAVAILABLE",
    );
  }
  return col;
}

async function issuePhoneVerifyOtpChallenge({
  db,
  uid,
  phoneE164,
  env = process.env,
  now = new Date(),
}) {
  const cleanUid = String(uid || "").trim();
  const normalizedPhone = normalizePhoneToE164(phoneE164);
  if (!cleanUid || !normalizedPhone) {
    throw new PhoneVerifyOtpError("Enter a valid 10-digit Indian mobile number.", 400, "INVALID_PHONE");
  }

  const nowMs = now.getTime();
  const expiresAt = new Date(nowMs + PHONE_VERIFY_OTP_TTL_MS);
  const resendAvailableAt = new Date(nowMs + PHONE_VERIFY_OTP_COOLDOWN_MS);
  const otp = generatePhoneVerifyOtp();
  const otpHash = hashPhoneVerifyOtp({ uid: cleanUid, phoneE164: normalizedPhone, otp, env });
  const challengeId = `pvotp_${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`;

  const col = await getPhoneOtpCollectionOrThrow();
  if (col) {
    const latest = await col
      .find({ uid: cleanUid })
      .sort({ createdAt: -1 })
      .limit(1)
      .toArray();
    const lastChallenge = latest[0] || null;
    if (lastChallenge && !lastChallenge.invalidatedByDeliveryFailure && lastChallenge.verifiedAt == null) {
      const resendMs = toMs(lastChallenge.resendAvailableAt);
      if (resendMs > nowMs) {
        const retryAfterSec = Math.max(1, Math.ceil((resendMs - nowMs) / 1000));
        throw new PhoneVerifyOtpError(
          `Please wait ${retryAfterSec}s before requesting another OTP.`,
          429,
          "OTP_COOLDOWN",
          { retryAfterSec },
        );
      }
    }

    await col
      .updateMany(
        { uid: cleanUid, usedAt: null },
        { $set: { usedAt: now, invalidatedReason: "superseded", updatedAt: now } },
      )
      .catch(() => undefined);

    await col.insertOne({
      _id: challengeId,
      id: challengeId,
      uid: cleanUid,
      phoneE164: normalizedPhone,
      otpHash,
      attempts: 0,
      maxAttempts: PHONE_VERIFY_OTP_MAX_ATTEMPTS,
      expiresAt,
      resendAvailableAt,
      usedAt: null,
      verifiedAt: null,
      createdAt: now,
      updatedAt: now,
    });

    return { challengeId, otp, expiresAt, resendAvailableAt };
  }

  if (!db) {
    throw new PhoneVerifyOtpError("Database unavailable.", 503, "DB_UNAVAILABLE");
  }

  await runFirestoreWithGuard(
    () =>
      db.runTransaction(async (transaction) => {
        const q = db.collection(PHONE_VERIFY_OTP_COLLECTION).where("uid", "==", cleanUid);
        const snap = await transaction.get(q);
        const docs = snap.docs
          .map((d) => ({ ref: d.ref, id: d.id, ...(d.data() || {}) }))
          .sort((a, b) => toMs(b.createdAt) - toMs(a.createdAt));

        const latest = docs[0] || null;
        if (latest && !latest.invalidatedByDeliveryFailure && latest.verifiedAt == null) {
          const resendMs = toMs(latest.resendAvailableAt);
          if (resendMs > nowMs) {
            const retryAfterSec = Math.max(1, Math.ceil((resendMs - nowMs) / 1000));
            throw new PhoneVerifyOtpError(
              `Please wait ${retryAfterSec}s before requesting another OTP.`,
              429,
              "OTP_COOLDOWN",
              { retryAfterSec },
            );
          }
        }

        for (const doc of docs) {
          if (doc.usedAt === null || doc.usedAt === undefined) {
            transaction.set(
              doc.ref,
              { usedAt: now, invalidatedReason: "superseded", updatedAt: now },
              { merge: true },
            );
          }
        }

        const ref = db.collection(PHONE_VERIFY_OTP_COLLECTION).doc(challengeId);
        transaction.create(ref, {
          id: challengeId,
          uid: cleanUid,
          phoneE164: normalizedPhone,
          otpHash,
          attempts: 0,
          maxAttempts: PHONE_VERIFY_OTP_MAX_ATTEMPTS,
          expiresAt,
          resendAvailableAt,
          usedAt: null,
          verifiedAt: null,
          createdAt: now,
          updatedAt: now,
        });
      }),
    3500,
  );

  return { challengeId, otp, expiresAt, resendAvailableAt };
}

async function rollbackUnsentPhoneVerifyOtpChallenge({ db, challengeId }) {
  if (!challengeId) return;
  const col = await tryMongoCollection(PHONE_VERIFY_OTP_COLLECTION).catch(() => null);
  if (col) {
    await col
      .updateOne(
        { _id: challengeId, usedAt: null },
        {
          $set: {
            usedAt: new Date(),
            invalidatedReason: "delivery_failed",
            invalidatedByDeliveryFailure: true,
            updatedAt: new Date(),
          },
        },
      )
      .catch(() => undefined);
    return;
  }
  if (db && !isFirestoreQuotaOpen()) {
    await runFirestoreWithGuard(
      () =>
        db.collection(PHONE_VERIFY_OTP_COLLECTION).doc(challengeId).set(
          {
            usedAt: new Date(),
            invalidatedReason: "delivery_failed",
            invalidatedByDeliveryFailure: true,
            updatedAt: new Date(),
          },
          { merge: true },
        ),
      2500,
    ).catch(() => undefined);
  }
}

async function verifyPhoneVerifyOtpChallenge({
  db,
  auth,
  uid,
  phoneE164,
  code,
  env = process.env,
  now = new Date(),
}) {
  const cleanUid = String(uid || "").trim();
  const normalizedPhone = normalizePhoneToE164(phoneE164);
  const cleanCode = typeof code === "string" ? code.trim() : "";
  if (!cleanUid || !normalizedPhone) {
    throw new PhoneVerifyOtpError("Enter a valid 10-digit Indian mobile number.", 400, "INVALID_PHONE");
  }
  if (!PHONE_VERIFY_OTP_RE.test(cleanCode)) {
    throw new PhoneVerifyOtpError("Enter the 6-digit OTP sent to your mobile.", 400, "INVALID_OTP_FORMAT");
  }

  const nowMs = now.getTime();
  const candidateHash = hashPhoneVerifyOtp({
    uid: cleanUid,
    phoneE164: normalizedPhone,
    otp: cleanCode,
    env,
  });
  const col = await getPhoneOtpCollectionOrThrow();

  if (col) {
    const activeList = await col
      .find({ uid: cleanUid, usedAt: null })
      .sort({ createdAt: -1 })
      .limit(1)
      .toArray();
    const challenge = activeList[0] || null;
    if (!challenge) {
      throw new PhoneVerifyOtpError(
        "No active verification OTP found. Request a new OTP.",
        400,
        "OTP_NOT_FOUND",
      );
    }

    if (challenge.phoneE164 && challenge.phoneE164 !== normalizedPhone) {
      throw new PhoneVerifyOtpError(
        "Verification OTP does not match this mobile number.",
        400,
        "PHONE_MISMATCH",
      );
    }

    if (toMs(challenge.expiresAt) <= nowMs) {
      await col
        .updateOne(
          { _id: challenge._id, usedAt: null },
          { $set: { usedAt: now, invalidatedReason: "expired", updatedAt: now } },
        )
        .catch(() => undefined);
      throw new PhoneVerifyOtpError("This OTP has expired. Request a new OTP.", 400, "OTP_EXPIRED");
    }

    if (Number(challenge.attempts ?? 0) >= PHONE_VERIFY_OTP_MAX_ATTEMPTS) {
      await col
        .updateOne(
          { _id: challenge._id, usedAt: null },
          { $set: { usedAt: now, invalidatedReason: "max_attempts", updatedAt: now } },
        )
        .catch(() => undefined);
      throw new PhoneVerifyOtpError(
        "Too many incorrect attempts (5/5). Request a new OTP.",
        429,
        "OTP_LOCKED",
      );
    }

    if (!isTimingSafeEqualHex(candidateHash, challenge.otpHash)) {
      const incremented = unwrapFindOneAndUpdate(
        await col.findOneAndUpdate(
          { _id: challenge._id, usedAt: null, attempts: { $lt: PHONE_VERIFY_OTP_MAX_ATTEMPTS } },
          { $inc: { attempts: 1 }, $set: { updatedAt: now } },
          { returnDocument: "after" },
        ),
      );
      const nextAttempts = Number(incremented?.attempts ?? Number(challenge.attempts ?? 0) + 1);
      if (nextAttempts >= PHONE_VERIFY_OTP_MAX_ATTEMPTS) {
        await col
          .updateOne(
            { _id: challenge._id, usedAt: null },
            { $set: { usedAt: now, invalidatedReason: "max_attempts", updatedAt: now } },
          )
          .catch(() => undefined);
        throw new PhoneVerifyOtpError(
          "Too many incorrect attempts (5/5). Request a new OTP.",
          429,
          "OTP_LOCKED",
        );
      }
      const remaining = PHONE_VERIFY_OTP_MAX_ATTEMPTS - nextAttempts;
      throw new PhoneVerifyOtpError(
        `Incorrect verification OTP. ${remaining} attempt${remaining === 1 ? "" : "s"} remaining.`,
        400,
        "INVALID_OTP",
      );
    }

    const consumed = unwrapFindOneAndUpdate(
      await col.findOneAndUpdate(
        { _id: challenge._id, usedAt: null, attempts: { $lt: PHONE_VERIFY_OTP_MAX_ATTEMPTS } },
        { $set: { usedAt: now, verifiedAt: now, updatedAt: now } },
        { returnDocument: "before" },
      ),
    );
    if (!consumed) {
      throw new PhoneVerifyOtpError(
        "This OTP has already been used or invalidated.",
        409,
        "OTP_ALREADY_USED",
      );
    }
  } else {
    if (!db) {
      throw new PhoneVerifyOtpError("Database unavailable.", 503, "DB_UNAVAILABLE");
    }

    await runFirestoreWithGuard(
      () =>
        db.runTransaction(async (transaction) => {
          const q = db
            .collection(PHONE_VERIFY_OTP_COLLECTION)
            .where("uid", "==", cleanUid)
            .where("usedAt", "==", null);
          const snap = await transaction.get(q);
          const docs = snap.docs
            .map((d) => ({ ref: d.ref, id: d.id, ...(d.data() || {}) }))
            .sort((a, b) => toMs(b.createdAt) - toMs(a.createdAt));

          const challenge = docs[0] || null;
          if (!challenge) {
            throw new PhoneVerifyOtpError(
              "No active verification OTP found. Request a new OTP.",
              400,
              "OTP_NOT_FOUND",
            );
          }
          if (challenge.phoneE164 && challenge.phoneE164 !== normalizedPhone) {
            throw new PhoneVerifyOtpError(
              "Verification OTP does not match this mobile number.",
              400,
              "PHONE_MISMATCH",
            );
          }
          if (toMs(challenge.expiresAt) <= nowMs) {
            transaction.set(
              challenge.ref,
              { usedAt: now, invalidatedReason: "expired", updatedAt: now },
              { merge: true },
            );
            throw new PhoneVerifyOtpError("This OTP has expired. Request a new OTP.", 400, "OTP_EXPIRED");
          }
          const currentAttempts = Number(challenge.attempts ?? 0);
          if (currentAttempts >= PHONE_VERIFY_OTP_MAX_ATTEMPTS) {
            transaction.set(
              challenge.ref,
              { usedAt: now, invalidatedReason: "max_attempts", updatedAt: now },
              { merge: true },
            );
            throw new PhoneVerifyOtpError(
              "Too many incorrect attempts (5/5). Request a new OTP.",
              429,
              "OTP_LOCKED",
            );
          }
          if (!isTimingSafeEqualHex(candidateHash, challenge.otpHash)) {
            const nextAttempts = currentAttempts + 1;
            transaction.set(
              challenge.ref,
              {
                attempts: nextAttempts,
                updatedAt: now,
                ...(nextAttempts >= PHONE_VERIFY_OTP_MAX_ATTEMPTS
                  ? { usedAt: now, invalidatedReason: "max_attempts" }
                  : {}),
              },
              { merge: true },
            );
            return {
              matched: false,
              locked: nextAttempts >= PHONE_VERIFY_OTP_MAX_ATTEMPTS,
              remaining: Math.max(0, PHONE_VERIFY_OTP_MAX_ATTEMPTS - nextAttempts),
            };
          }

          transaction.set(
            challenge.ref,
            { usedAt: now, verifiedAt: now, updatedAt: now },
            { merge: true },
          );
          return { matched: true };
        }),
      3500,
    ).then((txOutcome) => {
      if (txOutcome && txOutcome.matched === false) {
        if (txOutcome.locked) {
          throw new PhoneVerifyOtpError(
            "Too many incorrect attempts (5/5). Request a new OTP.",
            429,
            "OTP_LOCKED",
          );
        }
        throw new PhoneVerifyOtpError(
          `Incorrect verification OTP. ${txOutcome.remaining} attempt${txOutcome.remaining === 1 ? "" : "s"} remaining.`,
          400,
          "INVALID_OTP",
        );
      }
    });
  }

  // Final race check so two accounts can never claim the same +91 number concurrently
  const [mongoOwner, fsOwner] = await Promise.all([
    findMongoWalletAccountByPhone(normalizedPhone, cleanUid).catch(() => null),
    db && !isFirestoreQuotaOpen()
      ? findVerifiedPhoneOwner({ db, auth, userId: cleanUid, phone: normalizedPhone }).catch(() => null)
      : Promise.resolve(null),
  ]);
  const mongoOwnerId = String(mongoOwner?.uid || mongoOwner?._id || "");
  if ((mongoOwnerId && mongoOwnerId !== cleanUid) || (fsOwner && fsOwner !== cleanUid)) {
    throw new PhoneVerifyOtpError(
      "This phone number is already verified on another account.",
      409,
      "DUPLICATE_PHONE",
    );
  }

  const phoneHash = hashValue(normalizedPhone);
  if (auth && typeof auth.updateUser === "function") {
    await runWithTimeout(
      () => auth.updateUser(cleanUid, { phoneNumber: normalizedPhone }),
      6000,
      "Updating verified phone timed out.",
    ).catch((err) => {
      if (err && typeof err === "object" && err.code === "auth/phone-number-already-exists") {
        throw new PhoneVerifyOtpError(
          "This phone number is already verified on another account.",
          409,
          "DUPLICATE_PHONE",
        );
      }
    });
  }

  await syncWalletAccountToMongo(
    cleanUid,
    {
      phoneE164: normalizedPhone,
      verifiedPhone: normalizedPhone,
      phoneVerified: true,
      phoneVerifiedAt: now,
    },
    now,
  ).catch(() => false);

  if (db && !isFirestoreQuotaOpen()) {
    const userRef = db.collection("users").doc(cleanUid);
    const bonusClaimRef = db.collection("phone_bonus_claims").doc(phoneHash);
    await runFirestoreWithGuard(
      () =>
        db.runTransaction(async (transaction) => {
          const [claimSnap] = await Promise.all([transaction.get(bonusClaimRef)]);
          const existingClaimUid = claimSnap.exists ? String(claimSnap.get("uid") || "") : "";
          if (existingClaimUid && existingClaimUid !== cleanUid) {
            throw new PhoneVerifyOtpError(
              "This phone number has already been verified on another account.",
              409,
              "DUPLICATE_PHONE",
            );
          }
          transaction.set(
            userRef,
            {
              phoneE164: normalizedPhone,
              verifiedPhone: normalizedPhone,
              phoneVerified: true,
              phoneVerifiedAt: now,
              updatedAt: now,
            },
            { merge: true },
          );
          if (!claimSnap.exists) {
            transaction.set(bonusClaimRef, {
              uid: cleanUid,
              phoneHash,
              bonusGranted: false,
              createdAt: now,
              updatedAt: now,
            });
          }
        }),
      3500,
    ).catch((err) => {
      if (err instanceof PhoneVerifyOtpError) throw err;
      if (!isQuotaExceededError(err)) {
        // Non-blocking if MongoDB/Auth already persisted during transient Firestore issues
      }
    });
  }

  return { verified: true, phoneVerified: true, phoneE164: normalizedPhone };
}

module.exports = {
  PHONE_VERIFY_OTP_COLLECTION,
  PHONE_VERIFY_OTP_COOLDOWN_MS,
  PHONE_VERIFY_OTP_MAX_ATTEMPTS,
  PHONE_VERIFY_OTP_RE,
  PHONE_VERIFY_OTP_TTL_MS,
  PhoneVerifyOtpError,
  generatePhoneVerifyOtp,
  hashPhoneVerifyOtp,
  issuePhoneVerifyOtpChallenge,
  rollbackUnsentPhoneVerifyOtpChallenge,
  verifyPhoneVerifyOtpChallenge,
};
