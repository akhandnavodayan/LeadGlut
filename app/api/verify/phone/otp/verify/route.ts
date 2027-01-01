import { NextRequest, NextResponse } from "next/server";
import { invalidateUserAccessCache, requireUser } from "../../../../../../lib/api-auth";
import { isFirestoreQuotaOpen, isQuotaExceededError, resolveApiError } from "../../../../../../lib/api-errors";
import { withApiRoute } from "../../../../../../lib/api-route";
import { recordAuditEvent } from "../../../../../../lib/audit-log";
import { adminServices } from "../../../../../../lib/firebase-admin";
import { enforceFirestoreRateLimit } from "../../../../../../lib/firestore-rate-limit";
import { normalizePhoneToE164 } from "../../../../../../lib/phone-identity";
import { verifyPhoneVerifyOtpChallenge } from "../../../../../../lib/phone-verification-otp-store";
import { enforceRateLimit, extractClientIp } from "../../../../../../lib/rate-limit";
import { logger } from "../../../../../../lib/structured-logger";
import { parseJsonWithSchema, PhoneLoginOtpVerifySchema } from "../../../../../../lib/validation-schemas";
import { hashValue } from "../../../../../../lib/whatsapp-phone-verification";

export const runtime = "nodejs";

async function enforceVerifyWindow(db: ReturnType<typeof adminServices>["db"], key: string, maxRequests: number) {
  const memRate = enforceRateLimit(key, maxRequests, 60 * 60 * 1000);
  if (!memRate.allowed) return memRate;
  if (!isFirestoreQuotaOpen()) {
    try {
      return await enforceFirestoreRateLimit(db, key, maxRequests, 60 * 60 * 1000);
    } catch (error) {
      if (!isQuotaExceededError(error)) {
        logger.warn("phone_verify_otp.verify_rate_limit_fallback", { error });
      }
    }
  }
  return memRate;
}

async function handlePost(request: NextRequest) {
  try {
    const user = await requireUser(request, { allowQuotaFallback: true });
    const parsedBody = await parseJsonWithSchema(request, PhoneLoginOtpVerifySchema, {
      fallbackMessage: "Enter your mobile number and 6-digit OTP.",
    });
    if (!parsedBody.ok) return parsedBody.response;

    const phoneE164 = normalizePhoneToE164(parsedBody.data.phoneNumber);
    if (!phoneE164) {
      return NextResponse.json(
        { error: "Enter a valid 10-digit Indian mobile number." },
        { status: 400, headers: { "Cache-Control": "no-store" } },
      );
    }

    const { auth, db } = adminServices();
    const ip = extractClientIp(request.headers);
    const ipHash = hashValue(ip);
    const [ipRate, userRate] = await Promise.all([
      enforceVerifyWindow(db, `phone-verify-otp-verify:ip:${ipHash}`, 25),
      enforceVerifyWindow(db, `phone-verify-otp-verify:user:${user.uid}`, 15),
    ]);
    if (!ipRate.allowed || !userRate.allowed) {
      const retryAfterSec = Math.max(1, ipRate.retryAfter || 0, userRate.retryAfter || 0);
      return NextResponse.json(
        {
          error: "Too many OTP verification attempts. Please try again shortly.",
          code: "PHONE_OTP_RATE_LIMITED",
          retryAfterSec,
        },
        { status: 429, headers: { "Retry-After": String(retryAfterSec), "Cache-Control": "no-store" } },
      );
    }

    const result = await verifyPhoneVerifyOtpChallenge({
      db,
      auth,
      uid: user.uid,
      phoneE164,
      code: parsedBody.data.code,
      now: new Date(),
    });
    invalidateUserAccessCache(user.uid);

    await recordAuditEvent({
      actorUid: user.uid,
      actorRole: "user",
      action: "auth.phone_otp_verified",
      targetType: "user",
      targetId: user.uid,
      ip,
      details: { phoneTail: result.phoneE164.slice(-4) },
    }).catch(() => undefined);

    return NextResponse.json(
      { ok: true, phoneVerified: true },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    const resolved = resolveApiError(error, "Could not verify mobile OTP.", 400);
    return NextResponse.json(
      { error: resolved.error, ...(resolved.code ? { code: resolved.code } : {}) },
      { status: resolved.status, headers: { "Cache-Control": "no-store" } },
    );
  }
}

export const POST = withApiRoute("/api/verify/phone/otp/verify", handlePost);
