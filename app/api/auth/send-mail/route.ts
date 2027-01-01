import { NextRequest, NextResponse } from "next/server";
import nodemailer from "nodemailer";
import { adminServices } from "../../../../lib/firebase-admin";
import { isQuotaExceededError } from "../../../../lib/api-errors";
import { enforceFirestoreRateLimit } from "../../../../lib/firestore-rate-limit";
import { enforceRateLimit, extractClientIp } from "../../../../lib/rate-limit";
import { assessBotRequest } from "../../../../lib/bot-guard";
import { isTimeoutError, runWithTimeout } from "../../../../lib/timeout";
import { escapeHtml, safeHttpUrl } from "../../../../lib/html-escape";
import { logger } from "../../../../lib/structured-logger";
import { withApiRoute } from "../../../../lib/api-route";
import { parseJsonWithSchema, SendMailSchema } from "../../../../lib/validation-schemas";

export const runtime = "nodejs";

const sender =
  process.env.EMAIL_FROM ||
  process.env.AUTH_EMAIL_FROM ||
  process.env.SMTP_USER ||
  process.env.ZOHO_SMTP_USER ||
  "LeadGlut <noreply@leadglut.in>";
const genericMessage =
  "If an account exists for that email, the requested message is on its way. Check your inbox and spam folder.";

const MIN_AUTH_MAIL_FLOOR_MS = 450;

async function waitForFloor(startedAtMs: number, floorMs = MIN_AUTH_MAIL_FLOOR_MS) {
  const remaining = floorMs - (Date.now() - startedAtMs);
  if (remaining > 0) {
    await new Promise((resolve) => setTimeout(resolve, remaining));
  }
}

