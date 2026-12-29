import { NextRequest, NextResponse } from "next/server";
import { requireUser } from "../../../../../lib/api-auth";
import { resolveApiError } from "../../../../../lib/api-errors";
import { adminServices } from "../../../../../lib/firebase-admin";
import { enforceRateLimit } from "../../../../../lib/rate-limit";
import { assertWorkspaceRole, resolveWorkspaceForUser } from "../../../../../lib/team-store";
import { withApiRoute } from "../../../../../lib/api-route";
import { GoogleMessagesAuthSchema, parseJsonWithSchema } from "../../../../../lib/validation-schemas";
import { traceFetch } from "../../../../../lib/telemetry";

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

async function handlePost(request: NextRequest) {
  try {
    const user = await requireUser(request, { allowQuotaFallback: true });
    const { db } = adminServices();
    const workspace = await resolveWorkspaceForUser(db, user);
    assertWorkspaceRole(workspace, ["owner"], "pair Google Messages");
    const rate = enforceRateLimit(`gm-auth:${user.uid}`, 40, 60 * 1000);
    if (!rate.allowed) {
      return NextResponse.json(
        { error: "Too many sign-in attempts. Wait a moment and try again." },
        { status: 429, headers: { "Retry-After": String(rate.retryAfter), "Cache-Control": "no-store" } },
      );
    }

    const parsedBody = await parseJsonWithSchema(request, GoogleMessagesAuthSchema);
    if (!parsedBody.ok) return parsedBody.response;
    const body = parsedBody.data;

    const { url, apiKey } = smsWorkerService();
    let upstream: Response;
    try {
      upstream = await traceFetch(`${url}/api/google-messages/auth`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-api-key": apiKey,
        },
        body: JSON.stringify({
          userId: user.uid,
          email: typeof body.email === "string" ? body.email.trim() : "",
          password: typeof body.password === "string" ? body.password : "",
          code: typeof body.code === "string" ? body.code.trim() : "",
          reset: Boolean(body.reset),
        }),
        cache: "no-store",
        signal: AbortSignal.timeout(25_000),
      });
    } catch {
      return NextResponse.json(
        { error: "SMS device service is temporarily busy or restarting. Please try again shortly." },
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
              : "Google Messages sign-in step failed.",
        },
        { status: upstream.status >= 400 && upstream.status < 600 ? upstream.status : 503, headers: { "Cache-Control": "no-store" } },
      );
    }

    return NextResponse.json(payload, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    const resolved = resolveApiError(error, "Google Messages sign-in step failed.", 503);
    return NextResponse.json(
      { error: resolved.error, ...(resolved.code ? { code: resolved.code } : {}) },
      { status: resolved.status, headers: { "Cache-Control": "no-store" } },
    );
  }
}

export const POST = withApiRoute("/api/sms/google-messages/auth", handlePost);
