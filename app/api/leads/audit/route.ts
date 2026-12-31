import { NextRequest, NextResponse } from "next/server";
import { requireUser } from "../../../../lib/api-auth";
import { resolveApiError } from "../../../../lib/api-errors";
import { withApiRoute } from "../../../../lib/api-route";
import { adminServices } from "../../../../lib/firebase-admin";
import {
  getLeadAuditByToken,
  runAndSaveLeadAudit,
  sanitizePublicAuditReport,
} from "../../../../lib/lead-audit";
import { checkLeadOwnershipWithFallback } from "../../../../lib/outreach-store";
import { loadUserProfile } from "../../../../lib/profile-store";
import { enforceRateLimit, extractClientIp } from "../../../../lib/rate-limit";
import { resolveWorkspaceForUser } from "../../../../lib/team-store";
import { invalidateCachePrefix } from "../../../../lib/ttl-cache";
import { LeadAuditSchema, parseJsonWithSchema } from "../../../../lib/validation-schemas";

export const runtime = "nodejs";

async function handleGet(request: NextRequest) {
  try {
    const token = request.nextUrl.searchParams.get("token");
    if (token) {
      const ip = extractClientIp(request.headers);
      const rate = enforceRateLimit(`audit-public:${ip}`, 60, 60 * 1000);
      if (!rate.allowed) {
        return NextResponse.json(
          { error: "Too many audit view requests." },
          { status: 429, headers: { "Retry-After": String(rate.retryAfter), "Cache-Control": "no-store" } },
        );
      }
      const { db } = adminServices();
      const audit = await getLeadAuditByToken({ db, token });
      if (!audit) {
        return NextResponse.json({ error: "Audit report not found." }, { status: 404 });
      }
      return NextResponse.json({ audit }, { headers: { "Cache-Control": "no-store" } });
    }

    const user = await requireUser(request, { allowQuotaFallback: true });
    const rate = enforceRateLimit(`audit-read:${user.uid}`, 60, 60 * 1000);
    if (!rate.allowed) {
      return NextResponse.json(
        { error: "Too many audit requests." },
        { status: 429, headers: { "Retry-After": String(rate.retryAfter), "Cache-Control": "no-store" } },
      );
    }

    const leadId = request.nextUrl.searchParams.get("leadId")?.trim() || "";
    if (!leadId) {
      return NextResponse.json({ error: "leadId or token is required." }, { status: 400 });
    }

    const { db } = adminServices();
    const workspace = await resolveWorkspaceForUser(db, user);
    const ownership = await checkLeadOwnershipWithFallback(db, workspace.workspaceOwnerUid, leadId);
    if (!ownership.owned) {
      return NextResponse.json({ error: "Lead not found in workspace." }, { status: 403 });
    }
    const existingToken = String(ownership.savedData?.lastAuditToken || "");
    const existingAudit = existingToken ? await getLeadAuditByToken({ db, token: existingToken }) : null;
    return NextResponse.json({ audit: existingAudit }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    const resolved = resolveApiError(error, "Could not load website audit.", 500);
    return NextResponse.json(
      { error: resolved.error, ...(resolved.code ? { code: resolved.code } : {}) },
      { status: resolved.status, headers: { "Cache-Control": "no-store" } },
    );
  }
}

async function handlePost(request: NextRequest) {
  try {
    const user = await requireUser(request, { allowQuotaFallback: true });
    const rate = enforceRateLimit(`audit-run:${user.uid}`, 30, 60 * 1000);
    if (!rate.allowed) {
      return NextResponse.json(
        { error: "Audit rate limit reached. Please wait a minute before scanning more sites." },
        { status: 429, headers: { "Retry-After": String(rate.retryAfter), "Cache-Control": "no-store" } },
      );
    }

    const parsed = await parseJsonWithSchema(request, LeadAuditSchema);
    if (!parsed.ok) return parsed.response;

    const { leadId, url: overrideUrl } = parsed.data;
    const { db } = adminServices();
    const workspace = await resolveWorkspaceForUser(db, user);
    const ownerUid = workspace.workspaceOwnerUid;
    const ownership = await checkLeadOwnershipWithFallback(db, ownerUid, leadId);
    if (!ownership.owned) {
      return NextResponse.json({ error: "Unlock this lead into Saved leads first." }, { status: 403 });
    }

    const mergedLead = {
      ...(ownership.leadData || {}),
      ...(ownership.savedData || {}),
      id: leadId,
    };
    const profile = await loadUserProfile(db, ownerUid).catch(() => ({
      businessName: null,
      displayName: null,
    }));
    const record = await runAndSaveLeadAudit({
      db,
      userId: ownerUid,
      leadId,
      lead: mergedLead,
      overrideUrl: overrideUrl || "",
      agency: {
        businessName: profile?.businessName || workspace.ownerBusinessName || null,
        displayName: profile?.displayName || null,
      },
    });
    invalidateCachePrefix(`leads:saved:${ownerUid}`);

    const origin = (process.env.APP_URL || process.env.NEXT_PUBLIC_APP_URL || request.nextUrl.origin).replace(/\/+$/, "");
    const publicAudit = sanitizePublicAuditReport(record);
    return NextResponse.json(
      {
        ok: true,
        audit: publicAudit,
        shareUrl: `${origin}/audit/${encodeURIComponent(record.token)}`,
      },
      { status: 201, headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    const resolved = resolveApiError(error, "Website audit failed.", 500);
    return NextResponse.json(
      { error: resolved.error, ...(resolved.code ? { code: resolved.code } : {}) },
      { status: resolved.status, headers: { "Cache-Control": "no-store" } },
    );
  }
}

export const GET = withApiRoute("/api/leads/audit", handleGet);
export const POST = withApiRoute("/api/leads/audit", handlePost);
