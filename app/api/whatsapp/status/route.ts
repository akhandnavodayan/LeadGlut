import { NextRequest, NextResponse } from "next/server";
import { requireUser } from "../../../../lib/api-auth";
import { resolveApiError } from "../../../../lib/api-errors";
import { adminServices } from "../../../../lib/firebase-admin";
import { enforceRateLimit } from "../../../../lib/rate-limit";
import { resolveWorkspaceForUser } from "../../../../lib/team-store";
import { withApiRoute } from "../../../../lib/api-route";
import { traceFetch } from "../../../../lib/telemetry";

export const runtime = "nodejs";

function whatsappService() {
  const url = process.env.WHATSAPP_SERVER_URL?.trim().replace(/\/+$/, "");
  const apiKey = process.env.WHATSAPP_SERVER_API_KEY?.trim();
  if (!url || !apiKey) {
    throw Object.assign(
      new Error("WhatsApp service is not configured on the server."),
      { status: 503, code: "WHATSAPP_NOT_CONFIGURED" },
    );
  }
  return { url, apiKey };
}

async function handleGet(request: NextRequest) {
  try {
    const user = await requireUser(request, { allowQuotaFallback: true });
    const rate = enforceRateLimit(`whatsapp-status:${user.uid}`, 180, 60 * 1000);
    if (!rate.allowed) {
      return NextResponse.json(
        { error: "Too many WhatsApp status checks. Please wait a few seconds." },
        { status: 429, headers: { "Retry-After": String(rate.retryAfter), "Cache-Control": "no-store" } },
      );
    }

    const { db } = adminServices();
    const workspace = await resolveWorkspaceForUser(db, user);
    const { url, apiKey } = whatsappService();
    const workerUrl = new URL(`${url}/api/whatsapp/status`);
    workerUrl.searchParams.set("userId", workspace.workspaceOwnerUid);
    const { searchParams } = request.nextUrl;
    if (searchParams.get("start") === "1") workerUrl.searchParams.set("start", "1");
    if (searchParams.get("restore") === "1") workerUrl.searchParams.set("restore", "1");
    if (searchParams.get("retry") === "1") workerUrl.searchParams.set("retry", "1");

    let upstream: Response;
    try {
      upstream = await traceFetch(workerUrl, {
        headers: {
          "x-api-key": apiKey,
        },
        cache: "no-store",
        signal: AbortSignal.timeout(15_000),
      });
    } catch {
      return NextResponse.json(
        { error: "WhatsApp service is temporarily busy or restarting. Please try again in a moment." },
        { status: 503, headers: { "Cache-Control": "no-store" } },
      );
    }

    const rawText = await upstream.text().catch(() => "");
    let payload: Record<string, unknown> = {};
    try {
      payload = rawText ? (JSON.parse(rawText) as Record<string, unknown>) : {};
    } catch {
      return NextResponse.json(
        { error: "WhatsApp service returned an invalid response. Please try again shortly." },
        { status: 503, headers: { "Cache-Control": "no-store" } },
      );
    }

    if (!upstream.ok) {
      const retryAfter = upstream.headers.get("retry-after");
      return NextResponse.json(
        {
          error:
            typeof payload.error === "string" && payload.error.trim()
              ? payload.error
              : "WhatsApp status could not be loaded.",
          ...(typeof payload.code === "string" ? { code: payload.code } : {}),
        },
        {
          status: upstream.status >= 400 && upstream.status < 600 ? upstream.status : 503,
          headers: {
            "Cache-Control": "no-store",
            ...(upstream.status === 429 && retryAfter ? { "Retry-After": retryAfter } : {}),
          },
        },
      );
    }

    return NextResponse.json(payload, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    const resolved = resolveApiError(error, "WhatsApp status could not be loaded.", 503);
    return NextResponse.json(
      { error: resolved.error, ...(resolved.code ? { code: resolved.code } : {}) },
      { status: resolved.status, headers: { "Cache-Control": "no-store" } },
    );
  }
}

export const GET = withApiRoute("/api/whatsapp/status", handleGet);
