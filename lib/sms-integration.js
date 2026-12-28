"use strict";

const dns = require("node:dns").promises;
const net = require("node:net");
const {
  ClientIntegrationError,
  decryptSecret,
  encryptSecret,
} = require("./client-email");

const SMS_PROVIDERS = new Set(["twilio", "fast2sms", "msg91", "webhook", "google_messages"]);
const CONTROL_CHAR_REGEX = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g;

function cleanSingleLine(value, maxLength = 256) {
  return String(value ?? "")
    .replace(/[\r\n]+/g, " ")
    .replace(CONTROL_CHAR_REGEX, "")
    .trim()
    .slice(0, maxLength);
}

function cleanSmsBody(value, maxLength = 1600) {
  return String(value ?? "")
    .replace(/\r\n/g, "\n")
    .replace(/\r/g, "\n")
    .replace(/[\u200B-\u200D\uFEFF]/g, "")
    .replace(CONTROL_CHAR_REGEX, "")
    .trim()
    .slice(0, maxLength);
}

function isPrivateIpAddress(address) {
  const ip = String(address || "").trim().toLowerCase();
  if (!ip) return true;
  if (ip === "::1" || ip === "::" || ip.startsWith("fe80:") || ip.startsWith("fc") || ip.startsWith("fd")) {
    return true;
  }
  const normalizedV4 = ip.startsWith("::ffff:") ? ip.slice(7) : ip;
  if (net.isIPv4(normalizedV4)) {
    const parts = normalizedV4.split(".").map((segment) => Number.parseInt(segment, 10));
    if (parts.length !== 4 || parts.some((n) => !Number.isFinite(n))) return true;
    const [a, b] = parts;
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    if (a >= 224) return true;
  }
  return false;
}

function normalizeSmsPhone(value) {
  const raw = cleanSingleLine(value, 40).replace(/[\s().-]/g, "");
  if (!raw) {
    throw new ClientIntegrationError("Enter a valid phone number for SMS.", 400);
  }
  if (/^\+[1-9]\d{6,14}$/.test(raw)) {
    return raw;
  }
  const digits = raw.replace(/\D/g, "");
  if (/^[6-9]\d{9}$/.test(digits)) {
    return `+91${digits}`;
  }
  if (/^0[6-9]\d{9}$/.test(digits)) {
    return `+91${digits.slice(1)}`;
  }
  if (/^91[6-9]\d{9}$/.test(digits)) {
    return `+${digits}`;
  }
  if (/^[1-9]\d{9,14}$/.test(digits)) {
    return `+${digits}`;
  }
  throw new ClientIntegrationError(
    "Enter a valid phone number in 10-digit or E.164 format (for example +919876543210).",
    400,
  );
}

function normalizeSenderId(value, label = "Sender ID") {
  const cleaned = cleanSingleLine(value, 40);
  if (!cleaned) return "";
  if (cleaned.startsWith("+") || /^\d+$/.test(cleaned)) {
    return normalizeSmsPhone(cleaned);
  }
  if (!/^[A-Za-z0-9_-]{3,15}$/.test(cleaned)) {
    throw new ClientIntegrationError(`${label} must be 3-15 alphanumeric characters or a phone number.`, 400);
  }
  return cleaned;
}

async function assertPublicWebhookUrl(rawUrl, lookup = dns.lookup) {
  const text = cleanSingleLine(rawUrl, 500);
  let parsed;
  try {
    parsed = new URL(text);
  } catch {
    throw new ClientIntegrationError("SMS webhook URL must be a valid https:// URL.", 400);
  }
  if (parsed.protocol !== "https:") {
    throw new ClientIntegrationError("SMS webhook URL must use https://.", 400);
  }
  if (parsed.username || parsed.password) {
    throw new ClientIntegrationError("Do not embed credentials inside the SMS webhook URL.", 400);
  }

  const host = parsed.hostname.toLowerCase();
  if (
    !host ||
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host.endsWith(".local") ||
    host.endsWith(".internal")
  ) {
    throw new ClientIntegrationError("Private or local SMS webhook hostnames are not allowed.", 400);
  }

  if (net.isIP(host)) {
    if (isPrivateIpAddress(host)) {
      throw new ClientIntegrationError("Private or internal IP webhook URLs are not allowed.", 400);
    }
    return parsed.toString();
  }

  let resolved;
  try {
    resolved = await lookup(host, { all: true });
  } catch {
    throw new ClientIntegrationError(`Could not resolve SMS webhook hostname "${host}".`, 400);
  }

  const addresses = Array.isArray(resolved) ? resolved : [resolved];
  if (!addresses.length) {
    throw new ClientIntegrationError(`Could not resolve SMS webhook hostname "${host}".`, 400);
  }
  for (const item of addresses) {
    if (isPrivateIpAddress(item?.address || item)) {
      throw new ClientIntegrationError("SMS webhook hostname resolves to a private network address.", 400);
    }
  }
  return parsed.toString();
}

