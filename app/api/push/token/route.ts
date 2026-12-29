import { NextRequest, NextResponse } from "next/server";
import { requireUser } from "../../../../lib/api-auth";
import { isQuotaExceededError, resolveApiError } from "../../../../lib/api-errors";
import { adminServices } from "../../../../lib/firebase-admin";
import { enforceRateLimit } from "../../../../lib/rate-limit";
import { withApiRoute } from "../../../../lib/api-route";
import { parseJsonWithSchema, PushTokenSchema } from "../../../../lib/validation-schemas";

async function handlePost(request: NextRequest) {
  try {
    const user = await requireUser(request, { allowQuotaFallback: true });
    const rate = enforceRateLimit(`push-token:${user.uid}`, 20, 60 * 60 * 1000);
    if (!rate.allowed) {
      return NextResponse.json(
        { error: "Too many push token updates." },
        { status: 429, headers: { "Retry-After": String(rate.retryAfter), "Cache-Control": "no-store" } },
      );
    }
    const parsedBody = await parseJsonWithSchema(request, PushTokenSchema, {
      fallbackMessage: "Invalid notification token.",
    });
    if (!parsedBody.ok) return parsedBody.response;
    const token = parsedBody.data.token;
    const tokenId = Buffer.from(token).toString("base64url").slice(0, 100);
    try {
      await adminServices().db.collection("users").doc(user.uid).collection("pushTokens").doc(tokenId).set({
        token,
        updatedAt: new Date(),
        platform: "web",
      }, { merge: true });
    } catch (error) {
      if (isQuotaExceededError(error)) {
        return NextResponse.json({ registered: false, quotaDegraded: true });
      }
      throw error;
    }
    return NextResponse.json({ registered: true });
  } catch (error) {
    const resolved = resolveApiError(error, "Could not register notifications.");
    if (resolved.quotaExceeded) {
      return NextResponse.json({ registered: false, quotaDegraded: true });
    }
    return NextResponse.json(
      { error: resolved.error, ...(resolved.code ? { code: resolved.code } : {}) },
      { status: resolved.status },
    );
  }
}

export const POST = withApiRoute("/api/push/token", handlePost);
