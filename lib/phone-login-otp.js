"use strict";

const crypto = require("node:crypto");

const PHONE_LOGIN_OTP_TTL_MS = 10 * 60 * 1000;
const PHONE_LOGIN_OTP_COOLDOWN_MS = 60 * 1000;
const PHONE_LOGIN_OTP_MAX_ATTEMPTS = 5;

function generatePhoneLoginOtp() {
  return String(crypto.randomInt(100_000, 1_000_000));
}

function hashPhoneLoginOtp({ uid, phoneE164, otp, secret }) {
  const key = String(secret || "").trim();
  if (key.length < 32) {
    throw Object.assign(new Error("Phone login OTP signing secret is not configured."), {
      status: 503,
      code: "PHONE_OTP_NOT_CONFIGURED",
    });
  }
  return crypto
    .createHmac("sha256", key)
    .update(`leadglut-phone-login:${uid}:${phoneE164}:${otp}`)
    .digest("hex");
}

function comparePhoneLoginOtpHash(expectedHex, candidateHex) {
  if (
    typeof expectedHex !== "string" ||
    typeof candidateHex !== "string" ||
    !/^[a-f\d]{64}$/i.test(expectedHex) ||
    !/^[a-f\d]{64}$/i.test(candidateHex)
  ) {
    return false;
  }
  return crypto.timingSafeEqual(
    Buffer.from(expectedHex, "hex"),
    Buffer.from(candidateHex, "hex"),
  );
}

async function sendPhoneLoginOtpSms({
  to,
  otp,
  senderUid,
  purpose,
  env = process.env,
  fetchImpl = fetch,
}) {
  const url = String(env.WHATSAPP_SERVER_URL || env.INSTAGRAM_SERVER_URL || "")
    .trim()
    .replace(/\/+$/, "");
  const apiKey = String(env.WHATSAPP_SERVER_API_KEY || "").trim();
  if (!url || !apiKey) {
    throw Object.assign(new Error("Personal-number SMS worker is not configured."), {
      status: 503,
      code: "SMS_WORKER_NOT_CONFIGURED",
    });
  }

  const bodyPayload = { to, code: otp };
  if (typeof senderUid === "string" && senderUid.trim()) {
    bodyPayload.senderUid = senderUid.trim();
  }
  if (typeof purpose === "string" && purpose.trim()) {
    bodyPayload.purpose = purpose.trim();
  }

  const response = await fetchImpl(`${url}/api/google-messages/auth-otp`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-api-key": apiKey,
    },
    body: JSON.stringify(bodyPayload),
    cache: "no-store",
    signal: AbortSignal.timeout(15_000),
  });
  const raw = await response.text().catch(() => "");
  let payload = {};
  try {
    payload = raw ? JSON.parse(raw) : {};
  } catch {
    throw Object.assign(new Error("Personal-number SMS worker returned an invalid response."), {
      status: 503,
      code: "SMS_WORKER_INVALID_RESPONSE",
    });
  }
  if (!response.ok) {
    throw Object.assign(
      new Error(typeof payload.error === "string" ? payload.error : "Personal-number SMS delivery failed."),
      { status: response.status, code: payload.code || "SMS_DELIVERY_FAILED" },
    );
  }
  return payload;
}

module.exports = {
  PHONE_LOGIN_OTP_COOLDOWN_MS,
  PHONE_LOGIN_OTP_MAX_ATTEMPTS,
  PHONE_LOGIN_OTP_TTL_MS,
  comparePhoneLoginOtpHash,
  generatePhoneLoginOtp,
  hashPhoneLoginOtp,
  sendPhoneLoginOtpSms,
};