async function validateSmsIntegrationInput(
  input = {},
  existingEncryptedSecret = "",
  existingProvider = "",
  { lookup = dns.lookup } = {},
) {
  const rawProviderField = cleanSingleLine(input.provider, 24).toLowerCase();
  const resolvedProviderField =
    rawProviderField && !["sms", "sms_test", "sms_disconnect"].includes(rawProviderField)
      ? rawProviderField
      : "";
  const provider = cleanSingleLine(
    input.smsProvider || input.gateway || resolvedProviderField || existingProvider || "twilio",
    24,
  ).toLowerCase();
  if (!SMS_PROVIDERS.has(provider)) {
    throw new ClientIntegrationError(
      "Choose a valid SMS provider (Google Messages, Twilio, Fast2SMS, MSG91, or Custom Webhook).",
      400,
    );
  }

  if (provider === "google_messages") {
    return {
      config: {
        provider: "google_messages",
        accountSid: "",
        fromNumber: "",
        senderId: "",
        route: "",
        templateId: "",
        webhookUrl: "",
        authHeaderName: "",
        hasSecret: false,
        enabled: true,
        dailyLimit: 100,
      },
      encryptedSecret: "",
    };
  }

  const rawSecretInput = cleanSingleLine(
    input.apiSecret ?? input.authToken ?? input.apiKey ?? "",
    512,
  );
  const canReuseExisting = Boolean(existingEncryptedSecret) && (!existingProvider || existingProvider === provider);
  const encryptedSecret = rawSecretInput
    ? encryptSecret(rawSecretInput)
    : canReuseExisting
      ? existingEncryptedSecret
      : "";

  if (provider === "twilio") {
    const accountSid = cleanSingleLine(input.accountSid, 64);
    if (!/^AC[a-f0-9]{16,40}$/i.test(accountSid)) {
      throw new ClientIntegrationError("Enter a valid Twilio Account SID starting with AC.", 400);
    }
    const fromNumber = normalizeSenderId(input.fromNumber || input.senderId, "Twilio From number");
    if (!fromNumber) {
      throw new ClientIntegrationError("Twilio From phone number or Sender ID is required.", 400);
    }
    if (!encryptedSecret) {
      throw new ClientIntegrationError("Twilio Auth Token is required.", 400);
    }
    return {
      config: {
        provider: "twilio",
        accountSid,
        fromNumber,
        senderId: fromNumber,
        route: "",
        templateId: "",
        webhookUrl: "",
        authHeaderName: "",
        hasSecret: true,
        enabled: true,
      },
      encryptedSecret,
    };
  }

  if (provider === "fast2sms") {
    if (!encryptedSecret) {
      throw new ClientIntegrationError("Fast2SMS API key is required.", 400);
    }
    const route = cleanSingleLine(input.route || "q", 16).toLowerCase() === "dlt" ? "dlt" : "q";
    const senderId = input.senderId ? normalizeSenderId(input.senderId, "Fast2SMS Sender ID") : "";
    const templateId = cleanSingleLine(input.templateId, 80);
    if (route === "dlt" && (!senderId || !templateId)) {
      throw new ClientIntegrationError("DLT route requires both Sender ID and Template ID.", 400);
    }
    return {
      config: {
        provider: "fast2sms",
        accountSid: "",
        fromNumber: "",
        senderId,
        route,
        templateId,
        webhookUrl: "",
        authHeaderName: "",
        hasSecret: true,
        enabled: true,
      },
      encryptedSecret,
    };
  }

  if (provider === "msg91") {
    if (!encryptedSecret) {
      throw new ClientIntegrationError("MSG91 Authkey is required.", 400);
    }
    const templateId = cleanSingleLine(input.templateId, 80);
    if (!templateId) {
      throw new ClientIntegrationError("MSG91 Flow / Template ID is required.", 400);
    }
    const senderId = input.senderId ? normalizeSenderId(input.senderId, "MSG91 Sender ID") : "";
    return {
      config: {
        provider: "msg91",
        accountSid: "",
        fromNumber: "",
        senderId,
        route: "",
        templateId,
        webhookUrl: "",
        authHeaderName: "",
        hasSecret: true,
        enabled: true,
      },
      encryptedSecret,
    };
  }

  const webhookUrl = await assertPublicWebhookUrl(input.webhookUrl, lookup);
  const rawHeaderName = cleanSingleLine(input.authHeaderName || "Authorization", 64);
  if (rawHeaderName && !/^[A-Za-z0-9-]+$/.test(rawHeaderName)) {
    throw new ClientIntegrationError("Auth header name may only contain letters, digits, and hyphens.", 400);
  }
  const senderId = input.senderId ? normalizeSenderId(input.senderId, "Sender ID") : "";
  return {
    config: {
      provider: "webhook",
      accountSid: "",
      fromNumber: "",
      senderId,
      route: "",
      templateId: "",
      webhookUrl,
      authHeaderName: rawHeaderName || "Authorization",
      hasSecret: Boolean(encryptedSecret),
      enabled: true,
    },
    encryptedSecret,
  };
}

