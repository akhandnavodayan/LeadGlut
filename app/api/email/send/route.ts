import { NextRequest, NextResponse } from "next/server";
import { requireUser } from "../../../../lib/api-auth";
import { adminServices } from "../../../../lib/firebase-admin";
import { enforceRateLimit } from "../../../../lib/rate-limit";
import {
  ClientIntegrationError,
  sendEmailWithClientIntegration,
} from "../../../../lib/client-email";
import { resolveApiError } from "../../../../lib/api-errors";
import { loadUserIntegrations } from "../../../../lib/integrations-store";
import {
  checkLeadOwnershipWithFallback,
  recordOutreachEvent,
} from "../../../../lib/outreach-store";

export const runtime = "nodejs";

export async function POST(request: NextRequest) {
  try {
    const user = await requireUser(request, { allowQuotaFallback: true });
    const rate = enforceRateLimit(`email-send:${user.uid}`, 60, 60 * 60 * 1000);
    if (!rate.allowed) {
      return NextResponse.json(
        { error: "Outreach email limit reached. Try again shortly." },
        { status: 429, headers: { "Retry-After": String(rate.retryAfter), "Cache-Control": "no-store" } },
      );
    }

    const body = await request.json().catch(() => ({})) as {
      leadId?: string;
      to?: string;
      subject?: string;
      text?: string;
    };
    const leadId = typeof body.leadId === "string" ? body.leadId.trim() : "";
    if (!leadId || leadId.length > 1500 || leadId.includes("/")) {
      return NextResponse.json({ error: "A valid saved lead is required." }, { status: 400 });
    }

    const { db } = adminServices();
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
      return NextResponse.json({ error: "Unlock this lead into Saved leads before sending outreach email." }, { status: 403 });
    }

    const config = integrations.privateEmail;
    const recipient = String(body.to || savedData?.email || leadData?.email || "").trim();
    const leadName = String(savedData?.name || leadData?.businessName || leadData?.name || "there").trim();
    const location = String(savedData?.location || leadData?.city || "your area").trim();
    const defaultSubject = `Quick question for ${leadName}`;
    const defaultText = `Hi ${leadName} team,\n\nI came across ${leadName} in ${location} and wanted to reach out regarding how we can help grow your customer inquiries.\n\nBest regards,\n${config?.fromName || config?.fromEmail || "Team"}`;

    const result = await sendEmailWithClientIntegration({
      config,
      to: recipient,
      subject: body.subject || defaultSubject,
      text: body.text || defaultText,
    });

    const now = new Date();
    const updateFields = {
      emailStatus: "sent",
      emailedAt: now,
      emailSender: result.from,
      updatedAt: now,
    };
    await recordOutreachEvent(db, {
      uid: user.uid,
      leadId,
      channel: "email",
      status: "sent",
      recipient: result.to,
      provider: "smtp",
      messageId: result.messageId ? String(result.messageId) : null,
      subject: body.subject || defaultSubject,
      savedFields: updateFields,
      now,
    });

    return NextResponse.json(
      {
        sent: true,
        from: result.from,
        to: result.to,
        messageId: result.messageId,
        emailStatus: "sent",
        emailedAt: now.toISOString(),
      },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    if (error instanceof ClientIntegrationError) {
      return NextResponse.json(
        { error: error.message, code: error.code },
        { status: error.status, headers: { "Cache-Control": "no-store" } },
      );
    }
    const resolved = resolveApiError(error, "Outreach email could not be sent.");
    return NextResponse.json(
      { error: resolved.error, ...(resolved.code ? { code: resolved.code } : {}) },
      { status: resolved.status, headers: { "Cache-Control": "no-store" } },
    );
  }
}
