"use strict";

const crypto = require("node:crypto");
const dns = require("node:dns/promises");
const net = require("node:net");
const nodemailer = require("nodemailer");
const { isTimeoutError, runWithTimeout } = require("./timeout");
const { withSpan } = require("./telemetry");

const EMAIL_PATTERN = /^[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}$/i;
const RESERVED_IG_HANDLES = new Set([
  "accounts",
  "explore",
  "reels",
  "reel",
  "stories",
  "direct",
  "about",
  "p",
  "tv",
  "developer",
  "privacy",
  "legal",
]);

class ClientIntegrationError extends Error {
  constructor(message, status = 400, code = "INTEGRATION_ERROR") {
    super(message);
    this.name = "ClientIntegrationError";
    this.status = status;
    this.code = code;
  }
}

function cleanSingleLine(value, maxLength = 300) {
  return String(value || "")
    .replace(/[\r\n]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, maxLength);
}

function isPrivateIpAddress(address) {
  if (net.isIPv4(address)) {
    const [first, second] = address.split(".").map(Number);
    return (
      first === 10 ||
      first === 127 ||
      first === 0 ||
      (first === 169 && second === 254) ||
      (first === 172 && second >= 16 && second <= 31) ||
      (first === 192 && second === 168)
    );
  }
  if (net.isIPv6(address)) {
    const normalized = address.toLowerCase();
    if (normalized.startsWith("::ffff:")) {
      const mapped = normalized.slice("::ffff:".length);
      if (net.isIPv4(mapped)) return isPrivateIpAddress(mapped);
    }
    return (
      normalized === "::1" ||
      normalized === "::" ||
      normalized.startsWith("fc") ||
      normalized.startsWith("fd") ||
      normalized.startsWith("fe8") ||
      normalized.startsWith("fe9") ||
      normalized.startsWith("fea") ||
      normalized.startsWith("feb")
    );
  }
  return true;
}

function isDisallowedSmtpHostname(hostname) {
  const normalized = String(hostname || "").trim().toLowerCase().replace(/\.$/, "");
  if (!normalized || !/^[a-z0-9.-]+$/.test(normalized)) return true;
  if (
    normalized === "localhost" ||
    normalized.endsWith(".localhost") ||
    normalized.endsWith(".local") ||
    normalized.endsWith(".internal") ||
    normalized === "metadata.google.internal"
  ) {
    return true;
  }
  if (net.isIP(normalized) > 0) {
    return isPrivateIpAddress(normalized);
  }
  return false;
}

async function assertPublicSmtpHost(hostname, lookup = dns.lookup) {
  if (isDisallowedSmtpHostname(hostname)) {
    throw new ClientIntegrationError(
      "Enter a valid public SMTP server hostname (for example, smtp.gmail.com or smtp.zoho.in).",
      400,
      "INVALID_SMTP_HOST",
    );
  }
  if (net.isIP(hostname) === 0 && typeof lookup === "function") {
    try {
      const records = await lookup(hostname, { all: true });
      if (!Array.isArray(records) || records.length === 0 || records.some((entry) => isPrivateIpAddress(entry.address))) {
        throw new ClientIntegrationError(
          "SMTP host resolves to a restricted or unreachable network address.",
          400,
          "INVALID_SMTP_HOST",
        );
      }
    } catch (error) {
      if (error instanceof ClientIntegrationError) throw error;
      throw new ClientIntegrationError(
        "Could not resolve the configured SMTP hostname.",
        400,
        "INVALID_SMTP_HOST",
      );
    }
  }
}

function deriveKeyMaterial(rawSecret) {
  const key = crypto.createHash("sha256").update(String(rawSecret)).digest();
  const keyId = crypto.createHash("sha256").update(key).digest("hex").slice(0, 8);
  return { key, keyId };
}

