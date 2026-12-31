import { NextRequest, NextResponse } from "next/server";
import { requireUser } from "../../../lib/api-auth";
import { resolveApiError } from "../../../lib/api-errors";
import { withApiRoute } from "../../../lib/api-route";
import { adminServices } from "../../../lib/firebase-admin";
import {
  ALLOWED_WEBHOOK_EVENTS,
  createWorkspaceWebhook,
  deleteWorkspaceWebhook,
  dispatchWorkspaceWebhookEvent,
  listWorkspaceWebhooks,
} from "../../../lib/outbound-webhooks";
import { loadWorkspacePlan } from "../../../lib/plans-store";
import { enforceRateLimit } from "../../../lib/rate-limit";
import { assertWorkspaceRole, resolveWorkspaceForUser } from "../../../lib/team-store";
import { WebhookPostSchema, parseJsonWithSchema } from "../../../lib/validation-schemas";

export const runtime = "nodejs";

async function handleGet(request: NextRequest) {
  try {
    const user = await requireUser(request, { allowQuotaFallback: true });
    const rate = enforceRateLimit(`webhooks-read:${user.uid}`, 90, 60 * 1000);
    if (!rate.allowed) {
      return NextResponse.json(
        { error: "Too many webhook requests." },
        { status: 429, headers: { "Retry-After": String(rate.retryAfter), "Cache-Control": "no-store" } },
      );
    }

    const { db } = adminServices();
    const workspace = await resolveWorkspaceForUser(db, user);
    assertWorkspaceRole(workspace, ["owner", "manager"], "inspect workspace webhooks");
    const webhooks = await listWorkspaceWebhooks({ db, userId: workspace.workspaceOwnerUid });
    return NextResponse.json(
      { webhooks, allowedEvents: ALLOWED_WEBHOOK_EVENTS },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    const resolved = resolveApiError(error, "Could not load webhooks.", 500);
    return NextResponse.json(
      { error: resolved.error, ...(resolved.code ? { code: resolved.code } : {}) },
      { status: resolved.status, headers: { "Cache-Control": "no-store" } },
    );
  }
}

async function handlePost(request: NextRequest) {
  try {
    const user = await requireUser(request, { allowQuotaFallback: true });
    const rate = enforceRateLimit(`webhooks-write:${user.uid}`, 30, 60 * 1000);
    if (!rate.allowed) {
      return NextResponse.json(
        { error: "Webhook action rate limit reached." },
        { status: 429, headers: { "Retry-After": String(rate.retryAfter), "Cache-Control": "no-store" } },
      );
    }

    const parsed = await parseJsonWithSchema(request, WebhookPostSchema);
    if (!parsed.ok) return parsed.response;

    const { db } = adminServices();
    const workspace = await resolveWorkspaceForUser(db, user);
    assertWorkspaceRole(workspace, ["owner"], "manage workspace webhooks");
    const ownerUid = workspace.workspaceOwnerUid;
    const data = parsed.data;

    if (data.action === "delete") {
      if (!data.webhookId) {
        return NextResponse.json({ error: "webhookId is required." }, { status: 400 });
      }
      const deleted = await deleteWorkspaceWebhook({ db, userId: ownerUid, webhookId: data.webhookId });
      return NextResponse.json({ ok: true, deleted }, { headers: { "Cache-Control": "no-store" } });
    }

    if (data.action === "test") {
      if (!data.webhookId) {
        return NextResponse.json({ error: "webhookId is required." }, { status: 400 });
      }
      const outcomes = await dispatchWorkspaceWebhookEvent({
        db,
        userId: ownerUid,
        event: "webhook.test",
        webhookId: data.webhookId,
        payload: { message: "LeadGlut signed webhook delivery test succeeded." },
      });
      return NextResponse.json(
        { ok: outcomes.some((o) => o.ok), outcomes },
        { headers: { "Cache-Control": "no-store" } },
      );
    }

    if (!data.name || !data.url) {
      return NextResponse.json({ error: "Webhook name and HTTPS URL are required." }, { status: 400 });
    }

    const plan = await loadWorkspacePlan({ db, userId: ownerUid });
    const created = await createWorkspaceWebhook({
      db,
      userId: ownerUid,
      name: data.name,
      url: data.url,
      events: data.events,
      maxWebhooks: plan.webhookLimit || 3,
    });
    return NextResponse.json(
      { ok: true, ...created },
      { status: 201, headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    const resolved = resolveApiError(error, "Webhook action failed.", 400);
    return NextResponse.json(
      { error: resolved.error, ...(resolved.code ? { code: resolved.code } : {}) },
      { status: resolved.status, headers: { "Cache-Control": "no-store" } },
    );
  }
}

export const GET = withApiRoute("/api/webhooks", handleGet);
export const POST = withApiRoute("/api/webhooks", handlePost);
