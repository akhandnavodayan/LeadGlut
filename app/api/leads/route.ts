import { NextRequest, NextResponse } from "next/server";
import { requireUser } from "../../../lib/api-auth";
import { adminServices } from "../../../lib/firebase-admin";
import { resolveApiError } from "../../../lib/api-errors";
import { enforceRateLimit } from "../../../lib/rate-limit";
import {
  listAvailableLeadsWithFallback,
  listSavedLeadsWithFallback,
} from "../../../lib/leads-store";

export async function GET(request: NextRequest) {
  try {
    const user = await requireUser(request, { allowQuotaFallback: true });
    const { db } = adminServices();
    const savedOnly = request.nextUrl.searchParams.get("saved") === "1";
    const fresh = request.nextUrl.searchParams.get("fresh") === "1";
    const rate = enforceRateLimit(
      `${savedOnly ? "saved-leads" : "lead-search"}:${user.uid}`,
      savedOnly ? 120 : 60,
      60 * 1000,
    );
    if (!rate.allowed) {
      return NextResponse.json(
        { error: "Lead search rate limit reached. Try again shortly." },
        { status: 429, headers: { "Retry-After": String(rate.retryAfter), "Cache-Control": "no-store" } },
      );
    }

    if (savedOnly) {
      const result = await listSavedLeadsWithFallback(db, user.uid, { fresh });
      return NextResponse.json(
        {
          leads: result.leads,
          instagramQuota: result.instagramQuota,
          ...(result.quotaDegraded ? { quotaDegraded: true } : {}),
        },
        { headers: { "Cache-Control": "no-store" } },
      );
    }

    const available = await listAvailableLeadsWithFallback(db, { fresh });
    return NextResponse.json(
      {
        leads: available.leads,
        ...(available.quotaDegraded ? { quotaDegraded: true } : {}),
      },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    const resolved = resolveApiError(error, "Leads could not be loaded.");
    return NextResponse.json(
      { error: resolved.error, ...(resolved.code ? { code: resolved.code } : {}) },
      { status: resolved.status, headers: { "Cache-Control": "no-store" } },
    );
  }
}
