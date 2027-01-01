"use strict";

const { normalizePhoneToE164 } = require("../lib/phone-identity");

function getSenderPhone(from) {
  if (typeof from !== "string") return null;
  const match = from.match(/^(\d{10,15})@(c\.us|s\.whatsapp\.net)$/i);
  if (!match) return null;
  return normalizePhoneToE164(`+${match[1]}`);
}

function getWebhookUrl(env = process.env) {
  const baseUrl = String(env.NEXT_PUBLIC_SITE_URL || env.APP_BASE_URL || "").trim().replace(/\/+$/, "");
  if (!baseUrl) throw new Error("LeadGlut web base URL is not configured.");
  const parsed = new URL(baseUrl);
  if (parsed.protocol !== "https:" && !(parsed.protocol === "http:" && ["localhost", "127.0.0.1"].includes(parsed.hostname))) {
    throw new Error("LeadGlut web base URL must use HTTPS.");
  }
  return new URL("/api/verify/phone/webhook", parsed.origin).toString();
}

function normalizeDigits(value) {
  const e164 = normalizePhoneToE164(value);
  return e164 ? e164.slice(1) : null;
}

async function handlePhoneVerificationMessage(message, {
  env = process.env,
  fetchImpl = fetch,
  sessionPhoneNumber,
} = {}) {
  if (
    !message ||
    message.fromMe === true ||
    message.isStatus === true ||
    message.isGroupMsg === true ||
    String(message.from || "").endsWith("@g.us") ||
    String(message.from || "").toLowerCase() === "status@broadcast"
  ) {
    return { skipped: true };
  }

  const code = typeof message.body === "string" ? message.body.trim().toUpperCase() : "";
  if (!/^VERIFY-[A-Z0-9]{6}$/.test(code)) return { skipped: true };
  const senderPhone = getSenderPhone(message.from);
  if (!senderPhone) return { skipped: true };

  // Security: Only the WhatsApp Web session connected to the LeadGlut Business number may accept verification codes.
  const businessDigits = normalizeDigits(env.NEXT_PUBLIC_BUSINESS_WHATSAPP_NUMBER);
  if (businessDigits) {
    if (sessionPhoneNumber === null) {
      return { skipped: true, reason: "unidentified_session" };
    }
    if (sessionPhoneNumber !== undefined) {
      const sessionDigits = normalizeDigits(sessionPhoneNumber);
      if (!sessionDigits || sessionDigits !== businessDigits) {
        return { skipped: true, reason: "non_business_session" };
      }
    }
  }

  const apiKey = String(env.WHATSAPP_SERVER_API_KEY || "").trim();
  if (!apiKey) throw new Error("WhatsApp internal API key is not configured.");
  const response = await fetchImpl(getWebhookUrl(env), {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-api-key": apiKey,
    },
    body: JSON.stringify({
      code,
      senderPhone,
      messageId: typeof message.id?._serialized === "string" ? message.id._serialized : null,
    }),
    signal: AbortSignal.timeout(8000),
  });
  if (!response.ok) throw new Error(`Phone verification webhook returned HTTP ${response.status}.`);
  return response.json();
}

module.exports = { getSenderPhone, getWebhookUrl, handlePhoneVerificationMessage };
