"use strict";

const nodemailer = require("nodemailer");
const { escapeHtml } = require("./html-escape");
const { isTimeoutError, runWithTimeout } = require("./timeout");

class MailerError extends Error {
  constructor(message, status = 500, code = "EMAIL_SEND_FAILED") {
    super(message);
    this.name = "MailerError";
    this.status = status;
    this.code = code;
  }
}

function resolveSmtpConfig(env = process.env) {
  const host = String(env.SMTP_HOST || env.ZOHO_SMTP_HOST || "smtp.zoho.in").trim() || "smtp.zoho.in";
  const rawPort = String(env.SMTP_PORT || env.ZOHO_SMTP_PORT || "465").trim();
  const parsedPort = Number(rawPort);
  const port = Number.isInteger(parsedPort) && parsedPort > 0 && parsedPort <= 65535 ? parsedPort : 465;
  const secure =
    env.ZOHO_SMTP_SECURE !== undefined && env.ZOHO_SMTP_SECURE !== ""
      ? String(env.ZOHO_SMTP_SECURE).trim().toLowerCase() === "true"
      : port === 465;
  const user = String(env.SMTP_USER || env.ZOHO_SMTP_USER || "").trim();
  const pass = String(env.SMTP_PASS || env.ZOHO_APP_PASSWORD || "").trim();
  const rawFrom = String(env.EMAIL_FROM || env.AUTH_EMAIL_FROM || "").trim();
  const from = rawFrom || (user ? `LeadGlut <${user}>` : "");
  const configured = Boolean(host && user && pass && from);

  return {
    host,
    port,
    secure,
    user,
    pass,
    from,
    configured,
  };
}

function assertSmtpConfigured(env = process.env) {
  const cfg = resolveSmtpConfig(env);
  if (!cfg.configured) {
    throw new MailerError(
      "Email verification delivery is not configured on the server.",
      503,
      "EMAIL_NOT_CONFIGURED",
    );
  }
  return cfg;
}

function buildBrandedEmailOtpTemplate({ otp, expiresMinutes = 10 } = {}) {
  const cleanOtp = String(otp || "").trim();
  const safeOtp = escapeHtml(cleanOtp);
  const ttlMinutes = Math.max(1, Math.round(Number(expiresMinutes) || 10));
  const subject = `Your LeadGlut verification code: ${cleanOtp}`;

  const text = [
    "LeadGlut Email Verification",
    "",
    `Your 6-digit verification code is: ${cleanOtp}`,
    "",
    `Valid for ${ttlMinutes} minutes. Never share this code with anyone.`,
    "",
    "If you did not try to verify your LeadGlut account, you can safely ignore this email.",
  ].join("\n");

  const html = `<!doctype html>
<html lang="en">
<head><meta charset="utf-8" /><meta name="viewport" content="width=device-width,initial-scale=1" /></head>
<body style="margin:0;padding:24px 14px;background-color:#f4f7f4;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#17211d;">
  <div style="max-width:480px;margin:0 auto;padding:28px 26px;background-color:#ffffff;border:1px solid #dbe4dc;border-radius:16px;">
    <div style="margin:0 0 18px;">
      <img src="https://leadglut.in/logo.png" alt="LeadGlut" width="30" height="30" style="display:inline-block;vertical-align:middle;border-radius:8px;margin-right:9px;" />
      <span style="font-size:20px;font-weight:800;letter-spacing:-0.4px;color:#17211d;vertical-align:middle;">LeadGlut</span>
    </div>
    <h1 style="margin:0 0 10px;font-size:20px;line-height:1.3;color:#17211d;">Verify your email address</h1>
    <p style="margin:0 0 20px;font-size:14px;line-height:1.6;color:#4a5a50;">
      Enter the 6-digit code below in LeadGlut to confirm your email and finish setting up your workspace.
    </p>
    <table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="margin:0 0 18px;border-collapse:collapse;">
      <tr>
        <td align="center" style="padding:18px 12px;border-radius:12px;background-color:#f2f8f1;border:1px solid #c5dec2;text-align:center;">
          <table role="presentation" cellpadding="0" cellspacing="0" border="0" align="center" style="margin:0 auto;border-collapse:collapse;">
            <tr>
              <td align="center" style="white-space:nowrap;word-break:keep-all;overflow-wrap:normal;font-family:'SF Mono',ui-monospace,SFMono-Regular,Menlo,Monaco,Consolas,monospace;font-size:28px;font-weight:800;letter-spacing:6px;line-height:1.2;color:#16241b;padding:0;mso-line-height-rule:exactly;" aria-label="${safeOtp}">${safeOtp}</td>
            </tr>
          </table>
          <div style="margin-top:10px;font-size:12px;font-weight:600;color:#2f6338;">
            Valid for ${ttlMinutes} minutes &bull; Never share this code
          </div>
        </td>
      </tr>
    </table>
    <p style="margin:0;font-size:12.5px;line-height:1.55;color:#627167;">
      If you didn&apos;t request this verification code on <a href="https://leadglut.in" style="color:#2f6338;text-decoration:none;">leadglut.in</a>, you can safely ignore this message.
    </p>
  </div>
</body>
</html>`;

  return { subject, text, html };
}

async function sendSmtpMail({
  to,
  subject,
  text,
  html,
  env = process.env,
  transportFactory = null,
}) {
  const cfg = assertSmtpConfigured(env);
  const createTransport =
    typeof transportFactory === "function"
      ? transportFactory
      : (opts) => nodemailer.createTransport(opts);

  const transporter = createTransport({
    host: cfg.host,
    port: cfg.port,
    secure: cfg.secure,
    auth: { user: cfg.user, pass: cfg.pass },
    connectionTimeout: 10_000,
    greetingTimeout: 10_000,
    socketTimeout: 15_000,
  });

  try {
    return await runWithTimeout(
      () =>
        transporter.sendMail({
          from: cfg.from,
          to,
          subject,
          text,
          html,
        }),
      18_000,
      "Email delivery timed out. Please try again later.",
    );
  } catch (error) {
    if (error instanceof MailerError) throw error;
    if (isTimeoutError(error)) {
      throw new MailerError(
        "Email delivery timed out. Please try again later.",
        504,
        "GATEWAY_TIMEOUT",
      );
    }
    throw new MailerError(
      "Could not send verification email right now. Please try again shortly.",
      502,
      "EMAIL_DELIVERY_FAILED",
    );
  } finally {
    transporter.close?.();
  }
}

module.exports = {
  MailerError,
  assertSmtpConfigured,
  buildBrandedEmailOtpTemplate,
  resolveSmtpConfig,
  sendSmtpMail,
};
