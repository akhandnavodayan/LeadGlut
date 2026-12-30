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
  mapSignInAuthError,
  waitForAuthTimingFloor,
};
