import crypto from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { resolveApiError } from "../../../../lib/api-errors";
import { withApiRoute } from "../../../../lib/api-route";
import { sanitizeCashfreeText, verifyCashfreeWebhookSignature } from "../../../../lib/cashfree";
import { adminServices } from "../../../../lib/firebase-admin";
import { isMongoConfigured, tryMongoCollection } from "../../../../lib/mongo-client";
import { activateWorkspacePlan, getPlanDefinition, updateWorkspaceAutopayState } from "../../../../lib/plans-store";
import { loadAppPricingSettings } from "../../../../lib/pricing-config";
import { enforceRateLimit, extractClientIp } from "../../../../lib/rate-limit";
import { settleReferralOnFirstTopup } from "../../../../lib/referral-store";
import { logger } from "../../../../lib/structured-logger";
import { invalidateCachePrefix } from "../../../../lib/ttl-cache";
import { creditVerifiedSubscriptionPayment, creditVerifiedWalletOrder } from "../../../../lib/wallet-ledger";

export const runtime = "nodejs";

function collectCashfreeWebhookSecrets(): string[] {
  return Array.from(
    new Set(
      [
        process.env.CASHFREE_PROD_WEBHOOK_SECRET,
        process.env.CASHFREE_WEBHOOK_SECRET,
        process.env.CASHFREE_PROD_CLIENT_SECRET,
        process.env.CASHFREE_CLIENT_SECRET,
        process.env.CASHFREE_PROD_SUBSCRIPTIONS_CLIENT_SECRET,
        process.env.CASHFREE_SUBSCRIPTIONS_CLIENT_SECRET,
      ]
        .map((val) => String(val || "").trim())
        .filter(Boolean),
    ),
  );
}

function buildWebhookEventClaimKey(rawKey: string): string {
  return crypto.createHash("sha256").update(rawKey).digest("hex");
}

async function hasProcessedWebhookEvent(
  db: FirebaseFirestore.Firestore,
  rawEventKey: string,
): Promise<boolean> {
  if (!rawEventKey) return false;
  const claimId = buildWebhookEventClaimKey(rawEventKey);
  if (isMongoConfigured()) {
    const col = await tryMongoCollection<Record<string, unknown>>("cashfree_webhook_events").catch(() => null);
    if (col) {
      const existing = await col.findOne({ _id: claimId } as never).catch(() => null);
      if (existing?.status === "completed") return true;
    }
  }
  try {
    const snap = await db.collection("cashfree_webhook_events").doc(claimId).get();
    if (snap.exists && snap.get("status") === "completed") return true;
  } catch {
    // Allow order/payment claim idempotency below to guard when Firestore read is unavailable
  }
  return false;
}

async function markWebhookEventProcessed(
  db: FirebaseFirestore.Firestore,
  rawEventKey: string,
  metadata: { eventType: string; subscriptionId?: string | null; orderId?: string | null; paymentId?: string | null },
): Promise<void> {
  if (!rawEventKey) return;
  const claimId = buildWebhookEventClaimKey(rawEventKey);
  const now = new Date();
  const record = {
    eventKey: rawEventKey.slice(0, 160),
    eventType: metadata.eventType,
    ...(metadata.subscriptionId ? { subscriptionId: metadata.subscriptionId } : {}),
    ...(metadata.orderId ? { orderId: metadata.orderId } : {}),
    ...(metadata.paymentId ? { paymentId: metadata.paymentId } : {}),
    status: "completed",
    processedAt: now,
  };
  if (isMongoConfigured()) {
    const col = await tryMongoCollection<Record<string, unknown>>("cashfree_webhook_events").catch(() => null);
    if (col) {
      await col
        .updateOne({ _id: claimId } as never, { $set: record, $setOnInsert: { createdAt: now } }, { upsert: true })
        .catch(() => undefined);
    }
  }
  try {
    await db.collection("cashfree_webhook_events").doc(claimId).set(record, { merge: true });
  } catch {
    // Best-effort Firestore audit sync
  }
}

