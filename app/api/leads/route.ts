import { NextRequest, NextResponse } from "next/server";
import { requireUser } from "../../../lib/api-auth";
import { adminServices } from "../../../lib/firebase-admin";
import { resolveApiError } from "../../../lib/api-errors";
import {
  normalizeCallOutcome,
  normalizeCrmStage,
  normalizeFollowUpIso,
  sanitizeCrmNotes,
} from "../../../lib/lead-crm";
import { enforceRateLimit } from "../../../lib/rate-limit";
import {
  deleteSavedLeadsWithFallback,
  listAvailableLeadsWithFallback,
  listSavedLeadsWithFallback,
  reconcileSavedLeadPageJobs,
  restoreSavedLeadsWithFallback,
  updateSavedLeadsCrmWithFallback,
} from "../../../lib/leads-store";
import { MAX_DELETE_BATCH_SIZE, isValidLeadId } from "../../../lib/outreach-batch";
import { dispatchWorkspaceWebhookEvent } from "../../../lib/outbound-webhooks";
import { assertWorkspaceRole, resolveWorkspaceForUser } from "../../../lib/team-store";
import { paginateItems, parsePaginationParams } from "../../../lib/pagination";
import { projectAvailableLead, projectSavedLeadForRole } from "../../../lib/field-permissions";
import { jsonWithEtag } from "../../../lib/http-etag";
import { withApiRoute } from "../../../lib/api-route";
import {
  LeadsDeleteSchema,
  LeadsPatchSchema,
  LeadsPostSchema,
  parseJsonWithSchema,
} from "../../../lib/validation-schemas";

async function handleGet(request: NextRequest) {
  try {
    const user = await requireUser(request, { allowQuotaFallback: true });
    const { db } = adminServices();
    const savedOnly = request.nextUrl.searchParams.get("saved") === "1";
    const paging = parsePaginationParams(request.nextUrl.searchParams, {
      defaultLimit: 100,
      maxLimit: 100,
    });
    const fresh = request.nextUrl.searchParams.get("fresh") === "1" && paging.page === 1;
    const categoryFilter = (request.nextUrl.searchParams.get("category") || "").trim().toLowerCase();
    const stageFilter = (request.nextUrl.searchParams.get("stage") || "").trim().toLowerCase();
    const searchLower = paging.q.toLowerCase();

    const applyLeadFilters = (items: Array<Record<string, unknown>>) => {
      if (!searchLower && (!categoryFilter || categoryFilter === "all") && (!stageFilter || stageFilter === "all")) {
        return items;
      }
      return items.filter((item) => {
        if (categoryFilter && categoryFilter !== "all") {
          const cat = String(item.category || item.work || "").toLowerCase();
          if (!cat.includes(categoryFilter)) return false;
        }
        if (stageFilter && stageFilter !== "all") {
          const st = String(item.crmStage || item.status || "").toLowerCase();
          if (st !== stageFilter) return false;
        }
        if (searchLower) {
          const hay = [item.name, item.businessName, item.work, item.category, item.location, item.city, item.phone, item.email, item.instagram]
            .filter(Boolean)
            .join(" ")
            .toLowerCase();
          if (!hay.includes(searchLower)) return false;
        }
        return true;
      });
    };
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
      const workspace = await resolveWorkspaceForUser(db, user);
      const result = await listSavedLeadsWithFallback(db, workspace.workspaceOwnerUid, {
        fresh,
        reconcileJobs: false,
        ...(workspace.isSubAccount && workspace.role === "telecaller"
          ? { assignedToUid: user.uid, assignedToEmail: workspace.actorEmail }
          : {}),
      });
      const filtered = applyLeadFilters(result.leads);
      const paged = paginateItems(filtered, paging);
      const pageItems = await reconcileSavedLeadPageJobs(
        db,
        workspace.workspaceOwnerUid,
        paged.items,
        Boolean(result.quotaDegraded),
      );
      return jsonWithEtag(
        request,
        {
          leads: pageItems.map((item) => projectSavedLeadForRole(item, workspace.role)),
          pagination: paged.pagination,
          instagramQuota: result.instagramQuota,
          workspace,
          ...(result.quotaDegraded ? { quotaDegraded: true } : {}),
        },
        { headers: { "Cache-Control": "private, no-store" } },
      );
    }

    const workspace = await resolveWorkspaceForUser(db, user);
    assertWorkspaceRole(workspace, ["owner", "manager"], "view marketplace discovery leads");

    const available = await listAvailableLeadsWithFallback(db, { fresh });
    const filteredAvailable = applyLeadFilters(available.leads);
    const pagedAvailable = paginateItems(filteredAvailable, paging);
    return jsonWithEtag(
      request,
      {
        leads: pagedAvailable.items.map((item) => projectAvailableLead(item)),
        pagination: pagedAvailable.pagination,
        ...(available.quotaDegraded ? { quotaDegraded: true } : {}),
      },
      { headers: { "Cache-Control": "private, no-store" } },
    );
  } catch (error) {
    const resolved = resolveApiError(error, "Leads could not be loaded.");
    return NextResponse.json(
      { error: resolved.error, ...(resolved.code ? { code: resolved.code } : {}) },
      { status: resolved.status, headers: { "Cache-Control": "no-store" } },
    );
  }
}

