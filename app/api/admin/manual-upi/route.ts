import { NextRequest, NextResponse } from "next/server";
import { requireAdmin } from "../../../../lib/api-auth";
import { resolveApiError } from "../../../../lib/api-errors";
import { withApiRoute } from "../../../../lib/api-route";
import { adminServices } from "../../../../lib/firebase-admin";
import { listAdminManualUpiRequests } from "../../../../lib/manual-upi-store";
import { getManualUpiConfig } from "../../../../lib/payment-provider";
import { enforceRateLimit } from "../../../../lib/rate-limit";

export const runtime = "nodejs";

async function handleGet(request: NextRequest) {
  try {
    const admin = await requireAdmin(request);
    const rate = enforceRateLimit(`admin-manual-upi:${admin.uid}`, 120, 60 * 60 * 1000);
    if (!rate.allowed) {
      return NextResponse.json(
        { error: "Admin request rate limit reached." },
        { status: 429, headers: { "Retry-After": String(rate.retryAfter), "Cache-Control": "no-store" } },
      );
    }

    const status = request.nextUrl.searchParams.get("status") || "all";
    const q = request.nextUrl.searchParams.get("q") || "";
    const limitParam = Number(request.nextUrl.searchParams.get("limit") || 100);
    const limit = Number.isFinite(limitParam) ? Math.max(1, Math.min(200, Math.round(limitParam))) : 100;

    const { db } = adminServices();
    const result = await listAdminManualUpiRequests({ db, status, q, limit });

    return NextResponse.json(
      {
        ...result,
        paymentConfig: getManualUpiConfig(),
      },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    const resolved = resolveApiError(error, "Could not load manual UPI requests.");
    return NextResponse.json(
      { error: resolved.error, ...(resolved.code ? { code: resolved.code } : {}) },
      { status: resolved.status, headers: { "Cache-Control": "no-store" } },
    );
  }
}

export const GET = withApiRoute("/api/admin/manual-upi", handleGet);
