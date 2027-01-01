import crypto from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { adminServices } from "../../../../lib/firebase-admin";
import { resolveApiError } from "../../../../lib/api-errors";
import { isMongoConfigured, tryMongoCollection } from "../../../../lib/mongo-client";
import { activateWorkspacePlan, getPlanDefinition, updateWorkspaceAutopayState } from "../../../../lib/plans-store";
import { loadAppPricingSettings } from "../../../../lib/pricing-config";
import { enforceRateLimit, extractClientIp } from "../../../../lib/rate-limit";
import { sanitizeGatewayText } from "../../../../lib/razorpay-errors";
import { settleReferralOnFirstTopup } from "../../../../lib/referral-store";
import { logger } from "../../../../lib/structured-logger";
import { invalidateCachePrefix } from "../../../../lib/ttl-cache";
import { creditVerifiedSubscriptionPayment, creditVerifiedWalletOrder } from "../../../../lib/wallet-ledger";
import { withApiRoute } from "../../../../lib/api-route";

export const runtime = "nodejs";

async function handlePost(request: NextRequest) {
  try {
    const ip = extractClientIp(request.headers);
    const rate = enforceRateLimit(`razorpay-webhook:${ip}`, 180, 60 * 1000);
    if (!rate.allowed) {
      return NextResponse.json(
        { error: "Too many webhook requests.", code: "RAZORPAY_WEBHOOK_RATE_LIMITED" },
        { status: 429, headers: { "Retry-After": String(rate.retryAfter), "Cache-Control": "no-store" } },
      );
    }
    const webhookSecret = process.env.RAZORPAY_WEBHOOK_SECRET?.trim() || "";
    if (!webhookSecret) {
      logger.warn("razorpay.webhook_missing_secret", {});
      return NextResponse.json(
        { error: "Razorpay webhook secret is not configured.", code: "RAZORPAY_WEBHOOK_NOT_CONFIGURED" },
        { status: 503, headers: { "Cache-Control": "no-store" } },
      );
    }

    const signature = request.headers.get("x-razorpay-signature")?.trim() || "";
    if (!/^[a-f\d]{64}$/i.test(signature)) {
      logger.warn("razorpay.webhook_invalid_signature", { reason: "missing_or_malformed" });
      return NextResponse.json(
        { error: "Invalid webhook signature.", code: "INVALID_WEBHOOK_SIGNATURE" },
        { status: 401, headers: { "Cache-Control": "no-store" } },
      );
    }

    const rawBody = await request.text();
    const expectedDigest = crypto
      .createHmac("sha256", webhookSecret)
      .update(rawBody)
      .digest();
    const receivedDigest = Buffer.from(signature, "hex");
    if (
      expectedDigest.length !== receivedDigest.length ||
      !crypto.timingSafeEqual(expectedDigest, receivedDigest)
    ) {
      logger.warn("razorpay.webhook_invalid_signature", { reason: "hmac_mismatch" });
      return NextResponse.json(
        { error: "Invalid webhook signature.", code: "INVALID_WEBHOOK_SIGNATURE" },
        { status: 401, headers: { "Cache-Control": "no-store" } },
      );
    }

    let payload: {
      event?: string;
      payload?: {
        payment?: {
          entity?: {
            id?: string;
            order_id?: string;
            invoice_id?: string;
            amount?: number;
            currency?: string;
            status?: string;
            error_code?: string;
            error_description?: string;
            notes?: Record<string, unknown>;
          };
        };
        order?: {
          entity?: {
            id?: string;
            notes?: Record<string, unknown>;
          };
        };
        subscription?: {
          entity?: {
            id?: string;
            plan_id?: string;
            status?: string;
            current_end?: number | null;
            charge_at?: number | null;
            notes?: Record<string, unknown>;
          };
        };
      };
    };
    try {
      payload = JSON.parse(rawBody);
    } catch {
      return NextResponse.json(
        { error: "Invalid JSON payload.", code: "INVALID_WEBHOOK_PAYLOAD" },
        { status: 400, headers: { "Cache-Control": "no-store" } },
      );
    }

    if (payload.event === "payment.failed") {
      const failedPayment = payload.payload?.payment?.entity;
      logger.warn("razorpay.webhook_payment_failed", {
        event: payload.event,
        orderId: typeof failedPayment?.order_id === "string" ? failedPayment.order_id.slice(0, 32) : null,
        paymentId: typeof failedPayment?.id === "string" ? failedPayment.id.slice(0, 32) : null,
        reasonCode: typeof failedPayment?.error_code === "string" ? failedPayment.error_code.slice(0, 48) : null,
        reasonDescription: sanitizeGatewayText(failedPayment?.error_description || ""),
      });
      return NextResponse.json(
        { ok: true, ignored: true, recorded: true },
        { headers: { "Cache-Control": "no-store" } },
      );
    }

    if (
      payload.event === "subscription.activated" ||
      payload.event === "subscription.charged" ||
      payload.event === "subscription.authenticated" ||
      payload.event === "subscription.pending" ||
      payload.event === "subscription.halted" ||
      payload.event === "subscription.cancelled" ||
      payload.event === "subscription.completed" ||
      payload.event === "subscription.paused" ||
      payload.event === "subscription.resumed"
    ) {
      const subscription = payload.payload?.subscription?.entity;
      const payment = payload.payload?.payment?.entity;
      const subscriptionId = typeof subscription?.id === "string" ? subscription.id.trim() : "";
      const subNotes = subscription?.notes && typeof subscription.notes === "object" ? subscription.notes : {};
      const uid = typeof subNotes.firebaseUid === "string" ? subNotes.firebaseUid.trim() : "";
      const planId = typeof subNotes.planId === "string" ? subNotes.planId.trim() : "starter";

      if (!subscriptionId || !uid) {
        return NextResponse.json({ ok: true, skipped: true }, { headers: { "Cache-Control": "no-store" } });
      }

      const { db } = adminServices();
      const nextUnix = Number(subscription?.charge_at || subscription?.current_end || 0);
      const nextBillingAt = nextUnix > 0 ? new Date(nextUnix * 1000) : null;
      const subStatus = typeof subscription?.status === "string" ? subscription.status : payload.event.split(".")[1];

      const pricingSettings = await loadAppPricingSettings({ db }).catch(() => null);
      if (payload.event === "subscription.charged" || payload.event === "subscription.activated") {
        let credited = false;
        const plan = getPlanDefinition(planId, pricingSettings);
        const subsCol = isMongoConfigured()
          ? await tryMongoCollection<Record<string, unknown>>("workspace_subscriptions").catch(() => null)
          : null;
        const storedSub = subsCol
          ? await subsCol.findOne({ _id: subscriptionId } as never).catch(() => null)
          : null;
        const storedExpectedPaise = Number(storedSub?.amountPaise ?? 0);
        const expectedPlanPaise =
          Number.isSafeInteger(storedExpectedPaise) && storedExpectedPaise > 0
            ? storedExpectedPaise
            : plan.priceInr * 100;
        const paymentId = typeof payment?.id === "string" ? payment.id.trim() : "";
        const amountPaise = Number(payment?.amount ?? 0);
        if (
          paymentId &&
          payment?.status === "captured" &&
          payment?.currency === "INR" &&
          Number.isSafeInteger(amountPaise) &&
          amountPaise === expectedPlanPaise &&
          plan.id !== "payg"
        ) {
          const creditRes = await creditVerifiedSubscriptionPayment(db, {
            uid,
            subscriptionId,
            paymentId,
            planId: plan.id,
            gatewayAmountPaise: amountPaise,
            gatewayCurrency: "INR",
            note: `${plan.name} · Monthly Autopay renewal`,
          });
          credited = creditRes.credited;
        }

        const durationDays =
          nextBillingAt && nextBillingAt.getTime() > Date.now()
            ? Math.max(30, Math.ceil((nextBillingAt.getTime() - Date.now()) / (24 * 60 * 60 * 1000)) + 2)
            : 32;
        await activateWorkspacePlan({
          db,
          userId: uid,
          planId: plan.id,
          subscriptionId,
          paymentId: paymentId || null,
          billingMode: "autopay",
          autopayEnabled: true,
          autopayStatus: subStatus || "active",
          nextBillingAt,
          durationDays,
          pricingSettings,
        });
        invalidateCachePrefix("admin:");
        return NextResponse.json(
          { ok: true, subscriptionId, event: payload.event, credited },
          { headers: { "Cache-Control": "no-store" } },
        );
      }

      const activeStatuses = new Set(["authenticated", "active", "resumed"]);
      await updateWorkspaceAutopayState({
        db,
        userId: uid,
        subscriptionId,
        autopayEnabled: activeStatuses.has(subStatus),
        autopayStatus: subStatus,
        nextBillingAt: activeStatuses.has(subStatus) ? nextBillingAt : null,
      });
      invalidateCachePrefix("admin:");
      return NextResponse.json(
        { ok: true, subscriptionId, event: payload.event, status: subStatus },
        { headers: { "Cache-Control": "no-store" } },
      );
    }

    if (payload.event !== "payment.captured" && payload.event !== "order.paid") {
      return NextResponse.json({ ok: true, ignored: true }, { headers: { "Cache-Control": "no-store" } });
    }

    const payment = payload.payload?.payment?.entity;
    const order = payload.payload?.order?.entity;
    const paymentId = payment?.id;
    const orderId = payment?.order_id || order?.id;
    const notes = {
      ...(order?.notes && typeof order.notes === "object" ? order.notes : {}),
      ...(payment?.notes && typeof payment.notes === "object" ? payment.notes : {}),
    };
    const uid = typeof notes.firebaseUid === "string" ? notes.firebaseUid.trim() : "";
    const amountPaise = Number(payment?.amount ?? 0);

    // Recurring subscription charges fire both payment.captured and subscription.charged; avoid 404 ORDER_NOT_FOUND
    if (notes.purpose === "plan_autopay") {
      return NextResponse.json(
        { ok: true, skipped: true, reason: "handled_by_subscription_event" },
        { headers: { "Cache-Control": "no-store" } },
      );
    }

    if (
      !paymentId ||
      !orderId ||
      !uid ||
      payment?.status !== "captured" ||
      payment?.currency !== "INR" ||
      !Number.isSafeInteger(amountPaise) ||
      amountPaise <= 0
    ) {
      return NextResponse.json({ ok: true, skipped: true }, { headers: { "Cache-Control": "no-store" } });
    }

    const { db } = adminServices();
    let result: {
      credited: boolean;
      balancePaise: number;
      firstRechargeBonusGranted?: boolean;
      topUpAmountPaise: number;
    };
    try {
      result = await creditVerifiedWalletOrder(db, {
        uid,
        orderId,
        paymentId,
        gatewayAmountPaise: amountPaise,
        gatewayCurrency: "INR",
      });
    } catch (orderErr) {
      const code = orderErr && typeof orderErr === "object" && "code" in orderErr
        ? String((orderErr as { code?: unknown }).code || "")
        : "";
      // Razorpay auto-generates invoice orders for subscription renewals without wallet_orders rows
      if (code === "ORDER_NOT_FOUND" && payment?.invoice_id) {
        return NextResponse.json(
          { ok: true, skipped: true, reason: "subscription_invoice_payment" },
          { headers: { "Cache-Control": "no-store" } },
        );
      }
      throw orderErr;
    }

    if (result.credited) {
      if (notes.purpose !== "plan_upgrade") {
        await settleReferralOnFirstTopup(db, uid, result.topUpAmountPaise).catch(() => undefined);
      }
      if (notes.purpose === "plan_upgrade" && typeof notes.planId === "string") {
        const pricingSettings = await loadAppPricingSettings({ db }).catch(() => null);
        await activateWorkspacePlan({
          db,
          userId: uid,
          planId: notes.planId,
          orderId,
          paymentId,
          pricingSettings,
        }).catch(() => undefined);
      }
    }
    invalidateCachePrefix("admin:");

    return NextResponse.json(
      {
        ok: true,
        credited: result.credited,
        orderId,
        paymentId,
      },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    const resolved = resolveApiError(error, "Webhook processing failed.");
    logger.error("razorpay.webhook_post_failed", {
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

export const POST = withApiRoute("/api/razorpay/webhook", handlePost);
