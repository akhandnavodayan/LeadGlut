import { NextRequest, NextResponse } from "next/server";
import { invalidateUserAccessCache, requireUser } from "../../../../lib/api-auth";
import { resolveApiError } from "../../../../lib/api-errors";
import { verifySameOriginCsrf } from "../../../../lib/csrf";
import { adminServices } from "../../../../lib/firebase-admin";
import { isMongoConfigured, tryMongoCollection } from "../../../../lib/mongo-client";
import { paginateItems, parsePaginationParams } from "../../../../lib/pagination";
import { enforceCompositeRateLimit, enforceRateLimit, extractClientIp } from "../../../../lib/rate-limit";
import { recordAuditEvent } from "../../../../lib/audit-log";
import {
  listActiveSessionsForUser,
  revokeAllUserSessions,
  revokeSessionById,
  TWO_FACTOR_COOKIE_NAME,
  TWO_FACTOR_REFRESH_COOKIE_NAME,
} from "../../../../lib/two-factor";
import { withApiRoute } from "../../../../lib/api-route";
import { parseJsonWithSchema, SessionRevokeSchema } from "../../../../lib/validation-schemas";

export const runtime = "nodejs";

function clearSessionCookies(response: NextResponse) {
  for (const name of [TWO_FACTOR_COOKIE_NAME, TWO_FACTOR_REFRESH_COOKIE_NAME]) {
    response.cookies.set(name, "", {
      httpOnly: true,
      sameSite: "lax",
      secure: process.env.NODE_ENV === "production",
      path: "/",
      maxAge: 0,
    });
  }
}

async function handleGet(request: NextRequest) {
  try {
    const user = await requireUser(request, { allowQuotaFallback: true, skipTwoFactorCheck: true });
    const rate = enforceRateLimit(`auth-sessions-read:${user.uid}`, 60, 60 * 1000);
    if (!rate.allowed) {
      return NextResponse.json(
        { error: "Too many session list checks. Please try again shortly." },
        { status: 429, headers: { "Retry-After": String(rate.retryAfter), "Cache-Control": "no-store" } },
      );
    }

    const paging = parsePaginationParams(request.nextUrl.searchParams, {
      defaultLimit: 25,
      maxLimit: 100,
    });

    const sessionsCol = isMongoConfigured()
      ? await tryMongoCollection<Record<string, unknown>>("two_factor_sessions")
      : null;

    const currentCookieValue = request.cookies.get(TWO_FACTOR_REFRESH_COOKIE_NAME)?.value;
    const active = await listActiveSessionsForUser({
      uid: user.uid,
      currentCookieValue,
      sessionsCol,
    });
    const paged = paginateItems(active, paging);

    return NextResponse.json(
      {
        sessions: paged.items,
        pagination: paged.pagination,
      },
      { headers: { "Cache-Control": "private, no-store" } },
    );
  } catch (error) {
    const resolved = resolveApiError(error, "Active devices could not be loaded.");
    return NextResponse.json(
      { error: resolved.error, ...(resolved.code ? { code: resolved.code } : {}) },
      { status: resolved.status, headers: { "Cache-Control": "private, no-store" } },
    );
  }
}

export const GET = withApiRoute("/api/auth/sessions", handleGet);

async function handleRevoke(request: NextRequest) {
  try {
    const csrf = verifySameOriginCsrf({
      method: request.method,
      pathname: "/api/auth/sessions",
      headers: request.headers,
    });
    if (!csrf.allowed) {
      return NextResponse.json(
        { error: csrf.error || "Cross-origin session revocation blocked.", code: csrf.code || "CSRF_BLOCKED" },
        { status: csrf.status || 403, headers: { "Cache-Control": "no-store" } },
      );
    }

    const user = await requireUser(request, { allowQuotaFallback: true, skipTwoFactorCheck: true });
    const ip = extractClientIp(request.headers);
    const rate = enforceCompositeRateLimit([
      { key: `auth-sessions-revoke:uid:${user.uid}`, limit: 20, windowMs: 15 * 60 * 1000 },
      { key: `auth-sessions-revoke:ip:${ip}`, limit: 40, windowMs: 15 * 60 * 1000 },
    ]);
    if (!rate.allowed) {
      return NextResponse.json(
        { error: "Too many device sign-out requests. Please wait a bit." },
        { status: 429, headers: { "Retry-After": String(rate.retryAfter), "Cache-Control": "no-store" } },
      );
    }

    const parsedBody = await parseJsonWithSchema(request, SessionRevokeSchema);
    if (!parsedBody.ok) return parsedBody.response;
    const { action, sessionId } = parsedBody.data;

    const sessionsCol = isMongoConfigured()
      ? await tryMongoCollection<Record<string, unknown>>("two_factor_sessions")
      : null;
    const currentCookieValue = request.cookies.get(TWO_FACTOR_REFRESH_COOKIE_NAME)?.value;

    if (action === "revoke_all" || !sessionId) {
      const result = await revokeAllUserSessions({
        uid: user.uid,
        sessionsCol,
        auth: adminServices().auth,
      });
      await recordAuditEvent({
        actorUid: user.uid,
        actorRole: "user",
        action: "auth.sessions_revoked_all",
        targetType: "user",
        targetId: user.uid,
        ip,
        details: { revokedCount: result.revokedCount },
      });
      invalidateUserAccessCache(user.uid);
      const res = NextResponse.json(
        {
          revokedAll: true,
          revokedCount: result.revokedCount,
          tokensRevoked: result.tokensRevoked,
          message: "Signed out of all devices.",
        },
        { headers: { "Cache-Control": "private, no-store" } },
      );
      clearSessionCookies(res);
      return res;
    }

    const single = await revokeSessionById({
      uid: user.uid,
      sessionId,
      currentCookieValue,
      sessionsCol,
    });
    if (!single.revoked) {
      return NextResponse.json(
        { error: "Session not found or already signed out." },
        { status: 404, headers: { "Cache-Control": "private, no-store" } },
      );
    }

    await recordAuditEvent({
      actorUid: user.uid,
      actorRole: "user",
      action: "auth.session_revoked",
      targetType: "session",
      targetId: sessionId,
      ip,
      details: { revokedCurrent: single.isCurrent },
    });
    const res = NextResponse.json(
      {
        revoked: true,
        sessionId,
        revokedCurrent: single.isCurrent,
        message: single.isCurrent ? "Current device signed out." : "Selected device signed out.",
      },
      { headers: { "Cache-Control": "private, no-store" } },
    );
    if (single.isCurrent) {
      clearSessionCookies(res);
    }
    return res;
  } catch (error) {
    const resolved = resolveApiError(error, "Could not update logged-in devices.");
    return NextResponse.json(
      { error: resolved.error, ...(resolved.code ? { code: resolved.code } : {}) },
      { status: resolved.status, headers: { "Cache-Control": "private, no-store" } },
    );
  }
}

export const POST = withApiRoute("/api/auth/sessions", handleRevoke);
export const DELETE = withApiRoute("/api/auth/sessions", handleRevoke);
