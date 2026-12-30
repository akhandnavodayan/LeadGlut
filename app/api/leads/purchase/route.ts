import { NextRequest, NextResponse } from "next/server";
import { requireUser } from "../../../../lib/api-auth";
import { isQuotaExceededError, resolveApiError } from "../../../../lib/api-errors";
import { adminServices } from "../../../../lib/firebase-admin";
import { enforceFirestoreRateLimit } from "../../../../lib/firestore-rate-limit";
import { checkLeadOwnershipWithFallback } from "../../../../lib/outreach-store";
import { enforceRateLimit } from "../../../../lib/rate-limit";
import { invalidateCachePrefix } from "../../../../lib/ttl-cache";
import { assertWorkspaceRole, resolveWorkspaceForUser } from "../../../../lib/team-store";
import { purchaseLead } from "../../../../lib/wallet-ledger";
import { withApiRoute } from "../../../../lib/api-route";
import { LeadPurchaseSchema, parseJsonWithSchema } from "../../../../lib/validation-schemas";
import { projectSavedLeadForRole } from "../../../../lib/field-permissions";

const defaultLeadId = "akhand-sample";

async function handleGet(request: NextRequest) {
  try {
    const user = await requireUser(request, { allowQuotaFallback: true });
    const { db } = adminServices();
    const workspace = await resolveWorkspaceForUser(db, user);
    assertWorkspaceRole(workspace, ["owner", "manager"], "unlock leads from the marketplace");
    const leadId = request.nextUrl.searchParams.get("leadId") || defaultLeadId;
    const { owned, savedData, leadData } = await checkLeadOwnershipWithFallback(db, user.uid, leadId);
    const lead = leadData || {};
    const owner = lead.buyerUid || lead.purchasedBy || lead.buyerId || null;
    const available = !owner
      && lead.isSold !== true
      && lead.status !== "purchased"
      && lead.status !== "duplicate"
      && lead.status !== "withdrawn"
      && lead.status !== "pending_review";
    return NextResponse.json({
      purchased: owned,
      available: !owned && available,
      lead: owned
        ? projectSavedLeadForRole((savedData || { id: leadId, ...lead }) as Record<string, unknown>, workspace.role)
        : null,
    });
  } catch (error) {
    const resolved = resolveApiError(error, "Saved leads could not be loaded.");
    return NextResponse.json(
      { error: resolved.error, ...(resolved.code ? { code: resolved.code } : {}) },
      { status: resolved.status },
    );
  }
}

export const GET = withApiRoute("/api/leads/purchase", handleGet);

async function handlePost(request: NextRequest) {
  try {
    const user = await requireUser(request, { allowQuotaFallback: true });
    const { db } = adminServices();
    const workspace = await resolveWorkspaceForUser(db, user);
    assertWorkspaceRole(workspace, ["owner", "manager"], "unlock leads from the marketplace");
    let rate: { allowed: boolean; retryAfter: number };
    try {
      rate = await enforceFirestoreRateLimit(db, `lead-unlock:${user.uid}`, 30, 60 * 1000);
    } catch (error) {
      if (!isQuotaExceededError(error)) throw error;
      rate = enforceRateLimit(`lead-unlock:${user.uid}`, 30, 60 * 1000);
    }
    if (!rate.allowed) {
      return NextResponse.json(
        { error: "Lead unlock rate limit reached. Try again shortly." },
        { status: 429, headers: { "Retry-After": String(rate.retryAfter) } },
      );
    }
    const parsedBody = await parseJsonWithSchema(request, LeadPurchaseSchema, {
      fallbackMessage: "A valid leadId is required.",
    });
    if (!parsedBody.ok) return parsedBody.response;
    const body = parsedBody.data;
    const leadId = typeof body.leadId === "string" ? body.leadId.trim() : "";
    if (!leadId || leadId.length > 1500 || leadId.includes("/")) {
      return NextResponse.json({ error: "A valid leadId is required." }, { status: 400 });
    }

    const purchase = await purchaseLead(db, user.uid, leadId);
    invalidateCachePrefix("leads:");
    invalidateCachePrefix("admin:");
    return NextResponse.json({
      purchased: true,
      charged: purchase.charged,
      lead: purchase.lead ? projectSavedLeadForRole(purchase.lead as Record<string, unknown>, workspace.role) : null,
      balance: purchase.balancePaise / 100,
      ...(purchase.quotaDegraded ? { quotaDegraded: true } : {}),
    });
  } catch (error) {
    const resolved = resolveApiError(error, "Lead could not be purchased.");
    return NextResponse.json(
      { error: resolved.error, ...(resolved.code ? { code: resolved.code } : {}) },
      { status: resolved.status },
    );
  }
}

export const POST = withApiRoute("/api/leads/purchase", handlePost);
