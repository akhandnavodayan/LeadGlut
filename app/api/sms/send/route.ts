import { NextRequest, NextResponse } from "next/server";
import { requireUser } from "../../../../lib/api-auth";
import { resolveApiError } from "../../../../lib/api-errors";
import { traceFetch } from "../../../../lib/telemetry";
import { ClientIntegrationError } from "../../../../lib/client-email";
import { adminServices } from "../../../../lib/firebase-admin";
import { loadUserIntegrations } from "../../../../lib/integrations-store";
import { isMongoConfigured, tryMongoCollection } from "../../../../lib/mongo-client";
import {
  MAX_SMS_BATCH_SIZE,
  executeBatchItems,
  isValidLeadId,
  parseBatchRequestItems,
  resolveBatchIdempotencyKey,
  type BatchExecutionItemResult,
} from "../../../../lib/outreach-batch";
import {
  checkLeadOwnershipWithFallback,
  recordOutreachEvent,
} from "../../../../lib/outreach-store";
import { isContactDndBlocked } from "../../../../lib/dnd-store";
import { computeChannelWarmupLimit } from "../../../../lib/warmup-pacing";
import { isLeadAssignedToMember, resolveWorkspaceForUser } from "../../../../lib/team-store";
import { enforceRateLimit } from "../../../../lib/rate-limit";
import { assertFeatureEnabled } from "../../../../lib/feature-flags";
import {
  cleanSmsBody,
  normalizeSmsPhone,
  sendSmsWithClientIntegration,
  type SmsIntegrationConfig,
} from "../../../../lib/sms-integration";
import { loadMongoWalletAccount } from "../../../../lib/wallet-mongo";
import { getOrLoadCached, invalidateCachePrefix } from "../../../../lib/ttl-cache";
import { acquireUserChannelSlot } from "../../../../lib/user-concurrency";
import { withApiRoute } from "../../../../lib/api-route";
import { GenericObjectBodySchema, parseJsonWithSchema } from "../../../../lib/validation-schemas";
import { isRetryableTransientFailure, retryIdempotent } from "../../../../lib/retry";

export const runtime = "nodejs";

const DAILY_GOOGLE_MESSAGES_LIMIT = 100;

type SmsDispatchOutcome = {
  queued?: boolean;
  jobId?: string | null;
  status: string;
  smsStatus: string;
  smsProvider: string;
  smsSentAt?: string;
  smsMessageId?: string | number | null;
  usedToday?: number;
  dailyLimit?: number;
  remainingToday?: number;
  queuePosition?: number;
  queuedCount?: number;
  maxActivePerUser?: number;
  estimatedWaitSec?: number;
  scheduledFor?: string | null;
  reused?: boolean;
  to: string;
  message: string;
};

type BatchSmsResult = BatchExecutionItemResult & {
  queued?: boolean;
  jobId?: string | null;
  jobStatus?: string;
  smsProvider?: string;
  smsSentAt?: string;
  to?: string;
  usedToday?: number;
  dailyLimit?: number;
  remainingToday?: number;
  queuePosition?: number;
  estimatedWaitSec?: number;
  reused?: boolean;
};

const FATAL_SMS_CODES = new Set([
  "GOOGLE_MESSAGES_NOT_CONNECTED",
  "DAILY_SMS_LIMIT_REACHED",
  "USER_QUEUE_FULL",
  "SMS_NOT_CONFIGURED",
  "WORKER_NOT_CONFIGURED",
  "WORKER_UNAVAILABLE",
  "QUOTA_EXCEEDED",
]);

function smsWorkerService() {
  const url = (process.env.WHATSAPP_SERVER_URL || process.env.INSTAGRAM_SERVER_URL)
    ?.trim()
    .replace(/\/+$/, "");
  const apiKey = process.env.WHATSAPP_SERVER_API_KEY;
  if (!url || !apiKey) {
    throw new ClientIntegrationError(
      "Google Messages SMS worker is not configured on the server.",
      503,
      "WORKER_NOT_CONFIGURED",
    );
  }
  return { url, apiKey };
}

