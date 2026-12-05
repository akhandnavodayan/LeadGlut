import { NextRequest, NextResponse } from "next/server";
import Razorpay from "razorpay";
import { requireUser } from "../../../../lib/api-auth";
import { adminServices } from "../../../../lib/firebase-admin";
import { canonicalEmail } from "../../../../lib/email-identity";
import { normalizePhoneToE164 } from "../../../../lib/phone-identity";
import { enforceFirestoreRateLimit } from "../../../../lib/firestore-rate-limit";
import { WalletOperationError, reserveWalletOrder } from "../../../../lib/wallet-ledger";

export async function POST(request: NextRequest) {
  try {
    const user = await requireUser(request);
    const { amount, couponCode } = await request.json() as { amount?: number; couponCode?: string };
    if (!Number.isInteger(amount) || !amount || amount < 100 || amount > 10000) {
      return NextResponse.json({ error: "Recharge must be between ₹100 and ₹10,000." }, { status: 400 });
    }

    const { db } = adminServices();
    const userSnapshot = await db.collection("users").doc(user.uid).get();
    const profile = userSnapshot.data() || {};
    if (profile.phoneVerified !== true || !normalizePhoneToE164(profile.phoneE164)) {
      return NextResponse.json(
        { error: "Verify your +91 phone number before recharging your wallet." },
        { status: 403 },
      );
    }
    const rate = await enforceFirestoreRateLimit(db, `razorpay-order:${user.uid}`, 10, 60 * 60 * 1000);
    if (!rate.allowed) {
      return NextResponse.json(
        { error: "Payment order limit reached. Try again later." },
        { status: 429, headers: { "Retry-After": String(rate.retryAfter) } },
      );
    }
    const normalizedCoupon = typeof couponCode === "string" ? couponCode.trim().toUpperCase() : "";
    let couponDoc: FirebaseFirestore.QueryDocumentSnapshot | null = null;
    let normalizedEmail: string | null = null;
    if (normalizedCoupon) {
      normalizedEmail = canonicalEmail(user.email);
      if (user.email_verified !== true || !normalizedEmail) {
        return NextResponse.json({ error: "Verify your email before using a coupon." }, { status: 403 });
      }
      const couponSnapshot = await db.collection("coupons")
        .where("code", "==", normalizedCoupon)
        .where("active", "==", true)
        .limit(1)
        .get();
      if (couponSnapshot.empty) {
        return NextResponse.json({ error: "Invalid or inactive coupon code." }, { status: 400 });
      }
      couponDoc = couponSnapshot.docs[0];
      const expiresAt = couponDoc.get("expiresAt")?.toDate
        ? couponDoc.get("expiresAt").toDate()
        : couponDoc.get("expiresAt")
          ? new Date(couponDoc.get("expiresAt"))
          : null;
      if (!expiresAt || Number.isNaN(expiresAt.getTime()) || expiresAt.getTime() <= Date.now()) {
        return NextResponse.json({ error: "This coupon has expired." }, { status: 400 });
      }
    }

    const coupon = couponDoc?.data() || {};
    const discountPercent = Number(coupon.discountPercent ?? 0);
    const creditAmount = Number(coupon.creditAmount ?? 0);
    if (
      !Number.isInteger(discountPercent) ||
      discountPercent < 0 ||
      discountPercent > 100 ||
      !Number.isInteger(creditAmount) ||
      creditAmount < 0
    ) {
      return NextResponse.json({ error: "Coupon configuration is invalid." }, { status: 500 });
    }

    const topUpPaise = amount * 100;
    const discountPaise = Math.floor(topUpPaise * discountPercent / 100);
    const bonusPaise = creditAmount * 100;
    const payableAmountPaise = Math.max(100, topUpPaise - discountPaise);
    const keyId = process.env.RAZORPAY_KEY_ID;
    const keySecret = process.env.RAZORPAY_KEY_SECRET;
    if (!keyId || !keySecret) {
      return NextResponse.json({ error: "Razorpay is not configured on the server." }, { status: 503 });
    }

    const razorpay = new Razorpay({ key_id: keyId, key_secret: keySecret });
    const order = await razorpay.orders.create({
      amount: payableAmountPaise,
      currency: "INR",
      receipt: `leadglut_${user.uid.slice(0, 12)}_${Date.now()}`,
      notes: {
        firebaseUid: user.uid,
        topUpPaise: String(topUpPaise),
        discountPaise: String(discountPaise),
        bonusPaise: String(bonusPaise),
        coupon: normalizedCoupon,
      },
    });
    if (order.amount !== payableAmountPaise || order.currency !== "INR") {
      throw new Error("Razorpay returned an order with an unexpected amount or currency.");
    }

    await reserveWalletOrder(db, {
      orderId: order.id,
      uid: user.uid,
      topUpPaise,
      discountPaise,
      bonusPaise,
      payableAmountPaise,
      couponId: couponDoc?.id || null,
      couponCode: normalizedCoupon || null,
      canonicalEmail: normalizedEmail,
      couponDiscountPercent: discountPercent,
      couponCreditAmount: creditAmount,
    }, couponDoc?.ref || null);

    return NextResponse.json({
      orderId: order.id,
      amount: order.amount,
      currency: order.currency,
      keyId,
      walletAmount: amount,
      discount: discountPaise / 100,
      bonusAmount: bonusPaise / 100,
      payableAmount: payableAmountPaise / 100,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unable to create payment order.";
    const status = error instanceof WalletOperationError ? error.status : 500;
    return NextResponse.json({ error: message }, { status });
  }
}
