import { NextRequest, NextResponse } from "next/server";
import { isQuotaExceededError, resolveApiError } from "../../../lib/api-errors";
import { adminServices } from "../../../lib/firebase-admin";
import { tryMongoCollection } from "../../../lib/mongo-client";
import { enforceRateLimit } from "../../../lib/rate-limit";
import { withApiRoute } from "../../../lib/api-route";

async function handlePost(request: NextRequest) {
  const ip = request.headers.get("x-forwarded-for")?.split(",")[0]?.trim()
    || request.headers.get("x-real-ip")
    || "unknown";
  const rate = enforceRateLimit(`contact:${ip}`, 5, 60 * 60 * 1000);
  if (!rate.allowed) {
    return NextResponse.json(
      { error: "Too many messages. Please try again later." },
      { status: 429, headers: { "Retry-After": String(rate.retryAfter), "Cache-Control": "no-store" } },
    );
  }
  try {
    const body = (await request.json().catch(() => null)) as { name?: string; email?: string; subject?: string; message?: string } | null;
    if (!body || typeof body !== "object") {
      return NextResponse.json({ error: "Please complete all fields with a valid email address." }, { status: 400 });
    }
    const name = String(body.name || "").trim().slice(0, 100);
    const email = String(body.email || "").trim().toLowerCase().slice(0, 254);
    const subject = String(body.subject || "").trim().slice(0, 160);
    const message = String(body.message || "").trim().slice(0, 4000);
    if (!name || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || !subject || !message) {
      return NextResponse.json({ error: "Please complete all fields with a valid email address." }, { status: 400 });
    }
    const payload = {
      name,
      email,
      subject,
      message,
      status: "new",
      createdAt: new Date(),
      source: "contact_page",
    };
    const mongoCollection = await tryMongoCollection("contact_messages").catch(() => null);
    let savedToMongo = false;
    if (mongoCollection) {
      await mongoCollection.insertOne({ ...payload }).then(() => {
        savedToMongo = true;
      }).catch(() => {});
    }
    try {
      await adminServices().db.collection("contactMessages").add(payload);
    } catch (firestoreError) {
      if (!savedToMongo || !isQuotaExceededError(firestoreError)) {
        throw firestoreError;
      }
    }
    return NextResponse.json({ sent: true });
  } catch (error) {
    const resolved = resolveApiError(error, "Message could not be sent.", 400);
    return NextResponse.json(
      { error: resolved.error, ...(resolved.code ? { code: resolved.code } : {}) },
      { status: resolved.status },
    );
  }
}

export const POST = withApiRoute("/api/contact", handlePost);
