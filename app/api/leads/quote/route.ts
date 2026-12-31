import { NextRequest, NextResponse } from "next/server";
import { requireUser } from "../../../../lib/api-auth";
import { resolveApiError } from "../../../../lib/api-errors";
import { withApiRoute } from "../../../../lib/api-route";
import { adminServices } from "../../../../lib/firebase-admin";
import { checkLeadOwnershipWithFallback } from "../../../../lib/outreach-store";
import { dispatchWorkspaceWebhookEvent } from "../../../../lib/outbound-webhooks";
import { loadUserProfile } from "../../../../lib/profile-store";
import {
  createWorkspaceQuote,
  getQuoteByToken,
  sanitizePublicQuote,
  transitionQuoteStatus,
} from "../../../../lib/quotes-store";
import { enforceRateLimit, extractClientIp } from "../../../../lib/rate-limit";
import { resolveWorkspaceForUser } from "../../../../lib/team-store";
import { LeadQuotePostSchema, parseJsonWithSchema } from "../../../../lib/validation-schemas";

export const runtime = "nodejs";

async function handleGet(request: NextRequest) {
  try {
    const token = request.nextUrl.searchParams.get("token");
    if (token) {
      const ip = extractClientIp(request.headers);
      const rate = enforceRateLimit(`quote-public:${ip}`, 60, 60 * 1000);
      if (!rate.allowed) {
        return NextResponse.json(
          { error: "Too many quote view requests." },
          { status: 429, headers: { "Retry-After": String(rate.retryAfter), "Cache-Control": "no-store" } },
        );
      }
      const { db } = adminServices();
      const quote = await getQuoteByToken({ db, token });
      if (!quote) {
        return NextResponse.json({ error: "Proposal quote not found." }, { status: 404 });
      }
      return NextResponse.json({ quote }, { headers: { "Cache-Control": "no-store" } });
    }

    const user = await requireUser(request, { allowQuotaFallback: true });
    const rate = enforceRateLimit(`quote-read:${user.uid}`, 60, 60 * 1000);
    if (!rate.allowed) {
      return NextResponse.json(
        { error: "Too many quote requests." },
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
    const activeToken = String(ownership.savedData?.activeQuoteToken || "");
    const quote = activeToken ? await getQuoteByToken({ db, token: activeToken }) : null;
    return NextResponse.json({ quote }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    const resolved = resolveApiError(error, "Could not load quote.", 500);
    return NextResponse.json(
      { error: resolved.error, ...(resolved.code ? { code: resolved.code } : {}) },
      { status: resolved.status, headers: { "Cache-Control": "no-store" } },
    );
  }
}

async function handlePost(request: NextRequest) {
  try {
    const user = await requireUser(request, { allowQuotaFallback: true });
    const rate = enforceRateLimit(`quote-write:${user.uid}`, 40, 60 * 1000);
    if (!rate.allowed) {
      return NextResponse.json(
        { error: "Quote creation rate limit reached." },
        { status: 429, headers: { "Retry-After": String(rate.retryAfter), "Cache-Control": "no-store" } },
      );
    }

    const parsed = await parseJsonWithSchema(request, LeadQuotePostSchema);
    if (!parsed.ok) return parsed.response;

    const { db } = adminServices();
    const workspace = await resolveWorkspaceForUser(db, user);
    const ownerUid = workspace.workspaceOwnerUid;
    const data = parsed.data;

    if (data.action === "mark_paid" || data.action === "mark_declined") {
      if (!data.token) {
        return NextResponse.json({ error: "Quote token is required." }, { status: 400 });
      }
      const updated = await transitionQuoteStatus({
        db,
        userId: ownerUid,
        token: data.token,
        status: data.action === "mark_paid" ? "paid" : "declined",
      });
      if (data.action === "mark_paid") {
        void dispatchWorkspaceWebhookEvent({
          db,
          userId: ownerUid,
          event: "quote.paid",
          payload: { token: data.token, amountInr: updated?.amountInr, businessName: updated?.businessName },
        }).catch(() => undefined);
      }
      return NextResponse.json({ ok: true, quote: updated }, { headers: { "Cache-Control": "no-store" } });
    }

    if (!data.leadId || !data.title || !data.amountInr) {
      return NextResponse.json(
        { error: "leadId, title, and amountInr are required to create a quote." },
        { status: 400 },
      );
    }

    const ownership = await checkLeadOwnershipWithFallback(db, ownerUid, data.leadId);
    if (!ownership.owned) {
      return NextResponse.json({ error: "Unlock this lead before creating a quote." }, { status: 403 });
    }
    const profile = await loadUserProfile(db, ownerUid).catch(() => ({
      businessName: null,
      displayName: null,
    }));
    const businessName = String(
      ownership.savedData?.name || ownership.leadData?.name || ownership.leadData?.businessName || "Client",
    );
    const agencyName = String(profile?.businessName || workspace.ownerBusinessName || profile?.displayName || "Agency");

    const record = await createWorkspaceQuote({
      db,
      userId: ownerUid,
      leadId: data.leadId,
      businessName,
      title: data.title,
      amountInr: data.amountInr,
      deliverables: data.deliverables || [],
      upiId: data.upiId || "",
      paymentLinkUrl: data.paymentLinkUrl || "",
      agencyName,
      notes: data.notes || "",
      validDays: data.validDays || 14,
    });

    const origin = (process.env.APP_URL || process.env.NEXT_PUBLIC_APP_URL || request.nextUrl.origin).replace(/\/+$/, "");
    return NextResponse.json(
      {
        ok: true,
        quote: sanitizePublicQuote(record),
        shareUrl: `${origin}/quote/${encodeURIComponent(record.token)}`,
      },
      { status: 201, headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    const resolved = resolveApiError(error, "Could not process proposal quote.", 400);
    return NextResponse.json(
      { error: resolved.error, ...(resolved.code ? { code: resolved.code } : {}) },
      { status: resolved.status, headers: { "Cache-Control": "no-store" } },
    );
  }
}

export const GET = withApiRoute("/api/leads/quote", handleGet);
export const POST = withApiRoute("/api/leads/quote", handlePost);
