import { NextRequest, NextResponse } from "next/server";
import { requireUser } from "../../../../../../lib/api-auth";
import {
  isFirestoreQuotaOpen,
  isQuotaExceededError,
  resolveApiError,
  runFirestoreWithGuard,
} from "../../../../../../lib/api-errors";
import { withApiRoute } from "../../../../../../lib/api-route";
import { recordAuditEvent } from "../../../../../../lib/audit-log";
import { adminServices } from "../../../../../../lib/firebase-admin";
import { enforceFirestoreRateLimit } from "../../../../../../lib/firestore-rate-limit";
import { getOtpSenderConfig } from "../../../../../../lib/otp-sender-config";
import { normalizePhoneToE164 } from "../../../../../../lib/phone-identity";
import { sendPhoneLoginOtpSms } from "../../../../../../lib/phone-login-otp";
import {
  issuePhoneVerifyOtpChallenge,
  PHONE_VERIFY_OTP_COOLDOWN_MS,
  PHONE_VERIFY_OTP_TTL_MS,
  rollbackUnsentPhoneVerifyOtpChallenge,
} from "../../../../../../lib/phone-verification-otp-store";
import { enforceRateLimit, extractClientIp } from "../../../../../../lib/rate-limit";
import { logger } from "../../../../../../lib/structured-logger";
import { parseJsonWithSchema, PhoneOtpSchema } from "../../../../../../lib/validation-schemas";
import {
  findMongoWalletAccountByPhone,
  loadMongoWalletAccountForPhoneVerification,
} from "../../../../../../lib/wallet-mongo";
import { findVerifiedPhoneOwner, hashValue } from "../../../../../../lib/whatsapp-phone-verification";

export const runtime = "nodejs";

async function enforceSendWindow(db: ReturnType<typeof adminServices>["db"], key: string, maxRequests: number, windowMs: number) {
  const memRate = enforceRateLimit(key, maxRequests, windowMs);
  if (!memRate.allowed) return memRate;
  if (!isFirestoreQuotaOpen()) {
    try {
      return await enforceFirestoreRateLimit(db, key, maxRequests, windowMs);
    } catch (error) {
      if (!isQuotaExceededError(error)) {
        logger.warn("phone_verify_otp.rate_limit_fallback", { error });
      }
    }
  }
  return memRate;
}

