"use strict";

const crypto = require("node:crypto");
const { normalizePhoneToE164 } = require("./phone-identity");
const { isFirestoreQuotaOpen, isQuotaExceededError, runFirestoreWithGuard } = require("./api-errors");
const { isMongoConfigured, tryMongoCollection } = require("./mongo-client");
const { syncWalletAccountToMongo } = require("./wallet-mongo");

const CODE_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";
const VERIFICATION_TTL_MS = 10 * 60 * 1000;

function hashValue(value) {
  return crypto.createHash("sha256").update(value).digest("hex");
}

function generateVerificationCode() {
  let suffix = "";
  for (let index = 0; index < 6; index += 1) {
    suffix += CODE_ALPHABET[crypto.randomInt(CODE_ALPHABET.length)];
  }
  return `VERIFY-${suffix}`;
}

function getBusinessWhatsAppNumber(value = process.env.NEXT_PUBLIC_BUSINESS_WHATSAPP_NUMBER) {
  const phoneE164 = normalizePhoneToE164(value);
  if (!phoneE164) {
    const error = new Error("Business WhatsApp number is not configured.");
    error.code = "BUSINESS_WHATSAPP_NOT_CONFIGURED";
    throw error;
  }
  return phoneE164.slice(1);
}

function buildWhatsAppVerificationUrl(businessNumber, code) {
  return `https://wa.me/${businessNumber}?text=${encodeURIComponent(code)}`;
}

function asDate(value) {
  if (value?.toDate) return value.toDate();
  if (value instanceof Date) return value;
  if (typeof value === "string" || typeof value === "number") {
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? null : date;
  }
  return null;
}

function isProfilePhoneVerifiedFor(data, phone) {
  return data?.verifiedPhone === phone || (data?.phoneVerified === true && data?.phoneE164 === phone);
}

async function findVerifiedPhoneOwner({ db, auth, userId, phone }) {
  const phoneHash = hashValue(phone);
  if (isMongoConfigured()) {
    const [walletCol, bonusCol] = await Promise.all([
      tryMongoCollection("wallet_accounts").catch(() => null),
      tryMongoCollection("bonus_claims").catch(() => null),
    ]);
    if (bonusCol) {
      const claim = await bonusCol.findOne({ _id: `phone:${phoneHash}` }).catch(() => null);
      if (claim?.uid && claim.uid !== userId) return String(claim.uid);
    }
    if (walletCol) {
      const ownerDoc = await walletCol
        .findOne({
          $or: [{ verifiedPhone: phone }, { phoneVerified: true, phoneE164: phone }],
          _id: { $ne: userId },
          uid: { $ne: userId },
        })
        .catch(() => null);
      if (ownerDoc) return String(ownerDoc.uid || ownerDoc._id || "");
    }
  }

  if (db && !isFirestoreQuotaOpen()) {
    try {
      const [claimSnapshot, phoneProfiles, verifiedProfiles] = await runFirestoreWithGuard(
        () =>
          Promise.all([
            db.collection("phone_bonus_claims").doc(phoneHash).get(),
            db.collection("users").where("phoneE164", "==", phone).get(),
            db.collection("users").where("verifiedPhone", "==", phone).get(),
          ]),
        3000,
      );
      const claimOwner = claimSnapshot.exists ? claimSnapshot.get("uid") : null;
      if (claimOwner && claimOwner !== userId) return claimOwner;

      for (const profile of [...phoneProfiles.docs, ...verifiedProfiles.docs]) {
        if (profile.id !== userId && isProfilePhoneVerifiedFor(profile.data(), phone)) {
          return profile.id;
        }
      }
    } catch (error) {
      if (!isQuotaExceededError(error) && !isMongoConfigured()) throw error;
    }
  }

  if (auth?.getUserByPhoneNumber) {
    try {
      const owner = await auth.getUserByPhoneNumber(phone);
      if (owner.uid !== userId) return owner.uid;
    } catch (error) {
      if (error?.code !== "auth/user-not-found") throw error;
    }
  }
  return null;
}