async function handlePost(request: NextRequest) {
  const startedAtMs = Date.now();
  const ip = extractClientIp(request.headers);
  const rate = enforceRateLimit(`auth-mail:${ip}`, 5, 60 * 60 * 1000);
  if (!rate.allowed) {
    return NextResponse.json(
      { error: "Too many email requests. Please try again later." },
      {
        status: 429,
        headers: { "Retry-After": String(rate.retryAfter) },
      },
    );
  }
  try {
    const durableRate = await enforceFirestoreRateLimit(adminServices().db, `auth-mail:${ip}`, 5, 60 * 60 * 1000);
    if (!durableRate.allowed) {
      return NextResponse.json(
        { error: "Too many email requests. Please try again later." },
        { status: 429, headers: { "Retry-After": String(durableRate.retryAfter) } },
      );
    }
  } catch (error) {
    if (!isQuotaExceededError(error)) {
      logger.warn("auth_mail.durable_rate_limit_fallback", { error });
    }
  }

  const parsedMailBody = await parseJsonWithSchema(request, SendMailSchema, {
    fallbackMessage: "A valid email address and message type are required.",
  });
  if (!parsedMailBody.ok) return parsedMailBody.response;
  const { email, type, _hp } = parsedMailBody.data;
  const botCheck = assessBotRequest({
    ip,
    routeKey: "auth-mail",
    honeypot: _hp,
  });
  if (!botCheck.allowed) {
    return NextResponse.json(
      { error: botCheck.message, code: "BOT_GUARD_BLOCKED" },
      {
        status: botCheck.status,
        headers: { "Retry-After": String(botCheck.retryAfter), "Cache-Control": "no-store" },
      },
    );
  }

  const password = (process.env.SMTP_PASS || process.env.ZOHO_APP_PASSWORD || "").trim();
  const smtpUser = (process.env.SMTP_USER || process.env.ZOHO_SMTP_USER || sender).trim();
  if (!password) {
    logger.error("auth_mail.missing_smtp_password");
    return NextResponse.json(
      { error: "Email delivery is temporarily unavailable. Please try again later.", code: "EMAIL_NOT_CONFIGURED" },
      { status: 503 },
    );
  }

  try {
    const auth = adminServices().auth;
    const firebaseLink = await runWithTimeout(
      () =>
        type === "reset"
          ? auth.generatePasswordResetLink(email)
          : auth.generateEmailVerificationLink(email),
      8000,
      "Authentication link generation timed out. Please try again later.",
    );
    const fallbackOrigin = (process.env.APP_URL || process.env.NEXT_PUBLIC_APP_URL || "https://leadglut.in").replace(/\/+$/, "");
    const actionLink =
      type === "reset"
        ? firebaseLink.replace(
            "https://leadglut.firebaseapp.com/__/auth/action",
            `${fallbackOrigin}/reset-password`,
          )
        : firebaseLink;

    const safeActionLink = escapeHtml(safeHttpUrl(actionLink, { fallback: fallbackOrigin }));
    const isReset = type === "reset";
    const subject = isReset
      ? "🔐 Reset your LeadGlut password"
      : "✅ Verify your LeadGlut email";
    const buttonLabel = isReset ? "Reset Password" : "Verify Email";
    const actionDescription = isReset
      ? "We received a request to reset your password. Use the button below to choose a new one."
      : "Thanks for creating a LeadGlut account. Verify your email address using the button below.";
    const ignoreDescription = isReset
      ? "If you didn't ask to reset your password, you can safely ignore this email."
      : "If you didn't create a LeadGlut account, you can safely ignore this email.";

    const smtpPort = Number(process.env.SMTP_PORT || process.env.ZOHO_SMTP_PORT || 465);
    const smtpSecure = process.env.ZOHO_SMTP_SECURE === undefined
      ? smtpPort === 465
      : process.env.ZOHO_SMTP_SECURE === "true";
    const transporter = nodemailer.createTransport({
      host: process.env.SMTP_HOST || process.env.ZOHO_SMTP_HOST || "smtp.zoho.in",
      port: smtpPort,
      secure: smtpSecure,
      auth: { user: smtpUser, pass: password },
      connectionTimeout: 10_000,
      greetingTimeout: 10_000,
      socketTimeout: 15_000,
    });

    try {
      await runWithTimeout(
        () =>
          transporter.sendMail({
            from: sender.includes("<") ? sender : `"LeadGlut" <${sender}>`,
            to: email,
            subject,
            text: `Hello,\n\n${actionDescription}\n\nIf the button isn't available, open this email in an HTML-capable email client. ${ignoreDescription}`,
            html: `<div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; max-width: 500px; margin: 0 auto; padding: 30px; border: 1px solid #eaeaea; border-radius: 12px; background-color: #ffffff;">
  <div style="margin: 0 0 20px;">
    <img src="https://leadglut.in/logo.png" alt="LeadGlut" width="28" height="28" style="display:inline-block;vertical-align:middle;border-radius:7px;margin-right:8px;" />
    <span style="color: #0f172a; font-size: 20px; font-weight: 800; letter-spacing: -0.5px; vertical-align: middle;">leadglut</span>
  </div>
  <p style="color: #333333; font-size: 16px; line-height: 1.6; margin: 0 0 24px;">Hello,<br><br>${actionDescription}</p>
  <a href="${safeActionLink}" style="display: inline-block; background-color: #1a1a1a; color: #ffffff; padding: 14px 28px; text-decoration: none; font-size: 15px; font-weight: 600; border-radius: 8px; margin-bottom: 24px;">${buttonLabel}</a>
  <p style="color: #666666; font-size: 14px; line-height: 1.5; margin: 0;">${ignoreDescription}</p>
</div>`,
          }),
        18_000,
        "Email delivery timed out. Please try again later.",
      );
    } finally {
      transporter.close?.();
    }

    await waitForFloor(startedAtMs);
    return NextResponse.json({ message: genericMessage });
  } catch (error) {
    if (
      error &&
      typeof error === "object" &&
      "code" in error &&
      (error.code === "auth/user-not-found" || error.code === "auth/invalid-email")
    ) {
      await waitForFloor(startedAtMs);
      return NextResponse.json({ message: genericMessage });
    }

    if (isTimeoutError(error)) {
      return NextResponse.json(
        { error: "Email delivery timed out. Please try again later.", code: "GATEWAY_TIMEOUT" },
        { status: 504 },
      );
    }

    logger.error("auth_mail.send_failed", { error });
    return NextResponse.json(
      { error: "The email could not be sent. Please try again later." },
      { status: 500 },
    );
  }
}

export const POST = withApiRoute("/api/auth/send-mail", handlePost);