function resolveEncryptionKeyring(env = process.env) {
  const entries = [];
  const pushEntry = (rawValue, explicitId = "") => {
    const clean = String(rawValue || "").trim();
    if (!clean) return;
    const { key, keyId } = deriveKeyMaterial(clean);
    const id = explicitId ? String(explicitId).trim().slice(0, 16) : keyId;
    if (!entries.some((e) => e.id === id && e.key.equals(key))) {
      entries.push({ id, key });
    }
  };

  if (typeof env.INTEGRATION_ENCRYPTION_KEYS === "string" && env.INTEGRATION_ENCRYPTION_KEYS.trim()) {
    for (const token of env.INTEGRATION_ENCRYPTION_KEYS.split(/[,\n]/).map((s) => s.trim()).filter(Boolean)) {
      const colonIdx = token.indexOf(":");
      if (colonIdx > 0 && colonIdx <= 16) {
        pushEntry(token.slice(colonIdx + 1), token.slice(0, colonIdx));
      } else {
        pushEntry(token);
      }
    }
  }

  for (const candidate of [
    env.INTEGRATION_ENCRYPTION_KEY,
    env.EMAIL_ENCRYPTION_KEY,
    env.SESSION_SECRET,
    env.FIREBASE_PRIVATE_KEY,
  ]) {
    if (candidate) pushEntry(candidate);
  }

  if (typeof env.INTEGRATION_ENCRYPTION_PREVIOUS_KEYS === "string") {
    for (const prev of env.INTEGRATION_ENCRYPTION_PREVIOUS_KEYS.split(/[,\n]/).map((s) => s.trim()).filter(Boolean)) {
      const colonIdx = prev.indexOf(":");
      if (colonIdx > 0 && colonIdx <= 16) {
        pushEntry(prev.slice(colonIdx + 1), prev.slice(0, colonIdx));
      } else {
        pushEntry(prev);
      }
    }
  }

  if (entries.length === 0 && env.NODE_ENV !== "production") {
    pushEntry("leadglut-dev-integration-key", "dev");
  }
  if (entries.length === 0) {
    throw new ClientIntegrationError(
      "Server encryption key is not configured for integration credentials.",
      500,
      "MISSING_ENCRYPTION_KEY",
    );
  }
  return entries;
}

function deriveEncryptionKey(env = process.env) {
  return resolveEncryptionKeyring(env)[0].key;
}

