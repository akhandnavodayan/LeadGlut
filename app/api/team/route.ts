import { NextRequest, NextResponse } from "next/server";
import { requireUser } from "../../../lib/api-auth";
import { resolveApiError } from "../../../lib/api-errors";
import { assertFeatureEnabled } from "../../../lib/feature-flags";
import { canonicalEmail } from "../../../lib/email-identity";
import { adminServices } from "../../../lib/firebase-admin";
import { listSavedLeadsWithFallback, updateSavedLeadsCrmWithFallback } from "../../../lib/leads-store";
import { enforceRateLimit } from "../../../lib/rate-limit";
import { sendTeamInviteEmail } from "../../../lib/team-invite-mailer";
import {
  listPendingInvitesForEmail,
  listTeamMembers,
  removeTeamMember,
  resolveWorkspaceForUser,
  upsertTeamMember,
} from "../../../lib/team-store";
import { paginateItems, parsePaginationParams } from "../../../lib/pagination";
import { withApiRoute } from "../../../lib/api-route";
import { GenericObjectBodySchema, parseJsonWithSchema } from "../../../lib/validation-schemas";
import { WRITABLE_FIELDS, assertNoPrivilegedFieldTampering } from "../../../lib/field-permissions";

export const runtime = "nodejs";

function extractClientIp(request: NextRequest): string {
  return (request.headers.get("x-forwarded-for") || "").split(",")[0]?.trim() || "";
}