async function createPendingPhoneVerification({ db, userId, phone, now = new Date() }) {
  const mongoConfigured = isMongoConfigured();
  const verificationsCol = mongoConfigured ? await tryMongoCollection("phone_verifications").catch(() => null) : null;
  const walletCol = mongoConfigured ? await tryMongoCollection("wallet_accounts").catch(() => null) : null;

  for (let attempt = 0; attempt < 4; attempt += 1) {
    const code = generateVerificationCode();
    const codeHash = hashValue(code);
    const verificationRef = db.collection("phone_verifications").doc(codeHash);
    const userRef = db.collection("users").doc(userId);
    const expiresAt = new Date(now.getTime() + VERIFICATION_TTL_MS);

    let created = false;
    if (!isFirestoreQuotaOpen()) {
      try {
        created = await runFirestoreWithGuard(
          () =>
            db.runTransaction(async (transaction) => {
              const [existingCode, userSnapshot] = await Promise.all([
                transaction.get(verificationRef),
                transaction.get(userRef),
              ]);
              if (existingCode.exists) return false;

              const previousCodeHash = userSnapshot.get("phoneVerificationCodeHash");
              let previousVerificationRef = null;
              let previousVerification = null;
              if (typeof previousCodeHash === "string" && previousCodeHash !== codeHash) {
                previousVerificationRef = db.collection("phone_verifications").doc(previousCodeHash);
                previousVerification = await transaction.get(previousVerificationRef);
              }

              if (previousVerificationRef && previousVerification?.exists && previousVerification.get("status") === "pending") {
                transaction.update(previousVerificationRef, {
                  status: "superseded",
                  lastStatus: "already_used",
                  code: null,
                  updatedAt: now,
                });
              }
              transaction.create(verificationRef, {
                userId,
                phone,
                code,
                expiresAt,
                createdAt: now,
                status: "pending",
                lastStatus: "pending",
                messageId: null,
              });
              transaction.set(userRef, {
                phoneVerificationCodeHash: codeHash,
                phoneVerificationRequestedAt: now,
              }, { merge: true });
              return true;
            }),
          3500,
        );
      } catch (error) {
        if (!isQuotaExceededError(error) || !verificationsCol) throw error;
        created = false;
      }
    }

    if (verificationsCol && (created || isFirestoreQuotaOpen())) {
      const prevMongoWallet = walletCol ? await walletCol.findOne({ _id: userId }).catch(() => null) : null;
      const prevHash = typeof prevMongoWallet?.phoneVerificationCodeHash === "string"
        ? prevMongoWallet.phoneVerificationCodeHash
        : null;
      if (prevHash && prevHash !== codeHash) {
        await verificationsCol
          .updateOne(
            { _id: prevHash, status: "pending" },
            { $set: { status: "superseded", lastStatus: "already_used", code: null, updatedAt: now } },
          )
          .catch(() => undefined);
      }
      try {
        await verificationsCol.insertOne({
          _id: codeHash,
          userId,
          phone,
          code,
          expiresAt,
          createdAt: now,
          status: "pending",
          lastStatus: "pending",
          messageId: null,
          updatedAt: now,
        });
        created = true;
      } catch (err) {
        if (err?.code === 11000 && !created) continue;
        if (!created) throw err;
      }
      await syncWalletAccountToMongo(
        userId,
        { phoneVerificationCodeHash: codeHash, phoneVerificationRequestedAt: now },
        now,
      ).catch(() => false);
    }

    if (created) return { code, codeHash, expiresAt };
  }
  throw new Error("Could not generate a unique phone verification code.");
}

