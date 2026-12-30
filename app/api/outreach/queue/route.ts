import { NextRequest, NextResponse } from "next/server";
import { requireUser } from "../../../../lib/api-auth";
import { resolveApiError } from "../../../../lib/api-errors";
import { adminServices } from "../../../../lib/firebase-admin";
import { isMongoConfigured, tryMongoCollection } from "../../../../lib/mongo-client";
import { enforceRateLimit } from "../../../../lib/rate-limit";
import { isWithinSendWindow } from "../../../../lib/sequence-config";
import { resolveWorkspaceForUser } from "../../../../lib/team-store";
import {
  loadUserOutreachAutomation,
  saveUserOutreachAutomation,
} from "../../../../lib/templates-store";
import { getOrLoadCached, invalidateCachePrefix } from "../../../../lib/ttl-cache";
import { withApiRoute } from "../../../../lib/api-route";
import { OutreachQueuePostSchema, parseJsonWithSchema } from "../../../../lib/validation-schemas";
import { paginateItems, parsePaginationParams } from "../../../../lib/pagination";

export const runtime = "nodejs";

const ACTIVE_STATUSES = ["queued", "running", "retrying", "sending"];

async function summarizeQueue(
  uid: string,
  db: ReturnType<typeof adminServices>["db"],
  options: { fresh?: boolean } = {},
) {
  if (options.fresh) {
    invalidateCachePrefix(`outreach:queue:${uid}`);
  }
  return getOrLoadCached(`outreach:queue:${uid}`, 4_000, async () => {
    const settings = await loadUserOutreachAutomation(db, uid);
    let whatsappQueued = 0;
    let smsQueued = 0;
    let instagramQueued = 0;
    let activeSequences = 0;
    let recentJobs: Array<{
      channel: "whatsapp" | "sms" | "instagram";
      leadId: string;
      status: string;
      error?: string | null;
      updatedAt?: string | null;
    }> = [];

    if (isMongoConfigured()) {
      const [waCol, gmCol, igCol, seqCol] = await Promise.all([
        tryMongoCollection<Record<string, unknown>>("whatsapp_send_jobs"),
        tryMongoCollection<Record<string, unknown>>("google_messages_jobs"),
        tryMongoCollection<Record<string, unknown>>("instagram_follow_jobs"),
        tryMongoCollection<Record<string, unknown>>("outreach_sequences"),
      ]);

      const [waCnt, gmCnt, igCnt, seqCnt, waDocs, gmDocs, igDocs] = await Promise.all([
        waCol ? waCol.countDocuments({ userId: uid, status: { $in: ACTIVE_STATUSES } }).catch(() => 0) : Promise.resolve(0),
        gmCol ? gmCol.countDocuments({ userId: uid, status: { $in: ACTIVE_STATUSES } }).catch(() => 0) : Promise.resolve(0),
        igCol ? igCol.countDocuments({ userId: uid, status: { $in: ACTIVE_STATUSES } }).catch(() => 0) : Promise.resolve(0),
        seqCol ? seqCol.countDocuments({ userId: uid, status: "active" }).catch(() => 0) : Promise.resolve(0),
        waCol ? waCol.find({ userId: uid, status: { $in: ACTIVE_STATUSES } }).sort({ createdAt: 1 }).limit(12).toArray().catch(() => []) : Promise.resolve([]),
        gmCol ? gmCol.find({ userId: uid, status: { $in: ACTIVE_STATUSES } }).sort({ createdAt: 1 }).limit(12).toArray().catch(() => []) : Promise.resolve([]),
        igCol ? igCol.find({ userId: uid, status: { $in: ACTIVE_STATUSES } }).sort({ createdAt: 1 }).limit(12).toArray().catch(() => []) : Promise.resolve([]),
      ]);

      whatsappQueued = waCnt;
      smsQueued = gmCnt;
      instagramQueued = igCnt;
      activeSequences = seqCnt;
      recentJobs = [
        ...waDocs.map((d) => ({
          channel: "whatsapp" as const,
          leadId: String(d.leadId || ""),
          status: String(d.status || "queued"),
          error: typeof d.error === "string" ? d.error : null,
          updatedAt: d.updatedAt instanceof Date ? d.updatedAt.toISOString() : null,
        })),
        ...gmDocs.map((d) => ({
          channel: "sms" as const,
          leadId: String(d.leadId || ""),
          status: String(d.status || "queued"),
          error: typeof d.error === "string" ? d.error : null,
          updatedAt: d.updatedAt instanceof Date ? d.updatedAt.toISOString() : null,
        })),
        ...igDocs.map((d) => ({
          channel: "instagram" as const,
          leadId: String(d.leadId || ""),
          status: String(d.status || "queued"),
          error: typeof d.error === "string" ? d.error : null,
          updatedAt: d.updatedAt instanceof Date ? d.updatedAt.toISOString() : null,
        })),
      ].slice(0, 30);
    }

    return {
      whatsappQueued,
      smsQueued,
      instagramQueued,
      totalQueued: whatsappQueued + smsQueued + instagramQueued,
      activeSequences,
      paused: settings.pauseAllOutreach,
      respectSendWindow: settings.respectSendWindow,
      sendWindowStartHour: settings.sendWindowStartHour,
      sendWindowEndHour: settings.sendWindowEndHour,
      withinSendWindow: isWithinSendWindow(settings, new Date()),
      recentJobs,
    };
  });
}

