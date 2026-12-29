import { NextRequest, NextResponse } from "next/server";
import { requireUser } from "../../../lib/api-auth";
import { resolveApiError } from "../../../lib/api-errors";
import { adminServices } from "../../../lib/firebase-admin";
import { enforceRateLimit } from "../../../lib/rate-limit";
import { resolveWorkspaceForUser } from "../../../lib/team-store";
import {
  deleteUserTemplate,
  listUserTemplates,
  upsertUserTemplate,
} from "../../../lib/templates-store";
import { paginateItems, parsePaginationParams } from "../../../lib/pagination";
import { withApiRoute } from "../../../lib/api-route";
import { GenericObjectBodySchema, parseJsonWithSchema } from "../../../lib/validation-schemas";

export const runtime = "nodejs";

async function handleGet(request: NextRequest) {
  try {
    const user = await requireUser(request, { allowQuotaFallback: true });
    const { db } = adminServices();
    const workspace = await resolveWorkspaceForUser(db, user);
    const paging = parsePaginationParams(request.nextUrl.searchParams, {
      defaultLimit: 50,
      maxLimit: 100,
    });
    const templates = await listUserTemplates(db, workspace.workspaceOwnerUid);
    const paged = paginateItems(templates, paging);
    return NextResponse.json(
      { templates: paged.items, pagination: paged.pagination },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    const resolved = resolveApiError(error, "Templates could not be loaded.");
    return NextResponse.json(
      { error: resolved.error, ...(resolved.code ? { code: resolved.code } : {}) },
      { status: resolved.status, headers: { "Cache-Control": "no-store" } },
    );
  }
}

export const GET = withApiRoute("/api/templates", handleGet);

async function handlePost(request: NextRequest) {
  try {
    const user = await requireUser(request, { allowQuotaFallback: true });
    const rate = enforceRateLimit(`templates-write:${user.uid}`, 60, 60 * 1000);
    if (!rate.allowed) {
      return NextResponse.json(
        { error: "Too many template saves. Please wait a moment." },
        { status: 429, headers: { "Retry-After": String(rate.retryAfter), "Cache-Control": "no-store" } },
      );
    }

    const { db } = adminServices();
    const workspace = await resolveWorkspaceForUser(db, user);
    if (workspace.isSubAccount && workspace.role === "telecaller") {
      return NextResponse.json(
        { error: "Only workspace owners and managers can edit shared templates." },
        { status: 403 },
      );
    }

    const parsedBody = await parseJsonWithSchema(request, GenericObjectBodySchema);
    if (!parsedBody.ok) return parsedBody.response;
    const body = parsedBody.data;
    const result = await upsertUserTemplate(db, workspace.workspaceOwnerUid, body);
    return NextResponse.json(
      {
        template: result.template,
        templates: result.templates,
        message: "Outreach template saved.",
      },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    const resolved = resolveApiError(error, error instanceof Error ? error.message : "Could not save template.", 400);
    return NextResponse.json(
      { error: resolved.error, ...(resolved.code ? { code: resolved.code } : {}) },
      { status: resolved.status, headers: { "Cache-Control": "no-store" } },
    );
  }
}

export const POST = withApiRoute("/api/templates", handlePost);

async function handleDelete(request: NextRequest) {
  try {
    const user = await requireUser(request, { allowQuotaFallback: true });
    const { db } = adminServices();
    const workspace = await resolveWorkspaceForUser(db, user);
    if (workspace.isSubAccount && workspace.role === "telecaller") {
      return NextResponse.json(
        { error: "Only workspace owners and managers can delete shared templates." },
        { status: 403 },
      );
    }

    const id = request.nextUrl.searchParams.get("id") || "";
    if (!id.trim()) {
      return NextResponse.json({ error: "Template id is required." }, { status: 400 });
    }
    const templates = await deleteUserTemplate(db, workspace.workspaceOwnerUid, id);
    return NextResponse.json(
      { templates, message: "Template deleted." },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    const resolved = resolveApiError(error, "Could not delete template.");
    return NextResponse.json(
      { error: resolved.error, ...(resolved.code ? { code: resolved.code } : {}) },
      { status: resolved.status, headers: { "Cache-Control": "no-store" } },
    );
  }
}

export const DELETE = withApiRoute("/api/templates", handleDelete);
