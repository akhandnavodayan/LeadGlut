import crypto from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { requireUser } from "../../../../lib/api-auth";
import { adminServices } from "../../../../lib/firebase-admin";
import { enforceRateLimit } from "../../../../lib/rate-limit";
import { isFirestoreQuotaOpen, isQuotaExceededError, resolveApiError, runFirestoreWithGuard } from "../../../../lib/api-errors";
import { assertFeatureEnabled } from "../../../../lib/feature-flags";
import { isMongoConfigured, tryMongoCollection } from "../../../../lib/mongo-client";
import { getOrLoadCached, invalidateCachePrefix } from "../../../../lib/ttl-cache";
import { assertWorkspaceRole, resolveWorkspaceForUser } from "../../../../lib/team-store";
import { loadMongoWalletAccount } from "../../../../lib/wallet-mongo";
import {
  LEAD_UNLOCK_PRICE_PAISE,
  getWalletBalancePaise,
  initializeWallet,
  reserveDiscoverySearch,
} from "../../../../lib/wallet-ledger";
import { withApiRoute } from "../../../../lib/api-route";
import { DiscoveryStartSchema, parseJsonWithSchema } from "../../../../lib/validation-schemas";

export const runtime = "nodejs";

type Search = { category: string; city: string; limit: number };
type Mode = "manual" | "auto" | "configured";

function toMillis(value: unknown): number {
  if (!value) return 0;
  if (typeof value === "object") {
    const obj = value as { toMillis?: () => number; toDate?: () => Date; seconds?: number; _seconds?: number };
    if (typeof obj.toMillis === "function") return obj.toMillis();
    if (typeof obj.toDate === "function") return obj.toDate().getTime();
    if (typeof obj.seconds === "number") return obj.seconds * 1000;
    if (typeof obj._seconds === "number") return obj._seconds * 1000;
  }
  if (value instanceof Date) return value.getTime();
  if (typeof value === "string" || typeof value === "number") {
    const ms = new Date(value).getTime();
    return Number.isNaN(ms) ? 0 : ms;
  }
  return 0;
}

const autoSearches: Array<Omit<Search, "limit">> = [
  { category: "dental clinics", city: "Delhi" },
  { category: "coaching institutes", city: "Mumbai" },
  { category: "real estate agencies", city: "Bengaluru" },
  { category: "gyms and fitness studios", city: "Hyderabad" },
  { category: "salons and spas", city: "Pune" },
  { category: "chartered accountants", city: "Kolkata" },
  { category: "restaurants", city: "Chennai" },
  { category: "interior designers", city: "Ahmedabad" },
  { category: "private schools", city: "Jaipur" },
  { category: "diagnostic laboratories", city: "Lucknow" },
  { category: "law firms", city: "Gurugram" },
  { category: "physiotherapy clinics", city: "Indore" },
];

function jobResponse(id: string, data: FirebaseFirestore.DocumentData) {
  return {
    id,
    userId: data.userId,
    status: data.status,
    mode: data.mode,
    category: data.category,
    city: data.city,
    target: data.target,
    found: data.found ?? 0,
    saved: data.saved ?? 0,
    candidateCount: data.candidateCount ?? 0,
    skippedNoPhone: data.skippedNoPhone ?? 0,
    skippedInvalidName: data.skippedInvalidName ?? 0,
    alreadyAvailable: data.alreadyAvailable ?? 0,
    autoSave: Boolean(data.autoSave),
    attemptCount: data.attemptCount ?? 0,
    providersUsed: Array.isArray(data.providersUsed) ? data.providersUsed : undefined,
    refundedAmount: typeof data.refundedPaise === "number" ? data.refundedPaise / 100 : undefined,
    warning: data.warning || undefined,
    error: data.error || undefined,
    startedAt: data.startedAt?.toDate?.().toISOString() || data.startedAt || null,
    finishedAt: data.finishedAt?.toDate?.().toISOString() || data.finishedAt || null,
  };
}

