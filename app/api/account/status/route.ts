import { NextRequest, NextResponse } from "next/server";
import {
  hasValidTwoFactorSession,
  isAdminEmail,
  verifyAndResolveUserAccess,
} from "../../../../lib/api-auth";
import { isTwoFactorEnabledForUser } from "../../../../lib/two-factor";
import { resolveApiError } from "../../../../lib/api-errors";
import { canonicalEmail, isDisposableEmail } from "../../../../lib/email-identity";
import { enforceRateLimit } from "../../../../lib/rate-limit";

import { adminServices } from "../../../../lib/firebase-admin";
import { listPendingInvitesForEmail, resolveWorkspaceForUser } from "../../../../lib/team-store";
import { withApiRoute } from "../../../../lib/api-route";

async function handleGet(request: NextRequest) {
  try {
    const { user, access } = await verifyAndResolveUserAccess(request, {
      syncProfile: true,
      allowQuotaFallback: true,
    });
    const rate = enforceRateLimit(`account-status:${user.uid}`, 60, 60 * 1000);
    if (!rate.allowed) {
      return NextResponse.json(
        { error: "Account status request limit reached." },
        { status: 429, headers: { "Retry-After": String(rate.retryAfter) } },
      );
    }
    const identity = canonicalEmail(user.email);
    if (!identity || isDisposableEmail(user.email)) {
      return NextResponse.json({ error: "A supported email address is required." }, { status: 403 });
    }

    const { db } = adminServices();
    const [workspace, twoFactorEnabled, pendingInvites] = await Promise.all([
      resolveWorkspaceForUser(db, user).catch(() => ({
        actorUid: user.uid,
        workspaceOwnerUid: user.uid,
        role: "owner" as const,
        isSubAccount: false,
        ownerBusinessName: null,
        actorName: user.name || null,
      })),
      isTwoFactorEnabledForUser(user.uid).catch(() => false),
      user.email_verified === true
        ? listPendingInvitesForEmail(user.email).catch(() => [])
        : Promise.resolve([]),
    ]);
    const twoFactorRequired = Boolean(twoFactorEnabled && !hasValidTwoFactorSession(request, user));

    return NextResponse.json(
      {
        blocked: access.blocked,
        permanentlyBlocked: access.permanentlyBlocked,
        blockedUntil: access.blockedUntilIso,
        isAdmin: isAdminEmail(user.email),
        twoFactorEnabled,
        twoFactorRequired,
        workspace,
        pendingInvites,
        ...(access.quotaDegraded ? { quotaDegraded: true } : {}),
      },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    const resolved = resolveApiError(error, "Account status could not be loaded.");
    const status = resolved.error === "A supported email address is required." ? 403 : resolved.status;
    return NextResponse.json(
      { error: resolved.error, ...(resolved.code ? { code: resolved.code } : {}) },
      { status, headers: { "Cache-Control": "no-store" } },
    );
  }
}

export const GET = withApiRoute("/api/account/status", handleGet);
