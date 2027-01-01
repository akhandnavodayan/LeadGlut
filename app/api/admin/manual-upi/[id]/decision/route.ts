import { NextRequest, NextResponse } from "next/server";
import { requireAdmin } from "../../../../../../lib/api-auth";
import { resolveApiError } from "../../../../../../lib/api-errors";
import { withApiRoute } from "../../../../../../lib/api-route";
import { recordAuditEvent } from "../../../../../../lib/audit-log";
import { adminServices } from "../../../../../../lib/firebase-admin";
import { decideManualUpiRequest } from "../../../../../../lib/manual-upi-store";
import { settleReferralOnFirstTopup } from "../../../../../../lib/referral-store";
import { enforceRateLimit, extractClientIp } from "../../../../../../lib/rate-limit";
import { ManualUpiDecisionSchema, parseJsonWithSchema } from "../../../../../../lib/validation-schemas";

export const runtime = "nodejs";

async function handlePost(
  request: NextRequest,
  context: { params: Promise<{ id?: string }> },
) {
  try {
    const admin = await requireAdmin(request);
    const rate = enforceRateLimit(`admin-manual-upi-decision:${admin.uid}`, 120, 60 * 60 * 1000);
    if (!rate.allowed) {
      return NextResponse.json(
        { error: "Admin decision rate limit reached." },
        { status: 429, headers: { "Retry-After": String(rate.retryAfter), "Cache-Control": "no-store" } },
      );
    }

    const parsedBody = await parseJsonWithSchema(request, ManualUpiDecisionSchema, {
      fallbackMessage: "Choose approve or reject with an optional reason.",
    });
    if (!parsedBody.ok) return parsedBody.response;

    const resolvedParams = await context.params;
    const requestId = String(resolvedParams?.id || "").trim();
    const { db } = adminServices();

    const result = await decideManualUpiRequest({
      db,
      requestId,
      action: parsedBody.data.action,
      rejectionReason: parsedBody.data.rejectionReason,
      admin,
      settleReferral: settleReferralOnFirstTopup,
      now: new Date(),
    });

    await recordAuditEvent({
      actorUid: admin.uid,
      actorRole: "admin",
      action:
        result.action === "approve"
          ? "admin.manual_upi_approved"
          : "admin.manual_upi_rejected",
      targetType: "manual_upi_request",
      targetId: requestId,
      ip: extractClientIp(request.headers),
      details: {
        uid: result.request?.uid || "",
        utr: result.request?.utr || "",
        amountInr: result.request?.amountInr ?? 0,
        credited: result.credited,
        firstRechargeBonusGranted: result.firstRechargeBonusGranted,
        rejectionReason: result.request?.rejectionReason || null,
      },
    }).catch(() => undefined);

    return NextResponse.json(result, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    const resolved = resolveApiError(error, "Could not process manual UPI decision.");
    return NextResponse.json(
      { error: resolved.error, ...(resolved.code ? { code: resolved.code } : {}) },
      { status: resolved.status, headers: { "Cache-Control": "no-store" } },
    );
  }
}

export const POST = withApiRoute("/api/admin/manual-upi/[id]/decision", handlePost);
