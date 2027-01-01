import { NextRequest, NextResponse } from "next/server";
import crypto from "node:crypto";
import { requireUser } from "../../../../lib/api-auth";
import Razorpay from "razorpay";
import { adminServices } from "../../../../lib/firebase-admin";
import { enforceFirestoreRateLimit } from "../../../../lib/firestore-rate-limit";
import { enforceRateLimit, extractClientIp } from "../../../../lib/rate-limit";
import { recordAuditEvent } from "../../../../lib/audit-log";
import { recordSuspiciousActivity } from "../../../../lib/security-activity";
import { isQuotaExceededError, resolveApiError } from "../../../../lib/api-errors";
import { isMongoConfigured, tryMongoCollection } from "../../../../lib/mongo-client";
import { invalidateCachePrefix } from "../../../../lib/ttl-cache";
import { settleReferralOnFirstTopup } from "../../../../lib/referral-store";
import { activateWorkspacePlan } from "../../../../lib/plans-store";
import { loadAppPricingSettings } from "../../../../lib/pricing-config";
import { assertWorkspaceRole, resolveWorkspaceForUser } from "../../../../lib/team-store";
import { creditVerifiedWalletOrder } from "../../../../lib/wallet-ledger";
import { isTimeoutError, runWithTimeout } from "../../../../lib/timeout";
import { withSpan } from "../../../../lib/telemetry";
import { withApiRoute } from "../../../../lib/api-route";
import { logger } from "../../../../lib/structured-logger";
import {
  getRazorpayCredentialEpoch,
  mapRazorpayGatewayError,
  sanitizeGatewayText,
} from "../../../../lib/razorpay-errors";
import { parseJsonWithSchema, RazorpayVerifySchema } from "../../../../lib/validation-schemas";

