import crypto from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { requireUser } from "../../../../lib/api-auth";
import { adminServices } from "../../../../lib/firebase-admin";
import { enforceRateLimit } from "../../../../lib/rate-limit";
import { recordSuspiciousActivity } from "../../../../lib/security-activity";

export const runtime = "nodejs";

type Search = { category: string; city: string; limit: number };
type Mode = "manual" | "auto" | "configured";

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
    attemptCount: data.attemptCount ?? 0,
    warning: data.warning || undefined,
    error: data.error || undefined,
    startedAt: data.startedAt?.toDate?.().toISOString() || data.startedAt || null,
    finishedAt: data.finishedAt?.toDate?.().toISOString() || data.finishedAt || null,
  };
}

export async function GET(request: NextRequest) {
  try {
    const user = await requireUser(request);
    const { db } = adminServices();
    const jobId = request.nextUrl.searchParams.get("jobId");
    if (jobId) {
      const snapshot = await db.collection("discoveryJobs").doc(jobId).get();
      if (!snapshot.exists || snapshot.get("userId") !== user.uid) {
        return NextResponse.json({ error: "Discovery job was not found." }, { status: 404 });
      }
      return NextResponse.json({ job: jobResponse(snapshot.id, snapshot.data() || {}) });
    }

    const latest = await db.collection("discoveryJobs")
      .where("userId", "==", user.uid)
      .orderBy("createdAt", "desc")
      .limit(1)
      .get();
    return NextResponse.json({
      job: latest.empty ? null : jobResponse(latest.docs[0].id, latest.docs[0].data()),
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Discovery status could not be loaded.";
    return NextResponse.json({ error: message }, { status: 401 });
  }
}

export async function POST(request: NextRequest) {
  try {
    const user = await requireUser(request);
    const rate = enforceRateLimit(`discover:${user.uid}`, 6, 60 * 60 * 1000);
    if (!rate.allowed) {
      const activity = await recordSuspiciousActivity(
        adminServices().db,
        user.uid,
        4,
        "Repeated lead discovery requests",
      );
      if (activity.blocked) {
        return NextResponse.json({ error: "This account is currently blocked." }, { status: 403 });
      }
      return NextResponse.json(
        { error: "Discovery rate limit reached. Try again later." },
        { status: 429, headers: { "Retry-After": String(rate.retryAfter) } },
      );
    }

    const body = await request.json().catch(() => ({})) as {
      category?: string;
      city?: string;
      limit?: number;
      mode?: Mode;
      idempotencyKey?: string;
    };
    const idempotencyKey = body.idempotencyKey || request.headers.get("Idempotency-Key") || "";
    if (!/^[A-Za-z0-9._:-]{8,128}$/.test(idempotencyKey)) {
      return NextResponse.json({ error: "A valid discovery idempotency key is required." }, { status: 400 });
    }
    const mode: Mode = body.mode === "auto" || body.mode === "configured" ? body.mode : "manual";
    let target = Number(body.limit);
    const max = mode === "manual" ? 50 : 1000;
    if (!Number.isInteger(target) || target < 1 || target > max) {
      return NextResponse.json({ error: `Choose between 1 and ${max} leads.` }, { status: 400 });
    }
    if (mode === "manual" && (!body.category?.trim() || !body.city?.trim())) {
      return NextResponse.json({ error: "Enter a business category and city." }, { status: 400 });
    }
    const payloadHash = crypto.createHash("sha256").update(JSON.stringify({
      mode,
      category: body.category?.trim() || "",
      city: body.city?.trim() || "",
      limit: Number(body.limit),
    })).digest("hex");

    const { db } = adminServices();
    const userSnapshot = await db.collection("users").doc(user.uid).get();
    const userData = userSnapshot.data() || {};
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
      target = Math.min(target, dailyLimit - dailyFound);
      if (target < 1) {
        return NextResponse.json({
          error: "Daily auto-lead limit is already reached.",
          code: "AUTOMATION_LIMIT",
        }, { status: 429 });
      }
      const selected = userData.autoLeadRandom
        ? autoSearches[Math.floor(Math.random() * autoSearches.length)]
        : {
          category: String(userData.autoLeadCategory || "dental clinics"),
          city: String(userData.autoLeadCity || "Delhi"),
        };
      searches = [{ ...selected, limit: target }];
    } else if (mode === "auto") {
      searches = autoSearches.map((search) => ({ ...search, limit: Math.min(12, target) }));
    } else {
      searches = [{
        category: body.category!.trim(),
        city: body.city!.trim(),
        limit: target,
      }];
    }

    const id = crypto.createHash("sha256").update(`${user.uid}:${idempotencyKey}`).digest("hex");
    const payload = {
      mode,
      searches,
      target,
      category: mode === "auto"
        ? "Across India"
        : mode === "configured"
          ? (userData.autoLeadRandom ? "Random businesses" : String(userData.autoLeadCategory || "Configured category"))
          : body.category!.trim(),
      city: mode === "auto"
        ? "Multiple cities"
        : mode === "configured"
          ? (userData.autoLeadRandom ? "Random locations" : String(userData.autoLeadCity || "Configured city"))
          : body.city!.trim(),
      dailyLimit,
      automationDay,
    };
    const jobRef = db.collection("discoveryJobs").doc(id);
    const now = new Date();
    const job = await db.runTransaction(async (transaction) => {
      const existing = await transaction.get(jobRef);
      if (existing.exists) {
        if (existing.get("payloadHash") !== payloadHash) {
          return { conflict: true, data: null };
        }
        return { conflict: false, data: jobResponse(existing.id, existing.data() || {}) };
      }

      const queuedJob = {
        id,
        userId: user.uid,
        idempotencyKey,
        payloadHash,
        ...payload,
        status: "queued",
        found: 0,
        saved: 0,
        attemptCount: 0,
        maxAttempts: 5,
        nextAttemptAt: now,
        leaseId: null,
        leaseExpiresAt: null,
        createdAt: now,
        updatedAt: now,
      };
      transaction.create(jobRef, queuedJob);
      return { conflict: false, data: jobResponse(id, queuedJob) };
    });

    if (job.conflict) {
      return NextResponse.json({ error: "Idempotency key was already used for a different discovery request." }, { status: 409 });
    }
    return NextResponse.json({ job: job.data }, { status: 202 });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Discovery job could not be queued.";
    const status = message.includes("authorization token") ? 401 : 500;
    return NextResponse.json({ error: message }, { status });
  }
}
