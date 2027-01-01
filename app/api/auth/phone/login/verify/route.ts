import { createHash } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { adminServices } from "../../../../../../lib/firebase-admin";
import { isFirestoreQuotaOpen, resolveApiError, runFirestoreWithGuard } from "../../../../../../lib/api-errors";
import { canonicalEmail } from "../../../../../../lib/email-identity";
import { enforceRateLimit, extractClientIp } from "../../../../../../lib/rate-limit";
import { normalizePhoneToE164 } from "../../../../../../lib/phone-identity";
import { syncWalletAccountToMongo } from "../../../../../../lib/wallet-mongo";
import { withApiRoute } from "../../../../../../lib/api-route";
import { parseJsonWithSchema, PhoneLoginOtpVerifySchema } from "../../../../../../lib/validation-schemas";
import {
  PHONE_LOGIN_OTP_MAX_ATTEMPTS,
  comparePhoneLoginOtpHash,
  hashPhoneLoginOtp,
} from "../../../../../../lib/phone-login-otp";

export const runtime = "nodejs";

const PHONE_LOGIN_OTP_COLLECTION = "phone_login_otp_challenges";
const OTP_RE = /^\d{6}$/;

async function handlePost(request: NextRequest) {
  try {
    const parsedBody = await parseJsonWithSchema(request, PhoneLoginOtpVerifySchema, {
      fallbackMessage: "Enter a valid phone number and 6-digit login code.",
    });
    if (!parsedBody.ok) return parsedBody.response;
    const phoneE164 = normalizePhoneToE164(parsedBody.data.phoneNumber);
    const code = parsedBody.data.code;
    if (!phoneE164 || !OTP_RE.test(code)) {
      return NextResponse.json({ error: "Enter a valid phone number and 6-digit login code." }, { status: 400 });
    }

    const ip = extractClientIp(request.headers);
    const phoneHash = createHash("sha256").update(phoneE164).digest("hex");
    const ipRate = enforceRateLimit(`phone-login-otp-verify:ip:${ip}`, 30, 60 * 60 * 1000);
    const phoneRate = enforceRateLimit(`phone-login-otp-verify:phone:${phoneHash}`, 10, 60 * 60 * 1000);
    if (!ipRate.allowed || !phoneRate.allowed) {
      const retryAfter = Math.max(ipRate.retryAfter, phoneRate.retryAfter);
      return NextResponse.json(
        { error: "Login code attempts are limited. Please try again later." },
        { status: 429, headers: { "Retry-After": String(retryAfter), "Cache-Control": "no-store" } },
      );
    }

    const { auth, db } = adminServices();
    const challengeRef = db.collection(PHONE_LOGIN_OTP_COLLECTION).doc(phoneHash);
    const now = new Date();
    const secret = process.env.PHONE_LOGIN_OTP_SECRET || "";
    const result = await db.runTransaction(async (transaction) => {
      const snapshot = await transaction.get(challengeRef);
      if (!snapshot.exists) return { error: "OTP_NOT_FOUND" as const };
      const challenge = snapshot.data() || {};
      if (challenge.phoneE164 !== phoneE164 || challenge.usedAt) {
        return { error: "OTP_ALREADY_USED" as const };
      }
      const expiresAt = challenge.expiresAt instanceof Date
        ? challenge.expiresAt
        : challenge.expiresAt?.toDate?.();
      if (!(expiresAt instanceof Date) || expiresAt.getTime() <= now.getTime()) {
        transaction.set(challengeRef, {
          usedAt: now,
          invalidatedReason: "expired",
          updatedAt: now,
        }, { merge: true });
        return { error: "OTP_EXPIRED" as const };
      }
      const attempts = Number(challenge.attempts || 0);
      if (attempts >= PHONE_LOGIN_OTP_MAX_ATTEMPTS) {
        transaction.set(challengeRef, {
          usedAt: now,
          invalidatedReason: "max_attempts",
          updatedAt: now,
        }, { merge: true });
        return { error: "OTP_LOCKED" as const };
      }
      const candidate = hashPhoneLoginOtp({
        uid: String(challenge.uid || ""),
        phoneE164,
        otp: code,
        secret,
      });
      if (!comparePhoneLoginOtpHash(String(challenge.otpHash || ""), candidate)) {
        const nextAttempts = attempts + 1;
        transaction.set(challengeRef, {
          attempts: nextAttempts,
          ...(nextAttempts >= PHONE_LOGIN_OTP_MAX_ATTEMPTS
            ? { usedAt: now, invalidatedReason: "max_attempts" }
            : {}),
          updatedAt: now,
        }, { merge: true });
        return { error: nextAttempts >= PHONE_LOGIN_OTP_MAX_ATTEMPTS ? "OTP_LOCKED" as const : "INVALID_OTP" as const };
      }
      transaction.set(challengeRef, { usedAt: now, verifiedAt: now, updatedAt: now }, { merge: true });
      return { uid: String(challenge.uid || "") };
    });

    if ("error" in result) {
      const code = typeof result.error === "string" ? result.error : "INVALID_OTP";
      const messages: Record<string, string> = {
        OTP_NOT_FOUND: "No active login code found. Request a new code.",
        OTP_ALREADY_USED: "This login code has already been used. Request a new code.",
        OTP_EXPIRED: "This login code has expired. Request a new code.",
        OTP_LOCKED: "Too many incorrect attempts. Request a new code.",
        INVALID_OTP: "Incorrect login code. Check it and try again.",
      };
      const status = code === "OTP_LOCKED" ? 429 : code === "OTP_ALREADY_USED" ? 409 : 400;
      return NextResponse.json(
        { error: messages[code] || "Login code verification failed.", code },
        { status, headers: { "Cache-Control": "no-store" } },
      );
    }

    const user = await auth.getUser(result.uid);
    if (!user.email || normalizePhoneToE164(user.phoneNumber) !== phoneE164) {
      return NextResponse.json({ error: "This number is not linked to an eligible LeadGlut account." }, { status: 403 });
    }
    const cleanEmail = user.email.trim().toLowerCase();
    const canonEmail = canonicalEmail(cleanEmail);
    const loginSync = {
      uid: user.uid,
      email: cleanEmail,
      ...(canonEmail ? { canonicalEmail: canonEmail } : {}),
      emailVerified: user.emailVerified === true,
      phoneE164,
      phoneVerified: true,
      lastLoginAt: now,
      updatedAt: now,
    };
    await syncWalletAccountToMongo(user.uid, loginSync, now).catch(() => false);
    if (!isFirestoreQuotaOpen()) {
      await runFirestoreWithGuard(
        () => db.collection("users").doc(user.uid).set(loginSync, { merge: true }),
        2500,
      ).catch(() => undefined);
    }
    const customToken = await auth.createCustomToken(user.uid);
    return NextResponse.json({ customToken }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    const resolved = resolveApiError(error, "Mobile login code could not be verified.", 503);
    return NextResponse.json(
      { error: resolved.error, ...(resolved.code ? { code: resolved.code } : {}) },
      { status: resolved.status, headers: { "Cache-Control": "no-store" } },
    );
  }
}

export const POST = withApiRoute("/api/auth/phone/login/verify", handlePost);
