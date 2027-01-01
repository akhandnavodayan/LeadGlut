import crypto from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import Razorpay from "razorpay";
import { recordAuditEvent } from "../../../../lib/audit-log";
import { requireUser } from "../../../../lib/api-auth";
import {
  isFirestoreQuotaOpen,
  isQuotaExceededError,
  resolveApiError,
  runFirestoreWithGuard,
} from "../../../../lib/api-errors";
import { withApiRoute } from "../../../../lib/api-route";
import { adminServices } from "../../../../lib/firebase-admin";
import { isMongoConfigured, tryMongoCollection } from "../../../../lib/mongo-client";
import { normalizePhoneToE164 } from "../../../../lib/phone-identity";
import {
  activateWorkspacePlan,
  buildPlanCatalog,
  ensureRazorpayPlanId,
  getPlanDefinition,
  loadWorkspacePlan,
  updateWorkspaceAutopayState,
} from "../../../../lib/plans-store";
import { loadAppPricingSettings } from "../../../../lib/pricing-config";
import { getManualUpiConfig, getPaymentsProvider } from "../../../../lib/payment-provider";
import { enforceRateLimit, extractClientIp } from "../../../../lib/rate-limit";
import { settleReferralOnFirstTopup } from "../../../../lib/referral-store";
import { assertWorkspaceRole, resolveWorkspaceForUser } from "../../../../lib/team-store";
import { loadUserOutreachAutomation, saveUserOutreachAutomation } from "../../../../lib/templates-store";
import { withSpan } from "../../../../lib/telemetry";
import { runWithTimeout } from "../../../../lib/timeout";
import { invalidateCachePrefix } from "../../../../lib/ttl-cache";
import { logger } from "../../../../lib/structured-logger";
import {
  getRazorpayCredentialEpoch,
  mapRazorpayGatewayError,
  sanitizeGatewayText,
} from "../../../../lib/razorpay-errors";
import { BillingPlanPostSchema, parseJsonWithSchema } from "../../../../lib/validation-schemas";
import {
  creditVerifiedSubscriptionPayment,
  reserveWalletOrder,
} from "../../../../lib/wallet-ledger";
import { loadMongoWalletAccount } from "../../../../lib/wallet-mongo";

export const runtime = "nodejs";

