"use strict";

const { validateUpiId } = require("./quotes-store");

function getPaymentsProvider(env = process.env) {
  const rawProvider = String(env.PAYMENTS_PROVIDER || "").trim().toLowerCase();
  if (rawProvider === "manual_upi") return "manual_upi";
  if (rawProvider === "razorpay") return "razorpay";
  if (String(env.NEXT_PUBLIC_MANUAL_UPI_ENABLED || "").trim().toLowerCase() === "true") {
    return "manual_upi";
  }
  return "razorpay";
}

function getManualUpiConfig(env = process.env) {
  const provider = getPaymentsProvider(env);
  const rawUpi = String(env.NEXT_PUBLIC_MANUAL_UPI_ID || "").trim();
  let upiId = "";
  if (rawUpi) {
    try {
      upiId = validateUpiId(rawUpi);
    } catch {
      upiId = "";
    }
  }
  const payeeName =
    String(env.NEXT_PUBLIC_MANUAL_UPI_NAME || "LeadGlut").trim().slice(0, 64) || "LeadGlut";

  return {
    provider,
    enabled: provider === "manual_upi",
    upiId,
    payeeName,
    configured: Boolean(upiId),
  };
}

module.exports = {
  getManualUpiConfig,
  getPaymentsProvider,
};
