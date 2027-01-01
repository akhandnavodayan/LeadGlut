import { NextRequest, NextResponse } from "next/server";
import Razorpay from "razorpay";
import { requireUser } from "../../../../lib/api-auth";
import { adminServices } from "../../../../lib/firebase-admin";
import { canonicalEmail } from "../../../../lib/email-identity";
import { normalizePhoneToE164 } from "../../../../lib/phone-identity";
import { enforceFirestoreRateLimit } from "../../../../lib/firestore-rate-limit";
import { enforceRateLimit } from "../../../../lib/rate-limit";
import { assertWorkspaceRole, resolveWorkspaceForUser } from "../../../../lib/team-store";
import {
  isFirestoreQuotaOpen,
  isQuotaExceededError,
  resolveApiError,
  runFirestoreWithGuard,
} from "../../../../lib/api-errors";
import { isMongoConfigured, tryMongoCollection } from "../../../../lib/mongo-client";
import { loadMongoWalletAccount } from "../../../../lib/wallet-mongo";
import { reserveWalletOrder } from "../../../../lib/wallet-ledger";
import { runWithTimeout } from "../../../../lib/timeout";
import { withSpan } from "../../../../lib/telemetry";
import { withApiRoute } from "../../../../lib/api-route";
import { logger } from "../../../../lib/structured-logger";
import {
  getRazorpayCredentialEpoch,
  mapRazorpayGatewayError,
  sanitizeGatewayText,
} from "../../../../lib/razorpay-errors";
import { loadAppPricingSettings } from "../../../../lib/pricing-config";
import { getPaymentsProvider } from "../../../../lib/payment-provider";
import { parseJsonWithSchema, RazorpayOrderSchema } from "../../../../lib/validation-schemas";

