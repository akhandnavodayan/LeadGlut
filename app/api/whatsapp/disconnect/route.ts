import { NextRequest, NextResponse } from "next/server";
import { requireUser } from "../../../../lib/api-auth";
import { resolveApiError } from "../../../../lib/api-errors";
import { adminServices } from "../../../../lib/firebase-admin";
import { enforceRateLimit } from "../../../../lib/rate-limit";
import { assertWorkspaceRole, resolveWorkspaceForUser } from "../../../../lib/team-store";
import { withApiRoute } from "../../../../lib/api-route";
import { traceFetch } from "../../../../lib/telemetry";

function whatsappService() {
  const url = process.env.WHATSAPP_SERVER_URL?.trim().replace(/\/+$/, "");
  const apiKey = process.env.WHATSAPP_SERVER_API_KEY;
  if (!url || !apiKey) {
    throw new Error("WhatsApp service is not configured on the server.");
  }
  return { url, apiKey };
}

async function handlePost(request: NextRequest) {
  try {
    const user = await requireUser(request, { allowQuotaFallback: true });
    const { db } = adminServices();
    const workspace = await resolveWorkspaceForUser(db, user);
    assertWorkspaceRole(workspace, ["owner"], "disconnect workspace WhatsApp");
    const rate = enforceRateLimit(`whatsapp-disconnect:${user.uid}`, 20, 60 * 1000);
    if (!rate.allowed) {
      return NextResponse.json(
        { error: "Too many WhatsApp disconnect requests. Try again shortly." },
        { status: 429, headers: { "Retry-After": String(rate.retryAfter), "Cache-Control": "no-store" } },
      );
    }

    const { url, apiKey } = whatsappService();
    let response: Response;
    try {
      response = await traceFetch(`${url}/api/whatsapp/disconnect`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-api-key": apiKey,
        },
        body: JSON.stringify({ userId: user.uid }),
        signal: AbortSignal.timeout(15000),
        cache: "no-store",
      });
    } catch {
      return NextResponse.json(
        { error: "WhatsApp service is temporarily unavailable. Try again shortly." },
        { status: 503, headers: { "Cache-Control": "no-store" } },
      );
    }

    const result = (await response.json().catch(() => ({}))) as {
      disconnected?: boolean;
      error?: string;
    };
    if (!response.ok) {
      return NextResponse.json(
        { error: result.error || "WhatsApp could not be unlinked." },
        { status: response.status, headers: { "Cache-Control": "no-store" } },
      );
    }

    return NextResponse.json(
      {
        disconnected: true,
        state: "disconnected",
        linked: false,
        sessionExists: false,
      },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    const resolved = resolveApiError(error, "WhatsApp could not be unlinked.", 503);
    return NextResponse.json(
      { error: resolved.error, ...(resolved.code ? { code: resolved.code } : {}) },
      { status: resolved.status, headers: { "Cache-Control": "no-store" } },
    );
  }
}

export const POST = withApiRoute("/api/whatsapp/disconnect", handlePost);