function encryptSecret(plaintext, env = process.env) {
  const secret = String(plaintext || "");
  if (!secret) return "";
  const ring = resolveEncryptionKeyring(env);
  const primary = ring[0];
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", primary.key, iv);
  const encrypted = Buffer.concat([cipher.update(secret, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  const useVersioned = Boolean(
    (typeof env.INTEGRATION_ENCRYPTION_KEYS === "string" && env.INTEGRATION_ENCRYPTION_KEYS.trim()) ||
    env.INTEGRATION_ENCRYPTION_KEY_ID,
  );
  if (useVersioned) {
    const id = env.INTEGRATION_ENCRYPTION_KEY_ID ? String(env.INTEGRATION_ENCRYPTION_KEY_ID).trim() : primary.id;
    return `v2:${id}:${iv.toString("base64")}:${tag.toString("base64")}:${encrypted.toString("base64")}`;
  }
  return `v1:${iv.toString("base64")}:${tag.toString("base64")}:${encrypted.toString("base64")}`;
}

function decryptSecretWithMeta(payload, env = process.env) {
  const raw = String(payload || "");
  if (!raw) return { plaintext: "", needsReencryption: false, keyId: null, format: null };
  const parts = raw.split(":");
  let format;
  let targetKeyId = null;
  let ivB64;
  let tagB64;
  let ctB64;

  if (parts.length === 4 && parts[0] === "v1") {
    format = "v1";
    [, ivB64, tagB64, ctB64] = parts;
  } else if (parts.length === 5 && parts[0] === "v2") {
    format = "v2";
    [, targetKeyId, ivB64, tagB64, ctB64] = parts;
  } else {
    throw new ClientIntegrationError("Stored integration credentials could not be read.", 500, "CORRUPT_CREDENTIALS");
  }

  const ring = resolveEncryptionKeyring(env);
  const primary = ring[0];
  const iv = Buffer.from(ivB64, "base64");
  const tag = Buffer.from(tagB64, "base64");
  const ciphertext = Buffer.from(ctB64, "base64");

  const candidates = targetKeyId
    ? [...ring.filter((entry) => entry.id === targetKeyId), ...ring.filter((entry) => entry.id !== targetKeyId)]
    : ring;

  for (const candidate of candidates) {
    try {
      const decipher = crypto.createDecipheriv("aes-256-gcm", candidate.key, iv);
      decipher.setAuthTag(tag);
      const plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString("utf8");
      return {
        plaintext,
        keyId: candidate.id,
        format,
        needsReencryption: candidate.id !== primary.id || (format === "v1" && Boolean(env.INTEGRATION_ENCRYPTION_KEYS)),
      };
    } catch {
      // Try next older key in keyring
    }
  }
  throw new ClientIntegrationError("Stored integration credentials could not be decrypted with active or previous keys.", 500, "CORRUPT_CREDENTIALS");
}

function decryptSecret(payload, env = process.env) {
  return decryptSecretWithMeta(payload, env).plaintext;
}

function normalizeInstagramHandle(value) {
  const trimmed = cleanSingleLine(value, 300);
  if (!trimmed) {
    throw new ClientIntegrationError("Enter your Instagram username or profile URL.", 400, "INVALID_INSTAGRAM_HANDLE");
  }

  let candidate = trimmed;
  if (/^https?:\/\//i.test(trimmed) || /^instagram\.com\//i.test(trimmed) || /^www\.instagram\.com\//i.test(trimmed)) {
    const withProtocol = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
    try {
      const url = new URL(withProtocol);
      if (!/^(www\.|m\.)?instagram\.com$/i.test(url.hostname)) {
        throw new ClientIntegrationError("Enter a valid Instagram URL or @username.", 400, "INVALID_INSTAGRAM_HANDLE");
      }
      candidate = url.pathname.split("/").filter(Boolean)[0] || "";
    } catch (error) {
      if (error instanceof ClientIntegrationError) throw error;
      throw new ClientIntegrationError("Enter a valid Instagram URL or @username.", 400, "INVALID_INSTAGRAM_HANDLE");
    }
  }

  const handle = candidate.replace(/^@+/, "").trim().toLowerCase();
  if (
    !/^[a-z0-9._]{1,30}$/.test(handle) ||
    handle.startsWith(".") ||
    handle.endsWith(".") ||
    handle.includes("..") ||
    RESERVED_IG_HANDLES.has(handle)
  ) {
    throw new ClientIntegrationError("Enter a valid Instagram username (1-30 letters, numbers, underscores or dots).", 400, "INVALID_INSTAGRAM_HANDLE");
  }

  return {
    handle,
    displayHandle: `@${handle}`,
    profileUrl: `https://www.instagram.com/${handle}/`,
  };
}

function validateEmailIntegrationInput(input = {}, existingEncryptedPassword = "") {
  const fromEmail = cleanSingleLine(input.fromEmail, 254).toLowerCase();
  const fromName = cleanSingleLine(input.fromName, 120);
  const replyTo = cleanSingleLine(input.replyTo || fromEmail, 254).toLowerCase();
  const host = cleanSingleLine(input.host, 253).toLowerCase();
  const port = Number(input.port ?? 465);
  const secure = typeof input.secure === "boolean" ? input.secure : port === 465;
  const username = cleanSingleLine(input.username || fromEmail, 254);
  const rawPassword = typeof input.password === "string" ? input.password : "";

  if (!EMAIL_PATTERN.test(fromEmail)) {
    throw new ClientIntegrationError("Enter a valid sender email address.", 400, "INVALID_SENDER_EMAIL");
  }
  if (!EMAIL_PATTERN.test(replyTo)) {
    throw new ClientIntegrationError("Enter a valid Reply-To email address.", 400, "INVALID_REPLY_TO");
  }
  if (isDisallowedSmtpHostname(host)) {
    throw new ClientIntegrationError("Enter a valid public SMTP server host.", 400, "INVALID_SMTP_HOST");
  }
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new ClientIntegrationError("SMTP port must be between 1 and 65535.", 400, "INVALID_SMTP_PORT");
  }
  if (!username) {
    throw new ClientIntegrationError("Enter the SMTP username for your email account.", 400, "INVALID_SMTP_USERNAME");
  }
  if (!rawPassword && !existingEncryptedPassword) {
    throw new ClientIntegrationError("Enter the SMTP password or app password for your sender email.", 400, "MISSING_SMTP_PASSWORD");
  }
  if (rawPassword.length > 500) {
    throw new ClientIntegrationError("SMTP password is too long.", 400, "INVALID_SMTP_PASSWORD");
  }

  return {
    fromEmail,
    fromName,
    replyTo,
    host,
    port,
    secure,
    username,
    rawPassword,
  };
}

function redactEmailIntegration(data) {
  if (!data || data.configured !== true) {
    return {
      configured: false,
      fromName: "",
      fromEmail: "",
      replyTo: "",
      host: "",
      port: 465,
      secure: true,
      username: "",
      hasPassword: false,
      updatedAt: null,
    };
  }
  return {
    configured: true,
    fromName: String(data.fromName || ""),
    fromEmail: String(data.fromEmail || ""),
    replyTo: String(data.replyTo || data.fromEmail || ""),
    host: String(data.host || ""),
    port: Number(data.port || 465),
    secure: Boolean(data.secure),
    username: String(data.username || data.fromEmail || ""),
    hasPassword: Boolean(data.hasPassword),
    updatedAt: data.updatedAt?.toDate?.().toISOString() || data.updatedAt || null,
  };
}

function normalizeInstagramLoginInput(input = {}, existingEncryptedPassword = "") {
  const rawIdentifier = cleanSingleLine(input.username ?? input.handle ?? input.url, 300);
  if (!rawIdentifier) {
    throw new ClientIntegrationError("Enter your Instagram username or login ID.", 400, "INVALID_INSTAGRAM_HANDLE");
  }

  let normalizedHandle = null;
  const looksLikeEmailOrPhone =
    EMAIL_PATTERN.test(rawIdentifier) ||
    (/^[+\d\s().-]+$/.test(rawIdentifier) && rawIdentifier.replace(/\D/g, "").length >= 8);
  if (!looksLikeEmailOrPhone) {
    normalizedHandle = normalizeInstagramHandle(rawIdentifier);
  }

  const rawPassword = typeof input.password === "string" ? input.password : "";
  if (!rawPassword && !existingEncryptedPassword) {
    throw new ClientIntegrationError("Enter your Instagram password.", 400, "MISSING_INSTAGRAM_PASSWORD");
  }
  if (rawPassword.length > 500) {
    throw new ClientIntegrationError("Instagram password is too long.", 400, "INVALID_INSTAGRAM_PASSWORD");
  }

  const twoFactorCode = cleanSingleLine(input.twoFactorCode || "", 16).replace(/\s+/g, "");
  if (twoFactorCode && !/^[A-Za-z0-9]{4,12}$/.test(twoFactorCode)) {
    throw new ClientIntegrationError("Enter a valid Instagram verification / 2FA code.", 400, "INVALID_INSTAGRAM_2FA");
  }

  return {
    loginId: normalizedHandle ? normalizedHandle.handle : rawIdentifier,
    normalizedHandle,
    rawPassword,
    twoFactorCode,
  };
}

/** Validate Instagram browser session cookie (`sessionid` or Cookie-Editor JSON) and optional handle. */
function normalizeInstagramCookieInput(input = {}) {
  const rawHandleInput = cleanSingleLine(input.username ?? input.handle ?? input.url ?? "", 300);
  const normalizedHandle = rawHandleInput ? normalizeInstagramHandle(rawHandleInput) : null;
  const rawCookie = typeof (input.sessionCookie ?? input.cookie) === "string"
    ? String(input.sessionCookie ?? input.cookie).trim()
    : "";
  if (!rawCookie) {
    throw new ClientIntegrationError(
      "Paste your Instagram sessionid cookie or Cookie-Editor JSON.",
      400,
      "MISSING_INSTAGRAM_COOKIE",
    );
  }
  if (rawCookie.length > 24_000) {
    throw new ClientIntegrationError("Instagram session cookie data is too large.", 400, "INVALID_INSTAGRAM_COOKIE");
  }
  const singleLineOrJson = rawCookie.startsWith("[") || rawCookie.startsWith("{");
  if (!singleLineOrJson && /[\r\n]/.test(rawCookie)) {
    throw new ClientIntegrationError("Session cookie cannot contain multiple lines.", 400, "INVALID_INSTAGRAM_COOKIE");
  }
  return {
    sessionCookie: rawCookie,
    normalizedHandle,
  };
}

function redactInstagramIntegration(data) {
  if (!data || data.connected !== true || !data.handle) {
    return {
      connected: false,
      handle: "",
      displayHandle: "",
      profileUrl: "",
      loginVerified: false,
      hasPassword: Boolean(data?.hasPassword),
      authState: String(data?.authState || "disconnected"),
      error: data?.error ? String(data.error) : null,
      connectedAt: null,
    };
  }
  return {
    connected: true,
    handle: String(data.handle),
    displayHandle: `@${data.handle}`,
    profileUrl: String(data.profileUrl || `https://www.instagram.com/${data.handle}/`),
    loginVerified: Boolean(data.loginVerified ?? data.hasPassword ?? true),
    hasPassword: Boolean(data.hasPassword),
    authState: String(data.authState || "connected"),
    error: data.error ? String(data.error) : null,
    connectedAt: data.connectedAt?.toDate?.().toISOString() || data.connectedAt || null,
  };
}

async function sendEmailWithClientIntegration({
  config,
  to,
  subject,
  text,
  nodemailerLib = nodemailer,
  lookup = dns.lookup,
  env = process.env,
  timeoutMs = 20_000,
}) {
  if (
    !config ||
    config.configured !== true ||
    !config.host ||
    !config.fromEmail ||
    !config.username ||
    (!config.password && !config.encryptedPassword)
  ) {
    throw new ClientIntegrationError(
      "Configure your sender email integration in Settings -> Integrations before sending outreach emails.",
      400,
      "EMAIL_INTEGRATION_NOT_CONFIGURED",
    );
  }

  const recipient = cleanSingleLine(to, 254).toLowerCase();
  if (!EMAIL_PATTERN.test(recipient)) {
    throw new ClientIntegrationError("The selected lead does not have a valid email address.", 400, "INVALID_RECIPIENT_EMAIL");
  }
  const cleanSubject = cleanSingleLine(subject, 200);
  const cleanBody = String(text || "").replace(/\r\n/g, "\n").trim().slice(0, 5000);
  if (!cleanSubject || !cleanBody) {
    throw new ClientIntegrationError("Email subject and message body are required.", 400, "INVALID_EMAIL_CONTENT");
  }

  await assertPublicSmtpHost(config.host, lookup);

  const password = config.password || decryptSecret(config.encryptedPassword, env);
  if (!password) {
    throw new ClientIntegrationError(
      "Your email sender password is missing. Re-save it in Settings -> Integrations.",
      400,
      "EMAIL_INTEGRATION_NOT_CONFIGURED",
    );
  }

  const safeDisplayName = cleanSingleLine(config.fromName, 120).replace(/["\\<>]/g, "");
  const fromHeader = safeDisplayName ? `"${safeDisplayName}" <${config.fromEmail}>` : config.fromEmail;

  const transporter = nodemailerLib.createTransport({
    host: config.host,
    port: Number(config.port || 465),
    secure: Boolean(config.secure),
    auth: {
      user: config.username,
      pass: password,
    },
    connectionTimeout: 12000,
    greetingTimeout: 12000,
    socketTimeout: 15000,
  });

  let info;
  try {
    info = await withSpan(
      "external.smtp.send_mail",
      {
        kind: "CLIENT",
        attributes: {
          "net.peer.name": config.host,
          "net.peer.port": Number(config.port || 465),
        },
      },
      () =>
        runWithTimeout(
          () =>
            transporter.sendMail({
              from: fromHeader,
              replyTo: config.replyTo || config.fromEmail,
              to: recipient,
              subject: cleanSubject,
              text: cleanBody,
            }),
          timeoutMs,
          "Your SMTP server took too long to respond. Check SMTP host/port/TLS and try again.",
        ),
    );
  } catch (error) {
    if (isTimeoutError(error)) {
      throw new ClientIntegrationError(
        "Your SMTP server took too long to respond. Check SMTP host/port/TLS and try again.",
        504,
        "SMTP_TIMEOUT",
      );
    }
    throw error;
  } finally {
    transporter.close?.();
  }

  return {
    messageId: info?.messageId || null,
    from: config.fromEmail,
    to: recipient,
  };
}

module.exports = {
  ClientIntegrationError,
  assertPublicSmtpHost,
  decryptSecret,
  decryptSecretWithMeta,
  encryptSecret,
  normalizeInstagramCookieInput,
  normalizeInstagramHandle,
  normalizeInstagramLoginInput,
  redactEmailIntegration,
  redactInstagramIntegration,
  resolveEncryptionKeyring,
  sendEmailWithClientIntegration,
  validateEmailIntegrationInput,
};
