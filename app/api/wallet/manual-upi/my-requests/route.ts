import { NextRequest, NextResponse } from "next/server";
import { requireUser } from "../../../../../lib/api-auth";
import { resolveApiError } from "../../../../../lib/api-errors";
import { withApiRoute } from "../../../../../lib/api-route";
import { adminServices } from "../../../../../lib/firebase-admin";
import { listUserManualUpiRequests } from "../../../../../lib/manual-upi-store";
import { getManualUpiConfig } from "../../../../../lib/payment-provider";
import { enforceRateLimit } from "../../../../../lib/rate-limit";
import { assertWorkspaceRole, resolveWorkspaceForUser } from "../../../../../lib/team-store";

export const runtime = "nodejs";

async function handleGet(request: NextRequest) {
  try {
    const user = await requireUser(request, { allowQuotaFallback: true });
    const rate = enforceRateLimit(`manual-upi-read:${user.uid}`, 60, 60 * 1000);
    if (!rate.allowed) {
      return NextResponse.json(
        { error: "Too many requests. Try again shortly." },
        { status: 429, headers: { "Retry-After": String(rate.retryAfter), "Cache-Control": "no-store" } },
      );
    }

    const { db } = adminServices();
    const workspace = await resolveWorkspaceForUser(db, user);
    assertWorkspaceRole(workspace, ["owner"], "view workspace recharge requests");

    const requests = await listUserManualUpiRequests({
      db,
      uid: user.uid,
      limit: 25,
    });

    return NextResponse.json(
      {
        requests,
        paymentConfig: getManualUpiConfig(),
      },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    const resolved = resolveApiError(error, "Could not load UPI recharge requests.");
    return NextResponse.json(
      { error: resolved.error, ...(resolved.code ? { code: resolved.code } : {}) },
      { status: resolved.status, headers: { "Cache-Control": "no-store" } },
    );
  }
}

export const GET = withApiRoute("/api/wallet/manual-upi/my-requests", handleGet);