export const GET = withApiRoute("/api/leads", handleGet);

async function handlePatch(request: NextRequest) {
  try {
    const user = await requireUser(request, { allowQuotaFallback: true });
    const rate = enforceRateLimit(`lead-crm:${user.uid}`, 120, 60 * 1000);
    if (!rate.allowed) {
      return NextResponse.json(
        { error: "Too many CRM updates. Please wait a moment." },
        { status: 429, headers: { "Retry-After": String(rate.retryAfter), "Cache-Control": "no-store" } },
      );
    }

    const parsedPatch = await parseJsonWithSchema(request, LeadsPatchSchema);
    if (!parsedPatch.ok) return parsedPatch.response;
    const body = parsedPatch.data;

    const rawIds: unknown[] = Array.isArray(body.leadIds)
      ? body.leadIds
      : body.leadId !== undefined
        ? [body.leadId]
        : [];
    const validIds = [...new Set(rawIds.filter(isValidLeadId).map((id) => id.trim()))];
    if (!validIds.length) {
      return NextResponse.json(
        { error: "Select at least one valid saved lead to update." },
        { status: 400, headers: { "Cache-Control": "no-store" } },
      );
    }
    if (validIds.length > MAX_DELETE_BATCH_SIZE) {
      return NextResponse.json(
        { error: `You can update up to ${MAX_DELETE_BATCH_SIZE} saved leads at once.` },
        { status: 400, headers: { "Cache-Control": "no-store" } },
      );
    }

    const { db } = adminServices();
    const workspace = await resolveWorkspaceForUser(db, user);
    const crmStage = body.crmStage !== undefined ? normalizeCrmStage(body.crmStage) : undefined;
    const crmNotes = body.crmNotes !== undefined ? sanitizeCrmNotes(body.crmNotes) : undefined;
    const followUpAt = body.followUpAt !== undefined ? normalizeFollowUpIso(body.followUpAt) : undefined;
    const lastCallOutcome = body.lastCallOutcome !== undefined ? normalizeCallOutcome(body.lastCallOutcome) : undefined;
    const logCall = Boolean(body.logCall || lastCallOutcome);
    const markReplyRead = Boolean(body.markReplyRead);
    const isFavorite = typeof body.isFavorite === "boolean" ? body.isFavorite : undefined;

    if (
      crmStage === undefined &&
      crmNotes === undefined &&
      followUpAt === undefined &&
      lastCallOutcome === undefined &&
      !logCall &&
      !markReplyRead &&
      isFavorite === undefined
    ) {
      return NextResponse.json({ error: "No valid CRM fields provided." }, { status: 400 });
    }

    const result = await updateSavedLeadsCrmWithFallback(db, workspace.workspaceOwnerUid, {
      leadIds: validIds,
      ...(crmStage !== undefined ? { crmStage } : {}),
      ...(crmNotes !== undefined ? { crmNotes } : {}),
      ...(followUpAt !== undefined ? { followUpAt } : {}),
      ...(lastCallOutcome !== undefined ? { lastCallOutcome } : {}),
      logCall,
      markReplyRead,
      ...(isFavorite !== undefined ? { isFavorite } : {}),
      ...(body.expectedVersion !== undefined ? { expectedVersion: body.expectedVersion } : {}),
      actorLabel: user.email || user.name || user.uid,
      restrictToActor:
        workspace.isSubAccount && workspace.role === "telecaller"
          ? { actorUid: user.uid, actorEmail: workspace.actorEmail }
          : null,
    });

    if (result.conflict) {
      return NextResponse.json(
        {
          error: "Another teammate saved changes after you opened this lead. Review both versions below.",
          code: "VERSION_CONFLICT",
          conflict: result.currentRecord,
          yourAttempt: {
            ...(crmStage !== undefined ? { crmStage } : {}),
            ...(crmNotes !== undefined ? { crmNotes } : {}),
            ...(followUpAt !== undefined ? { followUpAt } : {}),
          },
        },
        { status: 409, headers: { "Cache-Control": "no-store" } },
      );
    }

    if (result.updatedCount === 0) {
      return NextResponse.json(
        { error: "No accessible saved leads were found to update." },
        { status: 404, headers: { "Cache-Control": "no-store" } },
      );
    }

    if (crmStage !== undefined) {
      void dispatchWorkspaceWebhookEvent({
        db,
        userId: workspace.workspaceOwnerUid,
        event: "lead.stage_changed",
        payload: { leadIds: result.updatedIds, crmStage, updatedCount: result.updatedCount },
      }).catch(() => undefined);
    }

    return NextResponse.json(
      {
        updatedCount: result.updatedCount,
        updatedIds: result.updatedIds,
        ...(result.newVersion !== undefined ? { version: result.newVersion } : {}),
        ...(result.versionHistory ? { versionHistory: result.versionHistory } : {}),
        ...(crmStage !== undefined ? { crmStage } : {}),
        ...(crmNotes !== undefined ? { crmNotes } : {}),
        ...(followUpAt !== undefined ? { followUpAt } : {}),
        ...(lastCallOutcome !== undefined ? { lastCallOutcome } : {}),
        ...(isFavorite !== undefined ? { isFavorite } : {}),
      },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    const resolved = resolveApiError(error, "Lead CRM details could not be updated.");
    return NextResponse.json(
      { error: resolved.error, ...(resolved.code ? { code: resolved.code } : {}) },
      { status: resolved.status, headers: { "Cache-Control": "no-store" } },
    );
  }
}

export const PATCH = withApiRoute("/api/leads", handlePatch);

async function handleDelete(request: NextRequest) {
  try {
    const user = await requireUser(request, { allowQuotaFallback: true });
    const { db } = adminServices();
    const workspace = await resolveWorkspaceForUser(db, user);
    if (workspace.isSubAccount && workspace.role === "telecaller") {
      return NextResponse.json(
        { error: "Telecaller accounts cannot delete leads from the workspace." },
        { status: 403, headers: { "Cache-Control": "no-store" } },
      );
    }
    const rate = enforceRateLimit(`lead-delete:${user.uid}`, 60, 60 * 1000);
    if (!rate.allowed) {
      return NextResponse.json(
        { error: "Too many delete requests. Please wait a moment." },
        { status: 429, headers: { "Retry-After": String(rate.retryAfter), "Cache-Control": "no-store" } },
      );
    }

    const queryLeadId = request.nextUrl.searchParams.get("leadId");
    let body: { leadId?: string; leadIds?: string[] } = {};
    if (!queryLeadId) {
      const parsedDelete = await parseJsonWithSchema(request, LeadsDeleteSchema);
      if (!parsedDelete.ok) return parsedDelete.response;
      body = parsedDelete.data;
    }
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

    const result = await deleteSavedLeadsWithFallback(db, workspace.workspaceOwnerUid, validIds);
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

export const DELETE = withApiRoute("/api/leads", handleDelete);

async function handlePost(request: NextRequest) {
  try {
    const user = await requireUser(request, { allowQuotaFallback: true });
    const { db } = adminServices();
    const workspace = await resolveWorkspaceForUser(db, user);
    if (workspace.isSubAccount && workspace.role === "telecaller") {
      return NextResponse.json(
        { error: "Telecaller accounts cannot restore workspace leads." },
        { status: 403, headers: { "Cache-Control": "no-store" } },
      );
    }

    const parsedPost = await parseJsonWithSchema(request, LeadsPostSchema, {
      fallbackMessage: "Provide action='restore' and valid leadIds.",
    });
    if (!parsedPost.ok) return parsedPost.response;
    const body = parsedPost.data;
    const rawIds: unknown[] = Array.isArray(body.leadIds) ? body.leadIds : [];
    const validIds = [...new Set(rawIds.filter(isValidLeadId).map((id) => id.trim()))];
    if (!validIds.length || validIds.length > MAX_DELETE_BATCH_SIZE) {
      return NextResponse.json({ error: "Provide valid leadIds to restore." }, { status: 400 });
    }

    const result = await restoreSavedLeadsWithFallback(db, workspace.workspaceOwnerUid, validIds);
    return NextResponse.json(
      {
        restoredCount: result.restoredCount,
        restoredIds: result.restoredIds,
        leads: result.leads,
      },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    const resolved = resolveApiError(error, "Deleted leads could not be restored.");
    return NextResponse.json(
      { error: resolved.error, ...(resolved.code ? { code: resolved.code } : {}) },
      { status: resolved.status, headers: { "Cache-Control": "no-store" } },
    );
  }
}

export const POST = withApiRoute("/api/leads", handlePost);
