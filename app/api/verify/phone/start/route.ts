import { NextRequest, NextResponse } from "next/server";
import { requireUser } from "../../../../../lib/api-auth";
import { adminServices } from "../../../../../lib/firebase-admin";
import { enforceRateLimit, extractClientIp } from "../../../../../lib/rate-limit";
import { enforceFirestoreRateLimit } from "../../../../../lib/firestore-rate-limit";
import { normalizePhoneToE164 } from "../../../../../lib/phone-identity";
import {
  isFirestoreQuotaOpen,
  isQuotaExceededError,
  resolveApiError,
  runFirestoreWithGuard,
} from "../../../../../lib/api-errors";
import {
  findMongoWalletAccountByPhone,
  loadMongoWalletAccountForPhoneVerification,
} from "../../../../../lib/wallet-mongo";
import {
  buildWhatsAppVerificationUrl,
  createPendingPhoneVerification,
  findVerifiedPhoneOwner,
  getBusinessWhatsAppNumber,
  hashValue,
} from "../../../../../lib/whatsapp-phone-verification";
import { parseJsonWithSchema, PhoneOtpSchema } from "../../../../../lib/validation-schemas";
import { withApiRoute } from "../../../../../lib/api-route";

async function enforceStartLimit(db: unknown, key: string, maxRequests: number, windowMs: number) {
  if (!isFirestoreQuotaOpen()) {
    try {
      return await enforceFirestoreRateLimit(db as never, key, maxRequests, windowMs);
    } catch (error) {
      if (!isQuotaExceededError(error)) throw error;
    }
  }
  return enforceRateLimit(key, maxRequests, windowMs);
}

async function handlePost(request: NextRequest) {
  try {
    const user = await requireUser(request, { allowQuotaFallback: true });
    const parsedBody = await parseJsonWithSchema(request, PhoneOtpSchema, {
      fallbackMessage: "Enter a valid Indian mobile number.",
    });
    if (!parsedBody.ok) return parsedBody.response;
    const phone = normalizePhoneToE164(String(parsedBody.data.phoneNumber));
    if (!phone) {
      return NextResponse.json({ error: "Enter a valid Indian mobile number." }, { status: 400 });
    }

    let businessNumber: string;
    try {
      businessNumber = getBusinessWhatsAppNumber();
    } catch (error) {
      if (
        !(error instanceof Error) ||
        !("code" in error) ||
        error.code !== "BUSINESS_WHATSAPP_NOT_CONFIGURED"
      ) {
        throw error;
      }
      return NextResponse.json(
        { error: "WhatsApp verification is not configured. Please contact support." },
        { status: 503, headers: { "Cache-Control": "no-store" } },
      );
    }

    const { auth, db } = adminServices();
    const ipHash = hashValue(extractClientIp(request.headers));
    const checks = await Promise.all([
      enforceStartLimit(db, `whatsapp-phone-start:user-hour:${user.uid}`, 5, 60 * 60 * 1000),
      enforceStartLimit(db, `whatsapp-phone-start:user-cooldown:${user.uid}`, 1, 60 * 1000),
      enforceStartLimit(db, `whatsapp-phone-start:ip-hour:${ipHash}`, 5, 60 * 60 * 1000),
      enforceStartLimit(db, `whatsapp-phone-start:ip-cooldown:${ipHash}`, 1, 60 * 1000),
    ]);
    const blocked = checks.filter((check) => !check.allowed);
    if (blocked.length) {
      const retryAfter = Math.max(...blocked.map((check) => check.retryAfter));
      return NextResponse.json(
        { error: "Phone verification attempts are limited. Try again later." },
        { status: 429, headers: { "Retry-After": String(retryAfter), "Cache-Control": "no-store" } },
      );
    }

    const [mongoAccount, mongoPhoneOwner] = await Promise.all([
      loadMongoWalletAccountForPhoneVerification(user.uid),
      findMongoWalletAccountByPhone(phone, user.uid),
    ]);
    const mongoPhoneOwnerId = String(mongoPhoneOwner?.uid || mongoPhoneOwner?._id || "");
    if (mongoPhoneOwnerId && mongoPhoneOwnerId !== user.uid) {
      return NextResponse.json({
        error: "This phone number is already verified on another account.",
        status: "duplicate_phone",
      }, { status: 409 });
    }
    const mongoPhone =
      normalizePhoneToE164(mongoAccount?.verifiedPhone) ||
      (mongoAccount?.phoneVerified === true ? normalizePhoneToE164(mongoAccount?.phoneE164) : null);
    if (mongoPhone && mongoPhone !== phone) {
      return NextResponse.json({
        error: "A verified phone number cannot be changed.",
        status: "duplicate_phone",
      }, { status: 409 });
    }

    let profile: Record<string, unknown> = {};
    if (!isFirestoreQuotaOpen()) {
      try {
        const profileSnapshot = await runFirestoreWithGuard(() => db.collection("users").doc(user.uid).get(), 3000);
        profile = (profileSnapshot.data() || {}) as Record<string, unknown>;
      } catch (error) {
        if (!isQuotaExceededError(error)) throw error;
      }
    }
    const existingOwner = await findVerifiedPhoneOwner({ db, auth, userId: user.uid, phone });
    if (existingOwner && existingOwner !== user.uid) {
      return NextResponse.json({
        error: "This phone number is already verified on another account.",
        status: "duplicate_phone",
      }, { status: 409 });
    }

    const existingPhone =
      normalizePhoneToE164(profile.verifiedPhone) ||
      (profile.phoneVerified === true ? normalizePhoneToE164(profile.phoneE164) : null);
    if (existingPhone && existingPhone !== phone) {
      return NextResponse.json({
        error: "A verified phone number cannot be changed.",
        status: "duplicate_phone",
      }, { status: 409 });
    }
    if (existingPhone === phone || mongoPhone === phone) {
      return NextResponse.json({ alreadyVerified: true, phoneE164: phone }, { headers: { "Cache-Control": "no-store" } });
    }

    const now = new Date();
    const verification = await createPendingPhoneVerification({ db, userId: user.uid, phone, now });
    return NextResponse.json(
      {
        code: verification.code,
        expiresAt: verification.expiresAt.toISOString(),
        whatsappUrl: buildWhatsAppVerificationUrl(businessNumber, verification.code),
      },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    const resolved = resolveApiError(error, "Unable to start phone verification.");
    return NextResponse.json(
      { error: resolved.error, ...(resolved.code ? { code: resolved.code } : {}) },
      { status: resolved.status, headers: { "Cache-Control": "no-store" } },
    );
  }
}

export const POST = withApiRoute("/api/verify/phone/start", handlePost);
