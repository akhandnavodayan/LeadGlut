import { NextRequest, NextResponse } from "next/server";
import { invalidateUserAccessCache, requireUser } from "../../../../../lib/api-auth";
import { isQuotaExceededError, resolveApiError } from "../../../../../lib/api-errors";
import { withApiRoute } from "../../../../../lib/api-route";
import { recordAuditEvent } from "../../../../../lib/audit-log";
import { verifyEmailOtpChallenge } from "../../../../../lib/email-otp-store";
import { adminServices } from "../../../../../lib/firebase-admin";
import { enforceFirestoreRateLimit } from "../../../../../lib/firestore-rate-limit";
import { enforceRateLimit, extractClientIp } from "../../../../../lib/rate-limit";
import { logger } from "../../../../../lib/structured-logger";
import { EmailOtpVerifySchema, parseJsonWithSchema } from "../../../../../lib/validation-schemas";

export const runtime = "nodejs";

async function enforceVerifyWindow(
  db: ReturnType<typeof adminServices>["db"],
  key: string,
  limit: number,
) {
  const memRate = enforceRateLimit(key, limit, 15 * 60 * 1000);
  if (!memRate.allowed) return memRate;
  try {
    return await enforceFirestoreRateLimit(db, key, limit, 15 * 60 * 1000);
  } catch (error) {
    if (!isQuotaExceededError(error)) {
      logger.warn("email_otp.verify_rate_limit_fallback", { error });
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
    const parsedBody = await parseJsonWithSchema(request, EmailOtpVerifySchema, {
      fallbackMessage: "Enter your 6-digit verification code.",
    });
    if (!parsedBody.ok) return parsedBody.response;

    const ip = extractClientIp(request.headers);
    const { auth, db } = adminServices();
    const [ipRate, userRate] = await Promise.all([
      enforceVerifyWindow(db, `email-otp-verify-ip:${ip}`, 25),
      enforceVerifyWindow(db, `email-otp-verify-uid:${user.uid}`, 15),
    ]);
    if (!ipRate.allowed || !userRate.allowed) {
      const retryAfter = Math.max(ipRate.retryAfter || 0, userRate.retryAfter || 0, 60);
      return NextResponse.json(
        {
          error: "Too many verification attempts. Request a new code shortly.",
          code: "EMAIL_OTP_RATE_LIMITED",
          retryAfterSec: retryAfter,
        },
        { status: 429, headers: { "Retry-After": String(retryAfter), "Cache-Control": "no-store" } },
      );
    }

    const email = String(user.email || "").trim().toLowerCase();
    const verified = await verifyEmailOtpChallenge({
      db,
      auth,
      uid: user.uid,
      email,
      code: parsedBody.data.code,
      invalidateAccessCache: invalidateUserAccessCache,
      now: new Date(),
    });

    await recordAuditEvent({
      actorUid: user.uid,
      actorRole: "user",
      action: "auth.email_otp_verified",
      targetType: "user",
      targetId: user.uid,
      ip,
      details: { email: verified.email },
    }).catch(() => undefined);

    return NextResponse.json(
      {
        ok: true,
        emailVerified: true,
        email: verified.email,
        message: "Email verified successfully.",
      },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    const resolved = resolveApiError(error, "Could not verify email code.", 400);
    return NextResponse.json(
      { error: resolved.error, ...(resolved.code ? { code: resolved.code } : {}) },
      { status: resolved.status, headers: { "Cache-Control": "no-store" } },
    );
  }
}

export const POST = withApiRoute("/api/auth/email-otp/verify", handlePost);
