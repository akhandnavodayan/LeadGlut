import { NextRequest, NextResponse } from "next/server";
import { requireUser } from "../../../../../lib/api-auth";
import { isQuotaExceededError, resolveApiError } from "../../../../../lib/api-errors";
import { withApiRoute } from "../../../../../lib/api-route";
import { recordAuditEvent } from "../../../../../lib/audit-log";
import { assessBotRequest } from "../../../../../lib/bot-guard";
import {
  issueEmailOtpChallenge,
  rollbackUnsentEmailOtpChallenge,
} from "../../../../../lib/email-otp-store";
import { adminServices } from "../../../../../lib/firebase-admin";
import { enforceFirestoreRateLimit } from "../../../../../lib/firestore-rate-limit";
import {
  assertSmtpConfigured,
  buildBrandedEmailOtpTemplate,
  MailerError,
  sendSmtpMail,
} from "../../../../../lib/mailer";
import { enforceRateLimit, extractClientIp } from "../../../../../lib/rate-limit";
import { logger } from "../../../../../lib/structured-logger";
import { EmailOtpSendSchema, parseJsonWithSchema } from "../../../../../lib/validation-schemas";

export const runtime = "nodejs";

async function enforceHourlyLimit(
  db: ReturnType<typeof adminServices>["db"],
  key: string,
  limit: number,
) {
  const memRate = enforceRateLimit(key, limit, 60 * 60 * 1000);
  if (!memRate.allowed) return memRate;
  try {
    return await enforceFirestoreRateLimit(db, key, limit, 60 * 60 * 1000);
  } catch (error) {
    if (!isQuotaExceededError(error)) {
      logger.warn("email_otp.rate_limit_fallback", { error });
    }
    return memRate;
  }
}

async function handlePost(request: NextRequest) {
  try {
    const user = await requireUser(request, {
      allowQuotaFallback: true,
      skipTwoFactorCheck: true,
    });
    const parsedBody = await parseJsonWithSchema(request, EmailOtpSendSchema, {
      fallbackMessage: "Invalid verification code request.",
    });
    if (!parsedBody.ok) return parsedBody.response;

    const ip = extractClientIp(request.headers);
    const botCheck = assessBotRequest({
      ip,
      routeKey: "email-otp-send",
      honeypot: parsedBody.data?._hp,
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

    const email = String(user.email || "").trim().toLowerCase();
    if (!email) {
      return NextResponse.json(
        { error: "A valid account email address is required.", code: "INVALID_EMAIL" },
        { status: 400, headers: { "Cache-Control": "no-store" } },
      );
    }
    if (user.email_verified === true) {
      return NextResponse.json(
        {
          ok: true,
          alreadyVerified: true,
          emailVerified: true,
          email,
          message: "Your email is already verified.",
        },
        { headers: { "Cache-Control": "no-store" } },
      );
    }

    // Fail cleanly with 503 EMAIL_NOT_CONFIGURED before consuming user/IP quota or issuing challenges.
    assertSmtpConfigured();

    const { db } = adminServices();
    const [ipRate, userRate] = await Promise.all([
      enforceHourlyLimit(db, `email-otp-send-ip:${ip}`, 5),
      enforceHourlyLimit(db, `email-otp-send-uid:${user.uid}`, 5),
    ]);
    if (!ipRate.allowed || !userRate.allowed) {
      const retryAfter = Math.max(ipRate.retryAfter || 0, userRate.retryAfter || 0, 60);
      return NextResponse.json(
        {
          error: "Too many verification code requests. Please try again later.",
          code: "EMAIL_OTP_RATE_LIMITED",
          retryAfterSec: retryAfter,
        },
        { status: 429, headers: { "Retry-After": String(retryAfter), "Cache-Control": "no-store" } },
      );
    }

    const challenge = await issueEmailOtpChallenge({
      db,
      uid: user.uid,
      email,
      now: new Date(),
    });

    const template = buildBrandedEmailOtpTemplate({ otp: challenge.otp, expiresMinutes: 10 });
    try {
      await sendSmtpMail({
        to: email,
        subject: template.subject,
        text: template.text,
        html: template.html,
      });
    } catch (sendError) {
      await rollbackUnsentEmailOtpChallenge({ db, challengeId: challenge.challengeId });
      throw sendError;
    }

    await recordAuditEvent({
      actorUid: user.uid,
      actorRole: "user",
      action: "auth.email_otp_sent",
      targetType: "user",
      targetId: user.uid,
      ip,
      details: { expiresAt: challenge.expiresAt.toISOString() },
    }).catch(() => undefined);

    return NextResponse.json(
      {
        ok: true,
        sent: true,
        email,
        expiresInSec: 600,
        resendCooldownSec: 60,
        resendAvailableAt: challenge.resendAvailableAt.toISOString(),
      },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    if (error instanceof MailerError) {
      return NextResponse.json(
        { error: error.message, code: error.code },
        { status: error.status, headers: { "Cache-Control": "no-store" } },
      );
    }
    const resolved = resolveApiError(error, "Could not send verification code.", 500);
    const retryAfterSec =
      error && typeof error === "object" && "retryAfterSec" in error
        ? Number((error as { retryAfterSec?: number }).retryAfterSec || 0)
        : 0;
    return NextResponse.json(
      {
        error: resolved.error,
        ...(resolved.code ? { code: resolved.code } : {}),
        ...(retryAfterSec > 0 ? { retryAfterSec } : {}),
      },
      {
        status: resolved.status,
        headers: {
          ...(retryAfterSec > 0 ? { "Retry-After": String(retryAfterSec) } : {}),
          "Cache-Control": "no-store",
        },
      },
    );
  }
}

export const POST = withApiRoute("/api/auth/email-otp/send", handlePost);
