import { NextRequest, NextResponse } from "next/server";
import { requireAdmin } from "../../../lib/api-auth";
import { resolveApiError } from "../../../lib/api-errors";
import { listErrorEvents, resolveErrorEvent, trackErrorEvent } from "../../../lib/error-tracker";
import { enforceRateLimit } from "../../../lib/rate-limit";
import { paginateItems, parsePaginationParams } from "../../../lib/pagination";
import { withApiRoute } from "../../../lib/api-route";

export const runtime = "nodejs";

async function handleGet(request: NextRequest) {
  try {
    const admin = await requireAdmin(request);
    const rate = enforceRateLimit(`admin-errors:${admin.uid}`, 60, 60 * 1000);
    if (!rate.allowed) {
      return NextResponse.json(
        { error: "Too many requests." },
        { status: 429, headers: { "Retry-After": String(rate.retryAfter), "Cache-Control": "no-store" } },
      );
    }
    const paging = parsePaginationParams(request.nextUrl.searchParams, {
      defaultLimit: 50,
      maxLimit: 100,
    });
    const allErrors = await listErrorEvents(100);
    const paged = paginateItems(allErrors, paging);
    return NextResponse.json(
      { errors: paged.items, pagination: paged.pagination },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    const resolved = resolveApiError(error, "Error tracker events could not be loaded.");
    return NextResponse.json(
      { error: resolved.error, ...(resolved.code ? { code: resolved.code } : {}) },
      { status: resolved.status },
    );
  }
}

export const GET = withApiRoute("/api/errors", handleGet);

async function handlePost(request: NextRequest) {
  const ip =
    request.headers.get("x-real-ip") ||
    request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ||
    "unknown";
  const rate = enforceRateLimit(`client-error:${ip}`, 25, 5 * 60 * 1000);
  if (!rate.allowed) {
    return NextResponse.json(
      { ok: false, error: "Too many error reports." },
      { status: 429, headers: { "Retry-After": String(rate.retryAfter), "Cache-Control": "no-store" } },
    );
  }

  const body = (await request.json().catch(() => null)) as {
    message?: unknown;
    stack?: unknown;
    route?: unknown;
    severity?: unknown;
    version?: unknown;
  } | null;

  const message = typeof body?.message === "string" ? body.message.trim() : "";
  if (!message) {
    return NextResponse.json({ ok: false }, { status: 400 });
  }

  const fingerprint = await trackErrorEvent({
    source: "client",
    severity: body?.severity === "critical" || body?.severity === "warn" ? body.severity : "error",
    message,
    stack: typeof body?.stack === "string" ? body.stack : "",
    route: typeof body?.route === "string" ? body.route : "/",
    version: typeof body?.version === "string" ? body.version : undefined,
    statusCode: 500,
  });

  return NextResponse.json({ ok: true, fingerprint });
}

export const POST = withApiRoute("/api/errors", handlePost);

async function handlePatch(request: NextRequest) {
  try {
    await requireAdmin(request);
    const body = (await request.json().catch(() => null)) as {
      fingerprint?: unknown;
      resolved?: unknown;
    } | null;
    const fingerprint = typeof body?.fingerprint === "string" ? body.fingerprint.trim() : "";
    if (!fingerprint) {
      return NextResponse.json({ error: "Fingerprint is required." }, { status: 400 });
    }
    const updated = await resolveErrorEvent(fingerprint, body?.resolved !== false);
    if (!updated) {
      return NextResponse.json({ error: "Error event not found." }, { status: 404 });
    }
    return NextResponse.json({ ok: true });
  } catch (error) {
    const resolved = resolveApiError(error, "Could not update error status.");
    return NextResponse.json(
      { error: resolved.error, ...(resolved.code ? { code: resolved.code } : {}) },
      { status: resolved.status },
    );
  }
}

export const PATCH = withApiRoute("/api/errors", handlePatch);
