import { NextRequest, NextResponse } from "next/server";
import { requireUser } from "../../../lib/api-auth";
import { adminServices } from "../../../lib/firebase-admin";
import { resolveApiError } from "../../../lib/api-errors";
import { enforceRateLimit } from "../../../lib/rate-limit";
import {
  deleteSavedLeadsWithFallback,
  listAvailableLeadsWithFallback,
  listSavedLeadsWithFallback,
} from "../../../lib/leads-store";
import { MAX_DELETE_BATCH_SIZE, isValidLeadId } from "../../../lib/outreach-batch";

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

export async function DELETE(request: NextRequest) {
  try {
    const user = await requireUser(request, { allowQuotaFallback: true });
    const rate = enforceRateLimit(`lead-delete:${user.uid}`, 60, 60 * 1000);
    if (!rate.allowed) {
      return NextResponse.json(
        { error: "Too many delete requests. Please wait a moment." },
        { status: 429, headers: { "Retry-After": String(rate.retryAfter), "Cache-Control": "no-store" } },
      );
    }

    const body = (await request.json().catch(() => ({}))) as {
      leadId?: unknown;
      leadIds?: unknown;
    };
    const queryLeadId = request.nextUrl.searchParams.get("leadId");
    const rawIds: unknown[] = Array.isArray(body.leadIds)
      ? body.leadIds
      : body.leadId !== undefined
        ? [body.leadId]
        : queryLeadId
          ? [queryLeadId]
          : [];

    const validIds = [...new Set(rawIds.filter(isValidLeadId).map((id) => id.trim()))];
    if (!validIds.length) {
      return NextResponse.json(
        { error: "Select at least one valid saved lead to delete." },
        { status: 400, headers: { "Cache-Control": "no-store" } },
      );
    }
    if (validIds.length > MAX_DELETE_BATCH_SIZE) {
      return NextResponse.json(
        { error: `You can delete up to ${MAX_DELETE_BATCH_SIZE} saved leads at once.` },
        { status: 400, headers: { "Cache-Control": "no-store" } },
      );
    }

    const { db } = adminServices();
    const result = await deleteSavedLeadsWithFallback(db, user.uid, validIds);
    if (result.deletedCount === 0) {
      return NextResponse.json(
        { error: "No matching saved leads were found to delete." },
        { status: 404, headers: { "Cache-Control": "no-store" } },
      );
    }

    return NextResponse.json(
      {
        deletedCount: result.deletedCount,
        deletedIds: result.deletedIds,
        ...(result.quotaDegraded ? { quotaDegraded: true } : {}),
      },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    const resolved = resolveApiError(error, "Selected leads could not be deleted.");
    return NextResponse.json(
      { error: resolved.error, ...(resolved.code ? { code: resolved.code } : {}) },
      { status: resolved.status, headers: { "Cache-Control": "no-store" } },
    );
  }
}
