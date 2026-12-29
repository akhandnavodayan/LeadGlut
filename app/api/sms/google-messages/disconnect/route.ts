import { NextRequest, NextResponse } from "next/server";
import { requireUser } from "../../../../../lib/api-auth";
import { resolveApiError } from "../../../../../lib/api-errors";
import { adminServices } from "../../../../../lib/firebase-admin";
import { disconnectUserSmsIntegration } from "../../../../../lib/integrations-store";
import { enforceRateLimit } from "../../../../../lib/rate-limit";
import { redactSmsIntegration } from "../../../../../lib/sms-integration";
import { assertWorkspaceRole, resolveWorkspaceForUser } from "../../../../../lib/team-store";
import { withApiRoute } from "../../../../../lib/api-route";

export const runtime = "nodejs";

function smsWorkerService() {
  const url = (process.env.WHATSAPP_SERVER_URL || process.env.INSTAGRAM_SERVER_URL)
    ?.trim()
    .replace(/\/+$/, "");
  const apiKey = process.env.WHATSAPP_SERVER_API_KEY;
  if (!url || !apiKey) {
    throw new Error("Google Messages SMS worker is not configured on the server.");
  }
  return { url, apiKey };
}

async function handlePost(request: NextRequest) {
  try {
    const user = await requireUser(request, { allowQuotaFallback: true });
    const { db } = adminServices();
    const workspace = await resolveWorkspaceForUser(db, user);
    assertWorkspaceRole(workspace, ["owner"], "disconnect Google Messages");
    const rate = enforceRateLimit(`gm-disconnect:${user.uid}`, 20, 60 * 1000);
    if (!rate.allowed) {
      return NextResponse.json(
        { error: "Too many Google Messages disconnect requests. Try again shortly." },
        { status: 429, headers: { "Retry-After": String(rate.retryAfter), "Cache-Control": "no-store" } },
      );
    }

    try {
      const { url, apiKey } = smsWorkerService();
      await fetch(`${url}/api/google-messages/disconnect`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-api-key": apiKey,
        },
        body: JSON.stringify({ userId: user.uid }),
        signal: AbortSignal.timeout(12_000),
        cache: "no-store",
      }).catch(() => undefined);
    } catch {
      // Clear DB integration cleanly even if worker URL isn't active.
    }

    await disconnectUserSmsIntegration(db, user.uid, new Date());

    return NextResponse.json(
      {
        disconnected: true,
        state: "disconnected",
        linked: false,
        sms: redactSmsIntegration(null),
      },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    const resolved = resolveApiError(error, "Google Messages could not be disconnected.", 503);
    return NextResponse.json(
      { error: resolved.error, ...(resolved.code ? { code: resolved.code } : {}) },
      { status: resolved.status, headers: { "Cache-Control": "no-store" } },
    );
  }
}

export const POST = withApiRoute("/api/sms/google-messages/disconnect", handlePost);