async function handleGet(request: NextRequest) {
  try {
    const user = await requireUser(request, { allowQuotaFallback: true });
    const rate = enforceRateLimit(`plans-read:${user.uid}`, 90, 60 * 1000);
    if (!rate.allowed) {
      return NextResponse.json(
        {
          error: "Too many billing plan requests.",
          code: "BILLING_PLANS_RATE_LIMITED",
          retryAfterSec: rate.retryAfter,
        },
        { status: 429, headers: { "Retry-After": String(rate.retryAfter), "Cache-Control": "no-store" } },
      );
    }

    const { db } = adminServices();
    const workspace = await resolveWorkspaceForUser(db, user);
    assertWorkspaceRole(workspace, ["owner"], "view workspace billing plans");
    const ownerUid = workspace.workspaceOwnerUid;
    const [activePlan, automation, pricingSettings] = await Promise.all([
      loadWorkspacePlan({ db, userId: ownerUid }),
      loadUserOutreachAutomation(db, ownerUid),
      loadAppPricingSettings({ db }),
    ]);

    return NextResponse.json(
      {
        plans: buildPlanCatalog(pricingSettings),
        activePlan,
        lowBalanceAlertRupees: automation.lowBalanceAlertRupees ?? 50,
        pricing: {
          minRechargeInr: pricingSettings.minRechargeInr,
          leadPrice: pricingSettings.leadPrice,
          welcomeBonus: pricingSettings.welcomeBonus,
        },
        paymentConfig: getManualUpiConfig(),
      },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    const resolved = resolveApiError(error, "Could not load workspace plans.", 500);
    return NextResponse.json(
      { error: resolved.error, ...(resolved.code ? { code: resolved.code } : {}) },
      { status: resolved.status, headers: { "Cache-Control": "no-store" } },
    );
  }
}

async function handlePost(request: NextRequest) {
  try {
    const user = await requireUser(request, { allowQuotaFallback: true });
    const parsed = await parseJsonWithSchema(request, BillingPlanPostSchema);
    if (!parsed.ok) return parsed.response;

    const { db } = adminServices();
    const workspace = await resolveWorkspaceForUser(db, user);
    assertWorkspaceRole(workspace, ["owner"], "manage workspace plans and alerts");
    const ownerUid = workspace.workspaceOwnerUid;
    const data = parsed.data;

    if (data.action === "set_low_balance_alert") {
      const alertRate = enforceRateLimit(`plans-alert:${user.uid}`, 30, 60 * 60 * 1000);
      if (!alertRate.allowed) {
        return NextResponse.json(
          {
            error: "Alert threshold update limit reached. Please wait a few moments.",
            code: "BILLING_PLAN_RATE_LIMITED",
            retryAfterSec: alertRate.retryAfter,
          },
          { status: 429, headers: { "Retry-After": String(alertRate.retryAfter), "Cache-Control": "no-store" } },
        );
      }
      const nextThreshold = Math.max(0, Math.min(5000, Math.round(Number(data.lowBalanceAlertRupees ?? 50))));
      const current = await loadUserOutreachAutomation(db, ownerUid);
      await saveUserOutreachAutomation(
        db,
        ownerUid,
        { ...current, lowBalanceAlertRupees: nextThreshold },
        new Date(),
      );
      invalidateCachePrefix(`outreach-auto:${ownerUid}`);
      return NextResponse.json(
        {
          ok: true,
          lowBalanceAlertRupees: nextThreshold,
          message:
            nextThreshold > 0
              ? `Low-balance alert threshold set to ₹${nextThreshold}.`
              : "Low-balance warning alerts paused.",
        },
        { headers: { "Cache-Control": "no-store" } },
      );
    }

    if (data.action === "cancel_autopay") {
      const cancelRate = enforceRateLimit(`plans-cancel:${user.uid}`, 15, 60 * 60 * 1000);
      if (!cancelRate.allowed) {
        return NextResponse.json(
          {
            error: "Too many Autopay cancellation requests. Try again shortly.",
            code: "BILLING_PLAN_RATE_LIMITED",
            retryAfterSec: cancelRate.retryAfter,
          },
          { status: 429, headers: { "Retry-After": String(cancelRate.retryAfter), "Cache-Control": "no-store" } },
        );
      }

      const activePlan = await loadWorkspacePlan({ db, userId: ownerUid });
      const subscriptionId = activePlan.subscriptionId;
      if (!subscriptionId) {
        const cleaned = await updateWorkspaceAutopayState({
          db,
          userId: ownerUid,
          autopayEnabled: false,
          autopayStatus: "cancelled",
        });
        return NextResponse.json(
          { ok: true, activePlan: cleaned, message: "No active Autopay mandate found." },
          { headers: { "Cache-Control": "no-store" } },
        );
      }

      const keyId = process.env.RAZORPAY_KEY_ID?.trim() || "";
      const keySecret = process.env.RAZORPAY_KEY_SECRET?.trim() || "";
      if (!keyId || !keySecret) {
        return NextResponse.json(
          { error: "Razorpay gateway credentials are not configured.", code: "RAZORPAY_NOT_CONFIGURED" },
          { status: 503, headers: { "Cache-Control": "no-store" } },
        );
      }

      const razorpay = new Razorpay({ key_id: keyId, key_secret: keySecret });
      const cancelAtCycleEnd = !Boolean(data.cancelImmediately);
      try {
        await withSpan("external.razorpay.subscription_cancel", { kind: "CLIENT" }, () =>
          runWithTimeout(
            () => razorpay.subscriptions.cancel(subscriptionId, cancelAtCycleEnd),
            10_000,
            "Payment gateway timed out while cancelling Autopay.",
          ),
        );
      } catch (gatewayError) {
        const sdkObj = gatewayError && typeof gatewayError === "object" ? (gatewayError as Record<string, unknown>) : {};
        const rzpErr = sdkObj.error && typeof sdkObj.error === "object" ? (sdkObj.error as Record<string, unknown>) : {};
        const desc = typeof rzpErr.description === "string" ? rzpErr.description : "";
        // If Razorpay already marks it cancelled/completed, sync local state cleanly instead of trapping the user
        if (!/already\s+(?:cancelled|completed|expired)|not\s+cancellable/i.test(desc)) {
          const mapped = mapRazorpayGatewayError(gatewayError, "Unable to cancel Autopay right now.");
          return NextResponse.json(
            { error: mapped.message, code: mapped.code },
            { status: mapped.status, headers: { "Cache-Control": "no-store" } },
          );
        }
      }

      const updated = await updateWorkspaceAutopayState({
        db,
        userId: ownerUid,
        subscriptionId,
        autopayEnabled: false,
        autopayStatus: cancelAtCycleEnd ? "cancel_scheduled" : "cancelled",
      });
      await recordAuditEvent({
        actorUid: user.uid,
        actorRole: "user",
        action: "billing.autopay_cancelled",
        targetType: "subscription",
        targetId: subscriptionId,
        ip: extractClientIp(request.headers),
        details: { planId: activePlan.planId, cancelAtCycleEnd },
      });
      return NextResponse.json(
        {
          ok: true,
          activePlan: updated,
          message: cancelAtCycleEnd
            ? "Autopay cancelled. Current plan benefits remain active until your billing period ends."
            : "Autopay mandate cancelled immediately.",
        },
        { headers: { "Cache-Control": "no-store" } },
      );
    }

    if (data.action === "verify_plan_subscription") {
      const subscriptionId = typeof data.subscriptionId === "string" ? data.subscriptionId.trim() : "";
      const paymentId = typeof data.paymentId === "string" ? data.paymentId.trim() : "";
      const signature = typeof data.signature === "string" ? data.signature.trim() : "";
      if (!subscriptionId || !paymentId || !signature) {
        return NextResponse.json(
          { error: "Incomplete subscription verification details.", code: "INVALID_SUBSCRIPTION_VERIFY" },
          { status: 400, headers: { "Cache-Control": "no-store" } },
        );
      }

      const keyId = process.env.RAZORPAY_KEY_ID?.trim() || "";
      const keySecret = process.env.RAZORPAY_KEY_SECRET?.trim() || "";
      if (!keyId || !keySecret) {
        return NextResponse.json(
          { error: "Razorpay gateway credentials are not configured.", code: "RAZORPAY_NOT_CONFIGURED" },
          { status: 503, headers: { "Cache-Control": "no-store" } },
        );
      }

      const credentialEpoch = getRazorpayCredentialEpoch(keyId, keySecret);
      const verifyRate = enforceRateLimit(`payment-verify:${user.uid}:${credentialEpoch}`, 30, 60 * 60 * 1000);
      if (!verifyRate.allowed) {
        return NextResponse.json(
          {
            error: "Payment verification rate limit reached.",
            code: "PAYMENT_VERIFY_RATE_LIMITED",
            retryAfterSec: verifyRate.retryAfter,
          },
          { status: 429, headers: { "Retry-After": String(verifyRate.retryAfter), "Cache-Control": "no-store" } },
        );
      }

      const expected = crypto
        .createHmac("sha256", keySecret)
        .update(`${paymentId}|${subscriptionId}`)
        .digest();
      const received = Buffer.from(signature, "hex");
      if (received.length !== expected.length || !crypto.timingSafeEqual(expected, received)) {
        return NextResponse.json(
          { error: "Invalid subscription payment signature.", code: "INVALID_PAYMENT_SIGNATURE" },
          { status: 400, headers: { "Cache-Control": "no-store" } },
        );
      }

      const razorpay = new Razorpay({ key_id: keyId, key_secret: keySecret });
      let subscription: {
        id: string;
        status?: string;
        current_end?: number | null;
        charge_at?: number | null;
        notes?: Record<string, string | number | null | undefined>;
      };
      let payment: {
        id: string;
        amount: number | string;
        currency: string;
        status: string;
      };
      try {
        [subscription, payment] = await withSpan(
          "external.razorpay.subscription_verify_fetch",
          { kind: "CLIENT" },
          () =>
            runWithTimeout(
              () =>
                Promise.all([
                  razorpay.subscriptions.fetch(subscriptionId) as unknown as Promise<typeof subscription>,
                  razorpay.payments.fetch(paymentId) as unknown as Promise<typeof payment>,
                ]),
              9_500,
              "Verification timed out while checking Autopay status with Razorpay.",
            ),
        );
      } catch (gatewayError) {
        const mapped = mapRazorpayGatewayError(gatewayError, "Unable to verify Autopay mandate with Razorpay.");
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

      if (subscription.notes?.firebaseUid && String(subscription.notes.firebaseUid) !== user.uid) {
        return NextResponse.json(
          { error: "Subscription does not belong to this workspace owner." },
          { status: 403, headers: { "Cache-Control": "no-store" } },
        );
      }

      const subsCol = isMongoConfigured()
        ? await tryMongoCollection<Record<string, unknown>>("workspace_subscriptions")
        : null;
      const storedSub = subsCol ? await subsCol.findOne({ _id: subscriptionId } as never).catch(() => null) : null;
      if (storedSub?.uid && storedSub.uid !== user.uid) {
        return NextResponse.json(
          { error: "Subscription does not belong to this workspace owner." },
          { status: 403, headers: { "Cache-Control": "no-store" } },
        );
      }

      const pricingSettings = await loadAppPricingSettings({ db });
      const resolvedPlanId = String(
        subscription.notes?.planId || storedSub?.planId || data.planId || "starter",
      );
      const plan = getPlanDefinition(resolvedPlanId, pricingSettings);
      const storedExpectedPaise = Number(storedSub?.amountPaise ?? 0);
      const expectedPaise =
        Number.isSafeInteger(storedExpectedPaise) && storedExpectedPaise > 0
          ? storedExpectedPaise
          : plan.priceInr * 100;
      const paymentAmountPaise = Number(payment.amount);
      if (
        payment.currency !== "INR" ||
        !Number.isSafeInteger(paymentAmountPaise) ||
        paymentAmountPaise !== expectedPaise ||
        (payment.status !== "captured" && payment.status !== "authorized")
      ) {
        return NextResponse.json(
          { error: "Autopay mandate authorization has not completed for the expected plan amount.", code: "PAYMENT_NOT_CAPTURED" },
          { status: 400, headers: { "Cache-Control": "no-store" } },
        );
      }

      let balancePaise: number | null = null;
      let credited = false;
      if (payment.status === "captured") {
        const creditRes = await creditVerifiedSubscriptionPayment(db, {
          uid: ownerUid,
          subscriptionId,
          paymentId,
          planId: plan.id,
          gatewayAmountPaise: paymentAmountPaise,
          gatewayCurrency: "INR",
          note: `${plan.name} · Monthly Autopay`,
        });
        credited = creditRes.credited;
        balancePaise = creditRes.balancePaise;
        if (credited) {
          await settleReferralOnFirstTopup(db, ownerUid).catch(() => undefined);
        }
      }

      const nextChargeUnix = Number(subscription.charge_at || subscription.current_end || 0);
      const nextBillingAt = nextChargeUnix > 0 ? new Date(nextChargeUnix * 1000) : null;
      const durationDays =
        nextBillingAt && nextBillingAt.getTime() > Date.now()
          ? Math.max(30, Math.ceil((nextBillingAt.getTime() - Date.now()) / (24 * 60 * 60 * 1000)) + 2)
          : 32;

      const activePlan = await activateWorkspacePlan({
        db,
        userId: ownerUid,
        planId: plan.id,
        paymentId,
        subscriptionId,
        billingMode: "autopay",
        autopayEnabled: true,
        autopayStatus: subscription.status || "active",
        nextBillingAt,
        durationDays,
        pricingSettings,
      });

      if (subsCol) {
        await subsCol
          .updateOne(
            { _id: subscriptionId } as never,
            {
              $set: {
                uid: ownerUid,
                planId: plan.id,
                status: subscription.status || "active",
                autopayEnabled: true,
                lastPaymentId: paymentId,
                nextBillingAt,
                updatedAt: new Date(),
              },
            },
            { upsert: true },
          )
          .catch(() => undefined);
      }

      await recordAuditEvent({
        actorUid: user.uid,
        actorRole: "user",
        action: "billing.autopay_activated",
        targetType: "subscription",
        targetId: subscriptionId,
        ip: extractClientIp(request.headers),
        details: { planId: plan.id, paymentId, amountPaise: paymentAmountPaise, credited },
      });

      return NextResponse.json(
        {
          ok: true,
          activePlan,
          credited,
          ...(balancePaise !== null ? { balance: balancePaise / 100 } : {}),
        },
        { headers: { "Cache-Control": "no-store" } },
      );
    }

    const pricingSettings = await loadAppPricingSettings({ db });
    const plan = getPlanDefinition(data.planId, pricingSettings);
    if (plan.id === "payg" || plan.priceInr <= 0) {
      const switchRate = enforceRateLimit(`plans-write:${user.uid}:payg`, 20, 60 * 60 * 1000);
      if (!switchRate.allowed) {
        return NextResponse.json(
          {
            error: "Plan checkout rate limit reached. Try again shortly.",
            code: "BILLING_PLAN_RATE_LIMITED",
            retryAfterSec: switchRate.retryAfter,
          },
          { status: 429, headers: { "Retry-After": String(switchRate.retryAfter), "Cache-Control": "no-store" } },
        );
      }
      const updated = await activateWorkspacePlan({ db, userId: ownerUid, planId: "payg" });
      return NextResponse.json(
        { ok: true, freeSwitch: true, activePlan: updated },
        { headers: { "Cache-Control": "no-store" } },
      );
    }

    if (getPaymentsProvider() === "manual_upi") {
      return NextResponse.json(
        {
          error:
            data.action === "create_plan_subscription"
              ? "Autopay is temporarily paused while manual UPI payments are active. Use manual UPI recharge instead."
              : "Online Razorpay plan checkout is currently paused while manual UPI payments are active. Use manual UPI recharge instead.",
          code: "MANUAL_UPI_ACTIVE",
        },
        { status: 409, headers: { "Cache-Control": "no-store" } },
      );
    }

    let profile: Record<string, unknown> = (await loadMongoWalletAccount(user.uid).catch(() => null)) || {};
    if (profile.phoneVerified === undefined && !isFirestoreQuotaOpen()) {
      try {
        const snap = await runFirestoreWithGuard(() => db.collection("users").doc(user.uid).get(), 3000);
        profile = (snap.data() || {}) as Record<string, unknown>;
      } catch (error) {
        if (!isQuotaExceededError(error)) throw error;
      }
    }
    if (profile.phoneVerified !== true || !normalizePhoneToE164(profile.phoneE164)) {
      return NextResponse.json(
        { error: "Verify your +91 mobile number before upgrading your plan." },
        { status: 403, headers: { "Cache-Control": "no-store" } },
      );
    }

    const keyId = process.env.RAZORPAY_KEY_ID?.trim() || "";
    const keySecret = process.env.RAZORPAY_KEY_SECRET?.trim() || "";
    if (!keyId || !keySecret) {
      logger.warn("billing.plan_order_missing_keys", {
        hasKeyId: Boolean(keyId),
        hasKeySecret: Boolean(keySecret),
        planId: plan.id,
      });
      return NextResponse.json(
        { error: "Razorpay gateway credentials are not configured.", code: "RAZORPAY_NOT_CONFIGURED" },
        { status: 503, headers: { "Cache-Control": "no-store" } },
      );
    }

    const credentialEpoch = getRazorpayCredentialEpoch(keyId, keySecret);
    const rate = enforceRateLimit(`plans-write:${user.uid}:${credentialEpoch}`, 20, 60 * 60 * 1000);
    if (!rate.allowed) {
      const waitMins = Math.max(1, Math.ceil(rate.retryAfter / 60));
      return NextResponse.json(
        {
          error: `Plan checkout rate limit reached. Please wait about ${waitMins} minute${waitMins === 1 ? "" : "s"} and try again.`,
          code: "BILLING_PLAN_RATE_LIMITED",
          retryAfterSec: rate.retryAfter,
        },
        { status: 429, headers: { "Retry-After": String(rate.retryAfter), "Cache-Control": "no-store" } },
      );
    }

    const payablePaise = plan.priceInr * 100;
    const creditsPaise = plan.creditsInr * 100;
    const keyMode = keyId.startsWith("rzp_live_")
      ? "live"
      : keyId.startsWith("rzp_test_")
        ? "test"
        : "unknown";
    const razorpay = new Razorpay({ key_id: keyId, key_secret: keySecret });

    if (data.action === "create_plan_subscription") {
      let rzpPlanId: string;
      let subscription: { id: string; status?: string; short_url?: string };
      try {
        rzpPlanId = await withSpan("external.razorpay.plan_register", { kind: "CLIENT" }, () =>
          ensureRazorpayPlanId({
            razorpay,
            plan,
            credentialEpoch,
            db,
          }),
        );
        subscription = await withSpan("external.razorpay.subscription_create", { kind: "CLIENT" }, () =>
          runWithTimeout(
            () =>
              razorpay.subscriptions.create({
                plan_id: rzpPlanId,
                total_count: 120,
                quantity: 1,
                customer_notify: 1,
                notes: {
                  firebaseUid: user.uid,
                  purpose: "plan_autopay",
                  planId: plan.id,
                  priceInr: String(plan.priceInr),
                  creditsPaise: String(creditsPaise),
                },
              }) as unknown as Promise<{ id: string; status?: string; short_url?: string }>,
            12_000,
            "Payment gateway timed out while creating your Autopay subscription.",
          ),
        );
      } catch (gatewayError) {
        const mapped = mapRazorpayGatewayError(gatewayError, "Unable to start Autopay subscription checkout.");
        const sdkObj = gatewayError && typeof gatewayError === "object" ? (gatewayError as Record<string, unknown>) : {};
        const rzpErr = sdkObj.error && typeof sdkObj.error === "object" ? (sdkObj.error as Record<string, unknown>) : {};
        logger.warn("billing.plan_subscription_gateway_failed", {
          planId: plan.id,
          amountPaise: payablePaise,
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

      if (!subscription?.id) {
        return NextResponse.json(
          { error: "Payment gateway returned an invalid Autopay subscription.", code: "RAZORPAY_INVALID_SUBSCRIPTION_RESPONSE" },
          { status: 502, headers: { "Cache-Control": "no-store" } },
        );
      }

      const subsCol = isMongoConfigured()
        ? await tryMongoCollection<Record<string, unknown>>("workspace_subscriptions")
        : null;
      if (subsCol) {
        const now = new Date();
        await subsCol
          .updateOne(
            { _id: subscription.id } as never,
            {
              $set: {
                uid: user.uid,
                planId: plan.id,
                rzpPlanId,
                status: subscription.status || "created",
                autopayEnabled: false,
                amountPaise: payablePaise,
                creditsPaise,
                updatedAt: now,
              },
              $setOnInsert: { createdAt: now },
            },
            { upsert: true },
          )
          .catch(() => undefined);
      }

      return NextResponse.json(
        {
          mode: "autopay",
          subscriptionId: subscription.id,
          rzpPlanId,
          shortUrl: subscription.short_url || null,
          amount: payablePaise,
          currency: "INR",
          keyId,
          planId: plan.id,
          planName: plan.name,
          payableAmount: plan.priceInr,
          includedCredits: plan.creditsInr,
        },
        { headers: { "Cache-Control": "no-store" } },
      );
    }

    const safeReceipt = `lgplan_${plan.id.replace(/[^a-zA-Z0-9]/g, "").slice(0, 8)}_${user.uid.replace(/[^a-zA-Z0-9]/g, "").slice(0, 8)}_${Date.now()}`.slice(0, 40);
    let order: { id: string; amount: number | string; currency: string };
    try {
      order = await withSpan("external.razorpay.plan_order_create", { kind: "CLIENT" }, () =>
        runWithTimeout(
          () =>
            razorpay.orders.create({
              amount: payablePaise,
              currency: "INR",
              receipt: safeReceipt,
              notes: {
                firebaseUid: user.uid,
                purpose: "plan_upgrade",
                planId: plan.id,
                topUpPaise: String(creditsPaise),
                discountPaise: "0",
                bonusPaise: "0",
              },
            }) as unknown as Promise<{ id: string; amount: number | string; currency: string }>,
          12_000,
          "Payment gateway timed out while creating your plan order.",
        ),
      );
    } catch (gatewayError) {
      const mapped = mapRazorpayGatewayError(gatewayError, "Unable to create plan checkout order.");
      const sdkObj = gatewayError && typeof gatewayError === "object" ? (gatewayError as Record<string, unknown>) : {};
      const rzpErr = sdkObj.error && typeof sdkObj.error === "object" ? (sdkObj.error as Record<string, unknown>) : {};
      logger.warn("billing.plan_order_gateway_failed", {
        planId: plan.id,
        amountPaise: payablePaise,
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
    if (!Number.isSafeInteger(gatewayAmountPaise) || gatewayAmountPaise !== payablePaise || order.currency !== "INR") {
      logger.error("billing.plan_order_invalid_gateway_response", { planId: plan.id, keyMode });
      return NextResponse.json(
        { error: "Payment gateway returned an invalid plan order. Please try again.", code: "RAZORPAY_INVALID_ORDER_RESPONSE" },
        { status: 502, headers: { "Cache-Control": "no-store" } },
      );
    }

    await reserveWalletOrder(db, {
      orderId: order.id,
      uid: user.uid,
      topUpPaise: creditsPaise,
      discountPaise: 0,
      bonusPaise: 0,
      payableAmountPaise: payablePaise,
      couponId: null,
      couponCode: null,
      canonicalEmail: null,
      couponDiscountPercent: 0,
      couponCreditAmount: 0,
    });

    return NextResponse.json(
      {
        orderId: order.id,
        amount: gatewayAmountPaise,
        currency: order.currency,
        keyId,
        planId: plan.id,
        planName: plan.name,
        payableAmount: plan.priceInr,
        includedCredits: plan.creditsInr,
      },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    const resolved = resolveApiError(error, "Unable to process plan upgrade.", 500);
    logger.error("billing.plan_post_failed", {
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

export const GET = withApiRoute("/api/billing/plans", handleGet);
export const POST = withApiRoute("/api/billing/plans", handlePost);
