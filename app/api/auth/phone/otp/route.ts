import { createHash } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { requireUser } from "../../../../../lib/api-auth";
import { adminServices } from "../../../../../lib/firebase-admin";
import { enforceFirestoreRateLimit } from "../../../../../lib/firestore-rate-limit";
import { normalizePhoneToE164 } from "../../../../../lib/phone-identity";

export async function POST(request: NextRequest) {
  try {
    const user = await requireUser(request);
    if (user.email_verified !== true) {
      return NextResponse.json({ error: "Verify your email before verifying a phone number." }, { status: 403 });
    }

    const body = await request.json() as { phoneNumber?: unknown };
    const phoneE164 = normalizePhoneToE164(body.phoneNumber);
    if (!phoneE164) {
      return NextResponse.json({ error: "Enter a valid Indian mobile number." }, { status: 400 });
    }

    const { db } = adminServices();
    const userSnapshot = await db.collection("users").doc(user.uid).get();
    const profile = userSnapshot.data() || {};
    if (profile.phoneVerified === true && profile.phoneE164 !== phoneE164) {
      return NextResponse.json({ error: "A verified phone number cannot be changed." }, { status: 409 });
    }
    if (profile.phoneVerified === true && profile.phoneE164 === phoneE164) {
      return NextResponse.json({ error: "This phone number is already verified." }, { status: 409 });
    }

    const phoneHash = createHash("sha256").update(phoneE164).digest("hex");
    const [userRate, phoneRate] = await Promise.all([
      enforceFirestoreRateLimit(db, `phone-otp-user:${user.uid}`, 4, 24 * 60 * 60 * 1000),
      enforceFirestoreRateLimit(db, `phone-otp-number:${phoneHash}`, 4, 24 * 60 * 60 * 1000),
    ]);
    if (!userRate.allowed || !phoneRate.allowed) {
      const retryAfter = Math.max(userRate.retryAfter, phoneRate.retryAfter);
      return NextResponse.json(
        { error: "Phone verification attempts are limited. Try again later." },
        { status: 429, headers: { "Retry-After": String(retryAfter) } },
      );
    }

    return NextResponse.json({ phoneE164 });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unable to start phone verification.";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