async function handlePost(request: NextRequest) {
  try {
    const user = await requireUser(request, { allowQuotaFallback: true });
    const parsedBody = await parseJsonWithSchema(request, RazorpayOrderSchema, {
      fallbackMessage: "Recharge must be between ₹1 and ₹10,000.",
    });
    if (!parsedBody.ok) return parsedBody.response;
    const { amount, couponCode } = parsedBody.data;

    const { db } = adminServices();
    const [workspace, pricingSettings] = await Promise.all([
      resolveWorkspaceForUser(db, user),
      loadAppPricingSettings({ db }),
    ]);
    assertWorkspaceRole(workspace, ["owner"], "recharge the workspace wallet");
    if (getPaymentsProvider() === "manual_upi") {
      return NextResponse.json(
        {
          error: "Razorpay checkout is currently paused while Manual UPI recharge is active.",
          code: "MANUAL_UPI_ACTIVE",
        },
        { status: 409, headers: { "Cache-Control": "no-store" } },
      );
    }
    if (amount < pricingSettings.minRechargeInr) {
      return NextResponse.json(
        {
          error: `Minimum recharge is ₹${pricingSettings.minRechargeInr.toLocaleString("en-IN")}.`,
          code: "BELOW_MINIMUM_RECHARGE",
          minRechargeInr: pricingSettings.minRechargeInr,
        },
        { status: 400, headers: { "Cache-Control": "no-store" } },
      );
    }
    let profile: Record<string, unknown> = (await loadMongoWalletAccount(user.uid).catch(() => null)) || {};
    if (profile.phoneVerified === undefined && !isFirestoreQuotaOpen()) {
      try {
        const userSnapshot = await runFirestoreWithGuard(() => db.collection("users").doc(user.uid).get(), 3000);
        profile = (userSnapshot.data() || {}) as Record<string, unknown>;
      } catch (error) {
        if (!isQuotaExceededError(error) && !(error && typeof error === "object" && "code" in error && error.code === "DEADLINE_EXCEEDED")) {
          throw error;
        }
      }
    }
    if (profile.phoneVerified !== true || !normalizePhoneToE164(profile.phoneE164)) {
      return NextResponse.json(
        { error: "Verify your +91 phone number before recharging your wallet." },
        { status: 403, headers: { "Cache-Control": "no-store" } },
      );
    }

    const keyId = process.env.RAZORPAY_KEY_ID?.trim() || "";
    const keySecret = process.env.RAZORPAY_KEY_SECRET?.trim() || "";
    if (!keyId || !keySecret) {
      logger.warn("razorpay.order_missing_keys", {
        hasKeyId: Boolean(keyId),
        hasKeySecret: Boolean(keySecret),
      });
      return NextResponse.json(
        { error: "Razorpay is not configured on the server.", code: "RAZORPAY_NOT_CONFIGURED" },
        { status: 503, headers: { "Cache-Control": "no-store" } },
      );
    }

    const credentialEpoch = getRazorpayCredentialEpoch(keyId, keySecret);
    const rateKey = `razorpay-order:${user.uid}:${credentialEpoch}`;
    let rate: { allowed: boolean; retryAfter: number };
    try {
      rate = await enforceFirestoreRateLimit(db, rateKey, 15, 60 * 60 * 1000);
    } catch (error) {
      if (!isQuotaExceededError(error)) throw error;
      rate = enforceRateLimit(rateKey, 15, 60 * 60 * 1000);
    }
    if (!rate.allowed) {
      const waitMins = Math.max(1, Math.ceil(rate.retryAfter / 60));
      return NextResponse.json(
        {
          error: `Payment order limit reached. Please wait about ${waitMins} minute${waitMins === 1 ? "" : "s"} and try again.`,
          code: "PAYMENT_ORDER_RATE_LIMITED",
          retryAfterSec: rate.retryAfter,
        },
        {
          status: 429,
          headers: { "Retry-After": String(rate.retryAfter), "Cache-Control": "no-store" },
        },
      );
    }
    const normalizedCoupon = typeof couponCode === "string" ? couponCode.trim().toUpperCase() : "";
    let couponDoc: FirebaseFirestore.QueryDocumentSnapshot | null = null;
    let mongoCoupon: Record<string, unknown> | null = null;
    let normalizedEmail: string | null = null;
    if (normalizedCoupon) {
      if (normalizedCoupon === "LEAD100") {
        return NextResponse.json(
          { error: "LEAD100 is a direct wallet credit and cannot be applied to a recharge." },
          { status: 400 },
        );
      }
      normalizedEmail = canonicalEmail(user.email);
      if (user.email_verified !== true || !normalizedEmail) {
        return NextResponse.json({ error: "Verify your email before using a coupon." }, { status: 403 });
      }
      if (isMongoConfigured()) {
        const couponsCol = await tryMongoCollection<Record<string, unknown>>("coupons");
        mongoCoupon = couponsCol
          ? await couponsCol.findOne({ code: normalizedCoupon, active: true }).catch(() => null)
          : null;
      }
      if (!mongoCoupon) {
        if (isFirestoreQuotaOpen()) {
          return NextResponse.json({ error: "Invalid or inactive coupon code." }, { status: 400 });
        }
        const couponSnapshot = await runFirestoreWithGuard(
          () =>
            db.collection("coupons")
              .where("code", "==", normalizedCoupon)
              .where("active", "==", true)
              .limit(1)
              .get(),
          3500,
        );
        if (couponSnapshot.empty) {
          return NextResponse.json({ error: "Invalid or inactive coupon code." }, { status: 400 });
        }
        couponDoc = couponSnapshot.docs[0];
      }
      const rawCoupon = (mongoCoupon || couponDoc?.data() || {}) as Record<string, unknown>;
      const rawExpires = rawCoupon.expiresAt as { toDate?: () => Date } | string | number | Date | undefined;
      const expiresAt = rawExpires && typeof rawExpires === "object" && "toDate" in rawExpires && typeof rawExpires.toDate === "function"
        ? rawExpires.toDate()
        : rawExpires
          ? new Date(rawExpires as string | number | Date)
          : null;
      if (!expiresAt || Number.isNaN(expiresAt.getTime()) || expiresAt.getTime() <= Date.now()) {
        return NextResponse.json({ error: "This coupon has expired." }, { status: 400 });
      }
    }

    const coupon = (mongoCoupon || couponDoc?.data() || {}) as Record<string, unknown>;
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

    const keyMode = keyId.startsWith("rzp_live_")
      ? "live"
      : keyId.startsWith("rzp_test_")
        ? "test"
        : "unknown";
    const safeReceipt = `leadglut_${user.uid.replace(/[^a-zA-Z0-9]/g, "").slice(0, 12)}_${Date.now()}`.slice(0, 40);
    const razorpay = new Razorpay({ key_id: keyId, key_secret: keySecret });
    let order: { id: string; amount: number | string; currency: string };
    try {
      order = await withSpan(
        "external.razorpay.orders_create",
        { kind: "CLIENT" },
        () =>
          runWithTimeout(
            () =>
              razorpay.orders.create({
                amount: payableAmountPaise,
                currency: "INR",
                receipt: safeReceipt,
                notes: {
                  firebaseUid: user.uid,
                  topUpPaise: String(topUpPaise),
                  discountPaise: String(discountPaise),
                  bonusPaise: String(bonusPaise),
                  coupon: normalizedCoupon,
                },
              }) as unknown as Promise<{ id: string; amount: number | string; currency: string }>,
            12_000,
            "Payment gateway timed out while creating your order. Please try again.",
          ),
      );
    } catch (gatewayError) {
      const mapped = mapRazorpayGatewayError(gatewayError, "Unable to create payment order.");
      const sdkObj = gatewayError && typeof gatewayError === "object" ? (gatewayError as Record<string, unknown>) : {};
      const rzpErr = sdkObj.error && typeof sdkObj.error === "object" ? (sdkObj.error as Record<string, unknown>) : {};
      logger.warn("razorpay.order_gateway_failed", {
        amountPaise: payableAmountPaise,
        keyMode,
        sdkStatus: Number(sdkObj.statusCode || sdkObj.status || 0) || null,
        razorpayCode: typeof rzpErr.code === "string" ? rzpErr.code : null,
        razorpayDescription: sanitizeGatewayText(
          typeof rzpErr.description === "string"
            ? rzpErr.description
            : gatewayError instanceof Error
              ? gatewayError.message
              : "",
        ),
        mappedStatus: mapped.status,
        mappedCode: mapped.code,
      });
      return NextResponse.json(
        { error: mapped.message, code: mapped.code },
        {
          status: mapped.status,
          headers: {
            "Cache-Control": "no-store",
            ...(mapped.status === 429 ? { "Retry-After": "30" } : {}),
          },
        },
      );
    }
    const gatewayAmountPaise = Number(order.amount);
    if (!Number.isSafeInteger(gatewayAmountPaise) || gatewayAmountPaise !== payableAmountPaise || order.currency !== "INR") {
      logger.error("razorpay.order_invalid_gateway_response", { keyMode });
      return NextResponse.json(
        { error: "Payment gateway returned an invalid order. Please try again.", code: "RAZORPAY_INVALID_ORDER_RESPONSE" },
        { status: 502, headers: { "Cache-Control": "no-store" } },
      );
    }

    const couponIdResolved = typeof mongoCoupon?._id === "string"
      ? mongoCoupon._id
      : typeof mongoCoupon?.id === "string"
        ? mongoCoupon.id
        : couponDoc?.id || null;
    await reserveWalletOrder(db, {
      orderId: order.id,
      uid: user.uid,
      topUpPaise,
      discountPaise,
      bonusPaise,
      payableAmountPaise,
      couponId: couponIdResolved,
      couponCode: normalizedCoupon || null,
      canonicalEmail: normalizedEmail,
      couponDiscountPercent: discountPercent,
      couponCreditAmount: creditAmount,
    }, mongoCoupon ? { ...mongoCoupon, id: couponIdResolved } : couponDoc?.ref || null);

    return NextResponse.json({
      orderId: order.id,
      amount: gatewayAmountPaise,
      currency: order.currency,
      keyId,
      walletAmount: amount,
      discount: discountPaise / 100,
      bonusAmount: bonusPaise / 100,
      payableAmount: payableAmountPaise / 100,
    });
  } catch (error) {
    const resolved = resolveApiError(error, "Unable to create payment order.");
    logger.error("razorpay.order_post_failed", {
      status: resolved.status,
      code: resolved.code || "INTERNAL_ERROR",
      errorMessage: sanitizeGatewayText(error instanceof Error ? error.message : resolved.error),
    });
    return NextResponse.json(
      { error: resolved.error, ...(resolved.code ? { code: resolved.code } : {}) },
      { status: resolved.status, headers: { "Cache-Control": "no-store" } },
    );
  }
}

export const POST = withApiRoute("/api/razorpay/order", handlePost);
