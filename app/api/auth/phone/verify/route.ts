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
import { WalletOperationError } from "../../../../../lib/wallet-ledger";
import { normalizePhoneToE164 } from "../../../../../lib/phone-identity";
import { loadMongoWalletAccount, syncWalletAccountToMongo } from "../../../../../lib/wallet-mongo";
import { runWithTimeout } from "../../../../../lib/timeout";
import { withApiRoute } from "../../../../../lib/api-route";

async function handlePost(request: NextRequest) {
  try {
    const user = await requireUser(request, { allowQuotaFallback: true });
    if (user.email_verified !== true) {
      return NextResponse.json({ error: "Verify your email before verifying a phone number." }, { status: 403 });
    }

    const { auth, db } = adminServices();
    let rate = { allowed: true, retryAfter: 0 };
    try {
      rate = await enforceFirestoreRateLimit(db, `phone-verify:${user.uid}`, 8, 24 * 60 * 60 * 1000);
    } catch (error) {
      if (!isQuotaExceededError(error)) throw error;
      rate = enforceRateLimit(`phone-verify:${user.uid}`, 8, 24 * 60 * 60 * 1000);
    }
    if (!rate.allowed) {
      return NextResponse.json(
        { error: "Phone verification attempts are limited. Try again later." },
        { status: 429, headers: { "Retry-After": String(rate.retryAfter) } },
      );
    }

    const firebaseUser = await runWithTimeout(
      () => auth.getUser(user.uid),
      8000,
      "Authentication lookup timed out. Please try again.",
    );
    const phoneE164 = normalizePhoneToE164(firebaseUser.phoneNumber);
    if (!phoneE164) {
      return NextResponse.json({ error: "No verified Indian phone number is linked to this account." }, { status: 403 });
    }

    const now = new Date();
    const existingMongo = await loadMongoWalletAccount(user.uid).catch(() => null);
    if (existingMongo?.phoneE164 && existingMongo.phoneE164 !== phoneE164) {
      throw new WalletOperationError("A verified phone number cannot be changed.", 409, "PHONE_ALREADY_BOUND");
    }

    const syncedMongo = await syncWalletAccountToMongo(
      user.uid,
      { phoneE164, phoneVerified: true, phoneVerifiedAt: now },
      now,
    ).catch(() => false);

    if (!isFirestoreQuotaOpen()) {
      const userRef = db.collection("users").doc(user.uid);
      const phoneHash = createHash("sha256").update(phoneE164).digest("hex");
      const phoneClaimRef = db.collection("phone_bonus_claims").doc(phoneHash);
      await runFirestoreWithGuard(
        () =>
          db.runTransaction(async (transaction) => {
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
              phoneVerifiedAt: now,
            }, { merge: true });
          }),
        4000,
      ).catch((error) => {
        if (!syncedMongo || (!isQuotaExceededError(error) && !(error && typeof error === "object" && "code" in error && error.code === "DEADLINE_EXCEEDED"))) {
          throw error;
        }
      });
    }

    return NextResponse.json({ phoneE164, phoneVerified: true });
  } catch (error) {
    const resolved = resolveApiError(error, "Unable to verify phone number.");
    return NextResponse.json(
      { error: resolved.error, ...(resolved.code ? { code: resolved.code } : {}) },
      { status: resolved.status },
    );
  }
}

export const POST = withApiRoute("/api/auth/phone/verify", handlePost);
