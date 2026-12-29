import crypto from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { requireUser } from "../../../../lib/api-auth";
import {
  isFirestoreQuotaOpen,
  isQuotaExceededError,
  resolveApiError,
  runFirestoreWithGuard,
} from "../../../../lib/api-errors";
import { adminServices } from "../../../../lib/firebase-admin";
import { canonicalEmail } from "../../../../lib/email-identity";
import { enforceFirestoreRateLimit } from "../../../../lib/firestore-rate-limit";
import { isMongoConfigured, tryMongoCollection } from "../../../../lib/mongo-client";
import { enforceRateLimit } from "../../../../lib/rate-limit";
import { assertWorkspaceRole, resolveWorkspaceForUser } from "../../../../lib/team-store";
import { invalidateCachePrefix } from "../../../../lib/ttl-cache";
import { redeemLead100Coupon } from "../../../../lib/wallet-ledger";
import { withApiRoute } from "../../../../lib/api-route";
import { CouponRedeemSchema, parseJsonWithSchema } from "../../../../lib/validation-schemas";

async function handlePost(request: NextRequest) {
  let user: Awaited<ReturnType<typeof requireUser>>;
  try {
    user = await requireUser(request, { allowQuotaFallback: true });
  } catch (error) {
    const resolved = resolveApiError(error, "Authentication failed.", 401);
    return NextResponse.json(
      { error: resolved.error, ...(resolved.code ? { code: resolved.code } : {}) },
      { status: resolved.status },
    );
  }

  try {
    const { db } = adminServices();
    const workspace = await resolveWorkspaceForUser(db, user);
    assertWorkspaceRole(workspace, ["owner"], "redeem wallet coupons");
    let rate: { allowed: boolean; retryAfter: number };
    try {
      rate = await enforceFirestoreRateLimit(db, `coupon-preview:${user.uid}`, 20, 60 * 60 * 1000);
    } catch (error) {
      if (!isQuotaExceededError(error)) throw error;
      rate = enforceRateLimit(`coupon-preview:${user.uid}`, 20, 60 * 60 * 1000);
    }
    if (!rate.allowed) {
      return NextResponse.json(
        { error: "Coupon request limit reached. Try again later." },
        { status: 429, headers: { "Retry-After": String(rate.retryAfter) } },
      );
    }
    const parsedBody = await parseJsonWithSchema(request, CouponRedeemSchema, {
      fallbackMessage: "Enter a coupon code.",
    });
    if (!parsedBody.ok) return parsedBody.response;
    const normalizedCode = parsedBody.data.code.toUpperCase();

    if (normalizedCode === "LEAD100") {
      const email = canonicalEmail(user.email);
      if (user.email_verified !== true || !email) {
        return NextResponse.json(
          { error: "Verify your email before using a coupon." },
          { status: 403 },
        );
      }
      const redemption = await redeemLead100Coupon(db, {
        uid: user.uid,
        email,
      });
      invalidateCachePrefix("admin:");
      return NextResponse.json({
        redeemed: true,
        discountPercent: 0,
        creditAmount: redemption.creditAmount,
        balance: redemption.balancePaise / 100,
        transaction: redemption.historyEntry,
        message: "LEAD100 redeemed: ₹100 has been added to your wallet.",
      });
    }

    const normalizedEmail = canonicalEmail(user.email);
    if (user.email_verified !== true || !normalizedEmail) {
      return NextResponse.json({ error: "Verify your email before using a coupon." }, { status: 403 });
    }
    const canonicalEmailId = crypto.createHash("sha256").update(normalizedEmail).digest("hex");

    let coupon: Record<string, unknown> | null = null;
    let couponDocument: FirebaseFirestore.QueryDocumentSnapshot | null = null;
    if (isMongoConfigured()) {
      const [couponsCol, claimsCol] = await Promise.all([
        tryMongoCollection<Record<string, unknown>>("coupons"),
        tryMongoCollection<Record<string, unknown>>("coupon_redemptions"),
      ]);
      if (couponsCol) {
        const found = await couponsCol.findOne({ code: normalizedCode, active: true }).catch(() => null);
        if (found) {
          coupon = found;
          if (claimsCol) {
            const [uidClaim, emailClaim] = await Promise.all([
              claimsCol.findOne({ _id: `${normalizedCode}:uid:${user.uid}` } as never).catch(() => null),
              claimsCol.findOne({ _id: `${normalizedCode}:email:${canonicalEmailId}` } as never).catch(() => null),
            ]);
            if (uidClaim || emailClaim) {
              return NextResponse.json({ error: "This coupon has already been used by this account or email." }, { status: 409 });
            }
          }
        }
      }
    }

    if (!coupon) {
      if (isFirestoreQuotaOpen()) {
        return NextResponse.json({ error: "Invalid coupon code." }, { status: 400 });
      }
      const couponSnapshot = await runFirestoreWithGuard(
        () =>
          db.collection("coupons")
            .where("code", "==", normalizedCode)
            .where("active", "==", true)
            .limit(1)
            .get(),
        3500,
      );
      if (couponSnapshot.empty) {
        return NextResponse.json({ error: "Invalid coupon code." }, { status: 400 });
      }
      couponDocument = couponSnapshot.docs[0];
      coupon = couponDocument.data() as Record<string, unknown>;
    }

    const rawExpires = coupon.expiresAt as { toDate?: () => Date } | string | number | Date | undefined;
    const expiresAt = rawExpires && typeof rawExpires === "object" && "toDate" in rawExpires && typeof rawExpires.toDate === "function"
      ? rawExpires.toDate()
      : rawExpires
        ? new Date(rawExpires as string | number | Date)
        : null;
    if (!expiresAt || Number.isNaN(expiresAt.getTime()) || expiresAt.getTime() <= Date.now()) {
      return NextResponse.json({ error: "This coupon has expired." }, { status: 400 });
    }
    if (couponDocument && !isFirestoreQuotaOpen()) {
      const [userRedemption, emailRedemption] = await Promise.all([
        couponDocument.ref.collection("userRedemptions").doc(user.uid).get(),
        couponDocument.ref.collection("canonicalRedemptions").doc(canonicalEmailId).get(),
      ]);
      if (userRedemption.exists || emailRedemption.exists) {
        return NextResponse.json({ error: "This coupon has already been used by this account or email." }, { status: 409 });
      }
    }
    const maxUses = Number(coupon.maxUses ?? 0);
    const uses = Number(coupon.uses ?? 0);
    const reservedUses = Number(coupon.reservedUses ?? 0);
    if (maxUses > 0 && uses + reservedUses >= maxUses) {
      return NextResponse.json({ error: "This coupon has reached its usage limit." }, { status: 400 });
    }
    const discountPercent = Number(coupon.discountPercent ?? 0);
    const creditAmount = Number(coupon.creditAmount ?? 0);
    if (
      !Number.isInteger(discountPercent) ||
      discountPercent < 0 ||
      discountPercent > 100 ||
      !Number.isInteger(creditAmount) ||
      creditAmount < 0 ||
      (discountPercent === 0 && creditAmount === 0)
    ) {
      return NextResponse.json({ error: "Coupon configuration is invalid." }, { status: 500 });
    }

    return NextResponse.json({
      discountPercent,
      creditAmount,
      message: creditAmount > 0
        ? `Coupon applied: ${discountPercent ? `${discountPercent}% off and ` : ""}₹${creditAmount} wallet bonus after successful payment.`
        : `Coupon applied: ${discountPercent}% off after successful payment.`,
    });
  } catch (error) {
    const resolved = resolveApiError(error, "Coupon could not be applied.");
    return NextResponse.json(
      { error: resolved.error, ...(resolved.code ? { code: resolved.code } : {}) },
      { status: resolved.status },
    );
  }
}

export const POST = withApiRoute("/api/wallet/coupon", handlePost);
