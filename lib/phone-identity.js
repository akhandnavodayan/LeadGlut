"use strict";

const QUOTA_ERROR_PATTERN =
  /RESOURCE_EXHAUSTED|Quota exceeded|Database quota|quota[-_\s]?exceeded|daily.*usage limit|exceeded.*quota|exceeded.*usage limit/i;

const FIREBASE_PHONE_ERROR_MESSAGES = {
  "auth/invalid-phone-number":
    "Enter a valid 10-digit Indian mobile number (+91).",
  "auth/missing-phone-number":
    "Enter your 10-digit Indian mobile number to receive an OTP.",
  "auth/captcha-check-failed":
    "Security check failed or expired. Disable ad/script blockers if any and click Send OTP again.",
  "auth/invalid-app-credential":
    "Security verification could not complete for this domain. Reload the page and click Send OTP again.",
  "auth/missing-app-credential":
    "Security verification challenge was missing. Please click Send OTP again.",
  "auth/unauthorized-domain":
    "This domain is not authorized in Firebase Authentication Settings. Add it under Authorized domains and retry.",
  "auth/operation-not-allowed":
    "Phone verification or the India (+91) SMS region is not enabled in Firebase Authentication.",
  "auth/billing-not-enabled":
    "Firebase Phone SMS requires billing enabled on the Firebase project (or configure a Firebase test phone number).",
  "auth/too-many-requests":
    "Too many OTP attempts from this device or number. Please wait a few minutes and try again.",
  "auth/quota-exceeded":
    "Firebase SMS OTP limit reached temporarily. Please try again later.",
  "auth/provider-already-linked":
    "A phone number is already linked to your authentication profile.",
  "auth/credential-already-in-use":
    "This mobile number is already linked to another LeadGlut account.",
  "auth/phone-number-already-exists":
    "This mobile number is already linked to another LeadGlut account.",
  "auth/invalid-verification-code":
    "Invalid 6-digit OTP. Check the SMS code carefully and try again.",
  "auth/missing-verification-code":
    "Enter the 6-digit OTP sent to your mobile number.",
  "auth/code-expired":
    "This OTP has expired. Click Resend OTP to receive a new code.",
  "auth/session-expired":
    "This OTP session expired. Click Resend OTP to receive a new code.",
  "auth/requires-recent-login":
    "For security, please sign out and sign back in, then verify your mobile number.",
  "auth/network-request-failed":
    "Network error while reaching Firebase OTP servers. Check your connection and retry.",
};

function normalizePhoneToE164(value) {
  if (typeof value !== "string" || !value.trim() || !/^[+\d\s().-]+$/.test(value.trim())) {
    return null;
  }

  const input = value.trim();
  let digits = input.replace(/\D/g, "");
  if (input.startsWith("00")) digits = digits.slice(2);
  if (digits.length === 11 && digits.startsWith("0")) digits = digits.slice(1);
  if (digits.startsWith("910") && digits.length === 13) digits = digits.slice(3);
  if (digits.startsWith("91") && digits.length === 12) digits = digits.slice(2);
  if (digits.length !== 10 || !/^[6-9]\d{9}$/.test(digits)) return null;
  return `+91${digits}`;
}

function formatPhoneForDisplay(value) {
  const e164 = normalizePhoneToE164(value);
  if (!e164) return typeof value === "string" ? value.trim() : "";
  const local = e164.slice(3);
  return `+91 ${local.slice(0, 5)} ${local.slice(5)}`;
}

function normalizeOtpCode(value) {
  return String(value ?? "").replace(/\D/g, "").slice(0, 6);
}

function isValidOtpCode(value) {
  return /^\d{6}$/.test(normalizeOtpCode(value));
}

function extractFirebaseAuthCode(error) {
  if (error && typeof error === "object" && "code" in error && typeof error.code === "string") {
    const code = error.code.trim();
    if (code.startsWith("auth/")) return code;
  }
  const message =
    error instanceof Error
      ? error.message
      : typeof error === "string"
        ? error
        : error && typeof error === "object" && "message" in error
          ? String(error.message)
          : "";
  const match = message.match(/\((auth\/[a-z0-9-]+)\)/i) || message.match(/\b(auth\/[a-z0-9-]+)\b/i);
  return match ? match[1].toLowerCase() : null;
}

function formatPhoneAuthError(error, fallback = "Phone verification could not be completed.") {
  const authCode = extractFirebaseAuthCode(error);
  if (authCode && FIREBASE_PHONE_ERROR_MESSAGES[authCode]) {
    return FIREBASE_PHONE_ERROR_MESSAGES[authCode];
  }
  const message =
    error instanceof Error
      ? error.message.trim()
      : typeof error === "string"
        ? error.trim()
        : error && typeof error === "object" && "message" in error
          ? String(error.message).trim()
          : "";
  if (QUOTA_ERROR_PATTERN.test(message)) {
    return "Service is temporarily busy due to database limits. Please try again in a moment.";
  }
  return message || fallback;
}

module.exports = {
  normalizePhoneToE164,
  formatPhoneForDisplay,
  normalizeOtpCode,
  isValidOtpCode,
  extractFirebaseAuthCode,
  formatPhoneAuthError,
};
