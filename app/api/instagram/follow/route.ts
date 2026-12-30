import { NextRequest, NextResponse } from "next/server";
import { requireUser } from "../../../../lib/api-auth";
import { isFirestoreQuotaOpen, isQuotaExceededError, resolveApiError, runFirestoreWithGuard } from "../../../../lib/api-errors";
import { adminServices } from "../../../../lib/firebase-admin";
import { enforceFirestoreRateLimit } from "../../../../lib/firestore-rate-limit";
import { assertFeatureEnabled } from "../../../../lib/feature-flags";
import { loadUserIntegrations } from "../../../../lib/integrations-store";
import { assertWorkspaceRole, resolveWorkspaceForUser } from "../../../../lib/team-store";
import { isMongoConfigured, tryMongoCollection } from "../../../../lib/mongo-client";
import {
  checkLeadOwnershipWithFallback,
  recordOutreachEvent,
} from "../../../../lib/outreach-store";
import { isContactDndBlocked } from "../../../../lib/dnd-store";
import { enforceRateLimit } from "../../../../lib/rate-limit";
import { loadMongoWalletAccount } from "../../../../lib/wallet-mongo";
import { normalizeInstagramHandle } from "../../../../lib/client-email";
import { getOrLoadCached, invalidateCachePrefix } from "../../../../lib/ttl-cache";
import { acquireUserChannelSlot } from "../../../../lib/user-concurrency";
import { withApiRoute } from "../../../../lib/api-route";
import { InstagramFollowSchema, parseJsonWithSchema } from "../../../../lib/validation-schemas";
import { traceFetch } from "../../../../lib/telemetry";

export const runtime = "nodejs";

const DAILY_INSTAGRAM_FOLLOW_LIMIT = 30;
const ACTIVE_FOLLOW_STATUSES = new Set(["queued", "running", "retrying"]);

function outreachWorkerService() {
  const url = (process.env.INSTAGRAM_SERVER_URL || process.env.WHATSAPP_SERVER_URL)
    ?.trim()
    .replace(/\/+$/, "");
  const apiKey = process.env.WHATSAPP_SERVER_API_KEY;
  if (!url || !apiKey) {
    throw new Error("Instagram automation worker is not configured on the server.");
  }
  return { url, apiKey };
}

