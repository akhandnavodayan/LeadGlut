import { NextRequest, NextResponse } from "next/server";
import { requireUser } from "../../../../lib/api-auth";
import { isQuotaExceededError, resolveApiError } from "../../../../lib/api-errors";
import { withApiRoute } from "../../../../lib/api-route";
import { recordAuditEvent } from "../../../../lib/audit-log";
import {
  fetchCashfreeSandboxOrder,
  fetchCashfreeSandboxOrderPayments,
  getCashfreePgConfig,
  mapCashfreeGatewayError,
  sanitizeCashfreeText,
} from "../../../../lib/cashfree";
import { adminServices } from "../../../../lib/firebase-admin";
import { enforceFirestoreRateLimit } from "../../../../lib/firestore-rate-limit";
import { isMongoConfigured, tryMongoCollection } from "../../../../lib/mongo-client";
import { getPaymentsProvider } from "../../../../lib/payment-provider";
import { activateWorkspacePlan } from "../../../../lib/plans-store";
import { loadAppPricingSettings } from "../../../../lib/pricing-config";
import { enforceRateLimit, extractClientIp } from "../../../../lib/rate-limit";
import { settleReferralOnFirstTopup } from "../../../../lib/referral-store";
import { logger } from "../../../../lib/structured-logger";
import { assertWorkspaceRole, resolveWorkspaceForUser } from "../../../../lib/team-store";
import { withSpan } from "../../../../lib/telemetry";
import { isTimeoutError, runWithTimeout } from "../../../../lib/timeout";
import { invalidateCachePrefix } from "../../../../lib/ttl-cache";
import { CashfreeVerifySchema, parseJsonWithSchema } from "../../../../lib/validation-schemas";
import { creditVerifiedWalletOrder } from "../../../../lib/wallet-ledger";

export const runtime = "nodejs";

