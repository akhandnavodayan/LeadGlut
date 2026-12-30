import { NextRequest, NextResponse } from "next/server";
import { requireUser } from "../../../../lib/api-auth";
import { resolveApiError } from "../../../../lib/api-errors";
import { withApiRoute } from "../../../../lib/api-route";
import { adminServices } from "../../../../lib/firebase-admin";
import { checkLeadOwnershipWithFallback } from "../../../../lib/outreach-store";
import { generateAiPitchWithFallback } from "../../../../lib/pitch-personalizer";
import { enforceRateLimit } from "../../../../lib/rate-limit";
import { resolveWorkspaceForUser } from "../../../../lib/team-store";
import { OutreachPitchSchema, parseJsonWithSchema } from "../../../../lib/validation-schemas";

export const runtime = "nodejs";

async function handlePost(request: NextRequest) {
  try {
    const user = await requireUser(request, { allowQuotaFallback: true });
    const rate = enforceRateLimit(`outreach-pitch:${user.uid}`, 60, 60 * 1000);
    if (!rate.allowed) {
      return NextResponse.json(
        { error: "Too many pitch generation requests. Please wait a moment." },
        { status: 429, headers: { "Retry-After": String(rate.retryAfter), "Cache-Control": "no-store" } },
      );
    }

    const parsed = await parseJsonWithSchema(request, OutreachPitchSchema);
    if (!parsed.ok) return parsed.response;

    const { leadId, channel = "whatsapp", tone = "hinglish", lead: inlineLead } = parsed.data;
    let targetLead: Record<string, unknown> = inlineLead ? { ...inlineLead } : {};

    if (leadId) {
      const { db } = adminServices();
      const workspace = await resolveWorkspaceForUser(db, user);
      const ownership = await checkLeadOwnershipWithFallback(db, workspace.workspaceOwnerUid, leadId);
      if (!ownership.owned) {
        return NextResponse.json(
          { error: "Unlock this lead before generating a personalized pitch." },
          { status: 403, headers: { "Cache-Control": "no-store" } },
        );
      }
      targetLead = {
        ...(ownership.leadData || {}),
        ...(ownership.savedData || {}),
        id: leadId,
      };
    }

    const result = await generateAiPitchWithFallback({
      lead: targetLead,
      channel,
      tone,
      seed: `${user.uid}:${leadId || targetLead.name || "sample"}:${channel}`,
    });

    return NextResponse.json(
      { ok: true, pitch: result },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    const resolved = resolveApiError(error, "Could not generate personalized pitch.", 500);
    return NextResponse.json(
      { error: resolved.error, ...(resolved.code ? { code: resolved.code } : {}) },
      { status: resolved.status, headers: { "Cache-Control": "no-store" } },
    );
  }
}

export const POST = withApiRoute("/api/outreach/pitch", handlePost);