async function workerRequest(url: string, apiKey: string, init: RequestInit) {
  let response: Response;
  try {
    response = await traceFetch(url, {
      ...init,
      headers: {
        "Content-Type": "application/json",
        "x-api-key": apiKey,
        ...init.headers,
      },
      signal: AbortSignal.timeout(15_000),
      cache: "no-store",
    });
  } catch {
    throw new Error("Instagram worker is temporarily unavailable. Try again shortly.");
  }
  const result = (await response.json().catch(() => ({}))) as {
    jobId?: string;
    leadId?: string;
    targetHandle?: string;
    status?: string;
    queued?: boolean;
    queuePosition?: number;
    queuedCount?: number;
    maxActivePerUser?: number;
    estimatedWaitSec?: number;
    message?: string;
    followState?: string | null;
    attemptCount?: number;
    reused?: boolean;
    usedToday?: number;
    dailyLimit?: number;
    scheduledFor?: string;
    nextAttemptAt?: string | null;
    finishedAt?: string | null;
    error?: string;
    code?: string;
  };
  if (!response.ok) {
    const error = new Error(result.error || "Instagram follow request failed.");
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

async function handleGet(request: NextRequest) {
  try {
    const user = await requireUser(request, { allowQuotaFallback: true });
    const rate = enforceRateLimit(`instagram-status:${user.uid}`, 180, 60 * 1000);
    if (!rate.allowed) {
      return NextResponse.json(
        { error: "Instagram follow status rate limit reached." },
        { status: 429, headers: { "Retry-After": String(rate.retryAfter), "Cache-Control": "no-store" } },
      );
    }

    const summaryOnly = request.nextUrl.searchParams.get("summary") === "1";

    if (summaryOnly) {
      const { db } = adminServices();
      const day = new Date().toISOString().slice(0, 10);
      if (isMongoConfigured()) {
        const [mongoAccount, jobsCol] = await Promise.all([
          loadMongoWalletAccount(user.uid).catch(() => null),
          tryMongoCollection("instagram_follow_jobs"),
        ]);
        const queuedCount = await getOrLoadCached(
          `ig-count:${user.uid}`,
          4_000,
          () =>
            jobsCol
              ? jobsCol.countDocuments({ userId: user.uid, status: { $in: [...ACTIVE_FOLLOW_STATUSES] } }).catch(() => 0)
              : Promise.resolve(0),
        );
        if (mongoAccount) {
          const usedToday = mongoAccount.instagramFollowDay === day ? Number(mongoAccount.instagramFollowCount ?? 0) : 0;
          const rawNext = mongoAccount.nextInstagramFollowAt;
          const nextFollowAt = rawNext ? new Date(rawNext as string | number | Date).toISOString() : null;
          return NextResponse.json(
            {
              dailyLimit: DAILY_INSTAGRAM_FOLLOW_LIMIT,
              usedToday,
              remainingToday: Math.max(0, DAILY_INSTAGRAM_FOLLOW_LIMIT - usedToday),
              queuedCount,
              nextFollowAt,
            },
            { headers: { "Cache-Control": "no-store" } },
          );
        }
      }

      if (isFirestoreQuotaOpen()) {
        return NextResponse.json(
          {
            dailyLimit: DAILY_INSTAGRAM_FOLLOW_LIMIT,
            usedToday: 0,
            remainingToday: DAILY_INSTAGRAM_FOLLOW_LIMIT,
            queuedCount: 0,
            nextFollowAt: null,
          },
          { headers: { "Cache-Control": "no-store" } },
        );
      }

      const [userSnapshot, queuedSnapshot] = await Promise.all([
        runFirestoreWithGuard(() => db.collection("users").doc(user.uid).get(), 2500).catch((error) => {
          if (isQuotaExceededError(error) || (error && typeof error === "object" && "code" in error && error.code === "DEADLINE_EXCEEDED")) {
            return null;
          }
          throw error;
        }),
        runFirestoreWithGuard(
          () =>
            db
              .collection("instagram_follow_jobs")
              .where("userId", "==", user.uid)
              .where("status", "in", [...ACTIVE_FOLLOW_STATUSES])
              .limit(40)
              .get(),
          2500,
        ).catch(() => null),
      ]);
      const userData = userSnapshot?.data() || {};
      const usedToday = userData.instagramFollowDay === day ? Number(userData.instagramFollowCount ?? 0) : 0;
      const nextFollowAt = userData.nextInstagramFollowAt?.toDate?.().toISOString() || null;
      return NextResponse.json(
        {
          dailyLimit: DAILY_INSTAGRAM_FOLLOW_LIMIT,
          usedToday,
          remainingToday: Math.max(0, DAILY_INSTAGRAM_FOLLOW_LIMIT - usedToday),
          queuedCount: queuedSnapshot?.size || 0,
          nextFollowAt,
        },
        { headers: { "Cache-Control": "no-store" } },
      );
    }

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
        const jobsCol = await tryMongoCollection<Record<string, unknown>>("instagram_follow_jobs");
        if (jobsCol) {
          const docs = await jobsCol
            .find({ _id: { $in: idList }, userId: user.uid } as never)
            .limit(40)
            .toArray();
          return NextResponse.json(
            {
              jobs: docs.map((doc) => ({
                jobId: String(doc._id || ""),
                leadId: String(doc.leadId || ""),
                status: String(doc.status || ""),
                followState: typeof doc.followState === "string" ? doc.followState : null,
                finishedAt: doc.finishedAt ? new Date(doc.finishedAt as string | number | Date).toISOString() : null,
                error: typeof doc.error === "string" ? doc.error : null,
              })),
            },
            { headers: { "Cache-Control": "no-store" } },
          );
        }
      }
      const { url, apiKey } = outreachWorkerService();
      const workerResults = await Promise.all(
        idList.map((id) =>
          workerRequest(
            `${url}/api/instagram/jobs/${encodeURIComponent(id)}?userId=${encodeURIComponent(user.uid)}`,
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
      return NextResponse.json({ error: "A valid Instagram jobId is required." }, { status: 400 });
    }

    const { url, apiKey } = outreachWorkerService();
    const result = await workerRequest(
      `${url}/api/instagram/jobs/${encodeURIComponent(jobId)}?userId=${encodeURIComponent(user.uid)}`,
      apiKey,
      { method: "GET" },
    );
    return NextResponse.json(result, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    const resolved = resolveApiError(error, "Instagram follow status could not be loaded.", 503);
    return NextResponse.json(
      { error: resolved.error, ...(resolved.code ? { code: resolved.code } : {}) },
      { status: resolved.status, headers: { "Cache-Control": "no-store" } },
    );
  }
}

export const GET = withApiRoute("/api/instagram/follow", handleGet);

async function handlePost(request: NextRequest) {
  try {
    const user = await requireUser(request, { allowQuotaFallback: true });
    const { db } = adminServices();
    const workspace = await resolveWorkspaceForUser(db, user);
    assertWorkspaceRole(workspace, ["owner", "manager"], "queue Instagram auto-follows");
    await assertFeatureEnabled("instagramAutoFollow");

    let durableRate: { allowed: boolean; retryAfter: number };
    try {
      durableRate = await enforceFirestoreRateLimit(db, `instagram-follow:${user.uid}`, 35, 60 * 1000);
    } catch (error) {
      if (!isQuotaExceededError(error)) throw error;
      durableRate = enforceRateLimit(`instagram-follow:${user.uid}`, 35, 60 * 1000);
    }
    if (!durableRate.allowed) {
      return NextResponse.json(
        { error: "Too many Instagram follow requests right now. Please wait a moment." },
        { status: 429, headers: { "Retry-After": String(durableRate.retryAfter) } },
      );
    }

    const parsedBody = await parseJsonWithSchema(request, InstagramFollowSchema, {
      fallbackMessage: "A valid purchased leadId and idempotencyKey are required.",
    });
    if (!parsedBody.ok) return parsedBody.response;
    const { leadId, idempotencyKey } = parsedBody.data;
    if (leadId.includes("/")) {
      return NextResponse.json({ error: "A purchased lead is required." }, { status: 400 });
    }

    const channelSlot = acquireUserChannelSlot(user.uid, "instagram", 1);
    if (!channelSlot.acquired) {
      return NextResponse.json(
        {
          error: "Another Instagram follow request is already in progress for your workspace. Wait a few seconds and retry.",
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
      const [ownership, integrations] = await Promise.all([
        checkLeadOwnershipWithFallback(db, user.uid, leadId),
        loadUserIntegrations(db, user.uid),
      ]);

      const savedData = ownership.savedData;
      const leadData = ownership.leadData;
      if (!ownership.owned) {
        if (ownership.quotaDegraded) {
          return NextResponse.json(
            { error: "Lead verification is temporarily busy. Retry in a moment.", code: "QUOTA_EXCEEDED" },
            { status: 503, headers: { "Cache-Control": "no-store" } },
          );
        }
        return NextResponse.json(
          { error: "Unlock this lead into Saved leads before following on Instagram." },
          { status: 403 },
        );
      }

      const instagram = integrations.instagram;
      if (!instagram || instagram.connected !== true || instagram.loginVerified === false) {
        return NextResponse.json(
          {
            error: "Connect your Instagram ID and password in Settings → Integrations before following leads.",
            code: "INSTAGRAM_NOT_CONNECTED",
          },
          { status: 409 },
        );
      }

      const rawInstagramTarget = savedData?.instagram || leadData?.instagram || "";
      const normalizedTarget = normalizeInstagramHandle(rawInstagramTarget);

      const dndCheck = await isContactDndBlocked({
        db,
        userId: user.uid,
        savedData,
        leadData,
        instagram: normalizedTarget.handle,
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

      const { url, apiKey } = outreachWorkerService();
      const result = await workerRequest(`${url}/api/instagram/follow`, apiKey, {
        method: "POST",
        body: JSON.stringify({
          userId: user.uid,
          leadId,
          target: normalizedTarget.handle,
          idempotencyKey,
        }),
      });

      await recordOutreachEvent(db, {
        uid: user.uid,
        leadId,
        channel: "instagram",
        status: result.status || "queued",
        recipient: `@${normalizedTarget.handle}`,
        provider: "instagram",
        jobId: result.jobId || null,
        savedFields: {
          instagramStatus: result.status || "queued",
          instagramJobId: result.jobId || null,
          instagramTargetHandle: normalizedTarget.handle,
          instagramInProgress: result.status !== "complete",
        },
      }).catch(() => undefined);
      invalidateCachePrefix(`ig-count:${user.uid}`);
      invalidateCachePrefix(`outreach:queue:${user.uid}`);

      return NextResponse.json(result, { status: 202, headers: { "Cache-Control": "no-store" } });
    } finally {
      channelSlot.release();
    }
  } catch (error) {
    const resolved = resolveApiError(error, "Instagram follow job could not be queued.", 503);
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

export const POST = withApiRoute("/api/instagram/follow", handlePost);
