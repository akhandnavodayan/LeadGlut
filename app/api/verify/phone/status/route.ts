import { NextRequest, NextResponse } from "next/server";
import { requireUser } from "../../../../../lib/api-auth";
import { adminServices } from "../../../../../lib/firebase-admin";
import { syncWalletAccountToMongo } from "../../../../../lib/wallet-mongo";
import { enforceRateLimit } from "../../../../../lib/rate-limit";
import {
  buildWhatsAppVerificationUrl,
  getBusinessWhatsAppNumber,
  getPhoneVerificationStatus,
} from "../../../../../lib/whatsapp-phone-verification";
import { withApiRoute } from "../../../../../lib/api-route";
import { resolveApiError } from "../../../../../lib/api-errors";

async function handleGet(request: NextRequest) {
  try {
    const user = await requireUser(request, { allowQuotaFallback: true });
    const rate = enforceRateLimit(`whatsapp-phone-status:${user.uid}`, 60, 60 * 1000);
    if (!rate.allowed) {
      return NextResponse.json(
        { error: "Phone verification status requests are limited." },
        { status: 429, headers: { "Retry-After": String(rate.retryAfter), "Cache-Control": "no-store" } },
      );
    }
    const { db } = adminServices();
    const status = await getPhoneVerificationStatus({ db, userId: user.uid });
    if (status.status === "verified" && status.phoneE164) {
      await syncWalletAccountToMongo(
        user.uid,
        {
          phoneE164: status.phoneE164,
          verifiedPhone: status.phoneE164,
          phoneVerified: true,
          phoneVerifiedAt: new Date(),
          phoneVerificationMethod: "whatsapp",
        },
        new Date(),
      ).catch(() => false);
    }
    const whatsappUrl = status.code
      ? buildWhatsAppVerificationUrl(getBusinessWhatsAppNumber(), status.code)
      : undefined;
    return NextResponse.json(
      { ...status, ...(whatsappUrl ? { whatsappUrl } : {}) },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    const resolved = resolveApiError(error, "Unable to load phone verification status.");
    return NextResponse.json(
      { error: resolved.error, ...(resolved.code ? { code: resolved.code } : {}) },
      { status: resolved.status, headers: { "Cache-Control": "no-store" } },
    );
  }
}

export const GET = withApiRoute("/api/verify/phone/status", handleGet);