async function resolveSmsSenderContext(
  db: ReturnType<typeof adminServices>["db"],
  userId: string,
) {
  const integrations = await loadUserIntegrations(db, userId);
  const smsConfig = (integrations.privateSms || integrations.sms || null) as SmsIntegrationConfig | null;
  const encryptedSecret = typeof integrations.privateSms?.encryptedSecret === "string"
    ? integrations.privateSms.encryptedSecret
    : "";

  let useGoogleMessages = smsConfig?.provider === "google_messages" && smsConfig?.enabled !== false;
  if (
    !useGoogleMessages &&
    (!smsConfig || smsConfig.enabled === false || !smsConfig.provider) &&
    isMongoConfigured()
  ) {
    const gmCol = await tryMongoCollection<Record<string, unknown>>("google_messages_sessions");
    const gmSession = gmCol ? await gmCol.findOne({ _id: userId } as never).catch(() => null) : null;
    if (gmSession?.linked === true) {
      useGoogleMessages = true;
    }
  }

  return { smsConfig, encryptedSecret, useGoogleMessages };
}

async function dispatchSingleSmsLead(params: {
  db: ReturnType<typeof adminServices>["db"];
  userId: string;
  leadId: string;
  rawPhone?: string;
  text: string;
  idempotencyKey?: unknown;
  smsConfig: SmsIntegrationConfig | null;
  encryptedSecret: string;
  useGoogleMessages: boolean;
}): Promise<SmsDispatchOutcome> {
  const {
    db,
    userId,
    leadId,
    rawPhone,
    text,
    idempotencyKey,
    smsConfig,
    encryptedSecret,
    useGoogleMessages,
  } = params;

  const ownership = await checkLeadOwnershipWithFallback(db, userId, leadId);
  const savedData = ownership.savedData;
  const leadData = ownership.leadData;
  if (!ownership.owned) {
    if (ownership.quotaDegraded) {
      throw new ClientIntegrationError(
        "Lead verification is temporarily busy. Retry in a moment.",
        503,
        "QUOTA_EXCEEDED",
      );
    }
    throw new ClientIntegrationError("Unlock this lead before sending an SMS.", 403, "LEAD_NOT_PURCHASED");
  }

  const effectivePhone = rawPhone?.trim()
    ? rawPhone.trim()
    : String(savedData?.phone || leadData?.phone || "").trim();
  const recipient = normalizeSmsPhone(effectivePhone);

  const dndCheck = await isContactDndBlocked({
    db,
    userId,
    savedData,
    leadData,
    phone: recipient,
  });
  if (dndCheck.blocked) {
    throw new ClientIntegrationError(
      "This contact is on your workspace DND / opt-out list and was skipped safely.",
      409,
      "CONTACT_OPTED_OUT",
    );
  }

  if (useGoogleMessages) {
    const resolvedKey = resolveBatchIdempotencyKey(idempotencyKey, "sms", leadId);
    const { url, apiKey } = smsWorkerService();
    let workerRes: Response;
    try {
      workerRes = await retryIdempotent({
        method: "POST",
        idempotencyKey: resolvedKey,
        maxAttempts: 2,
        baseMs: 250,
        maxDelayMs: 500,
        jitterRatio: 0,
        shouldRetry: (error) =>
          !(error instanceof Error && ["AbortError", "TimeoutError"].includes(error.name)) &&
          isRetryableTransientFailure(error),
        fn: () =>
          traceFetch(`${url}/api/google-messages/send`, {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              "x-api-key": apiKey,
            },
            body: JSON.stringify({
              userId,
              leadId,
              to: recipient,
              message: text,
              idempotencyKey: resolvedKey,
            }),
            signal: AbortSignal.timeout(15_000),
            cache: "no-store",
          }),
      });
    } catch {
      throw new ClientIntegrationError(
        "Google Messages SMS worker is temporarily unavailable. Try again shortly.",
        503,
        "WORKER_UNAVAILABLE",
      );
    }
    const workerResult = (await workerRes.json().catch(() => ({}))) as {
      jobId?: string;
      status?: string;
      queued?: boolean;
      queuePosition?: number;
      queuedCount?: number;
      maxActivePerUser?: number;
      estimatedWaitSec?: number;
      message?: string;
      reused?: boolean;
      usedToday?: number;
      dailyLimit?: number;
      remainingToday?: number;
      scheduledFor?: string;
      error?: string;
      code?: string;
    };
    if (!workerRes.ok) {
      const err = new ClientIntegrationError(
        workerResult.error || "Google Messages SMS could not be queued.",
        workerRes.status,
        workerResult.code,
      );
      const retryAfter = Number(workerRes.headers.get("retry-after"));
      if (workerRes.status === 429 && Number.isFinite(retryAfter) && retryAfter > 0) {
        Object.assign(err, { retryAfterSec: retryAfter });
      }
      throw err;
    }

    await recordOutreachEvent(db, {
      uid: userId,
      leadId,
      channel: "sms",
      status: workerResult.status || "queued",
      recipient,
      provider: "google_messages",
      jobId: workerResult.jobId || null,
      text,
      savedFields: {
        smsStatus: workerResult.status || "queued",
        smsProvider: "google_messages",
        smsJobId: workerResult.jobId || null,
        smsInProgress: workerResult.status !== "complete",
      },
    }).catch(() => undefined);

    return {
      queued: true,
      jobId: workerResult.jobId || null,
      status: workerResult.status || "queued",
      smsStatus: workerResult.status || "queued",
      smsProvider: "google_messages",
      reused: Boolean(workerResult.reused),
      usedToday: workerResult.usedToday ?? 0,
      dailyLimit: workerResult.dailyLimit ?? DAILY_GOOGLE_MESSAGES_LIMIT,
      remainingToday: workerResult.remainingToday ?? DAILY_GOOGLE_MESSAGES_LIMIT,
      ...(typeof workerResult.queuePosition === "number" ? { queuePosition: workerResult.queuePosition } : {}),
      ...(typeof workerResult.queuedCount === "number" ? { queuedCount: workerResult.queuedCount } : {}),
      ...(typeof workerResult.maxActivePerUser === "number" ? { maxActivePerUser: workerResult.maxActivePerUser } : {}),
      ...(typeof workerResult.estimatedWaitSec === "number" ? { estimatedWaitSec: workerResult.estimatedWaitSec } : {}),
      scheduledFor: workerResult.scheduledFor || null,
      to: recipient,
      message:
        workerResult.message ||
        `SMS queued via Google Messages (${workerResult.usedToday ?? 0}/${workerResult.dailyLimit ?? DAILY_GOOGLE_MESSAGES_LIMIT} today) · sends through your mobile SIM with natural delay.`,
    };
  }

  if (!smsConfig || smsConfig.enabled === false || !smsConfig.provider) {
    throw new ClientIntegrationError(
      "Link Google Messages (QR) or connect an SMS gateway in Settings → Integrations before sending SMS.",
      409,
      "SMS_NOT_CONFIGURED",
    );
  }

  const delivery = await sendSmsWithClientIntegration({
    config: smsConfig,
    encryptedSecret,
    to: recipient,
    text,
  });

  const now = new Date();
  const smsUpdate = {
    smsStatus: "sent",
    smsSentAt: now,
    smsProvider: delivery.provider,
    smsMessageId: delivery.messageId,
    updatedAt: now,
  };

  await recordOutreachEvent(db, {
    uid: userId,
    leadId,
    channel: "sms",
    status: "sent",
    recipient: delivery.to,
    provider: delivery.provider,
    messageId: delivery.messageId ? String(delivery.messageId) : null,
    savedFields: smsUpdate,
    now,
  });

  return {
    queued: false,
    status: "sent",
    smsStatus: "sent",
    smsSentAt: now.toISOString(),
    smsProvider: delivery.provider,
    smsMessageId: delivery.messageId,
    to: delivery.to,
    message: `SMS sent via ${delivery.provider.toUpperCase()} to ${delivery.to}.`,
  };
}

