import { createHash } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { requireUser } from "../../../../../lib/api-auth";
import { adminServices } from "../../../../../lib/firebase-admin";
import { enforceFirestoreRateLimit } from "../../../../../lib/firestore-rate-limit";
import { WalletOperationError } from "../../../../../lib/wallet-ledger";
import { normalizePhoneToE164 } from "../../../../../lib/phone-identity";

export async function POST(request: NextRequest) {
  try {
    const user = await requireUser(request);
    if (user.email_verified !== true) {
      return NextResponse.json({ error: "Verify your email before verifying a phone number." }, { status: 403 });
    }

    const { auth, db } = adminServices();
    const rate = await enforceFirestoreRateLimit(db, `phone-verify:${user.uid}`, 8, 24 * 60 * 60 * 1000);
    if (!rate.allowed) {
      return NextResponse.json(
        { error: "Phone verification attempts are limited. Try again later." },
        { status: 429, headers: { "Retry-After": String(rate.retryAfter) } },
      );
    }

    const firebaseUser = await auth.getUser(user.uid);
    const phoneE164 = normalizePhoneToE164(firebaseUser.phoneNumber);
    if (!phoneE164) {
      return NextResponse.json({ error: "No verified Indian phone number is linked to this account." }, { status: 403 });
    }

    const userRef = db.collection("users").doc(user.uid);
    const phoneHash = createHash("sha256").update(phoneE164).digest("hex");
    const phoneClaimRef = db.collection("phone_bonus_claims").doc(phoneHash);
    await db.runTransaction(async (transaction) => {
      const [profileSnapshot, phoneClaim] = await Promise.all([
        transaction.get(userRef),
        transaction.get(phoneClaimRef),
      ]);
      const profile = profileSnapshot.data() || {};
      if (profile.phoneE164 && profile.phoneE164 !== phoneE164) {
        throw new WalletOperationError("A verified phone number cannot be changed.", 409, "PHONE_ALREADY_BOUND");
      }
      if (phoneClaim.exists && phoneClaim.get("uid") !== user.uid) {
        throw new WalletOperationError("This phone number has already been used for a bonus claim.", 409, "PHONE_BONUS_ALREADY_CLAIMED");
      }

      transaction.set(userRef, {
        phoneE164,
        phoneVerified: true,
        phoneVerifiedAt: new Date(),
      }, { merge: true });
    });

    return NextResponse.json({ phoneE164, phoneVerified: true });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unable to verify phone number.";
    const status = error instanceof WalletOperationError ? error.status : 500;
    return NextResponse.json({ error: message }, { status });
  }
}
