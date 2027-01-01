"use strict";

const crypto = require("node:crypto");
const { isFirestoreQuotaOpen, isQuotaExceededError, runFirestoreWithGuard } = require("./api-errors");
const { isMongoConfigured, tryMongoCollection } = require("./mongo-client");

const APP_CONFIG_COLLECTION = "app_config";
const SMS_OTP_SENDER_DOC_ID = "sms_otp_sender";
const CACHE_TTL_MS = 5000;

let cachedSenderConfig = null;
let cachedAtMs = 0;

function invalidateOtpSenderConfigCache() {
  cachedSenderConfig = null;
  cachedAtMs = 0;
}

function maskOtpSenderId(uid) {
  const clean = typeof uid === "string" ? uid.trim() : "";
  if (!clean) return null;
  if (clean.length <= 4) return `Sender ••••${clean}`;
  return `Sender ••••${clean.slice(-4)}`;
}

function buildOpaqueSenderKey(uid) {
  const clean = typeof uid === "string" ? uid.trim() : "";
  if (!clean) return "";
  return crypto.createHash("sha256").update(`leadglut-otp-sender:${clean}`).digest("hex").slice(0, 16);
}

function isValidSenderUid(uid) {
  return typeof uid === "string" && /^[a-zA-Z0-9:_-]{6,128}$/.test(uid.trim());
}

async function getOtpSenderConfig({ db = null, env = process.env, skipCache = false } = {}) {
  const nowMs = Date.now();
  if (!skipCache && cachedSenderConfig && nowMs - cachedAtMs < CACHE_TTL_MS) {
    return cachedSenderConfig;
  }

  let dbDoc = null;
  if (isMongoConfigured()) {
    const col = await tryMongoCollection(APP_CONFIG_COLLECTION).catch(() => null);
    if (col) {
      dbDoc = await col.findOne({ _id: SMS_OTP_SENDER_DOC_ID }).catch(() => null);
    }
  }

  if (!dbDoc && db && !isFirestoreQuotaOpen()) {
    const snap = await runFirestoreWithGuard(
      () => db.collection(APP_CONFIG_COLLECTION).doc(SMS_OTP_SENDER_DOC_ID).get(),
      2500,
    ).catch((err) => {
      if (isQuotaExceededError(err)) return null;
      return null;
    });
    if (snap && snap.exists) {
      dbDoc = snap.data() || null;
    }
  }

  const dbUid = typeof dbDoc?.otpSenderUid === "string" ? dbDoc.otpSenderUid.trim() : "";
  const envUid = typeof env.PHONE_OTP_SMS_SENDER_UID === "string" ? env.PHONE_OTP_SMS_SENDER_UID.trim() : "";
  const resolvedUid = dbUid || envUid || "";
  const result = {
    otpSenderUid: resolvedUid,
    source: dbUid ? "db" : envUid ? "env" : "none",
    updatedBy: typeof dbDoc?.updatedBy === "string" ? dbDoc.updatedBy : null,
    updatedAt: dbDoc?.updatedAt ? new Date(dbDoc.updatedAt).toISOString() : null,
  };

  cachedSenderConfig = result;
  cachedAtMs = nowMs;
  return result;
}

async function setOtpSenderConfig({ db = null, otpSenderUid, updatedBy = null, now = new Date() } = {}) {
  const cleanUid = typeof otpSenderUid === "string" ? otpSenderUid.trim() : "";
  if (!isValidSenderUid(cleanUid)) {
    throw Object.assign(new Error("A valid linked sender UID is required."), {
      status: 400,
      code: "INVALID_OTP_SENDER_UID",
    });
  }
  const cleanUpdatedBy = typeof updatedBy === "string" && updatedBy.trim() ? updatedBy.trim().toLowerCase() : null;
  const payload = {
    _id: SMS_OTP_SENDER_DOC_ID,
    otpSenderUid: cleanUid,
    updatedBy: cleanUpdatedBy,
    updatedAt: now,
  };

  let persisted = false;
  if (isMongoConfigured()) {
    const col = await tryMongoCollection(APP_CONFIG_COLLECTION).catch(() => null);
    if (col) {
      await col.updateOne(
        { _id: SMS_OTP_SENDER_DOC_ID },
        {
          $set: {
            otpSenderUid: cleanUid,
            updatedBy: cleanUpdatedBy,
            updatedAt: now,
          },
          $setOnInsert: { createdAt: now },
        },
        { upsert: true },
      );
      persisted = true;
    }
  }

  if (db && !isFirestoreQuotaOpen()) {
    await runFirestoreWithGuard(
      () =>
        db.collection(APP_CONFIG_COLLECTION).doc(SMS_OTP_SENDER_DOC_ID).set(
          {
            otpSenderUid: cleanUid,
            updatedBy: cleanUpdatedBy,
            updatedAt: now,
          },
          { merge: true },
        ),
      3000,
    ).then(() => {
      persisted = true;
    }).catch((err) => {
      if (!persisted && !isQuotaExceededError(err)) throw err;
    });
  }

  invalidateOtpSenderConfigCache();
  cachedSenderConfig = {
    otpSenderUid: cleanUid,
    source: "db",
    updatedBy: cleanUpdatedBy,
    updatedAt: now.toISOString(),
  };
  cachedAtMs = Date.now();

  return {
    ...cachedSenderConfig,
    maskedSender: maskOtpSenderId(cleanUid),
    senderKey: buildOpaqueSenderKey(cleanUid),
    docId: payload._id,
  };
}

module.exports = {
  APP_CONFIG_COLLECTION,
  SMS_OTP_SENDER_DOC_ID,
  buildOpaqueSenderKey,
  getOtpSenderConfig,
  invalidateOtpSenderConfigCache,
  isValidSenderUid,
  maskOtpSenderId,
  setOtpSenderConfig,
};
