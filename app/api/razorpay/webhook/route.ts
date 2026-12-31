import crypto from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { adminServices } from "../../../../lib/firebase-admin";
import { resolveApiError } from "../../../../lib/api-errors";
import { activateWorkspacePlan } from "../../../../lib/plans-store";
import { enforceRateLimit, extractClientIp } from "../../../../lib/rate-limit";
import { settleReferralOnFirstTopup } from "../../../../lib/referral-store";
import { invalidateCachePrefix } from "../../../../lib/ttl-cache";
import { creditVerifiedWalletOrder } from "../../../../lib/wallet-ledger";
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
      return NextResponse.json(
        { error: "Razorpay webhook secret is not configured.", code: "RAZORPAY_WEBHOOK_NOT_CONFIGURED" },
        { status: 503, headers: { "Cache-Control": "no-store" } },
      );
    }

    const signature = request.headers.get("x-razorpay-signature")?.trim() || "";
    if (!/^[a-f\d]{64}$/i.test(signature)) {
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
            amount?: number;
            currency?: string;
            status?: string;
            notes?: Record<string, unknown>;
          };
        };
      };
    };
    try {
      payload = JSON.parse(rawBody);
    } catch {
      return NextResponse.json({ error: "Invalid JSON payload." }, { status: 400 });
    }

    if (payload.event !== "payment.captured" && payload.event !== "order.paid") {
      return NextResponse.json({ ok: true, ignored: true });
    }

    const payment = payload.payload?.payment?.entity;
    const paymentId = payment?.id;
    const orderId = payment?.order_id;
    const uid = typeof payment?.notes?.firebaseUid === "string"
      ? payment.notes.firebaseUid.trim()
      : "";
    const amountPaise = Number(payment?.amount ?? 0);

    if (
      !paymentId ||
      !orderId ||
      !uid ||
      payment?.status !== "captured" ||
      payment?.currency !== "INR" ||
      !Number.isSafeInteger(amountPaise) ||
      amountPaise <= 0
    ) {
      return NextResponse.json({ ok: true, skipped: true });
    }

    const { db } = adminServices();
    const result = await creditVerifiedWalletOrder(db, {
      uid,
      orderId,
      paymentId,
      gatewayAmountPaise: amountPaise,
      gatewayCurrency: "INR",
    });

    if (result.credited) {
      await settleReferralOnFirstTopup(db, uid).catch(() => undefined);
      if (
        payment?.notes?.purpose === "plan_upgrade" &&
        typeof payment?.notes?.planId === "string"
      ) {
        await activateWorkspacePlan({
          db,
          userId: uid,
          planId: payment.notes.planId,
          orderId,
          paymentId,
        }).catch(() => undefined);
      }
    }
    invalidateCachePrefix("admin:");

    return NextResponse.json({
      ok: true,
      credited: result.credited,
      orderId,
      paymentId,
    });
  } catch (error) {
    const resolved = resolveApiError(error, "Webhook processing failed.");
    return NextResponse.json(
      { error: resolved.error, ...(resolved.code ? { code: resolved.code } : {}) },
      { status: resolved.status },
    );
  }
}

export const POST = withApiRoute("/api/razorpay/webhook", handlePost);
