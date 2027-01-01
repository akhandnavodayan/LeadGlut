"use strict";

function createAuthOtpHandler({ hasValidApiKey, manager, getSenderUid }) {
  return async function handleAuthOtp(request, response) {
    if (!hasValidApiKey(request)) {
      return response.status(401).json({ error: "Unauthorized." });
    }
    const senderUid = String((await Promise.resolve(getSenderUid(request))) || "").trim();
    const { to, code, purpose } = request.body || {};
    const normalizedTo = manager.normalizeSmsPhone(to);
    if (!senderUid) {
      return response.status(503).json({ error: "Personal-number OTP sender is not configured." });
    }
    if (!normalizedTo || typeof code !== "string" || !/^\d{6}$/.test(code)) {
      return response.status(400).json({ error: "A valid phone number and 6-digit code are required." });
    }
    const otpKind = purpose === "verify" ? "verification" : "login";
    try {
      await manager.sendSms({
        uid: senderUid,
        to: normalizedTo,
        text: `Your LeadGlut ${otpKind} code is ${code}. It expires in 10 minutes. Do not share this code.`,
      });
      return response.status(202).json({ ok: true, provider: "google_messages" });
    } catch (error) {
      const status = Number(error?.status) || 503;
      return response.status(status).json({
        error: error?.message || "Personal-number OTP delivery failed.",
        ...(error?.code ? { code: error.code } : {}),
      });
    }
  };
}

module.exports = { createAuthOtpHandler };
