import { NextRequest, NextResponse } from "next/server";
import { requireUser } from "../../../../lib/api-auth";
import { enforceFirestoreRateLimit } from "../../../../lib/firestore-rate-limit";
import { enforceRateLimit } from "../../../../lib/rate-limit";
import { recordSuspiciousActivity } from "../../../../lib/security-activity";
import { adminServices } from "../../../../lib/firebase-admin";

function whatsappService() {
  const url = process.env.WHATSAPP_SERVER_URL?.trim().replace(/\/+$/, "");
  const apiKey = process.env.WHATSAPP_SERVER_API_KEY;
  if (!url || !apiKey) throw new Error("WhatsApp service is not configured on the server.");
  return { url, apiKey };
}

async function serviceRequest(url: string, apiKey: string, init: RequestInit) {
  let response: Response;
  try {
    response = await fetch(url, {
      ...init,
      headers: {
        "Content-Type": "application/json",
        "x-api-key": apiKey,
        ...init.headers,
      },
      signal: AbortSignal.timeout(10000),
      cache: "no-store",
    });
  } catch {
    throw new Error("WhatsApp worker is temporarily unavailable. The message was not queued.");
  }
  const result = await response.json().catch(() => ({})) as {
    jobId?: string;
    status?: string;
    attemptCount?: number;
    error?: string;
  };
  if (!response.ok) {
    const error = new Error(result.error || "WhatsApp job could not be queued.");
    Object.assign(error, { status: response.status });
    throw error;
  }
  return result;
}

export async function GET(request: NextRequest) {
  try {
    const user = await requireUser(request);
    const rate = await enforceFirestoreRateLimit(adminServices().db, `whatsapp-status:${user.uid}`, 120, 60 * 1000);
    if (!rate.allowed) {
      return NextResponse.json(
        { error: "WhatsApp status request limit reached." },
        { status: 429, headers: { "Retry-After": String(rate.retryAfter) } },
      );
    }
    const jobId = request.nextUrl.searchParams.get("jobId");
    if (!jobId || !/^[a-f\d]{64}$/i.test(jobId)) {
      return NextResponse.json({ error: "A valid WhatsApp jobId is required." }, { status: 400 });
    }
    const { url, apiKey } = whatsappService();
    const result = await serviceRequest(
      `${url}/api/whatsapp/jobs/${encodeURIComponent(jobId)}?userId=${encodeURIComponent(user.uid)}`,
      apiKey,
      { method: "GET" },
    );
    return NextResponse.json(result);
  } catch (error) {
    const message = error instanceof Error ? error.message : "WhatsApp job status could not be loaded.";
    const status = error && typeof error === "object" && "status" in error && typeof error.status === "number"
      ? error.status
      : message.includes("authorization token") ? 401 : 503;
    return NextResponse.json({ error: message }, { status });
  }
}

export async function POST(request: NextRequest) {
  try {
    const user = await requireUser(request);
    const { db } = adminServices();
    const durableRate = await enforceFirestoreRateLimit(db, `whatsapp-send:${user.uid}`, 10, 60 * 1000);
    if (!durableRate.allowed) {
      return NextResponse.json(
        { error: "WhatsApp send rate limit reached. Try again shortly." },
        { status: 429, headers: { "Retry-After": String(durableRate.retryAfter) } },
      );
    }
    const rate = enforceRateLimit(`whatsapp:${user.uid}`, 20, 24 * 60 * 60 * 1000);
    if (!rate.allowed) {
      const activity = await recordSuspiciousActivity(
        db,
        user.uid,
        4,
        "Repeated WhatsApp messaging requests",
      );
      if (activity.blocked) {
        return NextResponse.json({ error: "This account is currently blocked." }, { status: 403 });
      }
      return NextResponse.json(
        { error: "Daily WhatsApp contact limit of 20 leads has been reached." },
        { status: 429, headers: { "Retry-After": String(rate.retryAfter) } },
      );
    }

    const body = await request.json().catch(() => ({})) as {
      message?: string;
      leadId?: string;
      idempotencyKey?: string;
    };
    if (typeof body.message !== "string" || !body.message.trim() || body.message.length > 2000) {
      return NextResponse.json({ error: "A message between 1 and 2,000 characters is required." }, { status: 400 });
    }
    if (typeof body.leadId !== "string" || !body.leadId.trim() || body.leadId.length > 1500 || body.leadId.includes("/")) {
      return NextResponse.json({ error: "A purchased lead is required." }, { status: 400 });
    }
    if (typeof body.idempotencyKey !== "string" || !/^[A-Za-z0-9._:-]{8,128}$/.test(body.idempotencyKey)) {
      return NextResponse.json({ error: "A valid idempotency key is required." }, { status: 400 });
    }

    const { url, apiKey } = whatsappService();
    const result = await serviceRequest(`${url}/api/whatsapp/send`, apiKey, {
      method: "POST",
      body: JSON.stringify({
        userId: user.uid,
        leadId: body.leadId.trim(),
        message: body.message.trim(),
        idempotencyKey: body.idempotencyKey,
      }),
    });
    return NextResponse.json(result, { status: 202 });
  } catch (error) {
    const message = error instanceof Error ? error.message : "WhatsApp job could not be queued.";
    const status = error && typeof error === "object" && "status" in error && typeof error.status === "number"
      ? error.status
      : message.includes("authorization token") ? 401 : 503;
    return NextResponse.json({ error: message }, { status });
  }
}