async function handlePost(request: NextRequest) {
  try {
    const user = await requireUser(request, { allowQuotaFallback: true });
    const parsedBody = await parseJsonWithSchema(request, CashfreeVerifySchema, {
      fallbackMessage: "A valid Cashfree order ID is required.",
    });
    if (!parsedBody.ok) return parsedBody.response;
    const { orderId } = parsedBody.data;

    const provider = getPaymentsProvider();
    if (provider === "manual_upi") {
      return NextResponse.json(
        {
          error: "Cashfree verification is paused while Manual UPI recharge is active.",
          code: "MANUAL_UPI_ACTIVE",
        },
        { status: 409, headers: { "Cache-Control": "no-store" } },
      );
    }
    if (provider !== "cashfree_test" && provider !== "cashfree_prod") {
      return NextResponse.json(
        {
          error: "Cashfree verification is only enabled when PAYMENTS_PROVIDER is cashfree_test or cashfree_prod.",
          code: "CASHFREE_NOT_ACTIVE",
        },
        { status: 409, headers: { "Cache-Control": "no-store" } },
      );
    }

    const pgConfig = getCashfreePgConfig();
    if (!pgConfig.configured) {
      return NextResponse.json(
        { error: "Cashfree credentials are not configured.", code: "CASHFREE_NOT_CONFIGURED" },
        { status: 503, headers: { "Cache-Control": "no-store" } },
      );
    }

    const { db } = adminServices();
    const workspace = await resolveWorkspaceForUser(db, user);
    assertWorkspaceRole(workspace, ["owner"], "verify a wallet payment");

    const verifyRateKey = `cashfree-verify:${user.uid}:${pgConfig.credentialEpoch}`;
    let rate: { allowed: boolean; retryAfter: number };
    try {
      rate = await enforceFirestoreRateLimit(db, verifyRateKey, 30, 60 * 60 * 1000);
    } catch (error) {
      if (!isQuotaExceededError(error)) throw error;
      rate = enforceRateLimit(verifyRateKey, 30, 60 * 60 * 1000);
    }
    if (!rate.allowed) {
      const waitMins = Math.max(1, Math.ceil(rate.retryAfter / 60));
      return NextResponse.json(
        {
          error: `Payment verification limit reached. Please wait about ${waitMins} minute${waitMins === 1 ? "" : "s"} and try again.`,
          code: "PAYMENT_VERIFY_RATE_LIMITED",
          retryAfterSec: rate.retryAfter,
        },
        {
          status: 429,
          headers: { "Retry-After": String(rate.retryAfter), "Cache-Control": "no-store" },
        },
      );
    }

    // Timeout / retry reconciliation: if webhook or an earlier verify already credited this order, return settled balance.
    if (isMongoConfigured()) {
      const [ordersCol, walletCol] = await Promise.all([
        tryMongoCollection<Record<string, unknown>>("wallet_orders"),
        tryMongoCollection<Record<string, unknown>>("wallet_accounts"),
      ]);
      const existingOrder = ordersCol
        ? await ordersCol.findOne({ _id: orderId, uid: user.uid } as never).catch(() => null)
        : null;
      if (existingOrder?.status === "credited" && typeof existingOrder.paymentId === "string") {
        const walletDoc = walletCol
          ? await walletCol.findOne({ _id: user.uid } as never).catch(() => null)
          : null;
        return NextResponse.json(
          {
            balance: Number(walletDoc?.walletBalancePaise ?? 0) / 100,
            credited: false,
            alreadyVerified: true,
            firstRechargeBonusGranted: false,
            orderId,
            paymentId: existingOrder.paymentId,
          },
          { headers: { "Cache-Control": "no-store" } },
        );
      }
    }

    let order: {
      order_id?: string;
      order_status?: string;
      order_amount?: number;
      order_currency?: string;
      order_tags?: Record<string, string>;
    };
    let payments: Array<{
      cf_payment_id?: string | number;
      payment_status?: string;
      payment_amount?: number;
      payment_currency?: string;
    }>;
    try {
      [order, payments] = await withSpan("external.cashfree.verify_fetch", { kind: "CLIENT" }, () =>
        runWithTimeout(
          () =>
            Promise.all([
              fetchCashfreeSandboxOrder(orderId, { config: pgConfig, timeoutMs: 9_500 }),
              fetchCashfreeSandboxOrderPayments(orderId, { config: pgConfig, timeoutMs: 9_500 }),
            ]),
          9_500,
          "Verification timed out while checking Cashfree sandbox. Check your wallet balance or retry safely—you will never be double-credited.",
        ),
      );
    } catch (gatewayError) {
      const mapped = mapCashfreeGatewayError(
        0,
        null,
        gatewayError,
        "Unable to verify payment with Cashfree sandbox.",
      );
      logger.warn("cashfree.verify_gateway_failed", {
        mappedStatus: mapped.status,
        mappedCode: mapped.code,
        detail: sanitizeCashfreeText(mapped.message),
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

    if (order?.order_tags?.firebaseUid && String(order.order_tags.firebaseUid) !== user.uid) {
      return NextResponse.json(
        { error: "Payment order does not belong to this user." },
        { status: 403, headers: { "Cache-Control": "no-store" } },
      );
    }

    const orderStatus = String(order?.order_status || "").toUpperCase();
    const orderCurrency = String(order?.order_currency || "").toUpperCase();
    const orderAmountPaise = Math.round(Number(order?.order_amount ?? 0) * 100);
    const successfulPayment = Array.isArray(payments)
      ? payments.find(
          (item) =>
            item &&
            String(item.payment_status || "").toUpperCase() === "SUCCESS" &&
            String(item.payment_currency || "INR").toUpperCase() === "INR" &&
            item.cf_payment_id !== undefined &&
            item.cf_payment_id !== null,
        )
      : null;
    const paymentAmountPaise = Math.round(Number(successfulPayment?.payment_amount ?? 0) * 100);

    if (
      orderStatus !== "PAID" ||
      orderCurrency !== "INR" ||
      !successfulPayment ||
      !Number.isSafeInteger(orderAmountPaise) ||
      !Number.isSafeInteger(paymentAmountPaise) ||
      paymentAmountPaise !== orderAmountPaise ||
      paymentAmountPaise <= 0
    ) {
      return NextResponse.json(
        {
          error: "Cashfree sandbox payment has not completed for the expected order amount.",
          code: "PAYMENT_NOT_CAPTURED",
        },
        { status: 400, headers: { "Cache-Control": "no-store" } },
      );
    }

    const paymentId = `cf_pay_${String(successfulPayment.cf_payment_id).trim()}`;
    const result = await creditVerifiedWalletOrder(db, {
      uid: user.uid,
      orderId,
      paymentId,
      gatewayAmountPaise: paymentAmountPaise,
      gatewayCurrency: "INR",
    });

    if (result.credited) {
      const purpose = order?.order_tags?.purpose;
      if (purpose !== "plan_upgrade") {
        await settleReferralOnFirstTopup(db, user.uid, result.topUpAmountPaise).catch(() => undefined);
      }
      if (purpose === "plan_upgrade" && typeof order?.order_tags?.planId === "string") {
        const pricingSettings = await loadAppPricingSettings({ db }).catch(() => null);
        await activateWorkspacePlan({
          db,
          userId: user.uid,
          planId: order.order_tags.planId,
          orderId,
          paymentId,
          pricingSettings,
        }).catch(() => undefined);
      }
      await recordAuditEvent({
        actorUid: user.uid,
        actorRole: "user",
        action: "wallet.cashfree_topup_verified",
        targetType: "wallet",
        targetId: user.uid,
        ip: extractClientIp(request.headers),
        details: {
          orderId,
          paymentId,
          amountPaise: paymentAmountPaise,
          firstRechargeBonusGranted: result.firstRechargeBonusGranted === true,
          environment: pgConfig.environment,
        },
      });
    }

    invalidateCachePrefix("admin:");
    return NextResponse.json(
      {
        balance: result.balancePaise / 100,
        credited: result.credited,
        firstRechargeBonusGranted: result.firstRechargeBonusGranted === true,
        orderId,
        paymentId,
      },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    if (isTimeoutError(error)) {
      return NextResponse.json(
        {
          error:
            "Verification timed out while checking Cashfree sandbox. Check your wallet balance or retry safely—you will never be double-credited.",
          code: "PAYMENT_VERIFY_TIMEOUT",
        },
        { status: 504, headers: { "Cache-Control": "no-store" } },
      );
    }
    const resolved = resolveApiError(error, "Unable to verify Cashfree payment.");
    return NextResponse.json(
      { error: resolved.error, ...(resolved.code ? { code: resolved.code } : {}) },
      { status: resolved.status, headers: { "Cache-Control": "no-store" } },
    );
  }
}

export const POST = withApiRoute("/api/cashfree/verify", handlePost);