async function handleGet(request: NextRequest) {
  try {
    const user = await requireUser(request, { allowQuotaFallback: true });
    const { db } = adminServices();
    const [workspace, pendingInvites] = await Promise.all([
      resolveWorkspaceForUser(db, user),
      user.email_verified === true
        ? listPendingInvitesForEmail(user.email).catch(() => [])
        : Promise.resolve([]),
    ]);
    const paging = parsePaginationParams(request.nextUrl.searchParams, {
      defaultLimit: 25,
      maxLimit: 100,
    });
    const members = workspace.role === "owner" || workspace.role === "manager"
      ? await listTeamMembers(workspace.workspaceOwnerUid)
      : [];
    const paged = paginateItems(members, paging);

    return NextResponse.json(
      {
        workspace,
        members: paged.items,
        pendingInvites,
        pagination: paged.pagination,
      },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    const resolved = resolveApiError(error, "Team details could not be loaded.");
    return NextResponse.json(
      { error: resolved.error, ...(resolved.code ? { code: resolved.code } : {}) },
      { status: resolved.status, headers: { "Cache-Control": "no-store" } },
    );
  }
}

export const GET = withApiRoute("/api/team", handleGet);

async function handlePost(request: NextRequest) {
  try {
    const user = await requireUser(request, { allowQuotaFallback: true });
    await assertFeatureEnabled("teamSeats");
    const rate = enforceRateLimit(`team-write:${user.uid}`, 40, 60 * 1000);
    if (!rate.allowed) {
      return NextResponse.json(
        { error: "Too many team actions. Try again shortly." },
        { status: 429, headers: { "Retry-After": String(rate.retryAfter) } },
      );
    }

    const { db } = adminServices();
    const workspace = await resolveWorkspaceForUser(db, user);
    if (workspace.isSubAccount && workspace.role === "telecaller") {
      return NextResponse.json(
        { error: "Only workspace owners can manage team seats or assign leads." },
        { status: 403 },
      );
    }

    const parsedBody = await parseJsonWithSchema(request, GenericObjectBodySchema);
    if (!parsedBody.ok) return parsedBody.response;
    const body = parsedBody.data as {
      action?: unknown;
      email?: unknown;
      name?: unknown;
      role?: unknown;
      inviteId?: unknown;
      leadIds?: unknown;
      assigneeEmail?: unknown;
    };

    const action = typeof body.action === "string" ? body.action.trim().toLowerCase() : "invite";

    if (action === "assign") {
      assertNoPrivilegedFieldTampering(parsedBody.data, WRITABLE_FIELDS.teamAssign);
      const leadIds = Array.isArray(body.leadIds)
        ? body.leadIds.filter((id): id is string => typeof id === "string" && id.trim().length > 0).slice(0, 200)
        : [];
      if (!leadIds.length) {
        return NextResponse.json({ error: "Select at least one lead to assign." }, { status: 400 });
      }
      const rawAssignee = typeof body.assigneeEmail === "string" ? canonicalEmail(body.assigneeEmail) : "";
      if (!rawAssignee) {
        const result = await updateSavedLeadsCrmWithFallback(db, workspace.workspaceOwnerUid, {
          leadIds,
          assignedToUid: null,
          assignedToEmail: null,
          assignedToName: null,
        });
        return NextResponse.json({
          message: `Unassigned ${result.updatedCount} lead(s).`,
          ...result,
        });
      }

      const members = await listTeamMembers(workspace.workspaceOwnerUid);
      const member = members.find((item) => item.status === "active" && item.memberEmail === rawAssignee);
      if (!member) {
        return NextResponse.json(
          { error: "Selected team member is not active yet (invite must be accepted first) or was not found." },
          { status: 404 },
        );
      }

      const result = await updateSavedLeadsCrmWithFallback(db, workspace.workspaceOwnerUid, {
        leadIds,
        assignedToUid: member.memberUid || null,
        assignedToEmail: member.memberEmail,
        assignedToName: member.name || member.memberEmail,
      });
      return NextResponse.json({
        message: `Assigned ${result.updatedCount} lead(s) to ${member.name || member.memberEmail}.`,
        ...result,
      });
    }

    if (workspace.isSubAccount) {
      return NextResponse.json(
        { error: "Only the workspace owner can invite or modify team members." },
        { status: 403 },
      );
    }

    assertNoPrivilegedFieldTampering(parsedBody.data, WRITABLE_FIELDS.teamInvite, {
      allowRoleKey: true,
    });

    const ip = extractClientIp(request);
    let email = typeof body.email === "string" ? body.email.trim() : "";
    let name = typeof body.name === "string" ? body.name.trim() : "";
    if (body.role !== undefined && body.role !== "manager" && body.role !== "telecaller") {
      return NextResponse.json(
        { error: "Team role may only be telecaller or manager." },
        { status: 403, headers: { "Cache-Control": "no-store" } },
      );
    }
    let role: "manager" | "telecaller" = body.role === "manager" ? "manager" : "telecaller";

    if (action === "resend" && typeof body.inviteId === "string" && body.inviteId.trim()) {
      const existing = (await listTeamMembers(workspace.workspaceOwnerUid)).find(
        (m) => m.id === body.inviteId || m.memberEmail === canonicalEmail(String(body.inviteId)),
      );
      if (!existing) {
        return NextResponse.json({ error: "Team seat invitation was not found." }, { status: 404 });
      }
      if (existing.status === "active") {
        return NextResponse.json({ error: "This team member has already accepted the invite." }, { status: 409 });
      }
      email = existing.memberEmail;
      name = existing.name;
      role = existing.role;
    }

    const inviteResult = await upsertTeamMember({
      ownerUid: workspace.workspaceOwnerUid,
      ownerEmail: user.email || null,
      inviterName: user.name || null,
      email,
      name,
      role,
      ip,
    });

    const mailOutcome = await sendTeamInviteEmail({
      toEmail: inviteResult.memberEmail,
      inviteeName: inviteResult.name,
      inviterName: inviteResult.inviterName,
      inviterEmail: inviteResult.inviterEmail,
      workspaceName: inviteResult.workspaceName,
      role: inviteResult.role,
      rawToken: inviteResult.rawToken,
      expiresAt: inviteResult.expiresAt || new Date(Date.now() + 7 * 86_400_000).toISOString(),
    });

    const { rawToken: _omitRawToken, ...publicMember } = inviteResult;
    void _omitRawToken;

    const members = await listTeamMembers(workspace.workspaceOwnerUid);
    const saved = await listSavedLeadsWithFallback(db, workspace.workspaceOwnerUid).catch(() => ({ leads: [] }));
    return NextResponse.json(
      {
        member: publicMember,
        members,
        emailSent: mailOutcome.sent,
        leadCount: saved.leads.length,
        message: mailOutcome.sent
          ? `Invitation email sent to ${publicMember.memberEmail}. Access unlocks only after they explicitly accept it.`
          : `Pending invitation created for ${publicMember.memberEmail}. They will be prompted to Accept or Decline when they sign in to LeadGlut.`,
      },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    const resolved = resolveApiError(error, error instanceof Error ? error.message : "Could not update team.", 400);
    return NextResponse.json(
      { error: resolved.error, ...(resolved.code ? { code: resolved.code } : {}) },
      { status: resolved.status, headers: { "Cache-Control": "no-store" } },
    );
  }
}

export const POST = withApiRoute("/api/team", handlePost);

async function handleDelete(request: NextRequest) {
  try {
    const user = await requireUser(request, { allowQuotaFallback: true });
    const { db } = adminServices();
    const workspace = await resolveWorkspaceForUser(db, user);
    if (workspace.isSubAccount) {
      return NextResponse.json({ error: "Only the workspace owner can remove team seats." }, { status: 403 });
    }

    const id = request.nextUrl.searchParams.get("id") || "";
    if (!id.trim()) {
      return NextResponse.json({ error: "Team member id is required." }, { status: 400 });
    }
    const removed = await removeTeamMember(workspace.workspaceOwnerUid, id, {
      actorUid: user.uid,
      ip: extractClientIp(request),
    });
    if (!removed) {
      return NextResponse.json({ error: "Team member not found." }, { status: 404 });
    }
    const members = await listTeamMembers(workspace.workspaceOwnerUid);
    return NextResponse.json(
      { members, message: "Team seat revoked." },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    const resolved = resolveApiError(error, "Could not remove team member.");
    return NextResponse.json(
      { error: resolved.error, ...(resolved.code ? { code: resolved.code } : {}) },
      { status: resolved.status, headers: { "Cache-Control": "no-store" } },
    );
  }
}

export const DELETE = withApiRoute("/api/team", handleDelete);
