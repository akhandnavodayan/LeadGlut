"use strict";

const crypto = require("node:crypto");
const { normalizePhoneToE164 } = require("./phone-identity");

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
  const [claimSnapshot, phoneProfiles, verifiedProfiles] = await Promise.all([
    db.collection("phone_bonus_claims").doc(phoneHash).get(),
    db.collection("users").where("phoneE164", "==", phone).get(),
    db.collection("users").where("verifiedPhone", "==", phone).get(),
  ]);
  const claimOwner = claimSnapshot.exists ? claimSnapshot.get("uid") : null;
  if (claimOwner && claimOwner !== userId) return claimOwner;

  for (const profile of [...phoneProfiles.docs, ...verifiedProfiles.docs]) {
    if (profile.id !== userId && isProfilePhoneVerifiedFor(profile.data(), phone)) {
      return profile.id;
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
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const code = generateVerificationCode();
    const codeHash = hashValue(code);
    const verificationRef = db.collection("phone_verifications").doc(codeHash);
    const userRef = db.collection("users").doc(userId);
    const expiresAt = new Date(now.getTime() + VERIFICATION_TTL_MS);
    const created = await db.runTransaction(async (transaction) => {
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
    });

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
  const verificationRef = db.collection("phone_verifications").doc(codeHash);
  const initialSnapshot = await verificationRef.get();
  let authOwnerId = null;
  const initial = initialSnapshot.data() || {};
  if (initialSnapshot.exists && initial.status === "pending" && initial.phone === senderPhone && auth?.getUserByPhoneNumber) {
    try {
      const owner = await auth.getUserByPhoneNumber(senderPhone);
      authOwnerId = owner.uid;
    } catch (error) {
      if (error?.code !== "auth/user-not-found") throw error;
    }
  }

  return db.runTransaction(async (transaction) => {
    const verificationSnapshot = await transaction.get(verificationRef);
    if (!verificationSnapshot.exists) return { status: "already_used", verified: false };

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
    const profilePhone = normalizePhoneToE164(profile.verifiedPhone) || normalizePhoneToE164(profile.phoneE164);
    const isDuplicate = (claimOwner && claimOwner !== userId)
      || phoneOwner
      || (authOwnerId && authOwnerId !== userId)
      || (existingPhoneOwnerId && existingPhoneOwnerId !== userId)
      || (profilePhone && profilePhone !== phone)
      || (normalizePhoneToE164(existingPhone) && normalizePhoneToE164(existingPhone) !== phone);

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
      messageId: typeof messageId === "string" ? messageId.slice(0, 200) : null,
      code: null,
      updatedAt: now,
    });
    return { status: "verified", verified: true, userId, phone };
  });
}

async function getPhoneVerificationStatus({ db, userId, now = new Date() }) {
  return db.runTransaction(async (transaction) => {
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
  });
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
