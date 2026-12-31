import { NextRequest, NextResponse } from "next/server";
import Razorpay from "razorpay";
import { requireUser } from "../../../../lib/api-auth";
import {
  isFirestoreQuotaOpen,
  isQuotaExceededError,
  resolveApiError,
  runFirestoreWithGuard,
} from "../../../../lib/api-errors";
import { withApiRoute } from "../../../../lib/api-route";
import { adminServices } from "../../../../lib/firebase-admin";
import { normalizePhoneToE164 } from "../../../../lib/phone-identity";
import {
  PLAN_CATALOG,
  activateWorkspacePlan,
  getPlanDefinition,
  loadWorkspacePlan,
} from "../../../../lib/plans-store";
import { enforceRateLimit } from "../../../../lib/rate-limit";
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
import { reserveWalletOrder } from "../../../../lib/wallet-ledger";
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
    const [activePlan, automation] = await Promise.all([
      loadWorkspacePlan({ db, userId: ownerUid }),
      loadUserOutreachAutomation(db, ownerUid),
    ]);

    return NextResponse.json(
      {
        plans: PLAN_CATALOG,
        activePlan,
        lowBalanceAlertRupees: automation.lowBalanceAlertRupees ?? 50,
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

    const plan = getPlanDefinition(data.planId);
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
    const safeReceipt = `lgplan_${plan.id.replace(/[^a-zA-Z0-9]/g, "").slice(0, 8)}_${user.uid.replace(/[^a-zA-Z0-9]/g, "").slice(0, 8)}_${Date.now()}`.slice(0, 40);
    const razorpay = new Razorpay({ key_id: keyId, key_secret: keySecret });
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
