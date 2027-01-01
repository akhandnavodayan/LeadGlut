import { NextRequest, NextResponse } from "next/server";
import { requireUser } from "../../../../../lib/api-auth";
import {
  isFirestoreQuotaOpen,
  isQuotaExceededError,
  resolveApiError,
  runFirestoreWithGuard,
} from "../../../../../lib/api-errors";
import { withApiRoute } from "../../../../../lib/api-route";
import { recordAuditEvent } from "../../../../../lib/audit-log";
import { adminServices } from "../../../../../lib/firebase-admin";
import { enforceFirestoreRateLimit } from "../../../../../lib/firestore-rate-limit";
import { submitManualUpiRequest } from "../../../../../lib/manual-upi-store";
import { getManualUpiConfig } from "../../../../../lib/payment-provider";
import { normalizePhoneToE164 } from "../../../../../lib/phone-identity";
import { loadAppPricingSettings } from "../../../../../lib/pricing-config";
import { enforceRateLimit, extractClientIp } from "../../../../../lib/rate-limit";
import { assertWorkspaceRole, resolveWorkspaceForUser } from "../../../../../lib/team-store";
import { ManualUpiSubmitSchema, parseJsonWithSchema } from "../../../../../lib/validation-schemas";
import { loadMongoWalletAccount } from "../../../../../lib/wallet-mongo";

export const runtime = "nodejs";

async function handlePost(request: NextRequest) {
  try {
    const user = await requireUser(request, { allowQuotaFallback: true });
    const paymentConfig = getManualUpiConfig();
    if (!paymentConfig.enabled || !paymentConfig.configured) {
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
    const verifiedPhone = normalizePhoneToE164(profile.phoneE164) || normalizePhoneToE164(profile.verifiedPhone);
    if (profile.phoneVerified !== true || !verifiedPhone) {
      return NextResponse.json(
        {
          error: "Verify your +91 phone number before submitting a UPI recharge request.",
          code: "PHONE_VERIFICATION_REQUIRED",
        },
        { status: 403, headers: { "Cache-Control": "no-store" } },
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
