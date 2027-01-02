"use strict";

const { validateUpiId } = require("./quotes-store");

function getPaymentsProvider(env = process.env) {
  const rawProvider = String(env.PAYMENTS_PROVIDER || "").trim().toLowerCase();
  const manualFlagRaw = String(env.NEXT_PUBLIC_MANUAL_UPI_ENABLED || "").trim().toLowerCase();
  if (rawProvider === "manual_upi") {
    return manualFlagRaw === "false" ? "cashfree_test" : "manual_upi";
  }
  if (rawProvider === "cashfree_test") return "cashfree_test";
  if (rawProvider === "cashfree_prod") return "cashfree_prod";
  if (rawProvider === "razorpay") return "razorpay";
  if (manualFlagRaw === "true") {
    return "manual_upi";
  }
  const publicProvider = String(env.NEXT_PUBLIC_PAYMENTS_PROVIDER || "").trim().toLowerCase();
  if (publicProvider === "cashfree_test") return "cashfree_test";
  if (publicProvider === "cashfree_prod") return "cashfree_prod";
  if (publicProvider === "razorpay") return "razorpay";
  if (manualFlagRaw === "false") {
    return "cashfree_test";
  }
  return "manual_upi";
}

function isCashfreeTestEnabled(env = process.env) {
  return getPaymentsProvider(env) === "cashfree_test";
}

function isCashfreeProdEnabled(env = process.env) {
  return getPaymentsProvider(env) === "cashfree_prod";
}

function isCashfreeEnabled(env = process.env) {
  const provider = getPaymentsProvider(env);
  return provider === "cashfree_test" || provider === "cashfree_prod";
}

function getManualUpiConfig(env = process.env) {
  const provider = getPaymentsProvider(env);
  const manualFlagRaw = String(env.NEXT_PUBLIC_MANUAL_UPI_ENABLED || "").trim().toLowerCase();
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
    enabled: provider === "manual_upi" && manualFlagRaw !== "false",
    upiId,
    payeeName,
    configured: Boolean(upiId),
  };
}

module.exports = {
  getManualUpiConfig,
  getPaymentsProvider,
  isCashfreeEnabled,
  isCashfreeProdEnabled,
  isCashfreeTestEnabled,
};
