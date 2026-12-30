import { NextRequest, NextResponse } from "next/server";
import { withApiRoute } from "../../../../lib/api-route";
import { recordWorkspaceDnd, verifyUnsubscribeToken } from "../../../../lib/dnd-store";
import { adminServices } from "../../../../lib/firebase-admin";
import { escapeHtml } from "../../../../lib/html-escape";
import { enforceRateLimit, extractClientIp } from "../../../../lib/rate-limit";

export const runtime = "nodejs";

function htmlPage(title: string, body: string, status = 200) {
  const safeTitle = escapeHtml(title);
  const safeBody = escapeHtml(body);
  return new NextResponse(
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${safeTitle}</title><style>body{font-family:system-ui,-apple-system,sans-serif;background:#f8fafc;color:#0f172a;display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0;padding:24px}.card{background:#fff;border:1px solid #e2e8f0;border-radius:16px;max-width:440px;padding:28px;box-shadow:0 10px 30px rgba(15,23,42,.06)}h1{margin:0 0 10px;font-size:20px}p{margin:0;color:#475569;line-height:1.5}</style></head><body><main class="card"><h1>${safeTitle}</h1><p>${safeBody}</p></main></body></html>`,
    {
      status,
      headers: {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "no-store",
        "X-Robots-Tag": "noindex, nofollow",
      },
    },
  );
}

async function handleGet(request: NextRequest) {
  const ip = extractClientIp(request.headers);
  const rate = enforceRateLimit(`unsub-ip:${ip}`, 30, 60 * 1000);
  if (!rate.allowed) {
    return NextResponse.json(
      { error: "Too many unsubscribe requests." },
      { status: 429, headers: { "Retry-After": String(rate.retryAfter), "Cache-Control": "no-store" } },
    );
  }

  const token = request.nextUrl.searchParams.get("token") || "";
  const verified = verifyUnsubscribeToken(token);
  if (!verified) {
    return htmlPage(
      "Invalid or expired unsubscribe link",
      "This opt-out link could not be verified. Reply STOP to the sender email to unsubscribe.",
      400,
    );
  }

  try {
    const { db } = adminServices();
    await recordWorkspaceDnd({
      db,
      userId: verified.userId,
      email: verified.email,
      leadId: verified.leadId || null,
      reason: "email_unsubscribe_link",
      source: "unsubscribe_link",
    });
  } catch {
    return htmlPage(
      "Unsubscribe service busy",
      "Please retry in a moment or reply STOP to the message.",
      503,
    );
  }

  return htmlPage(
    "You have been unsubscribed",
    `${verified.email} has been added to this sender's Do-Not-Disturb list and will not receive future outreach messages.`,
    200,
  );
}

export const GET = withApiRoute("/api/outreach/unsubscribe", handleGet);
