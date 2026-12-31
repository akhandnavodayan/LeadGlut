"use strict";

const { createHash } = require("node:crypto");
const { isTimeoutError } = require("./timeout");

const REDACT_KEY_REGEX = /\b(?:rzp_(?:live|test)_[A-Za-z0-9]+|whsec_[A-Za-z0-9]+|[A-Za-z0-9]{20,})\b/g;

/**
 * Returns an irreversible 8-char digest of the active Razorpay key pair so
 * rotating credentials in env cleanly resets stale gateway rate-limit buckets.
 */
function getRazorpayCredentialEpoch(keyId, keySecret) {
  const cleanId = typeof keyId === "string" ? keyId.trim() : "";
  const cleanSecret = typeof keySecret === "string" ? keySecret.trim() : "";
  if (!cleanId || !cleanSecret) return "unconfigured";
  return createHash("sha256")
    .update(`${cleanId}\0${cleanSecret}`)
    .digest("hex")
    .slice(0, 8);
}

function sanitizeGatewayText(raw) {
  if (typeof raw !== "string") return "";
  return raw
    .replace(REDACT_KEY_REGEX, "[REDACTED]")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 180);
}

class RazorpayGatewayError extends Error {
  constructor(message, status = 502, code = "RAZORPAY_GATEWAY_ERROR") {
    super(message);
    this.name = "RazorpayGatewayError";
    this.status = status;
    this.code = code;
  }
}

function mapRazorpayGatewayError(err, fallback = "Unable to create payment order right now.") {
  if (err instanceof RazorpayGatewayError) return err;
  if (isTimeoutError(err)) {
    return new RazorpayGatewayError(
      err.message || "Payment gateway timed out. Please try again.",
      504,
      "PAYMENT_GATEWAY_TIMEOUT",
    );
  }

  // Razorpay SDK normalizeError throws `{ statusCode, error: { code, description, ... } }`
  // or throws `TypeError` when `err.response` is missing on network failure.
  const sdkStatus =
    err && typeof err === "object"
      ? Number(
          err.statusCode ||
          err.status ||
          (err.response && typeof err.response === "object" ? err.response.status : 0) ||
          0,
        )
      : 0;
  const rzpErrorObj =
    err && typeof err === "object" && err.error && typeof err.error === "object"
      ? err.error
      : err && typeof err === "object" && err.response?.data?.error && typeof err.response.data.error === "object"
        ? err.response.data.error
        : null;

  const rzpCode = typeof rzpErrorObj?.code === "string" ? rzpErrorObj.code.toUpperCase() : "";
  const rawDesc =
    (typeof rzpErrorObj?.description === "string" && rzpErrorObj.description) ||
    (typeof rzpErrorObj?.reason === "string" && rzpErrorObj.reason) ||
    (err instanceof Error ? err.message : "");
  const cleanDesc = sanitizeGatewayText(rawDesc);
  const netCode = err && typeof err === "object" && typeof err.code === "string" ? err.code : "";

  if (
    sdkStatus === 401 ||
    /authentication failed|invalid.*api key|key_id|key_secret|merchant.*not active/i.test(rawDesc)
  ) {
    return new RazorpayGatewayError(
      "Razorpay authentication failed: verify live RAZORPAY_KEY_ID and RAZORPAY_KEY_SECRET belong to the same active merchant account.",
      502,
      "RAZORPAY_AUTH_FAILED",
    );
  }

  if (
    sdkStatus === 403 ||
    /live mode|not activated|compliance|kyc|account.*suspended|disabled for.*live/i.test(rawDesc)
  ) {
    return new RazorpayGatewayError(
      "Razorpay live mode checkout is currently restricted on this merchant account. Check Razorpay Dashboard activation status.",
      403,
      "RAZORPAY_LIVE_RESTRICTED",
    );
  }

  if (/subscription.*(?:not|disabl|enable|activate)|recurring.*(?:not|disabl|enable)|emandate|mandate.*not/i.test(rawDesc)) {
    return new RazorpayGatewayError(
      "Razorpay Subscriptions / Autopay is not activated on this merchant account yet. Enable Subscriptions in Razorpay Dashboard or choose One-Time (30 Days).",
      403,
      "RAZORPAY_AUTOPAY_UNAVAILABLE",
    );
  }

  if (sdkStatus === 429 || rzpCode === "RATE_LIMIT_EXCEEDED") {
    return new RazorpayGatewayError(
      "Razorpay is temporarily busy. Please wait a moment and try again.",
      429,
      "RAZORPAY_RATE_LIMITED",
    );
  }

  if (sdkStatus === 400 || rzpCode === "BAD_REQUEST_ERROR") {
    if (/amount.*(?:less|minimum|atleast|at least)/i.test(rawDesc)) {
      return new RazorpayGatewayError(
        "Order amount is below Razorpay's allowed minimum (₹1).",
        400,
        "RAZORPAY_INVALID_AMOUNT",
      );
    }
    if (/currency/i.test(rawDesc)) {
      return new RazorpayGatewayError(
        "Unsupported currency configuration for this Razorpay merchant account.",
        400,
        "RAZORPAY_INVALID_CURRENCY",
      );
    }
    return new RazorpayGatewayError(
      cleanDesc
        ? `Payment gateway rejected order details: ${cleanDesc}`
        : "Payment gateway rejected the plan order parameters.",
      400,
      "RAZORPAY_BAD_REQUEST",
    );
  }

  if (
    sdkStatus >= 500 ||
    rzpCode === "SERVER_ERROR" ||
    rzpCode === "GATEWAY_ERROR" ||
    /ECONNRESET|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|socket hang up|Cannot read properties of undefined/i.test(
      `${netCode} ${rawDesc}`,
    )
  ) {
    return new RazorpayGatewayError(
      "Razorpay gateway could not be reached right now. Please try again in a moment.",
      502,
      "RAZORPAY_GATEWAY_UNAVAILABLE",
    );
  }

  return new RazorpayGatewayError(
    cleanDesc || fallback,
    502,
    "RAZORPAY_ORDER_FAILED",
  );
}

module.exports = {
  RazorpayGatewayError,
  getRazorpayCredentialEpoch,
  mapRazorpayGatewayError,
  sanitizeGatewayText,
};
