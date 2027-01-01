"use strict";

const crypto = require("node:crypto");
const { isFirestoreQuotaOpen, isQuotaExceededError, runFirestoreWithGuard } = require("./api-errors");
const { canonicalEmail } = require("./email-identity");
const { normalizePhoneToE164 } = require("./phone-identity");
const { isMongoConfigured, MongoStoreError, tryMongoCollection } = require("./mongo-client");
const { runWithTimeout } = require("./timeout");

const EMAIL_OTP_COLLECTION = "email_otp_verifications";
const EMAIL_OTP_RE = /^\d{6}$/;
const EMAIL_OTP_TTL_MS = 10 * 60 * 1000;
const EMAIL_OTP_COOLDOWN_MS = 60 * 1000;
const EMAIL_OTP_MAX_ATTEMPTS = 5;

class EmailOtpError extends Error {
  constructor(message, status = 400, code = "EMAIL_OTP_ERROR", extra = {}) {
    super(message);
    this.name = "EmailOtpError";
    this.status = status;
    this.code = code;
    Object.assign(this, extra);
  }
}

function generateEmailOtp() {
  return String(crypto.randomInt(100_000, 1_000_000));
}

function hashEmailOtp(otp, uid) {
  return crypto
    .createHash("sha256")
    .update(`leadglut-email-otp:${String(uid || "").trim()}:${String(otp || "").trim()}`)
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

async function getEmailOtpCollectionOrThrow() {
  if (!isMongoConfigured()) return null;
  const col = await tryMongoCollection(EMAIL_OTP_COLLECTION);
  if (!col) {
    throw new MongoStoreError(
      "Database is temporarily unreachable. Please retry shortly.",
      503,
      "MONGODB_UNAVAILABLE",
    );
  }
  return col;
}

async function issueEmailOtpChallenge({
  db,
  uid,
  email,
  now = new Date(),
}) {
  const cleanUid = String(uid || "").trim();
  const cleanEmail = String(email || "").trim().toLowerCase();
  if (!cleanUid || !cleanEmail) {
    throw new EmailOtpError("A valid user email is required.", 400, "INVALID_EMAIL");
  }

  const nowMs = now.getTime();
  const expiresAt = new Date(nowMs + EMAIL_OTP_TTL_MS);
  const resendAvailableAt = new Date(nowMs + EMAIL_OTP_COOLDOWN_MS);
  const otp = generateEmailOtp();
  const otpHash = hashEmailOtp(otp, cleanUid);
  const challengeId = `eotp_${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`;

  const col = await getEmailOtpCollectionOrThrow();
  if (col) {
    const latest = await col
      .find({ uid: cleanUid })
      .sort({ createdAt: -1 })
      .limit(1)
      .toArray();
    const lastChallenge = latest[0] || null;
    if (lastChallenge && !lastChallenge.invalidatedByDeliveryFailure) {
      const resendMs = toMs(lastChallenge.resendAvailableAt);
      const isRecentUnsentOrActive = resendMs > nowMs && lastChallenge.verifiedAt == null;
      if (isRecentUnsentOrActive) {
        const retryAfterSec = Math.max(1, Math.ceil((resendMs - nowMs) / 1000));
        throw new EmailOtpError(
          `Please wait ${retryAfterSec}s before requesting another verification code.`,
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
      email: cleanEmail,
      otpHash,
      attempts: 0,
      maxAttempts: EMAIL_OTP_MAX_ATTEMPTS,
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
    throw new EmailOtpError("Database unavailable.", 503, "DB_UNAVAILABLE");
  }

  await runFirestoreWithGuard(
    () =>
      db.runTransaction(async (transaction) => {
        const q = db.collection(EMAIL_OTP_COLLECTION).where("uid", "==", cleanUid);
        const snap = await transaction.get(q);
        const docs = snap.docs
          .map((d) => ({ ref: d.ref, id: d.id, ...(d.data() || {}) }))
          .sort((a, b) => toMs(b.createdAt) - toMs(a.createdAt));

        const latest = docs[0] || null;
        if (latest && !latest.invalidatedByDeliveryFailure && latest.verifiedAt == null) {
          const resendMs = toMs(latest.resendAvailableAt);
          if (resendMs > nowMs) {
            const retryAfterSec = Math.max(1, Math.ceil((resendMs - nowMs) / 1000));
            throw new EmailOtpError(
              `Please wait ${retryAfterSec}s before requesting another verification code.`,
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

        const ref = db.collection(EMAIL_OTP_COLLECTION).doc(challengeId);
        transaction.create(ref, {
          id: challengeId,
          uid: cleanUid,
          email: cleanEmail,
          otpHash,
          attempts: 0,
          maxAttempts: EMAIL_OTP_MAX_ATTEMPTS,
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

async function rollbackUnsentEmailOtpChallenge({ db, challengeId }) {
  if (!challengeId) return;
  const col = await tryMongoCollection(EMAIL_OTP_COLLECTION).catch(() => null);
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
        db.collection(EMAIL_OTP_COLLECTION).doc(challengeId).set(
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

async function verifyEmailOtpChallenge({
  db,
  auth,
  uid,
  email,
  code,
  invalidateAccessCache = null,
  now = new Date(),
}) {
  const cleanUid = String(uid || "").trim();
  const cleanEmail = String(email || "").trim().toLowerCase();
  const cleanCode = typeof code === "string" ? code.trim() : "";
  if (!cleanUid || !cleanEmail) {
    throw new EmailOtpError("Authentication required.", 401, "UNAUTHENTICATED");
  }
  if (!EMAIL_OTP_RE.test(cleanCode)) {
    throw new EmailOtpError("Enter a valid 6-digit numeric verification code.", 400, "INVALID_OTP_FORMAT");
  }

  const nowMs = now.getTime();
  const candidateHash = hashEmailOtp(cleanCode, cleanUid);
  const col = await getEmailOtpCollectionOrThrow();

  if (col) {
    const activeList = await col
      .find({ uid: cleanUid, usedAt: null })
      .sort({ createdAt: -1 })
      .limit(1)
      .toArray();
    const challenge = activeList[0] || null;
    if (!challenge) {
      throw new EmailOtpError(
        "No active verification code found. Request a new code.",
        400,
        "OTP_NOT_FOUND",
      );
    }

    if (challenge.email && challenge.email !== cleanEmail) {
      throw new EmailOtpError("Verification code does not match this email address.", 400, "EMAIL_MISMATCH");
    }

    if (toMs(challenge.expiresAt) <= nowMs) {
      await col
        .updateOne(
          { _id: challenge._id, usedAt: null },
          { $set: { usedAt: now, invalidatedReason: "expired", updatedAt: now } },
        )
        .catch(() => undefined);
      throw new EmailOtpError("This verification code has expired. Request a new one.", 400, "OTP_EXPIRED");
    }

    if (Number(challenge.attempts ?? 0) >= EMAIL_OTP_MAX_ATTEMPTS) {
      await col
        .updateOne(
          { _id: challenge._id, usedAt: null },
          { $set: { usedAt: now, invalidatedReason: "max_attempts", updatedAt: now } },
        )
        .catch(() => undefined);
      throw new EmailOtpError(
        "Too many incorrect attempts (5/5). Request a new verification code.",
        429,
        "OTP_LOCKED",
      );
    }

    if (!isTimingSafeEqualHex(candidateHash, challenge.otpHash)) {
      const incremented = unwrapFindOneAndUpdate(
        await col.findOneAndUpdate(
          { _id: challenge._id, usedAt: null, attempts: { $lt: EMAIL_OTP_MAX_ATTEMPTS } },
          { $inc: { attempts: 1 }, $set: { updatedAt: now } },
          { returnDocument: "after" },
        ),
      );
      const nextAttempts = Number(incremented?.attempts ?? Number(challenge.attempts ?? 0) + 1);
      if (nextAttempts >= EMAIL_OTP_MAX_ATTEMPTS) {
        await col
          .updateOne(
            { _id: challenge._id, usedAt: null },
            { $set: { usedAt: now, invalidatedReason: "max_attempts", updatedAt: now } },
          )
          .catch(() => undefined);
        throw new EmailOtpError(
          "Too many incorrect attempts (5/5). Request a new verification code.",
          429,
          "OTP_LOCKED",
        );
      }
      const remaining = EMAIL_OTP_MAX_ATTEMPTS - nextAttempts;
      throw new EmailOtpError(
        `Incorrect verification code. ${remaining} attempt${remaining === 1 ? "" : "s"} remaining.`,
        400,
        "INVALID_OTP",
      );
    }

    // Atomic single-use consume before granting verified email
    const consumed = unwrapFindOneAndUpdate(
      await col.findOneAndUpdate(
        { _id: challenge._id, usedAt: null, attempts: { $lt: EMAIL_OTP_MAX_ATTEMPTS } },
        { $set: { usedAt: now, verifiedAt: now, updatedAt: now } },
        { returnDocument: "before" },
      ),
    );
    if (!consumed) {
      throw new EmailOtpError(
        "This verification code has already been used or invalidated.",
        409,
        "OTP_ALREADY_USED",
      );
    }
  } else {
    if (!db) {
      throw new EmailOtpError("Database unavailable.", 503, "DB_UNAVAILABLE");
    }

    await runFirestoreWithGuard(
      () =>
        db.runTransaction(async (transaction) => {
          const q = db
            .collection(EMAIL_OTP_COLLECTION)
            .where("uid", "==", cleanUid)
            .where("usedAt", "==", null);
          const snap = await transaction.get(q);
          const docs = snap.docs
            .map((d) => ({ ref: d.ref, id: d.id, ...(d.data() || {}) }))
            .sort((a, b) => toMs(b.createdAt) - toMs(a.createdAt));

          const challenge = docs[0] || null;
          if (!challenge) {
            throw new EmailOtpError(
              "No active verification code found. Request a new code.",
              400,
              "OTP_NOT_FOUND",
            );
          }
          if (challenge.email && challenge.email !== cleanEmail) {
            throw new EmailOtpError("Verification code does not match this email address.", 400, "EMAIL_MISMATCH");
          }
          if (toMs(challenge.expiresAt) <= nowMs) {
            transaction.set(
              challenge.ref,
              { usedAt: now, invalidatedReason: "expired", updatedAt: now },
              { merge: true },
            );
            throw new EmailOtpError("This verification code has expired. Request a new one.", 400, "OTP_EXPIRED");
          }
          const currentAttempts = Number(challenge.attempts ?? 0);
          if (currentAttempts >= EMAIL_OTP_MAX_ATTEMPTS) {
            transaction.set(
              challenge.ref,
              { usedAt: now, invalidatedReason: "max_attempts", updatedAt: now },
              { merge: true },
            );
            throw new EmailOtpError(
              "Too many incorrect attempts (5/5). Request a new verification code.",
              429,
              "OTP_LOCKED",
            );
          }
          if (!isTimingSafeEqualHex(candidateHash, challenge.otpHash)) {
            const nextAttempts = currentAttempts + 1;
            const patch = {
              attempts: nextAttempts,
              updatedAt: now,
              ...(nextAttempts >= EMAIL_OTP_MAX_ATTEMPTS
                ? { usedAt: now, invalidatedReason: "max_attempts" }
                : {}),
            };
            transaction.set(challenge.ref, patch, { merge: true });
            return {
              matched: false,
              locked: nextAttempts >= EMAIL_OTP_MAX_ATTEMPTS,
              remaining: Math.max(0, EMAIL_OTP_MAX_ATTEMPTS - nextAttempts),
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
          throw new EmailOtpError(
            "Too many incorrect attempts (5/5). Request a new verification code.",
            429,
            "OTP_LOCKED",
          );
        }
        throw new EmailOtpError(
          `Incorrect verification code. ${txOutcome.remaining} attempt${txOutcome.remaining === 1 ? "" : "s"} remaining.`,
          400,
          "INVALID_OTP",
        );
      }
    });
  }

  // Persist emailVerified: true and profile/claims metadata across Firebase Auth, MongoDB, and Firestore
  const canon = canonicalEmail(cleanEmail);
  let userRecord = null;
  if (auth && typeof auth.updateUser === "function") {
    userRecord = await runWithTimeout(
      () => auth.updateUser(cleanUid, { email: cleanEmail, emailVerified: true }),
      8000,
      "Updating email verification status timed out.",
    );
  }
  if ((!userRecord || !userRecord.customClaims) && auth && typeof auth.getUser === "function") {
    const fetchedUser = await runWithTimeout(
      () => auth.getUser(cleanUid),
      4000,
      "Authentication lookup timed out.",
    ).catch(() => null);
    if (fetchedUser) {
      userRecord = { ...(userRecord || {}), ...fetchedUser };
    }
  }

  if (auth && typeof auth.setCustomUserClaims === "function") {
    const existingClaims =
      userRecord && userRecord.customClaims && typeof userRecord.customClaims === "object"
        ? { ...userRecord.customClaims }
        : {};
    await runWithTimeout(
      () =>
        auth.setCustomUserClaims(cleanUid, {
          ...existingClaims,
          emailOtpVerifiedAt: now.toISOString(),
        }),
      5000,
      "Syncing auth claims timed out.",
    ).catch(() => undefined);
  }

  const displayName =
    typeof userRecord?.displayName === "string" && userRecord.displayName.trim()
      ? userRecord.displayName.trim()
      : "";
  const photoUrl =
    typeof userRecord?.photoURL === "string" && userRecord.photoURL.trim()
      ? userRecord.photoURL.trim()
      : "";
  const phoneE164 = normalizePhoneToE164(userRecord?.phoneNumber);
  const syncedProfileFields = {
    uid: cleanUid,
    email: cleanEmail,
    ...(canon ? { canonicalEmail: canon } : {}),
    emailVerified: true,
    emailVerifiedAt: now,
    lastVerifiedAuthMethod: "email_otp",
    ...(displayName ? { displayName } : {}),
    ...(photoUrl ? { photoUrl } : {}),
    ...(phoneE164 ? { phoneE164, phoneVerified: true } : {}),
    updatedAt: now,
  };

  const walletCol = isMongoConfigured() ? await tryMongoCollection("wallet_accounts").catch(() => null) : null;
  if (walletCol) {
    await walletCol
      .updateOne(
        { _id: cleanUid },
        {
          $set: syncedProfileFields,
          $setOnInsert: { createdAt: now },
        },
        { upsert: true },
      )
      .catch(() => undefined);
  }

  if (db && !isFirestoreQuotaOpen()) {
    await runFirestoreWithGuard(
      () =>
        db.collection("users").doc(cleanUid).set(
          syncedProfileFields,
          { merge: true },
        ),
      3000,
    ).catch((err) => {
      if (!isQuotaExceededError(err)) {
        // Non-blocking when Firebase Auth already updated
      }
    });
  }

  if (typeof invalidateAccessCache === "function") {
    invalidateAccessCache(cleanUid);
  }

  return { verified: true, emailVerified: true, email: cleanEmail };
}

module.exports = {
  EMAIL_OTP_COLLECTION,
  EMAIL_OTP_COOLDOWN_MS,
  EMAIL_OTP_MAX_ATTEMPTS,
  EMAIL_OTP_RE,
  EMAIL_OTP_TTL_MS,
  EmailOtpError,
  generateEmailOtp,
  hashEmailOtp,
  issueEmailOtpChallenge,
  rollbackUnsentEmailOtpChallenge,
  verifyEmailOtpChallenge,
};