async function handleGet(request: NextRequest) {
  try {
    const user = await requireUser(request, { allowQuotaFallback: true });
    const summaryOnly = request.nextUrl.searchParams.get("summary") === "1";

    if (summaryOnly) {
      const day = new Date().toISOString().slice(0, 10);
      if (isMongoConfigured()) {
        const [mongoAccount, sessionCol, jobsCol] = await Promise.all([
          loadMongoWalletAccount(user.uid).catch(() => null),
          tryMongoCollection<Record<string, unknown>>("google_messages_sessions"),
          tryMongoCollection("google_messages_jobs"),
        ]);
        const [gmSession, queuedCount] = await Promise.all([
          getOrLoadCached(
            `sms-session:${user.uid}`,
            4_000,
            () => (sessionCol ? sessionCol.findOne({ _id: user.uid } as never).catch(() => null) : Promise.resolve(null)),
          ),
          getOrLoadCached(
            `sms-count:${user.uid}`,
            4_000,
            () =>
              jobsCol
                ? jobsCol.countDocuments({ userId: user.uid, status: { $in: ["queued", "running", "retrying", "sending"] } }).catch(() => 0)
                : Promise.resolve(0),
          ),
        ]);
        const usedToday = mongoAccount?.smsDay === day ? Number(mongoAccount.smsCount ?? 0) : 0;
        const rawNext = mongoAccount?.nextGoogleMessagesAt;
        const warmup = computeChannelWarmupLimit({
          channel: "sms",
          linkedAt: (gmSession?.linkedAt as string | Date | undefined) || null,
          warmupEnabled: gmSession?.warmupBypass !== true,
          fullLimit: DAILY_GOOGLE_MESSAGES_LIMIT,
        });
        return NextResponse.json(
          {
            linked: gmSession?.linked === true,
            phoneLabel: typeof gmSession?.phoneLabel === "string" ? gmSession.phoneLabel : null,
            dailyLimit: warmup.effectiveLimit,
            fullDailyLimit: DAILY_GOOGLE_MESSAGES_LIMIT,
            usedToday,
            remainingToday: Math.max(0, warmup.effectiveLimit - usedToday),
            warmupActive: warmup.active,
            warmupLabel: warmup.stageLabel,
            warmupBypass: gmSession?.warmupBypass === true,
            queuedCount,
            nextSmsAt: rawNext ? new Date(rawNext as string | number | Date).toISOString() : null,
          },
          { headers: { "Cache-Control": "no-store" } },
        );
      }
      return NextResponse.json(
        {
          linked: false,
          phoneLabel: null,
          dailyLimit: DAILY_GOOGLE_MESSAGES_LIMIT,
          usedToday: 0,
          remainingToday: DAILY_GOOGLE_MESSAGES_LIMIT,
          queuedCount: 0,
          nextSmsAt: null,
        },
        { headers: { "Cache-Control": "no-store" } },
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
        const jobsCol = await tryMongoCollection<Record<string, unknown>>("google_messages_jobs");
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
                to: typeof doc.to === "string" ? doc.to : null,
                status: String(doc.status || ""),
                attemptCount: Number(doc.attemptCount || 0),
                error: typeof doc.error === "string" ? doc.error : null,
                nextAttemptAt: doc.nextAttemptAt
                  ? new Date(doc.nextAttemptAt as string | number | Date).toISOString()
                  : null,
                finishedAt: doc.finishedAt
                  ? new Date(doc.finishedAt as string | number | Date).toISOString()
                  : null,
              })),
            },
            { headers: { "Cache-Control": "no-store" } },
          );
        }
      }
      const { url, apiKey } = smsWorkerService();
      const workerResults = await Promise.all(
        idList.map(async (id) => {
          try {
            const res = await fetch(
              `${url}/api/google-messages/jobs/${encodeURIComponent(id)}?userId=${encodeURIComponent(ownerUid)}`,
              {
                headers: { "x-api-key": apiKey },
                signal: AbortSignal.timeout(10_000),
                cache: "no-store",
              },
            );
            if (!res.ok) return null;
            const payload = (await res.json().catch(() => null)) as Record<string, unknown> | null;
            return payload ? { jobId: id, ...payload } : null;
          } catch {
            return null;
          }
        }),
      );
      return NextResponse.json(
        { jobs: workerResults.filter(Boolean) },
        { headers: { "Cache-Control": "no-store" } },
      );
    }

    const jobId = request.nextUrl.searchParams.get("jobId");
    if (!jobId || !/^[a-f\d]{64}$/i.test(jobId)) {
      return NextResponse.json({ error: "A valid SMS jobId is required." }, { status: 400 });
    }
    const { url, apiKey } = smsWorkerService();
    const response = await fetch(
      `${url}/api/google-messages/jobs/${encodeURIComponent(jobId)}?userId=${encodeURIComponent(ownerUid)}`,
      {
        headers: { "x-api-key": apiKey },
        signal: AbortSignal.timeout(10_000),
        cache: "no-store",
      },
    );
    const result = (await response.json().catch(() => ({}))) as Record<string, unknown>;
    if (!response.ok) {
      return NextResponse.json(
        { error: (result.error as string) || "SMS job status could not be loaded." },
        { status: response.status, headers: { "Cache-Control": "no-store" } },
      );
    }
    return NextResponse.json(result, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    if (error instanceof ClientIntegrationError) {
      return NextResponse.json(
        { error: error.message, code: error.code },
        { status: error.status, headers: { "Cache-Control": "no-store" } },
      );
    }
    const resolved = resolveApiError(error, "SMS status could not be loaded.", 503);
    return NextResponse.json(
      { error: resolved.error, ...(resolved.code ? { code: resolved.code } : {}) },
      { status: resolved.status, headers: { "Cache-Control": "no-store" } },
    );
  }
}

