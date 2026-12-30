import crypto from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { requireUser } from "../../../lib/api-auth";
import { resolveApiError } from "../../../lib/api-errors";
import { assertFeatureEnabled } from "../../../lib/feature-flags";
import { ClientIntegrationError, sendEmailWithClientIntegration } from "../../../lib/client-email";
import { adminServices } from "../../../lib/firebase-admin";
import { loadUserIntegrations } from "../../../lib/integrations-store";
import { isMongoConfigured, tryMongoCollection } from "../../../lib/mongo-client";
import { checkLeadOwnershipWithFallback, recordOutreachEvent } from "../../../lib/outreach-store";
import { enforceRateLimit } from "../../../lib/rate-limit";
import { resolveWorkspaceForUser } from "../../../lib/team-store";
import {
  loadUserOutreachAutomation,
  saveUserOutreachAutomation,
} from "../../../lib/templates-store";
import { parsePaginationParams } from "../../../lib/pagination";
import { getOrLoadCached, invalidateCachePrefix } from "../../../lib/ttl-cache";
import { withApiRoute } from "../../../lib/api-route";
import { GenericObjectBodySchema, parseJsonWithSchema } from "../../../lib/validation-schemas";

export const runtime = "nodejs";

function hasValidWorkerApiKey(request: NextRequest) {
  const expected = process.env.WHATSAPP_SERVER_API_KEY || "";
  const supplied = request.headers.get("x-worker-api-key") || "";
  if (!expected || expected.length < 32 || supplied.length !== expected.length) {
    return false;
  }
  return crypto.timingSafeEqual(Buffer.from(supplied), Buffer.from(expected));
}