async function handleGet(request: NextRequest) {
  try {
    const user = await requireUser(request, { allowQuotaFallback: true });
    const { db } = adminServices();
    const workspace = await resolveWorkspaceForUser(db, user);
    assertWorkspaceRole(workspace, ["owner", "manager"], "run lead discovery");
    const jobId = request.nextUrl.searchParams.get("jobId");

    if (jobId) {
      const cached = await getOrLoadCached<{ found: boolean; job?: ReturnType<typeof jobResponse> }>(
        `discover:job:${user.uid}:${jobId}`,
        3_000,
        async () => {
          const jobsCol = isMongoConfigured() ? await tryMongoCollection<Record<string, unknown>>("discovery_jobs") : null;
          if (jobsCol) {
            const mongoJob = await jobsCol.findOne({ _id: jobId } as never);
            if (mongoJob) {
              if (mongoJob.userId !== user.uid) {
                return { found: false };
              }
              return { found: true, job: jobResponse(String(mongoJob.id || mongoJob._id || jobId), mongoJob) };
            }
          }
          if (isFirestoreQuotaOpen()) {
            return { found: false };
          }
          const snapshot = await runFirestoreWithGuard(() => db.collection("discoveryJobs").doc(jobId).get(), 2500);
          if (!snapshot.exists || snapshot.get("userId") !== user.uid) {
            return { found: false };
          }
          return { found: true, job: jobResponse(snapshot.id, snapshot.data() || {}) };
        },
      );
      if (!cached?.found || !cached.job) {
        return NextResponse.json(
          { error: "Discovery job was not found." },
          { status: 404, headers: { "Cache-Control": "no-store" } },
        );
      }
      return NextResponse.json(
        { job: cached.job },
        { headers: { "Cache-Control": "private, no-store" } },
      );
    }

    const latestCached = await getOrLoadCached<{ job: ReturnType<typeof jobResponse> | null; quotaDegraded?: boolean }>(
      `discover:latest:${user.uid}`,
      5_000,
      async () => {
        if (isMongoConfigured()) {
          const jobsCol = await tryMongoCollection<Record<string, unknown>>("discovery_jobs");
          if (jobsCol) {
            const mongoJobs = await jobsCol
              .find({ userId: user.uid })
              .sort({ createdAtMs: -1, createdAt: -1 })
              .limit(1)
              .toArray();
            if (mongoJobs.length > 0) {
              const latest = mongoJobs[0];
              return { job: jobResponse(String(latest.id || latest._id || ""), latest) };
            }
          }
        }
        if (isFirestoreQuotaOpen()) {
          return { job: null, quotaDegraded: true };
        }
        const jobsSnapshot = await runFirestoreWithGuard(
          () => db.collection("discoveryJobs").where("userId", "==", user.uid).limit(25).get(),
          2500,
        );
        const latestDoc = jobsSnapshot.docs
          .slice()
          .sort((a, b) => toMillis(b.get("createdAt")) - toMillis(a.get("createdAt")))[0];
        return { job: latestDoc ? jobResponse(latestDoc.id, latestDoc.data()) : null };
      },
    );

    return NextResponse.json(
      {
        job: latestCached.job ?? null,
        ...(latestCached.quotaDegraded ? { quotaDegraded: true } : {}),
      },
      { headers: { "Cache-Control": "private, no-store" } },
    );
  } catch (error) {
    if (isQuotaExceededError(error) || (error && typeof error === "object" && "code" in error && error.code === "DEADLINE_EXCEEDED")) {
      return NextResponse.json(
        { job: null, quotaDegraded: true },
        { headers: { "Cache-Control": "no-store" } },
      );
    }
    const resolved = resolveApiError(error, "Discovery status could not be loaded.");
    return NextResponse.json(
      { error: resolved.error, ...(resolved.code ? { code: resolved.code } : {}) },
      { status: resolved.status, headers: { "Cache-Control": "no-store" } },
    );
  }
}

export const GET = withApiRoute("/api/leads/discover", handleGet);

