import { NextRequest, NextResponse } from "next/server";
import { requireAdmin } from "../../../lib/api-auth";
import { resolveApiError } from "../../../lib/api-errors";
import { listErrorEvents, resolveErrorEvent, trackErrorEvent } from "../../../lib/error-tracker";
import { enforceRateLimit } from "../../../lib/rate-limit";
import { paginateItems, parsePaginationParams } from "../../../lib/pagination";
import { withApiRoute } from "../../../lib/api-route";
import { ClientErrorPatchSchema, ClientErrorPostSchema, parseJsonWithSchema } from "../../../lib/validation-schemas";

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

  const parsedBody = await parseJsonWithSchema(request, ClientErrorPostSchema);
  if (!parsedBody.ok) return parsedBody.response;
  const body = parsedBody.data;
  const message = body.message;

  const fingerprint = await trackErrorEvent({
    source: "client",
    severity: body.severity ?? "error",
    message,
    stack: body.stack ?? "",
    route: body.route ?? "/",
    version: body.version,
    statusCode: 500,
  });

  return NextResponse.json({ ok: true, fingerprint });
}

export const POST = withApiRoute("/api/errors", handlePost);

async function handlePatch(request: NextRequest) {
  try {
    await requireAdmin(request);
    const parsedPatch = await parseJsonWithSchema(request, ClientErrorPatchSchema, {
      fallbackMessage: "Fingerprint is required.",
    });
    if (!parsedPatch.ok) return parsedPatch.response;
    const { fingerprint, resolved } = parsedPatch.data;
    const updated = await resolveErrorEvent(fingerprint, resolved !== false);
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