async function handleGet(request: NextRequest) {
  try {
    const user = await requireUser(request, { allowQuotaFallback: true });
    await assertFeatureEnabled("autoFollowupSequences");
    const { db } = adminServices();
    const workspace = await resolveWorkspaceForUser(db, user);
    const settings = await loadUserOutreachAutomation(db, workspace.workspaceOwnerUid);
    const paging = parsePaginationParams(request.nextUrl.searchParams, {
      defaultLimit: 20,
      maxLimit: 100,
    });

    let activeSequencesCount = 0;
    let totalSequencesCount = 0;
    let queuedFollowupEmails = 0;
    let recentSequences: Array<Record<string, unknown>> = [];

    if (isMongoConfigured()) {
      const summary = await getOrLoadCached(
        `sequences:list:${workspace.workspaceOwnerUid}:${paging.page}:${paging.limit}`,
        4_000,
        async () => {
          const [seqCol, followupCol] = await Promise.all([
            tryMongoCollection<Record<string, unknown>>("outreach_sequences"),
            tryMongoCollection<Record<string, unknown>>("outreach_followup_jobs"),
          ]);
          const [seqCount, totalSeq, fuCount, docs] = await Promise.all([
            seqCol ? seqCol.countDocuments({ userId: workspace.workspaceOwnerUid, status: "active" }).catch(() => 0) : Promise.resolve(0),
            seqCol ? seqCol.countDocuments({ userId: workspace.workspaceOwnerUid }).catch(() => 0) : Promise.resolve(0),
            followupCol ? followupCol.countDocuments({ userId: workspace.workspaceOwnerUid, status: "queued" }).catch(() => 0) : Promise.resolve(0),
            seqCol ? seqCol.find({ userId: workspace.workspaceOwnerUid }).sort({ updatedAt: -1 }).skip(paging.offset).limit(paging.limit).toArray().catch(() => []) : Promise.resolve([]),
          ]);
          return {
            seqCount,
            totalSeq,
            fuCount,
            recentSequences: docs.map((doc) => ({
              leadId: String(doc.leadId || ""),
              currentStep: Number(doc.currentStep || 2),
              status: String(doc.status || "active"),
              nextRunAt: doc.nextRunAt instanceof Date ? doc.nextRunAt.toISOString() : null,
            })),
          };
        },
      );
      activeSequencesCount = summary.seqCount;
      totalSequencesCount = summary.totalSeq;
      queuedFollowupEmails = summary.fuCount;
      recentSequences = summary.recentSequences;
    }

    const totalPages = Math.max(1, Math.ceil(totalSequencesCount / paging.limit));
    return NextResponse.json(
      {
        settings,
        activeSequencesCount,
        queuedFollowupEmails,
        recentSequences,
        pagination: {
          page: paging.page,
          limit: paging.limit,
          maxLimit: paging.maxLimit,
          total: totalSequencesCount,
          totalPages,
          hasMore: paging.offset + recentSequences.length < totalSequencesCount,
        },
      },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    const resolved = resolveApiError(error, "Outreach sequence settings could not be loaded.");
    return NextResponse.json(
      { error: resolved.error, ...(resolved.code ? { code: resolved.code } : {}) },
      { status: resolved.status, headers: { "Cache-Control": "no-store" } },
    );
  }
}

export const GET = withApiRoute("/api/sequences", handleGet);

async function handlePost(request: NextRequest) {
  try {
    const parsedBody = await parseJsonWithSchema(request, GenericObjectBodySchema);
    if (!parsedBody.ok) return parsedBody.response;
    const body = parsedBody.data as Record<string, unknown>;

    // Internal worker dispatch hook for automated email fallbacks / multi-day sequences
    if (body.action === "dispatch_followup_email") {
      if (!hasValidWorkerApiKey(request)) {
        return NextResponse.json({ error: "Unauthorized worker dispatch request." }, { status: 401 });
      }
      await assertFeatureEnabled("autoFollowupSequences");
      const userId = typeof body.userId === "string" ? body.userId.trim() : "";
      const leadId = typeof body.leadId === "string" ? body.leadId.trim() : "";
      if (!userId || !leadId) {
        return NextResponse.json({ error: "userId and leadId are required." }, { status: 400 });
      }

      const { db } = adminServices();
      const [ownership, integrations] = await Promise.all([
        checkLeadOwnershipWithFallback(db, userId, leadId),
        loadUserIntegrations(db, userId),
      ]);
      if (!ownership.owned) {
        return NextResponse.json({ error: "Lead ownership not found." }, { status: 404 });
      }
      const config = integrations.privateEmail;
      if (!config?.enabled || !config?.fromEmail) {
        return NextResponse.json({ error: "SMTP email integration is not connected." }, { status: 409 });
      }

      const recipient = String(ownership.savedData?.email || ownership.leadData?.email || "").trim();
      if (!recipient) {
        return NextResponse.json({ error: "Lead does not have a valid email address." }, { status: 400 });
      }

      const leadName = String(ownership.savedData?.name || ownership.leadData?.businessName || "there").trim();
      const subject = typeof body.subject === "string" && body.subject.trim()
        ? body.subject.trim()
        : `Follow-up for ${leadName}`;
      const text = typeof body.body === "string" && body.body.trim()
        ? body.body.trim()
        : `Hi ${leadName},\n\nFollowing up on our earlier message.\n\nRegards`;

      const result = await sendEmailWithClientIntegration({
        config,
        to: recipient,
        subject,
        text,
      });

      const now = new Date();
      await recordOutreachEvent(db, {
        uid: userId,
        leadId,
        channel: "email",
        status: "sent",
        recipient: result.to,
        provider: "smtp_sequence",
        messageId: result.messageId ? String(result.messageId) : null,
        subject,
        savedFields: {
          emailStatus: "sent",
          emailedAt: now,
          emailSender: result.from,
          updatedAt: now,
        },
        now,
      });

      return NextResponse.json({ sent: true, to: result.to });
    }

    const user = await requireUser(request, { allowQuotaFallback: true });
    await assertFeatureEnabled("autoFollowupSequences");
    const rate = enforceRateLimit(`sequences-write:${user.uid}`, 60, 60 * 1000);
    if (!rate.allowed) {
      return NextResponse.json(
        { error: "Too many automation updates. Try again shortly." },
        { status: 429, headers: { "Retry-After": String(rate.retryAfter) } },
      );
    }

    const { db } = adminServices();
    const workspace = await resolveWorkspaceForUser(db, user);
    if (workspace.isSubAccount && workspace.role === "telecaller") {
      return NextResponse.json(
        { error: "Only workspace owners can update automation and sequence settings." },
        { status: 403 },
      );
    }

    const current = await loadUserOutreachAutomation(db, workspace.workspaceOwnerUid);
    const saved = await saveUserOutreachAutomation(db, workspace.workspaceOwnerUid, {
      ...current,
      ...body,
    });
    invalidateCachePrefix(`sequences:list:${workspace.workspaceOwnerUid}`);
    return NextResponse.json(
      { settings: saved, message: "Outreach automation rules saved." },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    if (error instanceof ClientIntegrationError) {
      return NextResponse.json({ error: error.message, code: error.code }, { status: error.status });
    }
    const resolved = resolveApiError(error, "Outreach sequence request failed.");
    return NextResponse.json(
      { error: resolved.error, ...(resolved.code ? { code: resolved.code } : {}) },
      { status: resolved.status, headers: { "Cache-Control": "no-store" } },
    );
  }
}

export const POST = withApiRoute("/api/sequences", handlePost);
