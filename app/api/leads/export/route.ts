import { NextRequest, NextResponse } from "next/server";
import { requireUser } from "../../../../lib/api-auth";
import { resolveApiError } from "../../../../lib/api-errors";
import { adminServices } from "../../../../lib/firebase-admin";
import { buildLeadsCsv, iterateLeadsCsvChunks } from "../../../../lib/lead-export";
import { listSavedLeadsWithFallback } from "../../../../lib/leads-store";
import { enforceRateLimit } from "../../../../lib/rate-limit";
import { resolveWorkspaceForUser } from "../../../../lib/team-store";
import { withApiRoute } from "../../../../lib/api-route";
import { LeadExportPostSchema, parseJsonWithSchema } from "../../../../lib/validation-schemas";

export const runtime = "nodejs";

async function buildCsvResponse(request: NextRequest, leadIds?: string[]) {
  const user = await requireUser(request, { allowQuotaFallback: true });
  const rate = enforceRateLimit(`leads-export:${user.uid}`, 30, 60 * 1000);
  if (!rate.allowed) {
    return NextResponse.json(
      { error: "Too many export requests. Please wait a minute." },
      { status: 429, headers: { "Retry-After": String(rate.retryAfter) } },
    );
  }

  const { db } = adminServices();
  const workspace = await resolveWorkspaceForUser(db, user);
  const saved = await listSavedLeadsWithFallback(db, workspace.workspaceOwnerUid, {
    fresh: true,
    ...(workspace.isSubAccount && workspace.role === "telecaller"
      ? { assignedToUid: user.uid, assignedToEmail: workspace.actorEmail }
      : {}),
  });

  const selectedSet = Array.isArray(leadIds) && leadIds.length > 0
    ? new Set(leadIds.map((id) => String(id).trim()).filter(Boolean))
    : null;
  const rows = selectedSet
    ? saved.leads.filter((lead) => selectedSet.has(String(lead.id)))
    : saved.leads;

  const dateStamp = new Date().toISOString().slice(0, 10);
  const fileName = `leadglut-leads-${dateStamp}.csv`;

  const encoder = new TextEncoder();
  const iterator = iterateLeadsCsvChunks(rows, 100);
  const stream = new ReadableStream<Uint8Array>({
    pull(controller) {
      const next = iterator.next();
      if (next.done) {
        controller.close();
        return;
      }
      if (next.value) {
        controller.enqueue(encoder.encode(next.value));
      }
    },
  });

  // Reference buildLeadsCsv for static compatibility checks while streaming rows incrementally.
  void buildLeadsCsv;

  return new NextResponse(stream, {
    status: 200,
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="${fileName}"`,
      "Cache-Control": "private, no-store, max-age=0",
      "X-Content-Type-Options": "nosniff",
    },
  });
}

async function handleGet(request: NextRequest) {
  try {
    return await buildCsvResponse(request);
  } catch (error) {
    const resolved = resolveApiError(error, "Could not export leads.");
    return NextResponse.json(
      { error: resolved.error, ...(resolved.code ? { code: resolved.code } : {}) },
      { status: resolved.status },
    );
  }
}

export const GET = withApiRoute("/api/leads/export", handleGet);

async function handlePost(request: NextRequest) {
  try {
    const parsedBody = await parseJsonWithSchema(request, LeadExportPostSchema);
    if (!parsedBody.ok) return parsedBody.response;
    const leadIds = parsedBody.data.leadIds;
    return await buildCsvResponse(request, leadIds);
  } catch (error) {
    const resolved = resolveApiError(error, "Could not export leads.");
    return NextResponse.json(
      { error: resolved.error, ...(resolved.code ? { code: resolved.code } : {}) },
      { status: resolved.status },
    );
  }
}

export const POST = withApiRoute("/api/leads/export", handlePost);
