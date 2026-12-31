"use strict";

const UNIFORM_LOGIN_ERROR_MESSAGE = "Email or password is incorrect.";
const AUTH_TIMING_FLOOR_MS = 400;

const SIGN_IN_AUTH_MESSAGES = {
  "auth/invalid-credential": UNIFORM_LOGIN_ERROR_MESSAGE,
  "auth/user-not-found": UNIFORM_LOGIN_ERROR_MESSAGE,
  "auth/wrong-password": UNIFORM_LOGIN_ERROR_MESSAGE,
  "auth/email-already-in-use": "This email is already registered. Try signing in.",
  "auth/invalid-email": "Enter a valid email address.",
  "auth/weak-password": "Use a password with at least 6 characters.",
  "auth/too-many-requests": "Too many attempts. Please try again later.",
  "auth/operation-not-allowed": "This sign-in method is disabled in Firebase Authentication.",
  "auth/quota-exceeded": "Authentication service is temporarily busy. Please try again in a moment.",
};

function mapSignInAuthError(code, fallback = UNIFORM_LOGIN_ERROR_MESSAGE) {
  const normalized = String(code || "").trim();
  if (!normalized) return fallback;
  return SIGN_IN_AUTH_MESSAGES[normalized] || fallback;
}

function isPopupDismissedCode(code) {
  const normalized = String(code || "").trim();
  return (
    normalized === "auth/popup-closed-by-user" ||
    normalized === "auth/cancelled-popup-request"
  );
}

function isPopupBlockedCode(code) {
  return String(code || "").trim() === "auth/popup-blocked";
}

function mapSocialAuthError(code, providerName = "Google", fallback = "") {
  const provider = String(providerName || "Google").trim() || "Google";
  const normalized = String(code || "").trim();
  const messages = {
    "auth/popup-closed-by-user": `${provider} sign-in popup was closed before completing. Click Continue with ${provider} when you're ready to try again.`,
    "auth/cancelled-popup-request": `Another ${provider} sign-in window is already open or was interrupted. Please try again.`,
    "auth/popup-blocked": `Your browser blocked the ${provider} sign-in popup. Allow popups for this site in your browser bar and click Continue with ${provider} again.`,
    "auth/account-exists-with-different-credential":
      "An account already exists with this email using a different sign-in method.",
    "auth/operation-not-allowed": `Enable ${provider} as a sign-in provider in Firebase Authentication.`,
    "auth/unauthorized-domain":
      "This domain is not authorized for sign-in in Firebase Authentication.",
    "auth/network-request-failed": `Network error while connecting to ${provider} sign-in. Check your connection and try again.`,
    "auth/quota-exceeded":
      "Authentication service is temporarily busy. Please try again in a moment.",
  };
  if (normalized && messages[normalized]) {
    return messages[normalized];
  }
  return fallback || `${provider} sign-in failed. Please try again.`;
}

async function waitForAuthTimingFloor(startedAtMs, floorMs = AUTH_TIMING_FLOOR_MS) {
  const target = Math.max(0, Number(floorMs) || AUTH_TIMING_FLOOR_MS);
  const elapsed = Date.now() - Number(startedAtMs || Date.now());
  const remaining = target - elapsed;
  if (remaining > 0) {
    await new Promise((resolve) => setTimeout(resolve, remaining));
  }
}

module.exports = {
  AUTH_TIMING_FLOOR_MS,
  SIGN_IN_AUTH_MESSAGES,
  UNIFORM_LOGIN_ERROR_MESSAGE,
  isPopupBlockedCode,
  isPopupDismissedCode,
  mapSignInAuthError,
  mapSocialAuthError,
  waitForAuthTimingFloor,
};
