import { createHash } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { adminServices } from "../../../../../../lib/firebase-admin";
import { resolveApiError } from "../../../../../../lib/api-errors";
import { enforceRateLimit, extractClientIp } from "../../../../../../lib/rate-limit";
import { getOtpSenderConfig } from "../../../../../../lib/otp-sender-config";
import { normalizePhoneToE164 } from "../../../../../../lib/phone-identity";
import { withApiRoute } from "../../../../../../lib/api-route";
import { parseJsonWithSchema, PhoneOtpSchema } from "../../../../../../lib/validation-schemas";
import {
  PHONE_LOGIN_OTP_COOLDOWN_MS,
  PHONE_LOGIN_OTP_TTL_MS,
  generatePhoneLoginOtp,
  hashPhoneLoginOtp,
  sendPhoneLoginOtpSms,
} from "../../../../../../lib/phone-login-otp";

export const runtime = "nodejs";

const PHONE_LOGIN_OTP_COLLECTION = "phone_login_otp_challenges";
const GENERIC_RESPONSE = {
  ok: true,
  message: "If a LeadGlut account is linked to this number, a login code will be sent.",
};

async function handlePost(request: NextRequest) {
  try {
    const parsedBody = await parseJsonWithSchema(request, PhoneOtpSchema, {
      fallbackMessage: "Enter a valid Indian mobile number.",
    });
    if (!parsedBody.ok) return parsedBody.response;
    const phoneE164 = normalizePhoneToE164(parsedBody.data.phoneNumber);
    if (!phoneE164) {
      return NextResponse.json({ error: "Enter a valid 10-digit Indian mobile number." }, { status: 400 });
    }

    const ip = extractClientIp(request.headers);
    const ipRate = enforceRateLimit(`phone-login-otp-send:ip:${ip}`, 20, 60 * 60 * 1000);
    const phoneHash = createHash("sha256").update(phoneE164).digest("hex");
    const phoneRate = enforceRateLimit(`phone-login-otp-send:phone:${phoneHash}`, 5, 24 * 60 * 60 * 1000);
    if (!ipRate.allowed || !phoneRate.allowed) {
      const retryAfter = Math.max(1, ipRate.retryAfter, phoneRate.retryAfter);
      return NextResponse.json(
        {
          error: `Login code requests are limited. Try again in ${Math.ceil(retryAfter / 60)} minute${Math.ceil(retryAfter / 60) === 1 ? "" : "s"}.`,
          code: "PHONE_OTP_RATE_LIMITED",
          retryAfterSec: retryAfter,
        },
        { status: 429, headers: { "Retry-After": String(retryAfter), "Cache-Control": "no-store" } },
      );
    }

    const { auth, db } = adminServices();
    let account;
    try {
      account = await auth.getUserByPhoneNumber(phoneE164);
    } catch (error) {
      if (error && typeof error === "object" && "code" in error && error.code === "auth/user-not-found") {
        return NextResponse.json(GENERIC_RESPONSE, { headers: { "Cache-Control": "no-store" } });
      }
      throw error;
    }
    if (!account.email || !normalizePhoneToE164(account.phoneNumber)) {
      return NextResponse.json(GENERIC_RESPONSE, { headers: { "Cache-Control": "no-store" } });
    }

    const now = new Date();
    const challengeRef = db.collection(PHONE_LOGIN_OTP_COLLECTION).doc(phoneHash);
    const otp = generatePhoneLoginOtp();
    const secret = process.env.PHONE_LOGIN_OTP_SECRET || "";
    const otpHash = hashPhoneLoginOtp({ uid: account.uid, phoneE164, otp, secret });
    const expiresAt = new Date(now.getTime() + PHONE_LOGIN_OTP_TTL_MS);
    const resendAvailableAt = new Date(now.getTime() + PHONE_LOGIN_OTP_COOLDOWN_MS);

    await db.runTransaction(async (transaction) => {
      const existing = await transaction.get(challengeRef);
      const availableValue = existing.exists ? existing.get("resendAvailableAt") : null;
      const availableAt = availableValue instanceof Date
        ? availableValue
        : availableValue?.toDate?.();
      if (availableAt instanceof Date && availableAt.getTime() > now.getTime()) {
        const retryAfter = Math.max(1, Math.ceil((availableAt.getTime() - now.getTime()) / 1000));
        throw Object.assign(new Error(`Please wait ${retryAfter}s before requesting another login code.`), {
          status: 429,
          code: "OTP_COOLDOWN",
        });
      }
      transaction.set(challengeRef, {
        uid: account.uid,
        phoneE164,
        otpHash,
        attempts: 0,
        maxAttempts: 5,
        expiresAt,
        resendAvailableAt,
        usedAt: null,
        createdAt: now,
        updatedAt: now,
      });
    });

    try {
      const senderCfg = await getOtpSenderConfig({ db }).catch(() => ({ otpSenderUid: "" }));
      await sendPhoneLoginOtpSms({
        to: phoneE164,
        otp,
        ...(senderCfg.otpSenderUid ? { senderUid: senderCfg.otpSenderUid } : {}),
      });
    } catch (error) {
      await challengeRef.set(
        { usedAt: new Date(), invalidatedReason: "delivery_failed", updatedAt: new Date() },
        { merge: true },
      );
      throw error;
    }

    return NextResponse.json(GENERIC_RESPONSE, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    const resolved = resolveApiError(error, "Could not send the mobile login code.", 503);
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

export const POST = withApiRoute("/api/auth/phone/login/send", handlePost);