async function handleGet(request: NextRequest) {
  try {
    const user = await requireUser(request, { allowQuotaFallback: true });
    const rate = enforceRateLimit(`queue-read:${user.uid}`, 180, 60 * 1000);
    if (!rate.allowed) {
      return NextResponse.json(
        { error: "Queue status request limit reached." },
        { status: 429, headers: { "Retry-After": String(rate.retryAfter) } },
      );
    }

    const paging = parsePaginationParams(request.nextUrl.searchParams, {
      defaultLimit: 30,
      maxLimit: 100,
    });
    const { db } = adminServices();
    const workspace = await resolveWorkspaceForUser(db, user);
    const summary = await summarizeQueue(workspace.workspaceOwnerUid, db);
    const pagedJobs = paginateItems(summary.recentJobs, paging);
    return NextResponse.json(
      {
        ...summary,
        recentJobs: pagedJobs.items,
        pagination: pagedJobs.pagination,
      },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    const resolved = resolveApiError(error, "Outreach queue status could not be loaded.");
    return NextResponse.json(
      { error: resolved.error, ...(resolved.code ? { code: resolved.code } : {}) },
      { status: resolved.status, headers: { "Cache-Control": "no-store" } },
    );
  }
}

export const GET = withApiRoute("/api/outreach/queue", handleGet);

async function handlePost(request: NextRequest) {
  try {
    const user = await requireUser(request, { allowQuotaFallback: true });
    const { db } = adminServices();
    const workspace = await resolveWorkspaceForUser(db, user);
    if (workspace.isSubAccount && workspace.role === "telecaller") {
      return NextResponse.json(
        { error: "Only workspace owners can pause or cancel queued workspace campaigns." },
        { status: 403 },
      );
    }

    const parsedBody = await parseJsonWithSchema(request, OutreachQueuePostSchema);
    if (!parsedBody.ok) return parsedBody.response;
    const body = parsedBody.data as { action?: unknown; channel?: unknown; warmupBypass?: unknown };
    const action = typeof body.action === "string" ? body.action.trim().toLowerCase() : "";
    const ownerUid = workspace.workspaceOwnerUid;
    const now = new Date();

    if (action === "set_warmup") {
      const channel = body.channel === "sms" ? "sms" : "whatsapp";
      const bypass = Boolean(body.warmupBypass);
      if (isMongoConfigured()) {
        const colName = channel === "sms" ? "google_messages_sessions" : "whatsapp_sessions";
        const col = await tryMongoCollection(colName);
        if (col) {
          await col
            .updateOne(
              { _id: ownerUid } as never,
              { $set: { uid: ownerUid, warmupBypass: bypass, updatedAt: now } } as never,
              { upsert: true } as never,
            )
            .catch(() => undefined);
        }
      }
      invalidateCachePrefix(`sms-session:${ownerUid}`);
      const summary = await summarizeQueue(ownerUid, db, { fresh: true });
      return NextResponse.json({
        ...summary,
        channel,
        warmupBypass: bypass,
        message: bypass
          ? `${channel === "sms" ? "SIM SMS" : "WhatsApp"} warm-up ramp disabled (full daily capacity active).`
          : `${channel === "sms" ? "SIM SMS" : "WhatsApp"} warm-up protection enabled.`,
      });
    }

    if (action === "pause" || action === "resume") {
      const current = await loadUserOutreachAutomation(db, ownerUid);
      await saveUserOutreachAutomation(
        db,
        ownerUid,
        { ...current, pauseAllOutreach: action === "pause" },
        now,
      );
      const summary = await summarizeQueue(ownerUid, db, { fresh: true });
      return NextResponse.json({
        ...summary,
        message: action === "pause"
          ? "Outreach queue paused. Queued WhatsApp & SMS jobs will wait until you resume."
          : "Outreach queue resumed.",
      });
    }

    if (action === "cancel_queued") {
      let cancelledCount = 0;
      if (isMongoConfigured()) {
        const [waCol, gmCol, igCol, savedCol] = await Promise.all([
          tryMongoCollection<Record<string, unknown>>("whatsapp_send_jobs"),
          tryMongoCollection<Record<string, unknown>>("google_messages_jobs"),
          tryMongoCollection<Record<string, unknown>>("instagram_follow_jobs"),
          tryMongoCollection<Record<string, unknown>>("saved_leads"),
        ]);

        const [waRes, gmRes, igRes] = await Promise.all([
          waCol
            ? waCol
                .updateMany(
                  { userId: ownerUid, status: { $in: ["queued", "retrying"] } },
                  { $set: { status: "cancelled", error: "Cancelled by user from queue drawer.", finishedAt: now, updatedAt: now } },
                )
                .catch(() => ({ modifiedCount: 0 }))
            : Promise.resolve({ modifiedCount: 0 }),
          gmCol
            ? gmCol
                .updateMany(
                  { userId: ownerUid, status: { $in: ["queued", "retrying"] } },
                  { $set: { status: "cancelled", error: "Cancelled by user from queue drawer.", finishedAt: now, updatedAt: now } },
                )
                .catch(() => ({ modifiedCount: 0 }))
            : Promise.resolve({ modifiedCount: 0 }),
          igCol
            ? igCol
                .updateMany(
                  { userId: ownerUid, status: { $in: ["queued", "retrying"] } },
                  { $set: { status: "cancelled", error: "Cancelled by user from queue drawer.", finishedAt: now, updatedAt: now } },
                )
                .catch(() => ({ modifiedCount: 0 }))
            : Promise.resolve({ modifiedCount: 0 }),
        ]);

        cancelledCount = (waRes.modifiedCount || 0) + (gmRes.modifiedCount || 0) + (igRes.modifiedCount || 0);

        if (savedCol) {
          await Promise.all([
            savedCol
              .updateMany(
                { userId: ownerUid, contactStatus: { $in: ["queued", "retrying"] }, contactedAt: null },
                { $set: { contactInProgress: false, contactJobId: null, contactStatus: null, updatedAt: now } },
              )
              .catch(() => undefined),
            savedCol
              .updateMany(
                { userId: ownerUid, smsStatus: { $in: ["queued", "retrying"] }, smsSentAt: null },
                { $set: { smsInProgress: false, smsJobId: null, smsStatus: null, updatedAt: now } },
              )
              .catch(() => undefined),
            savedCol
              .updateMany(
                { userId: ownerUid, instagramStatus: { $in: ["queued", "retrying"] }, instagramFollowedAt: null },
                { $set: { instagramInProgress: false, instagramJobId: null, instagramStatus: null, updatedAt: now } },
              )
              .catch(() => undefined),
          ]);
        }
        invalidateCachePrefix(`leads:saved:${ownerUid}`);
      }

      invalidateCachePrefix(`sms-count:${ownerUid}`);
      invalidateCachePrefix(`ig-count:${ownerUid}`);
      const summary = await summarizeQueue(ownerUid, db, { fresh: true });
      return NextResponse.json({
        ...summary,
        cancelledCount,
        message: cancelledCount > 0
          ? `Cancelled ${cancelledCount} queued outreach job(s).`
          : "No waiting queued jobs found to cancel.",
      });
    }

    return NextResponse.json({ error: "Unsupported queue action." }, { status: 400 });
  } catch (error) {
    const resolved = resolveApiError(error, "Outreach queue action failed.");
    return NextResponse.json(
      { error: resolved.error, ...(resolved.code ? { code: resolved.code } : {}) },
      { status: resolved.status, headers: { "Cache-Control": "no-store" } },
    );
  }
}

export const POST = withApiRoute("/api/outreach/queue", handlePost);
