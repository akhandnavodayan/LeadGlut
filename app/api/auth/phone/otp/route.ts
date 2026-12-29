import { createHash } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { requireUser } from "../../../../../lib/api-auth";
import { adminServices } from "../../../../../lib/firebase-admin";
import { enforceFirestoreRateLimit } from "../../../../../lib/firestore-rate-limit";
import { enforceRateLimit } from "../../../../../lib/rate-limit";
import {
  isFirestoreQuotaOpen,
  isQuotaExceededError,
  resolveApiError,
  runFirestoreWithGuard,
} from "../../../../../lib/api-errors";
import { normalizePhoneToE164 } from "../../../../../lib/phone-identity";
import { loadMongoWalletAccount, syncWalletAccountToMongo } from "../../../../../lib/wallet-mongo";
import { runWithTimeout } from "../../../../../lib/timeout";
import { withApiRoute } from "../../../../../lib/api-route";
import { parseJsonWithSchema, PhoneOtpSchema } from "../../../../../lib/validation-schemas";

async function handlePost(request: NextRequest) {
  try {
    const user = await requireUser(request, { allowQuotaFallback: true });
    if (user.email_verified !== true) {
      return NextResponse.json({ error: "Verify your email before verifying a phone number." }, { status: 403 });
    }

    const parsedBody = await parseJsonWithSchema(request, PhoneOtpSchema, {
      fallbackMessage: "Enter a valid Indian mobile number.",
    });
    if (!parsedBody.ok) return parsedBody.response;
    const phoneE164 = normalizePhoneToE164(parsedBody.data.phoneNumber);
    if (!phoneE164) {
      return NextResponse.json({ error: "Enter a valid Indian mobile number." }, { status: 400 });
    }

    const { auth, db } = adminServices();
    const firebaseUser = await runWithTimeout(
      () => auth.getUser(user.uid),
      8000,
      "Authentication lookup timed out. Please try again.",
    );
    const linkedPhoneE164 = normalizePhoneToE164(firebaseUser.phoneNumber);

    let profile: { phoneVerified?: unknown; phoneE164?: unknown } =
      (await loadMongoWalletAccount(user.uid).catch(() => null)) || {};
    if (profile.phoneVerified === undefined && !isFirestoreQuotaOpen()) {
      try {
        const userSnapshot = await runFirestoreWithGuard(() => db.collection("users").doc(user.uid).get(), 3000);
        profile = (userSnapshot.data() || {}) as { phoneVerified?: unknown; phoneE164?: unknown };
      } catch (error) {
        if (!isQuotaExceededError(error) && !(error && typeof error === "object" && "code" in error && error.code === "DEADLINE_EXCEEDED")) {
          throw error;
        }
      }
    }

    if (linkedPhoneE164 && (profile.phoneVerified !== true || profile.phoneE164 !== linkedPhoneE164)) {
      await syncWalletAccountToMongo(
        user.uid,
        { phoneVerified: true, phoneE164: linkedPhoneE164, phoneVerifiedAt: new Date() },
        new Date(),
      ).catch(() => false);
    }

    if (linkedPhoneE164 && linkedPhoneE164 === phoneE164) {
      return NextResponse.json({ phoneE164, alreadyLinked: true });
    }
    if (linkedPhoneE164 && linkedPhoneE164 !== phoneE164) {
      return NextResponse.json(
        {
          error: `This account is already linked with ${linkedPhoneE164}. A verified phone number cannot be changed.`,
          linkedPhoneE164,
          code: "PHONE_ALREADY_BOUND",
        },
        { status: 409 },
      );
    }
    if (profile.phoneVerified === true && typeof profile.phoneE164 === "string" && profile.phoneE164 !== phoneE164) {
      return NextResponse.json(
        {
          error: `This account is already linked with ${profile.phoneE164}. A verified phone number cannot be changed.`,
          linkedPhoneE164: profile.phoneE164,
          code: "PHONE_ALREADY_BOUND",
        },
        { status: 409 },
      );
    }
    if (profile.phoneVerified === true && profile.phoneE164 === phoneE164) {
      return NextResponse.json({ phoneE164, alreadyLinked: true });
    }

    const phoneHash = createHash("sha256").update(phoneE164).digest("hex");
    let userRate = { allowed: true, retryAfter: 0 };
    let phoneRate = { allowed: true, retryAfter: 0 };
    try {
      [userRate, phoneRate] = await Promise.all([
        enforceFirestoreRateLimit(db, `phone-otp-user:${user.uid}`, 6, 24 * 60 * 60 * 1000),
        enforceFirestoreRateLimit(db, `phone-otp-number:${phoneHash}`, 6, 24 * 60 * 60 * 1000),
      ]);
    } catch (error) {
      if (!isQuotaExceededError(error)) throw error;
      userRate = enforceRateLimit(`phone-otp-user:${user.uid}`, 6, 24 * 60 * 60 * 1000);
      phoneRate = enforceRateLimit(`phone-otp-number:${phoneHash}`, 6, 24 * 60 * 60 * 1000);
    }
    if (!userRate.allowed || !phoneRate.allowed) {
      const retryAfter = Math.max(userRate.retryAfter, phoneRate.retryAfter);
      return NextResponse.json(
        { error: "Phone verification attempts are limited. Try again later." },
        { status: 429, headers: { "Retry-After": String(retryAfter) } },
      );
    }

    if (linkedPhoneE164 === phoneE164) {
      return NextResponse.json({ phoneE164, alreadyLinked: true });
    }

    const existingOwner = await runWithTimeout(
      () => auth.getUserByPhoneNumber(phoneE164),
      8000,
      "Authentication lookup timed out.",
    ).catch(() => null);
    if (existingOwner && existingOwner.uid !== user.uid) {
      return NextResponse.json(
        { error: "This phone number is already linked to another account." },
        { status: 409 },
      );
    }

    try {
      const phoneClaim = await db.collection("phone_bonus_claims").doc(phoneHash).get();
      if (phoneClaim.exists && phoneClaim.get("uid") !== user.uid) {
        return NextResponse.json(
          { error: "This phone number has already been used for a bonus claim." },
          { status: 409 },
        );
      }
    } catch (error) {
      if (!isQuotaExceededError(error)) throw error;
    }

    return NextResponse.json({ phoneE164, alreadyLinked: false });
  } catch (error) {
    const resolved = resolveApiError(error, "Unable to start phone verification.");
    return NextResponse.json(
      { error: resolved.error, ...(resolved.code ? { code: resolved.code } : {}) },
      { status: resolved.status },
    );
  }
}

export const POST = withApiRoute("/api/auth/phone/otp", handlePost);
