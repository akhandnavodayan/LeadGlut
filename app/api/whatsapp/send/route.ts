import { NextRequest, NextResponse } from "next/server";
import { requireUser } from "../../../../lib/api-auth";
import { isQuotaExceededError, resolveApiError } from "../../../../lib/api-errors";
import { assertFeatureEnabled } from "../../../../lib/feature-flags";
import { enforceFirestoreRateLimit } from "../../../../lib/firestore-rate-limit";
import {
  MAX_WHATSAPP_BATCH_SIZE,
  executeBatchItems,
  isValidLeadId,
  parseBatchRequestItems,
  resolveBatchIdempotencyKey,
  type BatchExecutionItemResult,
} from "../../../../lib/outreach-batch";
import { recordOutreachEvent, checkLeadOwnershipWithFallback } from "../../../../lib/outreach-store";
import { applyWhatsappBrandingFooter } from "../../../../lib/outreach-templates";
import { loadWorkspacePlan } from "../../../../lib/plans-store";
import { isContactDndBlocked } from "../../../../lib/dnd-store";
import { enforceRateLimit } from "../../../../lib/rate-limit";
import { adminServices } from "../../../../lib/firebase-admin";
import { isLeadAssignedToMember, resolveWorkspaceForUser } from "../../../../lib/team-store";
import { isMongoConfigured, tryMongoCollection } from "../../../../lib/mongo-client";
import { invalidateCachePrefix } from "../../../../lib/ttl-cache";
import { acquireUserChannelSlot } from "../../../../lib/user-concurrency";
import { withApiRoute } from "../../../../lib/api-route";
import { GenericObjectBodySchema, parseJsonWithSchema } from "../../../../lib/validation-schemas";
import { traceFetch } from "../../../../lib/telemetry";
import { isRetryableTransientFailure, retryIdempotent } from "../../../../lib/retry";

type WorkerWhatsAppResponse = {
  jobId?: string;
  status?: string;
  queued?: boolean;
  queuePosition?: number;
  queuedCount?: number;
  maxActivePerUser?: number;
  estimatedWaitSec?: number;
  message?: string;
  attemptCount?: number;
  reused?: boolean;
  finishedAt?: string | null;
  error?: string;
  code?: string;
};

type BatchWhatsAppResult = BatchExecutionItemResult & {
  jobId?: string | null;
  queued?: boolean;
  queuePosition?: number;
  estimatedWaitSec?: number;
  jobStatus?: string;
  reused?: boolean;
};

function whatsappService() {
  const url = process.env.WHATSAPP_SERVER_URL?.trim().replace(/\/+$/, "");
  const apiKey = process.env.WHATSAPP_SERVER_API_KEY;
  if (!url || !apiKey) throw new Error("WhatsApp service is not configured on the server.");
  return { url, apiKey };
}

async function serviceRequest(
  url: string,
  apiKey: string,
  init: RequestInit,
  idempotencyKey?: string,
) {
  let response: Response;
  try {
    response = await retryIdempotent({
      method: init.method || "GET",
      idempotencyKey,
      maxAttempts: idempotencyKey ? 2 : 1,
      baseMs: 250,
      maxDelayMs: 500,
      jitterRatio: 0,
      shouldRetry: (error) =>
        !(error instanceof Error && ["AbortError", "TimeoutError"].includes(error.name)) &&
        isRetryableTransientFailure(error),
      fn: () =>
        traceFetch(url, {
          ...init,
          headers: {
            "Content-Type": "application/json",
            "x-api-key": apiKey,
            ...init.headers,
          },
          signal: AbortSignal.timeout(10000),
          cache: "no-store",
        }),
    });
  } catch {
    const unavailable = new Error("WhatsApp worker is temporarily unavailable. The message was not queued.");
    Object.assign(unavailable, { status: 503, code: "WORKER_UNAVAILABLE" });
    throw unavailable;
  }
  const result = (await response.json().catch(() => ({}))) as WorkerWhatsAppResponse;
  if (!response.ok) {
    const error = new Error(result.error || "WhatsApp job could not be queued.");
    const retryAfter = Number(response.headers.get("retry-after"));
    Object.assign(error, {
      status: response.status,
      ...(result.code ? { code: result.code } : {}),
      ...(response.status === 429 && Number.isFinite(retryAfter) && retryAfter > 0
        ? { retryAfterSec: retryAfter }
        : {}),
    });
    throw error;
  }
  return result;
}

