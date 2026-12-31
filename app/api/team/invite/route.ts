import { NextRequest, NextResponse } from "next/server";
import { requireUser } from "../../../../lib/api-auth";
import { resolveApiError } from "../../../../lib/api-errors";
import { withApiRoute } from "../../../../lib/api-route";
import { WRITABLE_FIELDS, assertNoPrivilegedFieldTampering } from "../../../../lib/field-permissions";
import { adminServices } from "../../../../lib/firebase-admin";
import { enforceRateLimit } from "../../../../lib/rate-limit";
import {
  TeamInviteActionError,
  getInvitePreviewForUser,
  listPendingInvitesForEmail,
  respondToTeamInvite,
} from "../../../../lib/team-store";
import {
  TeamInviteDecisionSchema,
  parseJsonWithSchema,
} from "../../../../lib/validation-schemas";

export const runtime = "nodejs";

function extractClientIp(request: NextRequest): string {
  return (request.headers.get("x-forwarded-for") || "").split(",")[0]?.trim() || "";
}

async function handleGet(request: NextRequest) {
  try {
    const user = await requireUser(request, { allowQuotaFallback: true });
    const rate = enforceRateLimit(`team-invite-get:${user.uid}`, 60, 60 * 1000);
    if (!rate.allowed) {
      return NextResponse.json(
        { error: "Too many invite requests." },
        { status: 429, headers: { "Retry-After": String(rate.retryAfter), "Cache-Control": "no-store" } },
      );
    }

    const token = request.nextUrl.searchParams.get("token")?.trim() || "";
    if (!token) {
      const pendingInvites = user.email_verified === true
        ? await listPendingInvitesForEmail(user.email)
        : [];
      return NextResponse.json(
        { pendingInvites },
        { headers: { "Cache-Control": "no-store" } },
      );
    }

    const preview = await getInvitePreviewForUser({
      token,
      actorEmail: user.email || null,
      emailVerified: user.email_verified === true,
    });
    return NextResponse.json(preview, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    if (error instanceof TeamInviteActionError) {
      return NextResponse.json(
        { error: error.message, code: error.code },
        { status: error.status, headers: { "Cache-Control": "no-store" } },
      );
    }
    const resolved = resolveApiError(error, "Could not inspect team invitation.");
    return NextResponse.json(
      { error: resolved.error, ...(resolved.code ? { code: resolved.code } : {}) },
      { status: resolved.status, headers: { "Cache-Control": "no-store" } },
    );
  }
}

export const GET = withApiRoute("/api/team/invite", handleGet);

async function handlePost(request: NextRequest) {
  try {
    const user = await requireUser(request, { allowQuotaFallback: true });
    const rate = enforceRateLimit(`team-invite-decision:${user.uid}`, 30, 60 * 60 * 1000);
    if (!rate.allowed) {
      return NextResponse.json(
        { error: "Too many invite responses. Please try again shortly." },
        { status: 429, headers: { "Retry-After": String(rate.retryAfter), "Cache-Control": "no-store" } },
      );
    }

    const parsedBody = await parseJsonWithSchema(request, TeamInviteDecisionSchema, {
      fallbackMessage: "Provide an invite token or inviteId and decision (accept or decline).",
    });
    if (!parsedBody.ok) return parsedBody.response;

    assertNoPrivilegedFieldTampering(parsedBody.data, WRITABLE_FIELDS.teamInviteDecision);

    const { db } = adminServices();
    const outcome = await respondToTeamInvite({
      db,
      user,
      token: parsedBody.data.token,
      inviteId: parsedBody.data.inviteId,
      decision: parsedBody.data.decision,
      ip: extractClientIp(request),
    });

    const remainingInvites = user.email_verified === true
      ? await listPendingInvitesForEmail(user.email).catch(() => [])
      : [];

    return NextResponse.json(
      {
        ok: true,
        decision: outcome.decision,
        inviteId: outcome.inviteId,
        workspace: outcome.workspace,
        pendingInvites: remainingInvites,
        message:
          outcome.decision === "accept"
            ? `You joined ${outcome.workspace.ownerBusinessName || "the team workspace"} as a ${outcome.workspace.role}.`
            : "Invitation declined. Your personal account was not modified.",
      },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    if (error instanceof TeamInviteActionError) {
      return NextResponse.json(
        { error: error.message, code: error.code },
        { status: error.status, headers: { "Cache-Control": "no-store" } },
      );
    }
    const resolved = resolveApiError(error, "Could not process invitation response.");
    return NextResponse.json(
      { error: resolved.error, ...(resolved.code ? { code: resolved.code } : {}) },
      { status: resolved.status, headers: { "Cache-Control": "no-store" } },
    );
  }
}

export const POST = withApiRoute("/api/team/invite", handlePost);
