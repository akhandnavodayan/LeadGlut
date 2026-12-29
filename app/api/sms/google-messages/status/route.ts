import { NextRequest, NextResponse } from "next/server";
import { requireUser } from "../../../../../lib/api-auth";
import { resolveApiError } from "../../../../../lib/api-errors";
import { adminServices } from "../../../../../lib/firebase-admin";
import { enforceRateLimit } from "../../../../../lib/rate-limit";
import { resolveWorkspaceForUser } from "../../../../../lib/team-store";
import { withApiRoute } from "../../../../../lib/api-route";

export const runtime = "nodejs";

function smsWorkerService() {
  const url = (process.env.WHATSAPP_SERVER_URL || process.env.INSTAGRAM_SERVER_URL)
    ?.trim()
    .replace(/\/+$/, "");
  const apiKey = process.env.WHATSAPP_SERVER_API_KEY?.trim();
  if (!url || !apiKey) {
    throw Object.assign(
      new Error("Google Messages SMS worker is not configured on the server."),
      { status: 503, code: "SMS_WORKER_NOT_CONFIGURED" },
    );
  }
  return { url, apiKey };
}

async function handleGet(request: NextRequest) {
  try {
    const user = await requireUser(request, { allowQuotaFallback: true });
    const rate = enforceRateLimit(`gm-status:${user.uid}`, 180, 60 * 1000);
    if (!rate.allowed) {
      return NextResponse.json(
        { error: "Too many SMS status checks. Please wait a few seconds." },
        { status: 429, headers: { "Retry-After": String(rate.retryAfter), "Cache-Control": "no-store" } },
      );
    }

    const { db } = adminServices();
    const workspace = await resolveWorkspaceForUser(db, user);
    const { url, apiKey } = smsWorkerService();
    const workerUrl = new URL(`${url}/api/google-messages/status`);
    workerUrl.searchParams.set("userId", workspace.workspaceOwnerUid);
    const { searchParams } = request.nextUrl;
    if (searchParams.get("start") === "1") workerUrl.searchParams.set("start", "1");
    if (searchParams.get("restore") === "1") workerUrl.searchParams.set("restore", "1");
    if (searchParams.get("retry") === "1") workerUrl.searchParams.set("retry", "1");

    let upstream: Response;
    try {
      upstream = await fetch(workerUrl, {
        headers: {
          "x-api-key": apiKey,
        },
        cache: "no-store",
        signal: AbortSignal.timeout(18_000),
      });
    } catch {
      return NextResponse.json(
        { error: "SMS device service is temporarily busy or restarting. Please try again in a moment." },
        { status: 503, headers: { "Cache-Control": "no-store" } },
      );
    }

    const rawText = await upstream.text().catch(() => "");
    let payload: Record<string, unknown> = {};
    try {
      payload = rawText ? (JSON.parse(rawText) as Record<string, unknown>) : {};
    } catch {
      return NextResponse.json(
        { error: "SMS device service returned an invalid response. Please try again shortly." },
        { status: 503, headers: { "Cache-Control": "no-store" } },
      );
    }

    if (!upstream.ok) {
      return NextResponse.json(
        {
          error:
            typeof payload.error === "string" && payload.error.trim()
              ? payload.error
              : "Google Messages status could not be loaded.",
        },
        { status: upstream.status >= 400 && upstream.status < 600 ? upstream.status : 503, headers: { "Cache-Control": "no-store" } },
      );
    }

    return NextResponse.json(payload, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    const resolved = resolveApiError(error, "Google Messages status could not be loaded.", 503);
    return NextResponse.json(
      { error: resolved.error, ...(resolved.code ? { code: resolved.code } : {}) },
      { status: resolved.status, headers: { "Cache-Control": "no-store" } },
    );
  }
}

export const GET = withApiRoute("/api/sms/google-messages/status", handleGet);