async function enqueueWhatsAppLead(params: {
  db: ReturnType<typeof adminServices>["db"];
  userId: string;
  url: string;
  apiKey: string;
  leadId: string;
  message: string;
  idempotencyKey: string;
  reply?: boolean;
}): Promise<WorkerWhatsAppResponse> {
  const { db, userId, url, apiKey, leadId, message, idempotencyKey, reply = false } = params;
  const result = await serviceRequest(
    `${url}/api/whatsapp/send`,
    apiKey,
    {
      method: "POST",
      body: JSON.stringify({
        userId,
        leadId,
        message,
        idempotencyKey,
        ...(reply ? { reply: true } : {}),
      }),
    },
    idempotencyKey,
  );
  await recordOutreachEvent(db, {
    uid: userId,
    leadId,
    channel: "whatsapp",
    status: result.status || "queued",
    provider: "whatsapp-web",
    jobId: result.jobId || null,
    text: message,
    savedFields: {
      contactStatus: result.status || "queued",
      contactJobId: result.jobId || null,
      contactInProgress: !["sent", "complete", "failed"].includes(result.status || ""),
    },
  }).catch(() => undefined);
  invalidateCachePrefix(`outreach:queue:${userId}`);
  return result;
}

async function handleGet(request: NextRequest) {
  try {
    const user = await requireUser(request, { allowQuotaFallback: true });
    const rate = enforceRateLimit(`whatsapp-status:${user.uid}`, 600, 60 * 1000);
    if (!rate.allowed) {
      return NextResponse.json(
        { error: "WhatsApp status request limit reached." },
        { status: 429, headers: { "Retry-After": String(rate.retryAfter), "Cache-Control": "no-store" } },
      );
    }
    const { db } = adminServices();
    const workspace = await resolveWorkspaceForUser(db, user);
    const ownerUid = workspace.workspaceOwnerUid;

    const jobIdsRaw = request.nextUrl.searchParams.get("jobIds");
    if (jobIdsRaw !== null) {
      const idList = Array.from(
        new Set(
          jobIdsRaw
            .split(",")
            .map((v) => v.trim().toLowerCase())
            .filter((v) => /^[a-f\d]{64}$/.test(v)),
        ),
      ).slice(0, 40);
      if (idList.length === 0) {
        return NextResponse.json({ jobs: [] }, { headers: { "Cache-Control": "no-store" } });
      }
      if (isMongoConfigured()) {
        const jobsCol = await tryMongoCollection<Record<string, unknown>>("whatsapp_send_jobs");
        if (jobsCol) {
          const docs = await jobsCol
            .find({ _id: { $in: idList }, userId: ownerUid } as never)
            .limit(40)
            .toArray();
          return NextResponse.json(
            {
              jobs: docs.map((doc) => ({
                jobId: String(doc._id || ""),
                leadId: String(doc.leadId || ""),
                status: String(doc.status || ""),
                attemptCount: Number(doc.attemptCount || 0),
                error: typeof doc.error === "string" ? doc.error : null,
                createdAt: doc.createdAt ? new Date(doc.createdAt as string | number | Date).toISOString() : null,
                finishedAt: doc.finishedAt ? new Date(doc.finishedAt as string | number | Date).toISOString() : null,
              })),
            },
            { headers: { "Cache-Control": "no-store" } },
          );
        }
      }
      const { url, apiKey } = whatsappService();
      const workerResults = await Promise.all(
        idList.map((id) =>
          serviceRequest(
            `${url}/api/whatsapp/jobs/${encodeURIComponent(id)}?userId=${encodeURIComponent(ownerUid)}`,
            apiKey,
            { method: "GET" },
          )
            .then((res) => ({ jobId: id, ...res }))
            .catch(() => null),
        ),
      );
      return NextResponse.json(
        { jobs: workerResults.filter(Boolean) },
        { headers: { "Cache-Control": "no-store" } },
      );
    }

    const jobId = request.nextUrl.searchParams.get("jobId");
    if (!jobId || !/^[a-f\d]{64}$/i.test(jobId)) {
      return NextResponse.json({ error: "A valid WhatsApp jobId is required." }, { status: 400 });
    }
    const { url, apiKey } = whatsappService();
    const result = await serviceRequest(
      `${url}/api/whatsapp/jobs/${encodeURIComponent(jobId)}?userId=${encodeURIComponent(ownerUid)}`,
      apiKey,
      { method: "GET" },
    );
    return NextResponse.json(result, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    const resolved = resolveApiError(error, "WhatsApp job status could not be loaded.", 503);
    return NextResponse.json(
      { error: resolved.error, ...(resolved.code ? { code: resolved.code } : {}) },
      { status: resolved.status },
    );
  }
}

export const GET = withApiRoute("/api/whatsapp/send", handleGet);

async function handlePost(request: NextRequest) {
  try {
    const user = await requireUser(request, { allowQuotaFallback: true });
    await assertFeatureEnabled("whatsappOutreach");
    const { db } = adminServices();
    let durableRate: { allowed: boolean; retryAfter: number };
    try {
      durableRate = await enforceFirestoreRateLimit(db, `whatsapp-send:${user.uid}`, 30, 60 * 1000);
    } catch (error) {
      if (!isQuotaExceededError(error)) throw error;
      durableRate = enforceRateLimit(`whatsapp-send:${user.uid}`, 30, 60 * 1000);
    }
    if (!durableRate.allowed) {
      return NextResponse.json(
        { error: "WhatsApp send rate limit reached. Try again shortly." },
        { status: 429, headers: { "Retry-After": String(durableRate.retryAfter) } },
      );
    }
    const rate = enforceRateLimit(`whatsapp:${user.uid}`, 40, 24 * 60 * 60 * 1000);
    if (!rate.allowed) {
      return NextResponse.json(
        { error: "Daily WhatsApp contact limit of 20 leads has been reached." },
        { status: 429, headers: { "Retry-After": String(rate.retryAfter) } },
      );
    }

    const parsedBody = await parseJsonWithSchema(request, GenericObjectBodySchema);
    if (!parsedBody.ok) return parsedBody.response;
    const body = parsedBody.data as {
      message?: string;
      leadId?: string;
      idempotencyKey?: string;
      reply?: boolean;
      items?: unknown;
    };
    const workspace = await resolveWorkspaceForUser(db, user);
    const ownerUid = workspace.workspaceOwnerUid;
    const isTelecaller = workspace.isSubAccount && workspace.role === "telecaller";
    const activePlan = await loadWorkspacePlan({ db, userId: ownerUid }).catch(() => ({
      removeWhatsappBranding: false,
    }));

    const channelSlot = acquireUserChannelSlot(ownerUid, "whatsapp", 1);
    if (!channelSlot.acquired) {
      return NextResponse.json(
        {
          error: "Another WhatsApp send request is already in progress for your workspace. Wait a few seconds and retry.",
          code: "CHANNEL_BUSY",
        },
        {
          status: 429,
          headers: {
            "Retry-After": String(channelSlot.retryAfterSec || 3),
            "Cache-Control": "no-store",
          },
        },
      );
    }

    try {
      if (Array.isArray(body.items)) {
      const parsedBatch = parseBatchRequestItems<
        Record<string, unknown>,
        { message: string; idempotencyKey: string }
      >({
        rawItems: body.items,
        maxItems: MAX_WHATSAPP_BATCH_SIZE,
        channelLabel: "WhatsApp",
        normalizeItem: (raw) => {
          const leadId = isValidLeadId(raw.leadId) ? raw.leadId.trim() : "";
          if (!leadId) {
            return { ok: false, error: "A purchased lead is required." };
          }
          const message = typeof raw.message === "string" ? raw.message.trim() : "";
          if (!message || message.length > 2000) {
            return {
              ok: false,
              leadId,
              error: "A message between 1 and 2,000 characters is required.",
            };
          }
          return {
            ok: true,
            leadId,
            value: {
              message,
              idempotencyKey: resolveBatchIdempotencyKey(raw.idempotencyKey, "wa", leadId),
            },
          };
        },
      });
      if (!parsedBatch.ok) {
        return NextResponse.json({ error: parsedBatch.error }, { status: parsedBatch.status });
      }

      const { url, apiKey } = whatsappService();
      const results = await executeBatchItems<
        { message: string; idempotencyKey: string },
        BatchWhatsAppResult
      >({
        parsed: parsedBatch.data,
        concurrency: 1,
        isFatalStop: (item) =>
          item.status === 429 ||
          item.status === 503 ||
          item.code === "WORKER_UNAVAILABLE" ||
          item.code === "QUOTA_EXCEEDED" ||
          item.code === "WHATSAPP_NOT_CONNECTED" ||
          item.code === "DAILY_WHATSAPP_LIMIT_REACHED",
        execute: async ({ leadId, value }) => {
          try {
            const ownership = await checkLeadOwnershipWithFallback(db, ownerUid, leadId);
            if (!ownership.owned) {
              return {
                leadId,
                ok: false,
                status: ownership.quotaDegraded ? 503 : 403,
                code: ownership.quotaDegraded ? "QUOTA_EXCEEDED" : "LEAD_NOT_PURCHASED",
                error: ownership.quotaDegraded
                  ? "Lead verification is temporarily busy. Retry in a moment."
                  : "Unlock this lead into Saved leads before sending WhatsApp outreach.",
              };
            }
            if (isTelecaller) {
              if (!isLeadAssignedToMember(ownership.savedData, user.uid, workspace.actorEmail)) {
                return {
                  leadId,
                  ok: false,
                  status: 403,
                  code: "NOT_ASSIGNED",
                  error: "This lead is not assigned to your team seat.",
                };
              }
            }
            const dndCheck = await isContactDndBlocked({
              db,
              userId: ownerUid,
              savedData: ownership.savedData,
              leadData: ownership.leadData,
            });
            if (dndCheck.blocked) {
              return {
                leadId,
                ok: false,
                status: 409,
                code: "CONTACT_OPTED_OUT",
                error: "This contact is on your workspace DND / opt-out list and was skipped safely.",
              };
            }
            const formattedMessage = applyWhatsappBrandingFooter(value.message, {
              removeWhatsappBranding: Boolean(activePlan?.removeWhatsappBranding),
              isReply: false,
            });
            const result = await enqueueWhatsAppLead({
              db,
              userId: ownerUid,
              url,
              apiKey,
              leadId,
              message: formattedMessage,
              idempotencyKey: value.idempotencyKey,
            });
            return {
              leadId,
              ok: true,
              status: 202,
              jobId: result.jobId || null,
              jobStatus: result.status || "queued",
              queued: typeof result.queued === "boolean" ? result.queued : true,
              reused: Boolean(result.reused),
              ...(typeof result.queuePosition === "number" ? { queuePosition: result.queuePosition } : {}),
              ...(typeof result.estimatedWaitSec === "number" ? { estimatedWaitSec: result.estimatedWaitSec } : {}),
            };
          } catch (error) {
            const resolved = resolveApiError(error, "WhatsApp job could not be queued.", 503);
            return {
              leadId,
              ok: false,
              status: resolved.status,
              ...(resolved.code ? { code: resolved.code } : {}),
              error: resolved.error,
            };
          }
        },
        createSkippedResult: ({ leadId }, blocker) => ({
          leadId,
          ok: false,
          skipped: true,
          status: blocker.status,
          ...(blocker.code ? { code: blocker.code } : {}),
          error: blocker.error,
        }),
        createFallbackResult: ({ leadId }) => ({
          leadId,
          ok: false,
          status: 500,
          error: "WhatsApp job did not return an outcome.",
        }),
      });

      const queuedCount = results.filter((item) => item.ok).length;
      const reusedCount = results.filter((item) => item.ok && item.reused).length;
      const skippedCount = results.filter((item) => !item.ok && item.skipped).length;
      const failedCount = results.filter((item) => !item.ok && !item.skipped).length;
      const firstFailure = results.find((item) => !item.ok);
      const httpStatus = queuedCount > 0 ? 202 : (firstFailure?.status || 400);

      return NextResponse.json(
        {
          batch: true,
          requestedCount: results.length,
          queuedCount,
          reusedCount,
          skippedCount,
          failedCount,
          ...(queuedCount === 0 && firstFailure?.error ? { error: firstFailure.error } : {}),
          ...(queuedCount === 0 && firstFailure?.code ? { code: firstFailure.code } : {}),
          results,
        },
        {
          status: httpStatus,
          headers: {
            "Cache-Control": "no-store",
            ...(httpStatus === 429 ? { "Retry-After": "30" } : {}),
          },
        },
      );
    }

    if (typeof body.message !== "string" || !body.message.trim() || body.message.length > 2000) {
      return NextResponse.json({ error: "A message between 1 and 2,000 characters is required." }, { status: 400 });
    }
    if (!isValidLeadId(body.leadId)) {
      return NextResponse.json({ error: "A purchased lead is required." }, { status: 400 });
    }
    if (typeof body.idempotencyKey !== "string" || !/^[A-Za-z0-9._:-]{8,128}$/.test(body.idempotencyKey)) {
      return NextResponse.json({ error: "A valid idempotency key is required." }, { status: 400 });
    }

    const cleanLeadId = body.leadId.trim();
    const ownership = await checkLeadOwnershipWithFallback(db, ownerUid, cleanLeadId);
    if (!ownership.owned) {
      if (ownership.quotaDegraded) {
        return NextResponse.json(
          { error: "Lead verification is temporarily busy. Retry in a moment.", code: "QUOTA_EXCEEDED" },
          { status: 503, headers: { "Cache-Control": "no-store" } },
        );
      }
      return NextResponse.json(
        { error: "Unlock this lead into Saved leads before sending WhatsApp outreach." },
        { status: 403, headers: { "Cache-Control": "no-store" } },
      );
    }
    if (isTelecaller) {
      if (!isLeadAssignedToMember(ownership.savedData, user.uid, workspace.actorEmail)) {
        return NextResponse.json({ error: "This lead is not assigned to your team seat." }, { status: 403 });
      }
    }
    const dndCheck = await isContactDndBlocked({
      db,
      userId: ownerUid,
      savedData: ownership.savedData,
      leadData: ownership.leadData,
    });
    if (dndCheck.blocked) {
      return NextResponse.json(
        {
          error: "This contact is on your workspace DND / opt-out list and was skipped safely.",
          code: "CONTACT_OPTED_OUT",
        },
        { status: 409, headers: { "Cache-Control": "no-store" } },
      );
    }
    const { url, apiKey } = whatsappService();
    const formattedMessage = applyWhatsappBrandingFooter(body.message.trim(), {
      removeWhatsappBranding: Boolean(activePlan?.removeWhatsappBranding),
      isReply: Boolean(body.reply),
    });
    const result = await enqueueWhatsAppLead({
      db,
      userId: ownerUid,
      url,
      apiKey,
      leadId: cleanLeadId,
      message: formattedMessage,
      idempotencyKey: body.idempotencyKey,
      reply: Boolean(body.reply),
    });
    return NextResponse.json(result, { status: 202 });
    } finally {
      channelSlot.release();
    }
  } catch (error) {
    const resolved = resolveApiError(error, "WhatsApp job could not be queued.", 503);
    const retryAfterSec = Number((error as { retryAfterSec?: number } | null)?.retryAfterSec);
    return NextResponse.json(
      { error: resolved.error, ...(resolved.code ? { code: resolved.code } : {}) },
      {
        status: resolved.status,
        headers: {
          "Cache-Control": "no-store",
          ...(resolved.status === 429
            ? { "Retry-After": String(Number.isFinite(retryAfterSec) && retryAfterSec > 0 ? retryAfterSec : 30) }
            : {}),
        },
      },
    );
  }
}

export const POST = withApiRoute("/api/whatsapp/send", handlePost);
