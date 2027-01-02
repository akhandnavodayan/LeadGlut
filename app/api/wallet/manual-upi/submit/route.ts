import { NextRequest, NextResponse } from "next/server";
import { requireUser } from "../../../../../lib/api-auth";
import {
  isQuotaExceededError,
  resolveApiError,
} from "../../../../../lib/api-errors";
import { withApiRoute } from "../../../../../lib/api-route";
import { recordAuditEvent } from "../../../../../lib/audit-log";
import { adminServices } from "../../../../../lib/firebase-admin";
import { enforceFirestoreRateLimit } from "../../../../../lib/firestore-rate-limit";
import { submitManualUpiRequest } from "../../../../../lib/manual-upi-store";
import { getManualUpiConfig } from "../../../../../lib/payment-provider";
import { loadAppPricingSettings } from "../../../../../lib/pricing-config";
import { enforceRateLimit, extractClientIp } from "../../../../../lib/rate-limit";
import { assertWorkspaceRole, resolveWorkspaceForUser } from "../../../../../lib/team-store";
import { ManualUpiSubmitSchema, parseJsonWithSchema } from "../../../../../lib/validation-schemas";

export const runtime = "nodejs";

async function handlePost(request: NextRequest) {
  try {
    const user = await requireUser(request, { allowQuotaFallback: true });
    const paymentConfig = getManualUpiConfig();
    const allowFallbackForCashfree =
      paymentConfig.provider === "cashfree_test" || paymentConfig.provider === "cashfree_prod";
    if (!paymentConfig.configured || (!paymentConfig.enabled && !allowFallbackForCashfree)) {
      return NextResponse.json(
        {
          error: "Manual UPI recharge is not enabled or configured right now.",
          code: "MANUAL_UPI_UNAVAILABLE",
        },
        { status: 503, headers: { "Cache-Control": "no-store" } },
      );
    }

    const { db } = adminServices();
    const workspace = await resolveWorkspaceForUser(db, user);
    assertWorkspaceRole(workspace, ["owner"], "recharge the workspace wallet");

    const clientIp = extractClientIp(request.headers);
    const ipRate = enforceRateLimit(`manual-upi-ip:${clientIp}`, 30, 60 * 60 * 1000);
    if (!ipRate.allowed) {
      return NextResponse.json(
        {
          error: "Too many manual UPI submissions from this network. Please retry later.",
          code: "MANUAL_UPI_RATE_LIMITED",
          retryAfterSec: ipRate.retryAfter,
        },
        { status: 429, headers: { "Retry-After": String(ipRate.retryAfter), "Cache-Control": "no-store" } },
      );
    }

    const parsedBody = await parseJsonWithSchema(request, ManualUpiSubmitSchema, {
      fallbackMessage: "Enter a whole rupee amount and a valid 12-digit UTR number.",
    });
    if (!parsedBody.ok) return parsedBody.response;
    const { amountInr, utr, screenshotDataUrl } = parsedBody.data;

    let userRate: { allowed: boolean; retryAfter: number };
    try {
      userRate = await enforceFirestoreRateLimit(db, `manual-upi-submit:${user.uid}`, 5, 60 * 60 * 1000);
    } catch (error) {
      if (!isQuotaExceededError(error)) throw error;
      userRate = enforceRateLimit(`manual-upi-submit:${user.uid}`, 5, 60 * 60 * 1000);
    }
    if (!userRate.allowed) {
      return NextResponse.json(
        {
          error: "You have reached the hourly limit (5) for manual UPI submissions. Wait before submitting another.",
          code: "MANUAL_UPI_RATE_LIMITED",
          retryAfterSec: userRate.retryAfter,
        },
        { status: 429, headers: { "Retry-After": String(userRate.retryAfter), "Cache-Control": "no-store" } },
      );
    }

    const pricingSettings = await loadAppPricingSettings({ db });
    if (amountInr < pricingSettings.minRechargeInr) {
      return NextResponse.json(
        {
          error: `Minimum recharge is ₹${pricingSettings.minRechargeInr.toLocaleString("en-IN")}.`,
          code: "BELOW_MINIMUM_RECHARGE",
          minRechargeInr: pricingSettings.minRechargeInr,
        },
        { status: 400, headers: { "Cache-Control": "no-store" } },
      );
    }

    const created = await submitManualUpiRequest({
      db,
      user,
      amountInr,
      minRechargeInr: pricingSettings.minRechargeInr,
      utr,
      screenshotDataUrl: screenshotDataUrl || "",
      upiIdSnapshot: paymentConfig.upiId,
      now: new Date(),
    });

    await recordAuditEvent({
      actorUid: user.uid,
      actorRole: "user",
      action: "wallet.manual_upi_submitted",
      targetType: "manual_upi_request",
      targetId: created.id,
      ip: clientIp,
      details: {
        amountInr: created.amountInr,
        utrSuffix: created.utr.slice(-4),
      },
    }).catch(() => undefined);

    return NextResponse.json(
      { ok: true, request: created },
      { status: 201, headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    const resolved = resolveApiError(error, "Could not submit manual UPI recharge request.");
    return NextResponse.json(
      { error: resolved.error, ...(resolved.code ? { code: resolved.code } : {}) },
      { status: resolved.status, headers: { "Cache-Control": "no-store" } },
    );
  }
}

export const POST = withApiRoute("/api/wallet/manual-upi/submit", handlePost);
