import crypto from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { requireUser } from "../../../../lib/api-auth";
import {
  isFirestoreQuotaOpen,
  isQuotaExceededError,
  resolveApiError,
  runFirestoreWithGuard,
} from "../../../../lib/api-errors";
import { withApiRoute } from "../../../../lib/api-route";
import {
  createCashfreeSandboxOrder,
  getCashfreePgConfig,
  mapCashfreeGatewayError,
  sanitizeCashfreeText,
} from "../../../../lib/cashfree";
import { canonicalEmail } from "../../../../lib/email-identity";
import { adminServices } from "../../../../lib/firebase-admin";
import { enforceFirestoreRateLimit } from "../../../../lib/firestore-rate-limit";
import { isMongoConfigured, tryMongoCollection } from "../../../../lib/mongo-client";
import { getPaymentsProvider } from "../../../../lib/payment-provider";
import { loadAppPricingSettings } from "../../../../lib/pricing-config";
import { enforceRateLimit } from "../../../../lib/rate-limit";
import { logger } from "../../../../lib/structured-logger";
import { assertWorkspaceRole, resolveWorkspaceForUser } from "../../../../lib/team-store";
import { withSpan } from "../../../../lib/telemetry";
import { runWithTimeout } from "../../../../lib/timeout";
import { CashfreeOrderSchema, parseJsonWithSchema } from "../../../../lib/validation-schemas";
import { reserveWalletOrder } from "../../../../lib/wallet-ledger";

export const runtime = "nodejs";

function resolveCustomerPhone(rawPhone: unknown): string {
  const digits = String(rawPhone || "").replace(/\D/g, "");
  if (digits.length >= 10) return digits.slice(-10);
  return "9999999999";
}

function buildSandboxNotifyUrl(): string | undefined {
  const appUrl = String(
    process.env.NEXT_PUBLIC_SITE_URL || process.env.NEXT_PUBLIC_APP_URL || process.env.APP_URL || "",
  )
    .trim()
    .replace(/\/+$/, "");
  if (!appUrl.startsWith("https://")) return undefined;
  return `${appUrl}/api/webhooks/cashfree`;
}