async function handlePost(request: NextRequest) {
  try {
    const user = await requireUser(request, { allowQuotaFallback: true });
    const { db } = adminServices();
    const workspace = await resolveWorkspaceForUser(db, user);
    assertWorkspaceRole(workspace, ["owner", "manager"], "run lead discovery");
    const rate = enforceRateLimit(`discover-jobs:${user.uid}`, 30, 60 * 60 * 1000);
    if (!rate.allowed) {
      return NextResponse.json(
        { error: "Discovery rate limit reached. Try again shortly." },
        { status: 429, headers: { "Retry-After": String(rate.retryAfter), "Cache-Control": "no-store" } },
      );
    }

    const parsedBody = await parseJsonWithSchema(request, DiscoveryStartSchema);
    if (!parsedBody.ok) return parsedBody.response;
    const body = parsedBody.data as {
      category?: string;
      city?: string;
      limit?: number;
      mode?: Mode;
      autoSave?: boolean;
      idempotencyKey?: string;
    };
    const idempotencyKey = body.idempotencyKey || request.headers.get("Idempotency-Key") || "";
    if (!/^[A-Za-z0-9._:-]{8,128}$/.test(idempotencyKey)) {
      return NextResponse.json({ error: "A valid discovery idempotency key is required." }, { status: 400 });
    }
    const mode: Mode = body.mode === "auto" || body.mode === "configured" ? body.mode : "manual";
    await assertFeatureEnabled(
      mode === "auto" ? "discoveryAutoIndia" : "discoveryManual",
    );
    let target = Number(body.limit);
    const max = mode === "manual" ? 50 : 1000;
    if (!Number.isInteger(target) || target < 1 || target > max) {
      return NextResponse.json({ error: `Choose between 1 and ${max} leads.` }, { status: 400 });
    }
    const category = typeof body.category === "string" ? body.category.trim() : "";
    const city = typeof body.city === "string" ? body.city.trim() : "";
    if (mode === "manual" && (!category || !city)) {
      return NextResponse.json({ error: "Enter a business category and city." }, { status: 400 });
    }
    const autoSave = true;
    const payloadHash = crypto.createHash("sha256").update(JSON.stringify({
      mode,
      category,
      city,
      limit: Number(body.limit),
      autoSave,
    })).digest("hex");

    let userData: Record<string, unknown> = (await loadMongoWalletAccount(user.uid)) || {};
    if (!Object.keys(userData).length) {
      let initialized = false;
      if (!isFirestoreQuotaOpen()) {
        try {
          const userSnapshot = await runFirestoreWithGuard(() => db.collection("users").doc(user.uid).get(), 2500);
          if (userSnapshot.exists) {
            userData = (userSnapshot.data() || {}) as Record<string, unknown>;
            initialized = true;
          }
        } catch (error) {
          if (!isQuotaExceededError(error) && !(error && typeof error === "object" && "code" in error && error.code === "DEADLINE_EXCEEDED")) {
            throw error;
          }
        }
      }
      if (!initialized) {
        const walletState = await initializeWallet(db, user);
        userData = (await loadMongoWalletAccount(user.uid)) || {
          walletBalancePaise: walletState.balancePaise,
          phoneVerified: walletState.phoneVerified,
          phoneE164: walletState.phoneE164,
        };
      }
    }
    const settingsData = await (async (): Promise<Record<string, unknown>> => {
      if (isMongoConfigured()) {
        const settingsCol = await tryMongoCollection<Record<string, unknown>>("app_settings");
        const mongoSettings = settingsCol ? await settingsCol.findOne({ _id: "app" } as never).catch(() => null) : null;
        if (mongoSettings) {
          return mongoSettings;
        }
      }
      if (isFirestoreQuotaOpen()) return {};
      try {
        const snap = await runFirestoreWithGuard(() => db.collection("settings").doc("app").get(), 2500);
        return (snap.data() || {}) as Record<string, unknown>;
      } catch (error) {
        if (isQuotaExceededError(error) || (error && typeof error === "object" && "code" in error && error.code === "DEADLINE_EXCEEDED")) {
          return {};
        }
        throw error;
      }
    })();
    const configuredLeadPrice = Number(settingsData.leadPrice ?? 1);
    const leadPricePaise = Number.isFinite(configuredLeadPrice) && configuredLeadPrice > 0
      ? Math.round(configuredLeadPrice * 100)
      : LEAD_UNLOCK_PRICE_PAISE;
    const configuredProviders = Array.isArray(settingsData.discoveryProviders) && settingsData.discoveryProviders.length
      ? settingsData.discoveryProviders.filter((value): value is string => typeof value === "string" && value.trim().length > 0)
      : undefined;

    const currentBalancePaise = getWalletBalancePaise(userData);
    let searches: Search[];
    let dailyLimit: number | null = null;
    let automationDay: string | null = null;
    if (mode === "configured") {
      if (userData.autoLeadEnabled !== true) {
        return NextResponse.json({
          error: "Automatic lead finding is disabled. Enable it from Auto leads settings first.",
          code: "AUTOMATION_DISABLED",
        }, { status: 403 });
      }
      const configuredDailyLimit = Number(userData.autoLeadDailyLimit ?? 10);
      dailyLimit = Number.isInteger(configuredDailyLimit)
        ? Math.min(20, Math.max(1, configuredDailyLimit))
        : 10;
      automationDay = new Date().toISOString().slice(0, 10);
      const dailyFound = userData.autoLeadDay === automationDay
        ? Number(userData.autoLeadCount ?? 0)
        : 0;
      const affordable = Math.floor(currentBalancePaise / leadPricePaise);
      target = Math.min(target, dailyLimit - dailyFound, affordable);
      if (dailyLimit - dailyFound < 1) {
        return NextResponse.json({
          error: "Daily auto-lead limit is already reached.",
          code: "AUTOMATION_LIMIT",
        }, { status: 429, headers: { "Retry-After": "3600", "Cache-Control": "no-store" } });
      }
      if (target < 1) {
        return NextResponse.json({
          error: "Wallet balance is insufficient for auto leads. Recharge your wallet to continue.",
          code: "INSUFFICIENT_BALANCE",
          balance: currentBalancePaise / 100,
          required: leadPricePaise / 100,
        }, { status: 402, headers: { "Cache-Control": "no-store" } });
      }
      const selected = userData.autoLeadRandom
        ? autoSearches[Math.floor(Math.random() * autoSearches.length)]
        : {
          category: String(userData.autoLeadCategory || "dental clinics"),
          city: String(userData.autoLeadCity || "Delhi"),
        };
      searches = [{ ...selected, limit: target }];
    } else if (mode === "auto") {
      searches = autoSearches.map((search) => ({ ...search, limit: target }));
    } else {
      searches = [{
        category,
        city,
        limit: target,
      }];
    }

    const id = crypto.createHash("sha256").update(`${user.uid}:${idempotencyKey}`).digest("hex");
    const payload = {
      mode,
      searches,
      target,
      autoSave,
      ...(configuredProviders ? { providers: configuredProviders } : {}),
      category: mode === "auto"
        ? "Across India"
        : mode === "configured"
          ? (userData.autoLeadRandom ? "Random businesses" : String(userData.autoLeadCategory || "Configured category"))
          : category,
      city: mode === "auto"
        ? "Multiple cities"
        : mode === "configured"
          ? (userData.autoLeadRandom ? "Random locations" : String(userData.autoLeadCity || "Configured city"))
          : city,
      dailyLimit,
      automationDay,
    };

    const reserved = await reserveDiscoverySearch(db, {
      uid: user.uid,
      jobId: id,
      requestedLeads: target,
      payloadHash,
      idempotencyKey,
      jobPayload: payload,
      leadPricePaise,
    });

    if (reserved.conflict) {
      return NextResponse.json({ error: "Idempotency key was already used for a different discovery request." }, { status: 409 });
    }
    invalidateCachePrefix(`discover:job:${user.uid}`);
    invalidateCachePrefix(`discover:latest:${user.uid}`);
    return NextResponse.json(
      {
        job: jobResponse(id, reserved.job || {}),
        balance: reserved.balancePaise / 100,
        charged: !reserved.reused,
      },
      { status: 202, headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    const resolved = resolveApiError(error, "Discovery job could not be queued.");
    return NextResponse.json(
      {
        error: resolved.error,
        ...(resolved.code ? { code: resolved.code } : {}),
        ...(resolved.details || {}),
      },
      { status: resolved.status, headers: { "Cache-Control": "no-store" } },
    );
  }
}

export const POST = withApiRoute("/api/leads/discover", handlePost);