async function resolveOrderOwnerUid(db: FirebaseFirestore.Firestore, orderId: string): Promise<string> {
  if (isMongoConfigured()) {
    const ordersCol = await tryMongoCollection<Record<string, unknown>>("wallet_orders").catch(() => null);
    const mongoOrder = ordersCol
      ? await ordersCol.findOne({ _id: orderId } as never).catch(() => null)
      : null;
    if (typeof mongoOrder?.uid === "string" && mongoOrder.uid.trim()) {
      return mongoOrder.uid.trim();
    }
  }
  try {
    const snap = await db.collection("wallet_orders").doc(orderId).get();
    if (snap.exists) {
      const uid = snap.get("uid");
      if (typeof uid === "string" && uid.trim()) return uid.trim();
    }
  } catch {
    // Fallback to empty string when quota-limited or offline
  }
  return "";
}

async function resolveSubscriptionMetadata(subscriptionId: string): Promise<Record<string, unknown> | null> {
  if (!isMongoConfigured()) return null;
  const subsCol = await tryMongoCollection<Record<string, unknown>>("workspace_subscriptions").catch(() => null);
  if (!subsCol) return null;
  return subsCol.findOne({ _id: subscriptionId } as never).catch(() => null);
}

async function handlePost(request: NextRequest) {
  try {
    const ip = extractClientIp(request.headers);
    const rate = enforceRateLimit(`cashfree-webhook:${ip}`, 180, 60 * 1000);
    if (!rate.allowed) {
      return NextResponse.json(
        { error: "Too many webhook requests.", code: "CASHFREE_WEBHOOK_RATE_LIMITED" },
        { status: 429, headers: { "Retry-After": String(rate.retryAfter), "Cache-Control": "no-store" } },
      );
    }

    const secrets = collectCashfreeWebhookSecrets();
    if (secrets.length === 0) {
      logger.warn("cashfree.webhook_missing_secret", {});
      return NextResponse.json(
        { error: "Cashfree webhook secret is not configured.", code: "CASHFREE_WEBHOOK_NOT_CONFIGURED" },
        { status: 503, headers: { "Cache-Control": "no-store" } },
      );
    }

    const signature = request.headers.get("x-webhook-signature")?.trim() || "";
    const timestamp = request.headers.get("x-webhook-timestamp")?.trim() || "";
    const headerIdempotencyKey = request.headers.get("x-idempotency-key")?.trim() || "";
    const rawBody = await request.text();

    const maxAgeEnv = Number(process.env.CASHFREE_WEBHOOK_MAX_AGE_SECONDS || 0);
    const verification = verifyCashfreeWebhookSignature({
      rawBody,
      timestamp,
      signature,
      secrets,
      maxAgeSeconds: Number.isFinite(maxAgeEnv) && maxAgeEnv > 0 ? maxAgeEnv : null,
    });
    if (!verification.ok) {
      logger.warn("cashfree.webhook_invalid_signature", { reason: verification.reason || "invalid" });
      return NextResponse.json(
        { error: "Invalid webhook signature.", code: "INVALID_WEBHOOK_SIGNATURE" },
        { status: 401, headers: { "Cache-Control": "no-store" } },
      );
    }

    let payload: {
      type?: string;
      event?: string;
      event_id?: string;
      event_time?: string;
      data?: {
        test_object?: Record<string, unknown>;
        order?: {
          order_id?: string;
          order_amount?: number;
          order_currency?: string;
          order_tags?: Record<string, unknown>;
        };
        payment?: {
          cf_payment_id?: string | number;
          payment_amount?: number;
          payment_currency?: string;
          payment_status?: string;
          payment_message?: string;
          payment_group?: string;
          error_details?: {
            error_code?: string;
            error_description?: string;
          };
        };
        subscription_details?: {
          subscription_id?: string;
          subscription_status?: string;
          next_schedule_date?: string;
          subscription_tags?: Record<string, unknown>;
        };
        subscription?: {
          subscription_id?: string;
          subscription_status?: string;
          next_schedule_date?: string;
          subscription_tags?: Record<string, unknown>;
        };
        payment_details?: {
          cf_payment_id?: string | number;
          payment_id?: string | number;
          payment_amount?: number;
          payment_currency?: string;
          payment_status?: string;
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

    const eventType = String(payload?.type || payload?.event || "").trim().toUpperCase();
    const data = payload?.data || {};
    const payloadEventId = typeof payload?.event_id === "string" ? payload.event_id.trim() : "";
    const explicitEventId = headerIdempotencyKey || payloadEventId;

    // Dashboard webhook "Test" button payloads return 200 immediately once signature verifies.
    if (eventType === "WEBHOOK_TEST" || eventType === "TEST" || data.test_object) {
      return NextResponse.json(
        { ok: true, ignored: true, testEvent: true },
        { headers: { "Cache-Control": "no-store" } },
      );
    }

    const { db } = adminServices();
    if (explicitEventId && (await hasProcessedWebhookEvent(db, `${eventType}:${explicitEventId}`))) {
      return NextResponse.json(
        { ok: true, credited: false, duplicate: true, eventId: explicitEventId },
        { headers: { "Cache-Control": "no-store" } },
      );
    }

    if (eventType === "PAYMENT_FAILED_WEBHOOK" || eventType === "PAYMENT_USER_DROPPED_WEBHOOK") {
      const failedOrder = data.order;
      const failedPayment = data.payment;
      logger.warn("cashfree.webhook_payment_failed", {
        event: eventType,
        orderId: typeof failedOrder?.order_id === "string" ? failedOrder.order_id.slice(0, 48) : null,
        paymentId:
          failedPayment?.cf_payment_id !== undefined && failedPayment?.cf_payment_id !== null
            ? String(failedPayment.cf_payment_id).slice(0, 32)
            : null,
        reasonCode:
          typeof failedPayment?.error_details?.error_code === "string"
            ? failedPayment.error_details.error_code.slice(0, 48)
            : null,
        reasonDescription: sanitizeCashfreeText(
          String(failedPayment?.error_details?.error_description || failedPayment?.payment_message || ""),
        ),
      });
      await markWebhookEventProcessed(db, explicitEventId ? `${eventType}:${explicitEventId}` : "", {
        eventType,
        orderId: typeof failedOrder?.order_id === "string" ? failedOrder.order_id : null,
      });
      return NextResponse.json(
        { ok: true, ignored: true, recorded: true },
        { headers: { "Cache-Control": "no-store" } },
      );
    }

    if (
      eventType === "SUBSCRIPTION_STATUS_CHANGED" ||
      eventType === "SUBSCRIPTION_PAYMENT_SUCCESS" ||
      eventType === "SUBSCRIPTION_PAYMENT_FAILED" ||
      eventType === "SUBSCRIPTION_PAYMENT_CANCELLED" ||
      eventType === "SUBSCRIPTION_AUTH_STATUS"
    ) {
      const subDetails = data.subscription_details || data.subscription || {};
      const subPayment = data.payment_details || data.payment || {};
      const subscriptionId = typeof subDetails.subscription_id === "string" ? subDetails.subscription_id.trim() : "";
      if (!subscriptionId) {
        return NextResponse.json({ ok: true, skipped: true }, { headers: { "Cache-Control": "no-store" } });
      }

      const storedSub = await resolveSubscriptionMetadata(subscriptionId);
      const subTags =
        subDetails.subscription_tags && typeof subDetails.subscription_tags === "object"
          ? subDetails.subscription_tags
          : {};
      const uid =
        (typeof subTags.firebaseUid === "string" && subTags.firebaseUid.trim()) ||
        (typeof storedSub?.uid === "string" && storedSub.uid.trim()) ||
        "";
      const planId =
        (typeof subTags.planId === "string" && subTags.planId.trim()) ||
        (typeof storedSub?.planId === "string" && storedSub.planId.trim()) ||
        "starter";

      if (!uid) {
        return NextResponse.json({ ok: true, skipped: true }, { headers: { "Cache-Control": "no-store" } });
      }

      if (eventType === "SUBSCRIPTION_PAYMENT_FAILED" || eventType === "SUBSCRIPTION_PAYMENT_CANCELLED") {
        logger.warn("cashfree.webhook_subscription_payment_failed", {
          event: eventType,
          subscriptionId: subscriptionId.slice(0, 48),
          planId,
        });
        await markWebhookEventProcessed(db, explicitEventId ? `${eventType}:${explicitEventId}` : "", {
          eventType,
          subscriptionId,
        });
        return NextResponse.json(
          { ok: true, ignored: true, recorded: true },
          { headers: { "Cache-Control": "no-store" } },
        );
      }

      const rawStatus = String(subDetails.subscription_status || "").trim().toLowerCase();
      const nextScheduleRaw = typeof subDetails.next_schedule_date === "string" ? subDetails.next_schedule_date : "";
      const nextBillingDate = nextScheduleRaw ? new Date(nextScheduleRaw) : null;
      const validNextBillingAt =
        nextBillingDate && !Number.isNaN(nextBillingDate.getTime()) ? nextBillingDate : null;

      if (eventType === "SUBSCRIPTION_PAYMENT_SUCCESS") {
        const pricingSettings = await loadAppPricingSettings({ db }).catch(() => null);
        const plan = getPlanDefinition(planId, pricingSettings);
        const storedExpectedPaise = Number(storedSub?.amountPaise ?? 0);
        const expectedPlanPaise =
          Number.isSafeInteger(storedExpectedPaise) && storedExpectedPaise > 0
            ? storedExpectedPaise
            : plan.priceInr * 100;
        const rawSubPayId = subPayment.cf_payment_id ?? (subPayment as { payment_id?: string | number }).payment_id;
        const paymentStatus = String(subPayment.payment_status || "").toUpperCase();
        const paymentCurrency = String(subPayment.payment_currency || "INR").toUpperCase();
        const amountPaise = Math.round(Number(subPayment.payment_amount ?? 0) * 100);
        let credited = false;
        const canonicalPaymentId =
          rawSubPayId !== undefined && rawSubPayId !== null
            ? `cf_subpay_${String(rawSubPayId).trim()}`
            : null;
        if (
          canonicalPaymentId &&
          paymentStatus === "SUCCESS" &&
          paymentCurrency === "INR" &&
          Number.isSafeInteger(amountPaise) &&
          amountPaise === expectedPlanPaise &&
          plan.id !== "payg"
        ) {
          const creditRes = await creditVerifiedSubscriptionPayment(db, {
            uid,
            subscriptionId,
            paymentId: canonicalPaymentId,
            planId: plan.id,
            gatewayAmountPaise: amountPaise,
            gatewayCurrency: "INR",
            note: `${plan.name} · Cashfree UPI Autopay`,
          });
          credited = creditRes.credited;
        }

        const durationDays =
          validNextBillingAt && validNextBillingAt.getTime() > Date.now()
            ? Math.max(30, Math.ceil((validNextBillingAt.getTime() - Date.now()) / (24 * 60 * 60 * 1000)) + 2)
            : 32;
        await activateWorkspacePlan({
          db,
          userId: uid,
          planId: plan.id,
          subscriptionId,
          paymentId: canonicalPaymentId,
          billingMode: "autopay",
          autopayEnabled: true,
          autopayStatus: rawStatus || "active",
          nextBillingAt: validNextBillingAt,
          durationDays,
          pricingSettings,
        });
        await markWebhookEventProcessed(db, explicitEventId ? `${eventType}:${explicitEventId}` : "", {
          eventType,
          subscriptionId,
          paymentId: canonicalPaymentId,
        });
        invalidateCachePrefix("admin:");
        return NextResponse.json(
          { ok: true, subscriptionId, event: eventType, credited },
          { headers: { "Cache-Control": "no-store" } },
        );
      }

      const activeStatuses = new Set(["active", "authenticated", "initialized", "initialised"]);
      await updateWorkspaceAutopayState({
        db,
        userId: uid,
        subscriptionId,
        autopayEnabled: rawStatus === "active" || rawStatus === "authenticated",
        autopayStatus: rawStatus || "updated",
        nextBillingAt: activeStatuses.has(rawStatus) ? validNextBillingAt : null,
      });
      await markWebhookEventProcessed(db, explicitEventId ? `${eventType}:${explicitEventId}` : "", {
        eventType,
        subscriptionId,
      });
      invalidateCachePrefix("admin:");
      return NextResponse.json(
        { ok: true, subscriptionId, event: eventType, status: rawStatus || "updated" },
        { headers: { "Cache-Control": "no-store" } },
      );
    }

    if (eventType !== "PAYMENT_SUCCESS_WEBHOOK") {
      return NextResponse.json({ ok: true, ignored: true }, { headers: { "Cache-Control": "no-store" } });
    }

    const order = data.order;
    const payment = data.payment;
    const orderId = typeof order?.order_id === "string" ? order.order_id.trim() : "";
    const rawCfPaymentId = payment?.cf_payment_id;
    const orderTags = order?.order_tags && typeof order.order_tags === "object" ? order.order_tags : {};
    const paymentStatus = String(payment?.payment_status || "").trim().toUpperCase();
    const paymentCurrency = String(payment?.payment_currency || order?.order_currency || "INR")
      .trim()
      .toUpperCase();
    const amountPaise = Math.round(Number(payment?.payment_amount ?? order?.order_amount ?? 0) * 100);

    if (orderTags.purpose === "plan_autopay") {
      return NextResponse.json(
        { ok: true, skipped: true, reason: "handled_by_subscription_event" },
        { headers: { "Cache-Control": "no-store" } },
      );
    }

    if (
      !orderId ||
      rawCfPaymentId === undefined ||
      rawCfPaymentId === null ||
      paymentStatus !== "SUCCESS" ||
      paymentCurrency !== "INR" ||
      !Number.isSafeInteger(amountPaise) ||
      amountPaise <= 0
    ) {
      return NextResponse.json({ ok: true, skipped: true }, { headers: { "Cache-Control": "no-store" } });
    }

    const uid =
      (typeof orderTags.firebaseUid === "string" && orderTags.firebaseUid.trim()) ||
      (await resolveOrderOwnerUid(db, orderId));
    if (!uid) {
      return NextResponse.json({ ok: true, skipped: true }, { headers: { "Cache-Control": "no-store" } });
    }

    const paymentId = `cf_pay_${String(rawCfPaymentId).trim()}`;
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
      const errCode =
        orderErr && typeof orderErr === "object" && "code" in orderErr
          ? String((orderErr as { code?: unknown }).code || "")
          : "";
      if (errCode === "ORDER_NOT_FOUND") {
        return NextResponse.json(
          { ok: true, skipped: true, reason: "order_not_found" },
          { headers: { "Cache-Control": "no-store" } },
        );
      }
      throw orderErr;
    }

    if (result.credited) {
      if (orderTags.purpose !== "plan_upgrade") {
        await settleReferralOnFirstTopup(db, uid, result.topUpAmountPaise).catch(() => undefined);
      }
      if (orderTags.purpose === "plan_upgrade" && typeof orderTags.planId === "string") {
        const pricingSettings = await loadAppPricingSettings({ db }).catch(() => null);
        await activateWorkspacePlan({
          db,
          userId: uid,
          planId: orderTags.planId,
          orderId,
          paymentId,
          pricingSettings,
        }).catch(() => undefined);
      }
    }
    await markWebhookEventProcessed(db, explicitEventId ? `${eventType}:${explicitEventId}` : "", {
      eventType,
      orderId,
      paymentId,
    });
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
    const resolved = resolveApiError(error, "Cashfree webhook processing failed.");
    logger.error("cashfree.webhook_post_failed", {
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

export const POST = withApiRoute("/api/webhooks/cashfree", handlePost);