async function handlePost(request: NextRequest) {
  try {
    const user = await requireUser(request, { allowQuotaFallback: true });
    const parsedBody = await parseJsonWithSchema(request, CashfreeOrderSchema, {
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

    const provider = getPaymentsProvider();
    if (provider === "manual_upi") {
      return NextResponse.json(
        {
          error: "Online gateway checkout is paused while Manual UPI recharge is active.",
          code: "MANUAL_UPI_ACTIVE",
        },
        { status: 409, headers: { "Cache-Control": "no-store" } },
      );
    }
    if (provider !== "cashfree_test" && provider !== "cashfree_prod") {
      return NextResponse.json(
        {
          error: "Cashfree checkout is only enabled when PAYMENTS_PROVIDER is cashfree_test or cashfree_prod.",
          code: "CASHFREE_NOT_ACTIVE",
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

    const pgConfig = getCashfreePgConfig();
    if (!pgConfig.configured) {
      logger.warn("cashfree.order_missing_keys", {
        hasClientId: Boolean(pgConfig.clientId),
        hasClientSecret: Boolean(pgConfig.clientSecret),
      });
      return NextResponse.json(
        { error: "Cashfree sandbox credentials are not configured.", code: "CASHFREE_NOT_CONFIGURED" },
        { status: 503, headers: { "Cache-Control": "no-store" } },
      );
    }

    const rateKey = `cashfree-order:${user.uid}:${pgConfig.credentialEpoch}`;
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
      const expiresAt =
        rawExpires && typeof rawExpires === "object" && "toDate" in rawExpires && typeof rawExpires.toDate === "function"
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
    const discountPaise = Math.floor((topUpPaise * discountPercent) / 100);
    const bonusPaise = creditAmount * 100;
    const payableAmountPaise = Math.max(100, topUpPaise - discountPaise);

    const walletCol = isMongoConfigured()
      ? await tryMongoCollection<Record<string, unknown>>("wallet_accounts").catch(() => null)
      : null;
    const mongoWallet = walletCol
      ? await walletCol.findOne({ _id: user.uid } as never).catch(() => null)
      : null;
    const customerPhone = resolveCustomerPhone(
      mongoWallet?.phoneE164 || (user as { phone_number?: unknown }).phone_number,
    );
    const orderId = `cf_ord_${user.uid.replace(/[^a-zA-Z0-9]/g, "").slice(0, 10)}_${Date.now()}_${crypto
      .randomBytes(3)
      .toString("hex")}`.slice(0, 48);
    const notifyUrl = buildSandboxNotifyUrl();

    let gatewayOrder: {
      order_id?: string;
      payment_session_id?: string;
      order_amount?: number;
      order_currency?: string;
    };
    try {
      gatewayOrder = await withSpan("external.cashfree.orders_create", { kind: "CLIENT" }, () =>
        runWithTimeout(
          () =>
            createCashfreeSandboxOrder(
              {
                orderId,
                orderAmountInr: payableAmountPaise / 100,
                customerDetails: {
                  customerId: user.uid,
                  customerEmail: user.email || "noreply@leadglut.in",
                  customerPhone,
                  customerName: user.name || undefined,
                },
                ...(notifyUrl ? { orderMeta: { notify_url: notifyUrl } } : {}),
                orderNote: `LeadGlut Wallet Top-Up ₹${amount}`,
                orderTags: {
                  firebaseUid: user.uid,
                  purpose: "wallet_topup",
                  topUpPaise: String(topUpPaise),
                  discountPaise: String(discountPaise),
                  bonusPaise: String(bonusPaise),
                  coupon: normalizedCoupon,
                },
              },
              { config: pgConfig, timeoutMs: 12_000 },
            ),
          12_000,
          "Cashfree sandbox timed out while creating your order. Please try again.",
        ),
      );
    } catch (gatewayError) {
      const mapped = mapCashfreeGatewayError(0, null, gatewayError, "Unable to create Cashfree sandbox order.");
      logger.warn("cashfree.order_gateway_failed", {
        amountPaise: payableAmountPaise,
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

    const gatewayOrderId = typeof gatewayOrder?.order_id === "string" ? gatewayOrder.order_id.trim() : orderId;
    const paymentSessionId =
      typeof gatewayOrder?.payment_session_id === "string" ? gatewayOrder.payment_session_id.trim() : "";
    const gatewayAmountPaise = Math.round(Number(gatewayOrder?.order_amount ?? 0) * 100);
    const gatewayCurrency = String(gatewayOrder?.order_currency || "INR").toUpperCase();
    if (
      !paymentSessionId ||
      gatewayOrderId !== orderId ||
      gatewayCurrency !== "INR" ||
      !Number.isSafeInteger(gatewayAmountPaise) ||
      gatewayAmountPaise !== payableAmountPaise
    ) {
      logger.error("cashfree.order_invalid_gateway_response", { orderId });
      return NextResponse.json(
        {
          error: "Cashfree sandbox returned an invalid order response. Please try again.",
          code: "CASHFREE_INVALID_ORDER_RESPONSE",
        },
        { status: 502, headers: { "Cache-Control": "no-store" } },
      );
    }

    const couponIdResolved =
      typeof mongoCoupon?._id === "string"
        ? mongoCoupon._id
        : typeof mongoCoupon?.id === "string"
          ? mongoCoupon.id
          : couponDoc?.id || null;

    await reserveWalletOrder(
      db,
      {
        orderId,
        uid: user.uid,
        provider,
        environment: pgConfig.environment,
        topUpPaise,
        discountPaise,
        bonusPaise,
        payableAmountPaise,
        couponId: couponIdResolved,
        couponCode: normalizedCoupon || null,
        canonicalEmail: normalizedEmail,
        couponDiscountPercent: discountPercent,
        couponCreditAmount: creditAmount,
      },
      mongoCoupon ? { ...mongoCoupon, id: couponIdResolved } : couponDoc?.ref || null,
    );

    return NextResponse.json(
      {
        provider,
        environment: pgConfig.environment,
        orderId,
        paymentSessionId,
        amount: gatewayAmountPaise,
        currency: gatewayCurrency,
        walletAmount: amount,
        discount: discountPaise / 100,
        bonusAmount: bonusPaise / 100,
        payableAmount: payableAmountPaise / 100,
      },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    const resolved = resolveApiError(error, "Unable to create Cashfree payment order.");
    logger.error("cashfree.order_post_failed", {
      status: resolved.status,
      code: resolved.code || "INTERNAL_ERROR",
      errorMessage: sanitizeCashfreeText(error instanceof Error ? error.message : resolved.error),
    });
    return NextResponse.json(
      { error: resolved.error, ...(resolved.code ? { code: resolved.code } : {}) },
      { status: resolved.status, headers: { "Cache-Control": "no-store" } },
    );
  }
}

export const POST = withApiRoute("/api/cashfree/order", handlePost);