async function completePhoneVerification({
  db,
  auth,
  code,
  senderPhone,
  messageId = null,
  existingPhone = null,
  existingPhoneOwnerId = null,
  now = new Date(),
}) {
  const codeHash = hashValue(code);
  const cleanMessageId = typeof messageId === "string" && messageId.trim() ? messageId.trim().slice(0, 200) : null;
  const messageHash = cleanMessageId ? hashValue(cleanMessageId) : null;
  const verificationRef = db.collection("phone_verifications").doc(codeHash);

  const mongoConfigured = isMongoConfigured();
  const verificationsCol = mongoConfigured ? await tryMongoCollection("phone_verifications").catch(() => null) : null;
  const msgReplayCol = mongoConfigured ? await tryMongoCollection("phone_verification_messages").catch(() => null) : null;
  const bonusClaimsCol = mongoConfigured ? await tryMongoCollection("bonus_claims").catch(() => null) : null;

  if (messageHash && msgReplayCol) {
    const existingMsg = await msgReplayCol.findOne({ _id: messageHash }).catch(() => null);
    if (existingMsg) {
      return { status: "already_used", verified: false };
    }
  }

  let initialSnapshot = null;
  if (!isFirestoreQuotaOpen()) {
    initialSnapshot = await runFirestoreWithGuard(() => verificationRef.get(), 3000).catch((err) => {
      if (isQuotaExceededError(err) && verificationsCol) return null;
      throw err;
    });
  }

  let authOwnerId = null;
  const initial = initialSnapshot?.data() || (verificationsCol ? await verificationsCol.findOne({ _id: codeHash }).catch(() => null) : {}) || {};
  if (initial.status === "pending" && initial.phone === senderPhone && auth?.getUserByPhoneNumber) {
    try {
      const owner = await auth.getUserByPhoneNumber(senderPhone);
      authOwnerId = owner.uid;
    } catch (error) {
      if (error?.code !== "auth/user-not-found") throw error;
    }
  }

  if (initialSnapshot) {
    try {
      const fsResult = await runFirestoreWithGuard(
        () =>
          db.runTransaction(async (transaction) => {
            const verificationSnapshot = await transaction.get(verificationRef);
            if (!verificationSnapshot.exists) return { status: "already_used", verified: false };

            const msgReplayRef = messageHash ? db.collection("phone_verification_messages").doc(messageHash) : null;
            const msgReplaySnap = msgReplayRef ? await transaction.get(msgReplayRef) : null;
            if (msgReplaySnap?.exists) {
              return { status: "already_used", verified: false };
            }

            const verification = verificationSnapshot.data() || {};
            if (verification.status === "verified") return { status: "already_used", verified: false };
            if (verification.status !== "pending") {
              return {
                status: verification.status === "expired" ? "expired" : verification.status === "duplicate_phone" ? "duplicate_phone" : "already_used",
                verified: false,
              };
            }

            const expiresAt = asDate(verification.expiresAt);
            if (!expiresAt || expiresAt.getTime() <= now.getTime()) {
              transaction.update(verificationRef, {
                status: "expired",
                lastStatus: "expired",
                code: null,
                updatedAt: now,
              });
              return { status: "expired", verified: false };
            }

            if (senderPhone !== verification.phone) {
              transaction.update(verificationRef, { lastStatus: "mismatch", updatedAt: now });
              return { status: "mismatch", verified: false };
            }

            const userId = verification.userId;
            const phone = verification.phone;
            const userRef = db.collection("users").doc(userId);
            const phoneHash = hashValue(phone);
            const phoneClaimRef = db.collection("phone_bonus_claims").doc(phoneHash);
            const [userSnapshot, phoneClaimSnapshot] = await Promise.all([
              transaction.get(userRef),
              transaction.get(phoneClaimRef),
            ]);
            const [phoneProfiles, verifiedProfiles] = await Promise.all([
              transaction.get(db.collection("users").where("phoneE164", "==", phone)),
              transaction.get(db.collection("users").where("verifiedPhone", "==", phone)),
            ]);
            const profile = userSnapshot.data() || {};
            const phoneOwner = [...phoneProfiles.docs, ...verifiedProfiles.docs].find(
              (candidate) => candidate.id !== userId && isProfilePhoneVerifiedFor(candidate.data(), phone),
            );
            const claimOwner = phoneClaimSnapshot.exists ? phoneClaimSnapshot.get("uid") : null;
            const profilePhone = normalizePhoneToE164(profile.verifiedPhone) || (profile.phoneVerified === true ? normalizePhoneToE164(profile.phoneE164) : null);
            const cleanExistingMongoPhone = normalizePhoneToE164(existingPhone);
            const isDuplicate = (claimOwner && claimOwner !== userId)
              || phoneOwner
              || (authOwnerId && authOwnerId !== userId)
              || (existingPhoneOwnerId && existingPhoneOwnerId !== userId)
              || (profilePhone && profilePhone !== phone)
              || (cleanExistingMongoPhone && cleanExistingMongoPhone !== phone);

            if (isDuplicate) {
              transaction.update(verificationRef, {
                status: "duplicate_phone",
                lastStatus: "duplicate_phone",
                code: null,
                updatedAt: now,
              });
              return { status: "duplicate_phone", verified: false };
            }

            if (!phoneClaimSnapshot.exists) {
              transaction.create(phoneClaimRef, {
                uid: userId,
                phoneE164: phone,
                bonusGranted: false,
                verifiedAt: now,
                verificationMethod: "whatsapp",
              });
            }
            if (msgReplayRef) {
              transaction.create(msgReplayRef, {
                messageId: cleanMessageId,
                codeHash,
                userId,
                createdAt: now,
              });
            }
            transaction.set(userRef, {
              phoneE164: phone,
              verifiedPhone: phone,
              phoneVerified: true,
              phoneVerifiedAt: now,
              phoneVerificationMethod: "whatsapp",
            }, { merge: true });
            transaction.update(verificationRef, {
              status: "verified",
              lastStatus: "verified",
              verifiedAt: now,
              messageId: cleanMessageId,
              code: null,
              updatedAt: now,
            });
            return { status: "verified", verified: true, userId, phone };
          }),
        3500,
      );

      if (verificationsCol) {
        if (fsResult.status === "verified") {
          await Promise.all([
            verificationsCol.updateOne(
              { _id: codeHash },
              {
                $set: {
                  status: "verified",
                  lastStatus: "verified",
                  verifiedAt: now,
                  messageId: cleanMessageId,
                  code: null,
                  updatedAt: now,
                },
              },
            ).catch(() => undefined),
            msgReplayCol && messageHash
              ? msgReplayCol.updateOne(
                  { _id: messageHash },
                  { $setOnInsert: { messageId: cleanMessageId, codeHash, userId: fsResult.userId, createdAt: now } },
                  { upsert: true },
                ).catch(() => undefined)
              : Promise.resolve(),
            bonusClaimsCol && fsResult.phone && fsResult.userId
              ? bonusClaimsCol.updateOne(
                  { _id: `phone:${hashValue(fsResult.phone)}` },
                  {
                    $setOnInsert: {
                      uid: fsResult.userId,
                      phoneE164: fsResult.phone,
                      bonusGranted: false,
                      verifiedAt: now,
                      verificationMethod: "whatsapp",
                    },
                  },
                  { upsert: true },
                ).catch(() => undefined)
              : Promise.resolve(),
          ]);
        } else if (fsResult.status !== "already_used") {
          await verificationsCol.updateOne(
            { _id: codeHash },
            {
              $set: {
                lastStatus: fsResult.status,
                ...(fsResult.status === "mismatch" ? {} : { status: fsResult.status, code: null }),
                updatedAt: now,
              },
            },
          ).catch(() => undefined);
        }
      }

      return fsResult;
    } catch (error) {
      if (!isQuotaExceededError(error) || !verificationsCol) throw error;
    }
  }

  // MongoDB-backed completion path when Firestore quota is exhausted / open
  if (!verificationsCol) {
    return { status: "already_used", verified: false };
  }
  const verification = await verificationsCol.findOne({ _id: codeHash });
  if (!verification) return { status: "already_used", verified: false };
  if (verification.status === "verified") return { status: "already_used", verified: false };
  if (verification.status !== "pending") {
    return {
      status: verification.status === "expired" ? "expired" : verification.status === "duplicate_phone" ? "duplicate_phone" : "already_used",
      verified: false,
    };
  }
  const expiresAt = asDate(verification.expiresAt);
  if (!expiresAt || expiresAt.getTime() <= now.getTime()) {
    await verificationsCol.updateOne(
      { _id: codeHash },
      { $set: { status: "expired", lastStatus: "expired", code: null, updatedAt: now } },
    );
    return { status: "expired", verified: false };
  }
  if (senderPhone !== verification.phone) {
    await verificationsCol.updateOne(
      { _id: codeHash },
      { $set: { lastStatus: "mismatch", updatedAt: now } },
    );
    return { status: "mismatch", verified: false };
  }

  const userId = String(verification.userId || "");
  const phone = String(verification.phone || "");
  const phoneClaimId = `phone:${hashValue(phone)}`;
  const existingBonusClaim = bonusClaimsCol ? await bonusClaimsCol.findOne({ _id: phoneClaimId }).catch(() => null) : null;
  const cleanExistingMongoPhone = normalizePhoneToE164(existingPhone);
  const isDuplicate = (existingBonusClaim?.uid && existingBonusClaim.uid !== userId)
    || (authOwnerId && authOwnerId !== userId)
    || (existingPhoneOwnerId && existingPhoneOwnerId !== userId)
    || (cleanExistingMongoPhone && cleanExistingMongoPhone !== phone);
  if (isDuplicate) {
    await verificationsCol.updateOne(
      { _id: codeHash },
      { $set: { status: "duplicate_phone", lastStatus: "duplicate_phone", code: null, updatedAt: now } },
    );
    return { status: "duplicate_phone", verified: false };
  }

  const claimedDoc = await verificationsCol.findOneAndUpdate(
    { _id: codeHash, status: "pending" },
    {
      $set: {
        status: "verified",
        lastStatus: "verified",
        verifiedAt: now,
        messageId: cleanMessageId,
        code: null,
        updatedAt: now,
      },
    },
    { returnDocument: "after" },
  );
  if (!claimedDoc) {
    return { status: "already_used", verified: false };
  }
  if (bonusClaimsCol) {
    await bonusClaimsCol.updateOne(
      { _id: phoneClaimId },
      {
        $setOnInsert: {
          uid: userId,
          phoneE164: phone,
          bonusGranted: false,
          verifiedAt: now,
          verificationMethod: "whatsapp",
        },
      },
      { upsert: true },
    ).catch(() => undefined);
  }
  if (msgReplayCol && messageHash) {
    await msgReplayCol.updateOne(
      { _id: messageHash },
      { $setOnInsert: { messageId: cleanMessageId, codeHash, userId, createdAt: now } },
      { upsert: true },
    ).catch(() => undefined);
  }
  return { status: "verified", verified: true, userId, phone };
}

