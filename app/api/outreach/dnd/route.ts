import { NextRequest, NextResponse } from "next/server";
import { requireUser } from "../../../../lib/api-auth";
import { resolveApiError } from "../../../../lib/api-errors";
import { withApiRoute } from "../../../../lib/api-route";
import {
  listWorkspaceDnd,
  recordWorkspaceDnd,
  removeWorkspaceDnd,
} from "../../../../lib/dnd-store";
import { adminServices } from "../../../../lib/firebase-admin";
import { dispatchWorkspaceWebhookEvent } from "../../../../lib/outbound-webhooks";
import { checkLeadOwnershipWithFallback } from "../../../../lib/outreach-store";
import { enforceRateLimit } from "../../../../lib/rate-limit";
import { resolveWorkspaceForUser } from "../../../../lib/team-store";
import { invalidateCachePrefix } from "../../../../lib/ttl-cache";
import { DndActionSchema, parseJsonWithSchema } from "../../../../lib/validation-schemas";

export const runtime = "nodejs";

async function handleGet(request: NextRequest) {
  try {
    const user = await requireUser(request, { allowQuotaFallback: true });
    const rate = enforceRateLimit(`dnd-read:${user.uid}`, 120, 60 * 1000);
    if (!rate.allowed) {
      return NextResponse.json(
        { error: "Too many DND requests right now." },
        { status: 429, headers: { "Retry-After": String(rate.retryAfter), "Cache-Control": "no-store" } },
      );
    }
    const { db } = adminServices();
    const workspace = await resolveWorkspaceForUser(db, user);
    const items = await listWorkspaceDnd({ db, userId: workspace.workspaceOwnerUid, limit: 150 });
    return NextResponse.json({ items, total: items.length }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    const resolved = resolveApiError(error, "DND contacts could not be loaded.", 500);
    return NextResponse.json(
      { error: resolved.error, ...(resolved.code ? { code: resolved.code } : {}) },
      { status: resolved.status, headers: { "Cache-Control": "no-store" } },
    );
  }
}

async function handlePost(request: NextRequest) {
  try {
    const user = await requireUser(request, { allowQuotaFallback: true });
    const rate = enforceRateLimit(`dnd-write:${user.uid}`, 60, 60 * 1000);
    if (!rate.allowed) {
      return NextResponse.json(
        { error: "Too many DND updates right now." },
        { status: 429, headers: { "Retry-After": String(rate.retryAfter), "Cache-Control": "no-store" } },
      );
    }

    const parsed = await parseJsonWithSchema(request, DndActionSchema);
    if (!parsed.ok) return parsed.response;

    const { db } = adminServices();
    const workspace = await resolveWorkspaceForUser(db, user);
    const ownerUid = workspace.workspaceOwnerUid;
    const { leadId, reason } = parsed.data;
    let { phone, email, instagram } = parsed.data;

    if (leadId) {
      const ownership = await checkLeadOwnershipWithFallback(db, ownerUid, leadId);
      if (!ownership.owned) {
        return NextResponse.json({ error: "Lead not found in workspace." }, { status: 403 });
      }
      phone = phone || String(ownership.savedData?.phone || ownership.leadData?.phone || "");
      email = email || String(ownership.savedData?.email || ownership.leadData?.email || "");
      instagram = instagram || String(ownership.savedData?.instagram || ownership.leadData?.instagram || "");
    }

    const recorded = await recordWorkspaceDnd({
      db,
      userId: ownerUid,
      phone,
      email,
      instagram,
      leadId: leadId || null,
      reason: reason || "manual_dnd",
      source: "workspace_user",
    });

    if (recorded.recorded === 0) {
      return NextResponse.json(
        { error: "Provide a valid phone, email, or Instagram handle to add to DND." },
        { status: 400, headers: { "Cache-Control": "no-store" } },
      );
    }

    invalidateCachePrefix(`leads:saved:${ownerUid}`);
    invalidateCachePrefix(`outreach:queue:${ownerUid}`);
    void dispatchWorkspaceWebhookEvent({
      db,
      userId: ownerUid,
      event: "contact.opted_out",
      payload: { leadId: leadId || null, contactKeys: recorded.contactKeys, reason: reason || "manual_dnd" },
    }).catch(() => undefined);
    return NextResponse.json({ ok: true, ...recorded }, { status: 201, headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    const resolved = resolveApiError(error, "Could not add contact to DND.", 500);
    return NextResponse.json(
      { error: resolved.error, ...(resolved.code ? { code: resolved.code } : {}) },
      { status: resolved.status, headers: { "Cache-Control": "no-store" } },
    );
  }
}

async function handleDelete(request: NextRequest) {
  try {
    const user = await requireUser(request, { allowQuotaFallback: true });
    const rate = enforceRateLimit(`dnd-write:${user.uid}`, 60, 60 * 1000);
    if (!rate.allowed) {
      return NextResponse.json(
        { error: "Too many DND updates right now." },
        { status: 429, headers: { "Retry-After": String(rate.retryAfter), "Cache-Control": "no-store" } },
      );
    }

    const parsed = await parseJsonWithSchema(request, DndActionSchema);
    if (!parsed.ok) return parsed.response;

    const { contactKey, leadId } = parsed.data;
    if (!contactKey) {
      return NextResponse.json({ error: "contactKey is required." }, { status: 400 });
    }

    const { db } = adminServices();
    const workspace = await resolveWorkspaceForUser(db, user);
    const ownerUid = workspace.workspaceOwnerUid;
    const removed = await removeWorkspaceDnd({ db, userId: ownerUid, contactKey, leadId: leadId || null });
    invalidateCachePrefix(`leads:saved:${ownerUid}`);
    return NextResponse.json({ ok: true, removed }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    const resolved = resolveApiError(error, "Could not remove contact from DND.", 500);
    return NextResponse.json(
      { error: resolved.error, ...(resolved.code ? { code: resolved.code } : {}) },
      { status: resolved.status, headers: { "Cache-Control": "no-store" } },
    );
  }
}

export const GET = withApiRoute("/api/outreach/dnd", handleGet);
export const POST = withApiRoute("/api/outreach/dnd", handlePost);
export const DELETE = withApiRoute("/api/outreach/dnd", handleDelete);
