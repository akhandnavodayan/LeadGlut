import crypto from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { requireUser } from "../../../../lib/api-auth";
import { adminServices } from "../../../../lib/firebase-admin";
import { canonicalEmail } from "../../../../lib/email-identity";
import { enforceFirestoreRateLimit } from "../../../../lib/firestore-rate-limit";

export async function POST(request: NextRequest) {
  try {
    const user = await requireUser(request);
    const { db } = adminServices();
    const rate = await enforceFirestoreRateLimit(db, `coupon-preview:${user.uid}`, 20, 60 * 60 * 1000);
    if (!rate.allowed) {
      return NextResponse.json(
        { error: "Coupon request limit reached. Try again later." },
        { status: 429, headers: { "Retry-After": String(rate.retryAfter) } },
      );
    }
    const body = await request.json().catch(() => ({})) as { code?: string };
    const normalizedCode = body.code?.trim().toUpperCase();
    if (!normalizedCode) {
      return NextResponse.json({ error: "Enter a coupon code." }, { status: 400 });
    }

    const couponSnapshot = await db.collection("coupons")
      .where("code", "==", normalizedCode)
      .where("active", "==", true)
      .limit(1)
      .get();
    if (couponSnapshot.empty) {
      return NextResponse.json({ error: "Invalid coupon code." }, { status: 400 });
    }

    const couponDocument = couponSnapshot.docs[0];
    const coupon = couponDocument.data();
    const normalizedEmail = canonicalEmail(user.email);
    if (user.email_verified !== true || !normalizedEmail) {
      return NextResponse.json({ error: "Verify your email before using a coupon." }, { status: 403 });
    }
    const expiresAt = coupon.expiresAt?.toDate
      ? coupon.expiresAt.toDate()
      : coupon.expiresAt
        ? new Date(coupon.expiresAt)
        : null;
    if (!expiresAt || Number.isNaN(expiresAt.getTime()) || expiresAt.getTime() <= Date.now()) {
      return NextResponse.json({ error: "This coupon has expired." }, { status: 400 });
    }
    const canonicalEmailId = crypto.createHash("sha256").update(normalizedEmail).digest("hex");
    const [userRedemption, emailRedemption] = await Promise.all([
      couponDocument.ref.collection("userRedemptions").doc(user.uid).get(),
      couponDocument.ref.collection("canonicalRedemptions").doc(canonicalEmailId).get(),
    ]);
    if (userRedemption.exists || emailRedemption.exists) {
      return NextResponse.json({ error: "This coupon has already been used by this account or email." }, { status: 409 });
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
    const message = error instanceof Error ? error.message : "Coupon could not be applied.";
    return NextResponse.json({ error: message }, { status: 401 });
  }
}