export const GET = withApiRoute("/api/sms/send", handleGet);

async function handlePost(request: NextRequest) {
  try {
    const user = await requireUser(request, { allowQuotaFallback: true });
    await assertFeatureEnabled("googleMessagesSms");
    const rate = enforceRateLimit(`sms-send:${user.uid}`, 120, 60 * 60 * 1000);
    if (!rate.allowed) {
      return NextResponse.json(
        { error: "Hourly SMS outreach limit reached. Please wait before sending more SMS messages." },
        { status: 429, headers: { "Retry-After": String(rate.retryAfter), "Cache-Control": "no-store" } },
      );
    }

    const parsedBody = await parseJsonWithSchema(request, GenericObjectBodySchema);
    if (!parsedBody.ok) return parsedBody.response;
    const body = parsedBody.data as Record<string, unknown>;
    const { db } = adminServices();
    const workspace = await resolveWorkspaceForUser(db, user);
    const ownerUid = workspace.workspaceOwnerUid;
    const isTelecaller = workspace.isSubAccount && workspace.role === "telecaller";
    const { smsConfig, encryptedSecret, useGoogleMessages } = await resolveSmsSenderContext(db, ownerUid);

    const channelSlot = acquireUserChannelSlot(ownerUid, "sms", 1);
    if (!channelSlot.acquired) {
      return NextResponse.json(
        {
          error: "Another SMS send request is already in progress for your workspace. Wait a few seconds and retry.",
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
        { rawPhone?: string; text: string; idempotencyKey?: unknown }
      >({
        rawItems: body.items,
        maxItems: MAX_SMS_BATCH_SIZE,
        channelLabel: "SMS",
        normalizeItem: (raw) => {
          const leadId = isValidLeadId(raw.leadId) ? raw.leadId.trim() : "";
          if (!leadId) {
            return { ok: false, error: "Lead ID is required." };
          }
          const text = cleanSmsBody(raw.text, 1600);
          if (text.length < 2) {
            return { ok: false, leadId, error: "SMS message text cannot be empty." };
          }
          return {
            ok: true,
            leadId,
            value: {
              rawPhone: typeof raw.to === "string" ? raw.to : undefined,
              text,
              idempotencyKey: raw.idempotencyKey,
            },
          };
        },
      });
      if (!parsedBatch.ok) {
        return NextResponse.json(
          { error: parsedBatch.error },
          { status: parsedBatch.status, headers: { "Cache-Control": "no-store" } },
        );
      }

      if (!useGoogleMessages && (!smsConfig || smsConfig.enabled === false || !smsConfig.provider)) {
        throw new ClientIntegrationError(
          "Link Google Messages (QR) or connect an SMS gateway in Settings → Integrations before sending SMS.",
          409,
          "SMS_NOT_CONFIGURED",
        );
      }

      const results = await executeBatchItems<
        { rawPhone?: string; text: string; idempotencyKey?: unknown },
        BatchSmsResult
      >({
        parsed: parsedBatch.data,
        concurrency: useGoogleMessages ? 1 : 3,
        isFatalStop: (item) =>
          item.status === 429 ||
          item.status === 503 ||
          FATAL_SMS_CODES.has(item.code || ""),
        execute: async ({ leadId, value }) => {
          try {
            if (isTelecaller) {
              const ownership = await checkLeadOwnershipWithFallback(db, ownerUid, leadId);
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
            const outcome = await dispatchSingleSmsLead({
              db,
              userId: ownerUid,
              leadId,
              rawPhone: value.rawPhone,
              text: value.text,
              idempotencyKey: value.idempotencyKey,
              smsConfig,
              encryptedSecret,
              useGoogleMessages,
            });
            return {
              leadId,
              ok: true,
              status: outcome.queued ? 202 : 200,
              queued: Boolean(outcome.queued),
              jobId: outcome.jobId || null,
              jobStatus: outcome.smsStatus,
              smsProvider: outcome.smsProvider,
              ...(outcome.smsSentAt ? { smsSentAt: outcome.smsSentAt } : {}),
              to: outcome.to,
              ...(typeof outcome.usedToday === "number" ? { usedToday: outcome.usedToday } : {}),
              ...(typeof outcome.dailyLimit === "number" ? { dailyLimit: outcome.dailyLimit } : {}),
              ...(typeof outcome.remainingToday === "number" ? { remainingToday: outcome.remainingToday } : {}),
              ...(typeof outcome.queuePosition === "number" ? { queuePosition: outcome.queuePosition } : {}),
              ...(typeof outcome.estimatedWaitSec === "number" ? { estimatedWaitSec: outcome.estimatedWaitSec } : {}),
              ...(typeof outcome.reused === "boolean" ? { reused: outcome.reused } : {}),
            };
          } catch (error) {
            if (error instanceof ClientIntegrationError) {
              return {
                leadId,
                ok: false,
                status: error.status,
                ...(error.code ? { code: error.code } : {}),
                error: error.message,
              };
            }
            const resolved = resolveApiError(error, "SMS could not be sent.");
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
          error: "SMS dispatch did not return an outcome.",
        }),
      });

      const queuedCount = results.filter((item) => item.ok && item.queued).length;
      const sentCount = results.filter((item) => item.ok && !item.queued).length;
      const skippedCount = results.filter((item) => !item.ok && item.skipped).length;
      const failedCount = results.filter((item) => !item.ok && !item.skipped).length;
      const succeeded = results.filter((item) => item.ok);
      const lastQuotaItem = [...succeeded].reverse().find((item) => typeof item.usedToday === "number");
      const firstFailure = results.find((item) => !item.ok);
      const httpStatus = queuedCount > 0 ? 202 : sentCount > 0 ? 200 : (firstFailure?.status || 400);
      if (queuedCount + sentCount > 0) {
        invalidateCachePrefix(`sms-count:${ownerUid}`);
        invalidateCachePrefix(`sms-session:${ownerUid}`);
        invalidateCachePrefix(`outreach:queue:${ownerUid}`);
      }

      return NextResponse.json(
        {
          batch: true,
          provider: useGoogleMessages ? "google_messages" : (smsConfig?.provider || "sms"),
          requestedCount: results.length,
          queuedCount,
          sentCount,
          skippedCount,
          failedCount,
          ...(lastQuotaItem
            ? {
                usedToday: lastQuotaItem.usedToday,
                dailyLimit: lastQuotaItem.dailyLimit ?? DAILY_GOOGLE_MESSAGES_LIMIT,
                remainingToday: lastQuotaItem.remainingToday,
              }
            : {}),
          ...(queuedCount + sentCount === 0 && firstFailure?.error ? { error: firstFailure.error } : {}),
          ...(queuedCount + sentCount === 0 && firstFailure?.code ? { code: firstFailure.code } : {}),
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

    const leadId = isValidLeadId(body.leadId) ? body.leadId.trim() : "";
    const text = cleanSmsBody(body.text, 1600);
    if (!leadId) {
      return NextResponse.json({ error: "Lead ID is required." }, { status: 400 });
    }
    if (text.length < 2) {
      return NextResponse.json({ error: "SMS message text cannot be empty." }, { status: 400 });
    }
    if (isTelecaller) {
      const ownership = await checkLeadOwnershipWithFallback(db, ownerUid, leadId);
      if (!isLeadAssignedToMember(ownership.savedData, user.uid, workspace.actorEmail)) {
        return NextResponse.json({ error: "This lead is not assigned to your team seat." }, { status: 403 });
      }
    }

    const outcome = await dispatchSingleSmsLead({
      db,
      userId: ownerUid,
      leadId,
      rawPhone: typeof body.to === "string" ? body.to : undefined,
      text,
      idempotencyKey: body.idempotencyKey,
      smsConfig,
      encryptedSecret,
      useGoogleMessages,
    });
    invalidateCachePrefix(`sms-count:${ownerUid}`);
    invalidateCachePrefix(`sms-session:${ownerUid}`);
    invalidateCachePrefix(`outreach:queue:${ownerUid}`);

    return NextResponse.json(
      outcome,
      { status: outcome.queued ? 202 : 200, headers: { "Cache-Control": "no-store" } },
    );
    } finally {
      channelSlot.release();
    }
  } catch (error) {
    if (error instanceof ClientIntegrationError) {
      const retryAfterSec = Number((error as { retryAfterSec?: number }).retryAfterSec);
      return NextResponse.json(
        { error: error.message, code: error.code },
        {
          status: error.status,
          headers: {
            "Cache-Control": "no-store",
            ...(error.status === 429
              ? { "Retry-After": String(Number.isFinite(retryAfterSec) && retryAfterSec > 0 ? retryAfterSec : 30) }
              : {}),
          },
        },
      );
    }
    const resolved = resolveApiError(error, "SMS could not be sent.");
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

export const POST = withApiRoute("/api/sms/send", handlePost);