async function handlePost(request: NextRequest) {
  try {
    const user = await requireUser(request, { allowQuotaFallback: true });
    const { db } = adminServices();
    const workspace = await resolveWorkspaceForUser(db, user);
    assertWorkspaceRole(workspace, ["owner"], "verify workspace payments");
    const parsedBody = await parseJsonWithSchema(request, RazorpayVerifySchema, {
      fallbackMessage: "Incomplete payment verification request.",
    });
    if (!parsedBody.ok) return parsedBody.response;
    const { razorpay_order_id: orderId, razorpay_payment_id: paymentId, razorpay_signature: signature } = parsedBody.data;
    const secret = process.env.RAZORPAY_KEY_SECRET?.trim() || "";
    const keyId = process.env.RAZORPAY_KEY_ID?.trim() || "";
    if (!secret || !keyId) {
      return NextResponse.json(
        { error: "Razorpay is not configured on the server.", code: "RAZORPAY_NOT_CONFIGURED" },
        { status: 503, headers: { "Cache-Control": "no-store" } },
      );
    }

    const credentialEpoch = getRazorpayCredentialEpoch(keyId, secret);
    const rateKey = `payment-verify:${user.uid}:${credentialEpoch}`;
    let durableRate: { allowed: boolean; retryAfter: number };
    try {
      durableRate = await enforceFirestoreRateLimit(db, rateKey, 30, 60 * 60 * 1000);
    } catch (error) {
      if (!isQuotaExceededError(error)) throw error;
      durableRate = enforceRateLimit(rateKey, 30, 60 * 60 * 1000);
    }
    if (!durableRate.allowed) {
      return NextResponse.json(
        {
          error: "Payment verification rate limit reached.",
          code: "PAYMENT_VERIFY_RATE_LIMITED",
          retryAfterSec: durableRate.retryAfter,
        },
        { status: 429, headers: { "Retry-After": String(durableRate.retryAfter), "Cache-Control": "no-store" } },
      );
    }
    const rate = enforceRateLimit(rateKey, 30, 60 * 60 * 1000);
    if (!rate.allowed) {
      await recordSuspiciousActivity(db, user.uid, 5, "Repeated payment verification requests").catch(() => undefined);
      return NextResponse.json(
        {
          error: "Payment verification rate limit reached.",
          code: "PAYMENT_VERIFY_RATE_LIMITED",
          retryAfterSec: rate.retryAfter,
        },
        { status: 429, headers: { "Retry-After": String(rate.retryAfter), "Cache-Control": "no-store" } },
      );
    }

    const expected = crypto.createHmac("sha256", secret)
      .update(`${orderId}|${paymentId}`)
      .digest();
    const received = Buffer.from(signature, "hex");
    if (received.length !== expected.length || !crypto.timingSafeEqual(expected, received)) {
      await recordSuspiciousActivity(adminServices().db, user.uid, 8, "Invalid Razorpay payment signature").catch(() => undefined);
      return NextResponse.json(
        { error: "Invalid payment signature.", code: "INVALID_PAYMENT_SIGNATURE" },
        { status: 400, headers: { "Cache-Control": "no-store" } },
      );
    }

    // Payment timeout reconciliation: if a prior attempt already claimed & credited this paymentId before timing out,
    // return the settled wallet balance cleanly without contacting the gateway again or double-crediting.
    if (isMongoConfigured()) {
      const [claimsCol, walletCol] = await Promise.all([
        tryMongoCollection<Record<string, unknown>>("wallet_payment_claims"),
        tryMongoCollection<Record<string, unknown>>("wallet_accounts"),
      ]);
      const existingClaim = claimsCol
        ? await claimsCol.findOne({ paymentId, uid: user.uid }).catch(() => null)
        : null;
      if (existingClaim && String(existingClaim.orderId || "") === orderId) {
        const walletDoc = walletCol ? await walletCol.findOne({ _id: user.uid } as never).catch(() => null) : null;
        return NextResponse.json({
          balance: Number(walletDoc?.walletBalancePaise ?? 0) / 100,
          credited: false,
          alreadyVerified: true,
          firstRechargeBonusGranted: false,
        });
      }
    }

    const razorpay = new Razorpay({ key_id: keyId, key_secret: secret });
    type VerifiedOrderShape = {
      id: string;
      amount: number | string;
      currency: string;
      notes?: Record<string, string | number | null | undefined>;
    };
    type VerifiedPaymentShape = {
      id: string;
      order_id: string | null;
      amount: number | string;
      currency: string;
      status: string;
    };
    let order: VerifiedOrderShape;
    let payment: VerifiedPaymentShape;
    try {
      [order, payment] = await withSpan(
        "external.razorpay.verify_fetch",
        { kind: "CLIENT" },
        () =>
          runWithTimeout(
            () =>
              Promise.all([
                razorpay.orders.fetch(orderId) as unknown as Promise<VerifiedOrderShape>,
                razorpay.payments.fetch(paymentId) as unknown as Promise<VerifiedPaymentShape>,
              ]),
            9_500,
            "Verification timed out while checking Razorpay. Check your wallet balance or retry safely—you will never be double-credited.",
          ),
      );
    } catch (gatewayError) {
      const mapped = mapRazorpayGatewayError(gatewayError, "Unable to verify payment with Razorpay.");
      const sdkObj = gatewayError && typeof gatewayError === "object" ? (gatewayError as Record<string, unknown>) : {};
      const rzpErr = sdkObj.error && typeof sdkObj.error === "object" ? (sdkObj.error as Record<string, unknown>) : {};
      logger.warn("razorpay.verify_gateway_failed", {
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
    const orderAmountPaise = Number(order.amount);
    const paymentAmountPaise = Number(payment.amount);
    if (order.notes?.firebaseUid !== user.uid) {
      return NextResponse.json({ error: "Payment order does not belong to this user." }, { status: 403 });
    }
    if (
      payment.order_id !== orderId ||
      payment.status !== "captured" ||
      payment.currency !== "INR" ||
      order.currency !== "INR" ||
      !Number.isSafeInteger(orderAmountPaise) ||
      !Number.isSafeInteger(paymentAmountPaise) ||
      paymentAmountPaise !== orderAmountPaise
    ) {
      return NextResponse.json(
        { error: "Payment has not been captured for the expected order amount.", code: "PAYMENT_NOT_CAPTURED" },
        { status: 400, headers: { "Cache-Control": "no-store" } },
      );
    }

    const result = await creditVerifiedWalletOrder(db, {
      uid: user.uid,
      orderId,
      paymentId,
      gatewayAmountPaise: paymentAmountPaise,
      gatewayCurrency: payment.currency,
    });
    if (result.credited) {
      if (order.notes?.purpose !== "plan_upgrade") {
        await settleReferralOnFirstTopup(db, user.uid, result.topUpAmountPaise).catch(() => undefined);
      }
      if (order.notes?.purpose === "plan_upgrade" && typeof order.notes?.planId === "string") {
        const pricingSettings = await loadAppPricingSettings({ db }).catch(() => null);
        await activateWorkspacePlan({
          db,
          userId: user.uid,
          planId: order.notes.planId,
          orderId,
          paymentId,
          pricingSettings,
        }).catch(() => undefined);
      }
      await recordAuditEvent({
        actorUid: user.uid,
        actorRole: "user",
        action: "wallet.topup_verified",
        targetType: "wallet",
        targetId: user.uid,
        ip: extractClientIp(request.headers),
        details: {
          orderId,
          paymentId,
          amountPaise: paymentAmountPaise,
          firstRechargeBonusGranted: result.firstRechargeBonusGranted === true,
        },
      });
    }
    invalidateCachePrefix("admin:");
    return NextResponse.json({
      balance: result.balancePaise / 100,
      credited: result.credited,
      firstRechargeBonusGranted: result.firstRechargeBonusGranted === true,
    });
  } catch (error) {
    if (isTimeoutError(error)) {
      return NextResponse.json(
        {
          error:
            "Verification timed out while checking Razorpay. Check your wallet balance or retry safely—you will never be double-credited.",
          code: "PAYMENT_VERIFY_TIMEOUT",
        },
        { status: 504, headers: { "Cache-Control": "no-store" } },
      );
    }
    const resolved = resolveApiError(error, "Unable to verify payment.");
    return NextResponse.json(
      { error: resolved.error, ...(resolved.code ? { code: resolved.code } : {}) },
      { status: resolved.status, headers: { "Cache-Control": "no-store" } },
    );
  }
}

export const POST = withApiRoute("/api/razorpay/verify", handlePost);