function redactSmsIntegration(data) {
  if (!data || !data.provider || data.enabled === false) {
    return {
      configured: false,
      provider: "twilio",
      accountSid: "",
      fromNumber: "",
      senderId: "",
      route: "q",
      templateId: "",
      webhookUrl: "",
      authHeaderName: "Authorization",
      hasSecret: false,
      verified: false,
      enabled: false,
      updatedAt: null,
      lastVerifiedAt: null,
      lastError: "",
    };
  }

  return {
    configured: Boolean(data.provider && data.enabled !== false),
    provider: data.provider || "twilio",
    accountSid: data.accountSid || "",
    fromNumber: data.fromNumber || "",
    senderId: data.senderId || "",
    route: data.route || "q",
    templateId: data.templateId || "",
    webhookUrl: data.webhookUrl || "",
    authHeaderName: data.authHeaderName || "Authorization",
    hasSecret: Boolean(data.hasSecret),
    verified: Boolean(data.verified),
    enabled: data.enabled !== false,
    dailyLimit: Number(data.dailyLimit ?? (data.provider === "google_messages" ? 100 : 0)) || undefined,
    usedToday: typeof data.usedToday === "number" ? data.usedToday : undefined,
    remainingToday: typeof data.remainingToday === "number" ? data.remainingToday : undefined,
    phoneLabel: typeof data.phoneLabel === "string" ? data.phoneLabel : undefined,
    updatedAt: data.updatedAt || null,
    lastVerifiedAt: data.lastVerifiedAt || null,
    lastError: data.lastError || "",
  };
}

async function parseJsonSafe(response) {
  const raw = await response.text().catch(() => "");
  if (!raw) return {};
  try {
    return JSON.parse(raw);
  } catch {
    return { rawText: raw.slice(0, 200) };
  }
}