async function handlePost(request: NextRequest) {
  try {
    const user = await requireUser(request, { allowQuotaFallback: true });
    const parsedBody = await parseJsonWithSchema(request, PhoneOtpSchema, {
      fallbackMessage: "Enter a valid Indian mobile number.",
    });
    if (!parsedBody.ok) return parsedBody.response;

    const phoneE164 = normalizePhoneToE164(String(parsedBody.data.phoneNumber));
    if (!phoneE164) {
      return NextResponse.json(
        { error: "Enter a valid 10-digit Indian mobile number." },
        { status: 400, headers: { "Cache-Control": "no-store" } },
      );
    }

    const { auth, db } = adminServices();
    const ip = extractClientIp(request.headers);
    const ipHash = hashValue(ip);

    const [userHour, ipHour] = await Promise.all([
      enforceSendWindow(db, `phone-verify-otp:user-hour:${user.uid}`, 5, 60 * 60 * 1000),
      enforceSendWindow(db, `phone-verify-otp:ip-hour:${ipHash}`, 5, 60 * 60 * 1000),
    ]);
    if (!userHour.allowed || !ipHour.allowed) {
      const retryAfterSec = Math.max(1, userHour.retryAfter || 0, ipHour.retryAfter || 0);
      return NextResponse.json(
        {
          error: `OTP requests are limited. Try again in ${Math.ceil(retryAfterSec / 60)} minute${Math.ceil(retryAfterSec / 60) === 1 ? "" : "s"}.`,
          code: "PHONE_OTP_RATE_LIMITED",
          retryAfterSec,
        },
        { status: 429, headers: { "Retry-After": String(retryAfterSec), "Cache-Control": "no-store" } },
      );
    }

    const [mongoAccount, mongoPhoneOwner, profile, existingOwner, senderConfig] = await Promise.all([
      loadMongoWalletAccountForPhoneVerification(user.uid),
      findMongoWalletAccountByPhone(phoneE164, user.uid),
      !isFirestoreQuotaOpen()
        ? runFirestoreWithGuard(() => db.collection("users").doc(user.uid).get(), 3000)
            .then((snap) => (snap.data() || {}) as Record<string, unknown>)
            .catch((error) => {
              if (!isQuotaExceededError(error)) throw error;
              return {} as Record<string, unknown>;
            })
        : Promise.resolve({} as Record<string, unknown>),
      findVerifiedPhoneOwner({ db, auth, userId: user.uid, phone: phoneE164 }),
      getOtpSenderConfig({ db }),
    ]);

    const mongoPhoneOwnerId = String(mongoPhoneOwner?.uid || mongoPhoneOwner?._id || "");
    if (mongoPhoneOwnerId && mongoPhoneOwnerId !== user.uid) {
      return NextResponse.json(
        { error: "This phone number is already verified on another account.", status: "duplicate_phone" },
        { status: 409, headers: { "Cache-Control": "no-store" } },
      );
    }
    const mongoPhone =
      normalizePhoneToE164(mongoAccount?.verifiedPhone) ||
      (mongoAccount?.phoneVerified === true ? normalizePhoneToE164(mongoAccount?.phoneE164) : null);
    if (mongoPhone && mongoPhone !== phoneE164) {
      return NextResponse.json(
        { error: "A verified phone number cannot be changed.", status: "duplicate_phone" },
        { status: 409, headers: { "Cache-Control": "no-store" } },
      );
    }

    if (existingOwner && existingOwner !== user.uid) {
      return NextResponse.json(
        { error: "This phone number is already verified on another account.", status: "duplicate_phone" },
        { status: 409, headers: { "Cache-Control": "no-store" } },
      );
    }

    const existingPhone =
      normalizePhoneToE164(profile.verifiedPhone) ||
      (profile.phoneVerified === true ? normalizePhoneToE164(profile.phoneE164) : null);
    if (existingPhone && existingPhone !== phoneE164) {
      return NextResponse.json(
        { error: "A verified phone number cannot be changed.", status: "duplicate_phone" },
        { status: 409, headers: { "Cache-Control": "no-store" } },
      );
    }
    if (existingPhone === phoneE164 || mongoPhone === phoneE164) {
      return NextResponse.json({ ok: true, alreadyVerified: true }, { headers: { "Cache-Control": "no-store" } });
    }

    const workerUrl = (process.env.WHATSAPP_SERVER_URL || process.env.INSTAGRAM_SERVER_URL || "").trim();
    const workerKey = (process.env.WHATSAPP_SERVER_API_KEY || "").trim();
    if (!senderConfig.otpSenderUid || !workerUrl || !workerKey) {
      return NextResponse.json(
        { error: "SMS verification is temporarily unavailable. Please try again later.", code: "SMS_SENDER_NOT_CONFIGURED" },
        { status: 503, headers: { "Cache-Control": "no-store" } },
      );
    }

    const challenge = await issuePhoneVerifyOtpChallenge({
      db,
      uid: user.uid,
      phoneE164,
      now: new Date(),
    });

    const dispatchStartedAt = Date.now();
    // Background SMS dispatch so UI stays snappy and worker internals never leak to browser responses
    void sendPhoneLoginOtpSms({
      to: phoneE164,
      otp: challenge.otp,
      senderUid: senderConfig.otpSenderUid,
      purpose: "verify",
    })
      .then(() =>
        recordAuditEvent({
          actorUid: user.uid,
          actorRole: "user",
          action: "auth.phone_verify_otp_sent",
          targetType: "user",
          targetId: user.uid,
          ip,
          details: {
            phoneTail: phoneE164.slice(-4),
            senderSource: senderConfig.source,
            dispatchMs: Date.now() - dispatchStartedAt,
          },
        }).catch(() => undefined),
      )
      .catch(async (dispatchError) => {
        logger.warn("phone_verify_otp.background_dispatch_failed", {
          uid: user.uid,
          status: (dispatchError as { status?: number })?.status || 503,
          code: (dispatchError as { code?: string })?.code || "SMS_DELIVERY_FAILED",
        });
        await rollbackUnsentPhoneVerifyOtpChallenge({ db, challengeId: challenge.challengeId }).catch(() => undefined);
      });

    return NextResponse.json(
      {
        ok: true,
        cooldownSeconds: Math.round(PHONE_VERIFY_OTP_COOLDOWN_MS / 1000),
        expiresInSeconds: Math.round(PHONE_VERIFY_OTP_TTL_MS / 1000),
      },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    const resolved = resolveApiError(error, "Could not send verification OTP.", 503);
    const retryAfterSec =
      error && typeof error === "object" && "retryAfterSec" in error
        ? Number((error as { retryAfterSec?: number }).retryAfterSec || 0)
        : 0;
    const headers: Record<string, string> = { "Cache-Control": "no-store" };
    if (retryAfterSec > 0) headers["Retry-After"] = String(retryAfterSec);
    return NextResponse.json(
      {
        error: resolved.error,
        ...(resolved.code ? { code: resolved.code } : {}),
        ...(retryAfterSec > 0 ? { retryAfterSec } : {}),
      },
      { status: resolved.status, headers },
    );
  }
}

export const POST = withApiRoute("/api/verify/phone/otp/send", handlePost);