async function getPhoneVerificationStatus({ db, userId, now = new Date() }) {
  const mongoConfigured = isMongoConfigured();
  const verificationsCol = mongoConfigured ? await tryMongoCollection("phone_verifications").catch(() => null) : null;
  const walletCol = mongoConfigured ? await tryMongoCollection("wallet_accounts").catch(() => null) : null;

  if (db && !isFirestoreQuotaOpen()) {
    try {
      return await runFirestoreWithGuard(
        () =>
          db.runTransaction(async (transaction) => {
            const userRef = db.collection("users").doc(userId);
            const userSnapshot = await transaction.get(userRef);
            const codeHash = userSnapshot.get("phoneVerificationCodeHash");
            if (typeof codeHash !== "string" || !codeHash) return { status: "none" };

            const verificationRef = db.collection("phone_verifications").doc(codeHash);
            const verificationSnapshot = await transaction.get(verificationRef);
            if (!verificationSnapshot.exists) return { status: "already_used" };

            const verification = verificationSnapshot.data() || {};
            let status = verification.status || "already_used";
            const expiresAt = asDate(verification.expiresAt);
            if (status === "pending" && (!expiresAt || expiresAt.getTime() <= now.getTime())) {
              transaction.update(verificationRef, {
                status: "expired",
                lastStatus: "expired",
                code: null,
                updatedAt: now,
              });
              status = "expired";
            } else if (status === "pending") {
              status = verification.lastStatus === "mismatch" ? "mismatch" : "pending";
            }

            return {
              status,
              ...(expiresAt ? { expiresAt: expiresAt.toISOString() } : {}),
              ...(typeof verification.phone === "string" ? { phoneE164: verification.phone } : {}),
              ...(status === "pending" || status === "mismatch"
                ? { code: typeof verification.code === "string" ? verification.code : undefined }
                : {}),
            };
          }),
        3000,
      );
    } catch (error) {
      if (!isQuotaExceededError(error) || !mongoConfigured) throw error;
    }
  }

  if (walletCol && verificationsCol) {
    const mongoAccount = await walletCol.findOne({ _id: userId }).catch(() => null);
    const verifiedPhone = normalizePhoneToE164(mongoAccount?.verifiedPhone)
      || (mongoAccount?.phoneVerified === true ? normalizePhoneToE164(mongoAccount?.phoneE164) : null);
    if (verifiedPhone) {
      return { status: "verified", phoneE164: verifiedPhone };
    }
    const codeHash = typeof mongoAccount?.phoneVerificationCodeHash === "string"
      ? mongoAccount.phoneVerificationCodeHash
      : "";
    if (!codeHash) return { status: "none" };
    const verification = await verificationsCol.findOne({ _id: codeHash }).catch(() => null);
    if (!verification) return { status: "already_used" };
    let status = verification.status || "already_used";
    const expiresAt = asDate(verification.expiresAt);
    if (status === "pending" && (!expiresAt || expiresAt.getTime() <= now.getTime())) {
      await verificationsCol.updateOne(
        { _id: codeHash },
        { $set: { status: "expired", lastStatus: "expired", code: null, updatedAt: now } },
      ).catch(() => undefined);
      status = "expired";
    } else if (status === "pending") {
      status = verification.lastStatus === "mismatch" ? "mismatch" : "pending";
    }
    return {
      status,
      ...(expiresAt ? { expiresAt: expiresAt.toISOString() } : {}),
      ...(typeof verification.phone === "string" ? { phoneE164: verification.phone } : {}),
      ...(status === "pending" || status === "mismatch"
        ? { code: typeof verification.code === "string" ? verification.code : undefined }
        : {}),
    };
  }

  return { status: "none" };
}

function isValidInternalSecret(supplied, expected) {
  if (typeof supplied !== "string" || typeof expected !== "string" || !expected) return false;
  const suppliedBuffer = Buffer.from(supplied);
  const expectedBuffer = Buffer.from(expected);
  return suppliedBuffer.length === expectedBuffer.length && crypto.timingSafeEqual(suppliedBuffer, expectedBuffer);
}

module.exports = {
  VERIFICATION_TTL_MS,
  buildWhatsAppVerificationUrl,
  completePhoneVerification,
  createPendingPhoneVerification,
  findVerifiedPhoneOwner,
  getBusinessWhatsAppNumber,
  getPhoneVerificationStatus,
  hashValue,
  isValidInternalSecret,
};