async function sendSmsWithClientIntegration({
  config,
  encryptedSecret,
  to,
  text,
  fetchImpl = globalThis.fetch,
  lookup = dns.lookup,
}) {
  if (!config || config.enabled === false || !config.provider) {
    throw new ClientIntegrationError("Configure SMS outreach in Settings → Integrations first.", 409);
  }
  if (typeof fetchImpl !== "function") {
    throw new ClientIntegrationError("Fetch runtime is unavailable for sending SMS.", 500);
  }

  const recipient = normalizeSmsPhone(to);
  const message = cleanSmsBody(text, 1600);
  if (message.length < 2) {
    throw new ClientIntegrationError("SMS message text cannot be empty.", 400);
  }

  const secret = encryptedSecret ? decryptSecret(encryptedSecret) : "";

  if (config.provider === "twilio") {
    if (!config.accountSid || !config.fromNumber || !secret) {
      throw new ClientIntegrationError("Twilio Account SID, From number, and Auth Token are required.", 409);
    }
    const url = `https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(config.accountSid)}/Messages.json`;
    const body = new URLSearchParams({
      To: recipient,
      From: config.fromNumber,
      Body: message,
    });
    const authToken = Buffer.from(`${config.accountSid}:${secret}`, "utf8").toString("base64");
    const response = await fetchImpl(url, {
      method: "POST",
      headers: {
        Authorization: `Basic ${authToken}`,
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: body.toString(),
      redirect: "error",
    });
    const data = await parseJsonSafe(response);
    if (!response.ok) {
      throw new ClientIntegrationError(data?.message || "Twilio rejected the SMS request.", response.status || 502);
    }
    return {
      provider: "twilio",
      messageId: data?.sid || null,
      to: recipient,
    };
  }

  if (config.provider === "fast2sms") {
    if (!secret) {
      throw new ClientIntegrationError("Fast2SMS API key is missing.", 409);
    }
    const numbers = recipient.startsWith("+91") && recipient.length === 13
      ? recipient.slice(3)
      : recipient.replace(/^\+/, "");
    const payload =
      config.route === "dlt"
        ? {
            route: "dlt",
            sender_id: config.senderId,
            message: config.templateId,
            variables_values: message,
            flash: 0,
            numbers,
          }
        : {
            route: "q",
            message,
            flash: 0,
            numbers,
          };
    const response = await fetchImpl("https://www.fast2sms.com/dev/bulkV2", {
      method: "POST",
      headers: {
        authorization: secret,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(payload),
      redirect: "error",
    });
    const data = await parseJsonSafe(response);
    if (!response.ok || data?.return === false) {
      const apiMsg = Array.isArray(data?.message) ? data.message[0] : data?.message;
      throw new ClientIntegrationError(apiMsg || "Fast2SMS rejected the SMS request.", response.status >= 400 ? response.status : 502);
    }
    return {
      provider: "fast2sms",
      messageId: data?.request_id || null,
      to: recipient,
    };
  }

  if (config.provider === "msg91") {
    if (!secret || !config.templateId) {
      throw new ClientIntegrationError("MSG91 Authkey and Template ID are required.", 409);
    }
    const payload = {
      template_id: config.templateId,
      short_url: "0",
      ...(config.senderId ? { sender: config.senderId } : {}),
      recipients: [
        {
          mobiles: recipient.replace(/^\+/, ""),
          message,
          body: message,
        },
      ],
    };
    const response = await fetchImpl("https://control.msg91.com/api/v5/flow/", {
      method: "POST",
      headers: {
        authkey: secret,
        "Content-Type": "application/json",
        accept: "application/json",
      },
      body: JSON.stringify(payload),
      redirect: "error",
    });
    const data = await parseJsonSafe(response);
    if (!response.ok || data?.type === "error") {
      throw new ClientIntegrationError(data?.message || "MSG91 rejected the SMS request.", response.status >= 400 ? response.status : 502);
    }
    return {
      provider: "msg91",
      messageId: data?.request_id || null,
      to: recipient,
    };
  }

  const webhookUrl = await assertPublicWebhookUrl(config.webhookUrl, lookup);
  const headers = {
    "Content-Type": "application/json",
  };
  if (secret && config.authHeaderName) {
    headers[config.authHeaderName] = secret;
  }
  const response = await fetchImpl(webhookUrl, {
    method: "POST",
    headers,
    body: JSON.stringify({
      to: recipient,
      recipientNumber: recipient,
      from: config.senderId || "",
      message,
      text: message,
    }),
    redirect: "error",
  });
  const data = await parseJsonSafe(response);
  if (!response.ok) {
    throw new ClientIntegrationError(data?.error || data?.message || "SMS webhook endpoint returned an error.", response.status || 502);
  }
  return {
    provider: "webhook",
    messageId: data?.messageId || data?.id || data?.sid || null,
    to: recipient,
  };
}

module.exports = {
  SMS_PROVIDERS,
  assertPublicWebhookUrl,
  cleanSmsBody,
  isPrivateIpAddress,
  normalizeSmsPhone,
  redactSmsIntegration,
  sendSmsWithClientIntegration,
  validateSmsIntegrationInput,
};
