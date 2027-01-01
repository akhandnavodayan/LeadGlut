import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { adminServices } from "../../../../../lib/firebase-admin";
import {
  completePhoneVerification,
  hashValue,
  isValidInternalSecret,
} from "../../../../../lib/whatsapp-phone-verification";
import { extractClientIp, enforceRateLimit } from "../../../../../lib/rate-limit";
import { parseJsonWithSchema } from "../../../../../lib/validation-schemas";
import {
  findMongoWalletAccountByPhone,
  loadMongoWalletAccountForPhoneVerification,
  syncWalletAccountToMongo,
} from "../../../../../lib/wallet-mongo";
import { normalizePhoneToE164 } from "../../../../../lib/phone-identity";
import { resolveApiError } from "../../../../../lib/api-errors";
import { withApiRoute } from "../../../../../lib/api-route";

const WebhookSchema = z.object({
  code: z.string().regex(/^VERIFY-[A-Z0-9]{6}$/),
  senderPhone: z.string().regex(/^\+91[6-9]\d{9}$/),
  messageId: z.string().max(200).nullable().optional(),
}).strict();

async function handlePost(request: NextRequest) {
  const expectedSecret = (process.env.WHATSAPP_SERVER_API_KEY || "").trim();
  if (!expectedSecret) {
    return NextResponse.json({ ok: false, error: "Internal verification is not configured." }, {
      status: 503,
      headers: { "Cache-Control": "no-store" },
    });
  }
  if (!isValidInternalSecret(request.headers.get("x-api-key"), expectedSecret)) {
    return NextResponse.json({ ok: false, error: "Unauthorized." }, {
      status: 401,
      headers: { "Cache-Control": "no-store" },
    });
  }

  const rate = enforceRateLimit(`phone-verification-webhook:${extractClientIp(request.headers)}`, 300, 60 * 1000);
  if (!rate.allowed) {
    return NextResponse.json({ ok: false, error: "Phone verification webhook rate limit reached." }, {
      status: 429,
      headers: { "Retry-After": String(rate.retryAfter), "Cache-Control": "no-store" },
    });
  }

  const parsedBody = await parseJsonWithSchema(request, WebhookSchema, {
    fallbackMessage: "Invalid webhook payload.",
  });
  if (!parsedBody.ok) return parsedBody.response;

  try {
    const { auth, db } = adminServices();
    const verificationRef = db.collection("phone_verifications").doc(
      hashValue(parsedBody.data.code),
    );
    const pending = await verificationRef.get();
    let existingPhone: string | null = null;
    let existingPhoneOwnerId: string | null = null;
    const pendingUserId = pending.get("userId");
    if (
      pending.exists &&
      pending.get("status") === "pending" &&
      pending.get("phone") === parsedBody.data.senderPhone &&
      typeof pendingUserId === "string"
    ) {
      const [mongoAccount, mongoPhoneOwner] = await Promise.all([
        loadMongoWalletAccountForPhoneVerification(pendingUserId),
        findMongoWalletAccountByPhone(parsedBody.data.senderPhone, pendingUserId),
      ]);
      existingPhone = normalizePhoneToE164(mongoAccount?.verifiedPhone) || normalizePhoneToE164(mongoAccount?.phoneE164);
      const mongoOwnerId = String(mongoPhoneOwner?.uid || mongoPhoneOwner?._id || "");
      existingPhoneOwnerId = mongoOwnerId || null;
    }
    const result = await completePhoneVerification({
      db,
      auth,
      ...parsedBody.data,
      existingPhone,
      existingPhoneOwnerId,
    });
    if (result.verified && result.userId && result.phone) {
      await syncWalletAccountToMongo(
        result.userId,
        {
          phoneE164: result.phone,
          verifiedPhone: result.phone,
          phoneVerified: true,
          phoneVerifiedAt: new Date(),
          phoneVerificationMethod: "whatsapp",
        },
        new Date(),
      ).catch(() => false);
    }
    return NextResponse.json({ ok: true, ...result }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    const resolved = resolveApiError(error, "Unable to complete phone verification.");
    return NextResponse.json({ ok: false, error: resolved.error, ...(resolved.code ? { code: resolved.code } : {}) }, {
      status: resolved.status,
      headers: { "Cache-Control": "no-store" },
    });
  }
}

export const POST = withApiRoute("/api/verify/phone/webhook", handlePost);
