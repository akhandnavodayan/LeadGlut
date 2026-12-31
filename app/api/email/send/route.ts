import { NextRequest, NextResponse } from "next/server";
import { requireUser } from "../../../../lib/api-auth";
import { adminServices } from "../../../../lib/firebase-admin";
import { enforceRateLimit } from "../../../../lib/rate-limit";
import {
  ClientIntegrationError,
  sendEmailWithClientIntegration,
} from "../../../../lib/client-email";
import { resolveApiError } from "../../../../lib/api-errors";
import { assertFeatureEnabled } from "../../../../lib/feature-flags";
import { loadUserIntegrations } from "../../../../lib/integrations-store";
import {
  MAX_EMAIL_BATCH_SIZE,
  executeBatchItems,
  isValidLeadId,
  parseBatchRequestItems,
  type BatchExecutionItemResult,
} from "../../../../lib/outreach-batch";
import {
  checkLeadOwnershipWithFallback,
  recordOutreachEvent,
} from "../../../../lib/outreach-store";
import { createUnsubscribeToken, isContactDndBlocked } from "../../../../lib/dnd-store";
import { isLeadAssignedToMember, resolveWorkspaceForUser } from "../../../../lib/team-store";
import { withApiRoute } from "../../../../lib/api-route";
import { GenericObjectBodySchema, parseJsonWithSchema } from "../../../../lib/validation-schemas";

export const runtime = "nodejs";

type EmailIntegrationConfig = Awaited<ReturnType<typeof loadUserIntegrations>>["privateEmail"];

type SingleEmailOutcome = {
  sent: true;
  from: string;
  to: string;
  messageId: string | number | null;
  emailStatus: "sent";
  emailedAt: string;
};

type BatchEmailResult = BatchExecutionItemResult & {
  from?: string;
  to?: string;
  emailedAt?: string;
};

const FATAL_EMAIL_CODES = new Set([
  "EMAIL_INTEGRATION_NOT_CONFIGURED",
  "SMTP_AUTH_FAILED",
  "QUOTA_EXCEEDED",
]);

async function sendSingleEmailLead(params: {
  db: ReturnType<typeof adminServices>["db"];
  userId: string;
  config: EmailIntegrationConfig;
  leadId: string;
  rawTo?: string;
  rawSubject?: string;
  rawText?: string;
}): Promise<SingleEmailOutcome> {
  const { db, userId, config, leadId, rawTo, rawSubject, rawText } = params;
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
    throw new ClientIntegrationError(
      "Unlock this lead into Saved leads before sending outreach email.",
      403,
      "LEAD_NOT_PURCHASED",
    );
  }

  const recipient = String(rawTo || savedData?.email || leadData?.email || "").trim();
  const dndCheck = await isContactDndBlocked({
    db,
    userId,
    savedData,
    leadData,
    email: recipient,
  });
  if (dndCheck.blocked) {
    throw new ClientIntegrationError(
      "This contact is on your workspace DND / opt-out list and was skipped safely.",
      409,
      "CONTACT_OPTED_OUT",
    );
  }

  const leadName = String(savedData?.name || leadData?.businessName || leadData?.name || "there").trim();
  const location = String(savedData?.location || leadData?.city || "your area").trim();
  const defaultSubject = `Quick question for ${leadName}`;
  const defaultText = `Hi ${leadName} team,\n\nI came across ${leadName} in ${location} and wanted to reach out regarding how we can help grow your customer inquiries.\n\nBest regards,\n${config?.fromName || config?.fromEmail || "Team"}`;
  const subject = rawSubject?.trim() ? rawSubject.trim() : defaultSubject;
  let text = rawText?.trim() ? rawText.trim() : defaultText;

  let unsubUrl = "";
  try {
    const token = createUnsubscribeToken({ userId, email: recipient, leadId });
    if (token) {
      const origin = (process.env.APP_URL || process.env.NEXT_PUBLIC_APP_URL || "https://leadglut.in").replace(/\/+$/, "");
      unsubUrl = `${origin}/api/outreach/unsubscribe?token=${encodeURIComponent(token)}`;
    }
  } catch {
    unsubUrl = "";
  }
  if (text.includes("{{unsubscribe_url}}")) {
    text = text.replace(/\{\{unsubscribe_url\}\}/g, unsubUrl);
  } else if (unsubUrl && !/unsubscribe/i.test(text)) {
    text = `${text}\n\nTo opt out: ${unsubUrl}`;
  }

  const result = await sendEmailWithClientIntegration({
    config,
    to: recipient,
    subject,
    text,
  });

  const now = new Date();
  const updateFields = {
    emailStatus: "sent",
    emailedAt: now,
    emailSender: result.from,
    updatedAt: now,
  };
  await recordOutreachEvent(db, {
    uid: userId,
    leadId,
    channel: "email",
    status: "sent",
    recipient: result.to,
    provider: "smtp",
    messageId: result.messageId ? String(result.messageId) : null,
    subject,
    text,
    savedFields: updateFields,
    now,
  });

  return {
    sent: true,
    from: result.from,
    to: result.to,
    messageId: result.messageId ?? null,
    emailStatus: "sent",
    emailedAt: now.toISOString(),
  };
}

async function handlePost(request: NextRequest) {
  try {
    const user = await requireUser(request, { allowQuotaFallback: true });
    await assertFeatureEnabled("emailOutreach");
    const rate = enforceRateLimit(`email-send:${user.uid}`, 120, 60 * 60 * 1000);
    if (!rate.allowed) {
      return NextResponse.json(
        { error: "Outreach email limit reached. Try again shortly." },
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
    const integrations = await loadUserIntegrations(db, ownerUid);
    const config = integrations.privateEmail;

    if (Array.isArray(body.items)) {
      if (!config || config.enabled === false) {
        throw new ClientIntegrationError(
          "Configure your client sender email in Settings → Integrations before sending outreach emails.",
          409,
          "EMAIL_INTEGRATION_NOT_CONFIGURED",
        );
      }

      const parsedBatch = parseBatchRequestItems<
        Record<string, unknown>,
        { to?: string; subject?: string; text?: string }
      >({
        rawItems: body.items,
        maxItems: MAX_EMAIL_BATCH_SIZE,
        channelLabel: "Email",
        normalizeItem: (raw) => {
          const leadId = isValidLeadId(raw.leadId) ? raw.leadId.trim() : "";
          if (!leadId) {
            return { ok: false, error: "A valid saved lead is required." };
          }
          return {
            ok: true,
            leadId,
            value: {
              to: typeof raw.to === "string" ? raw.to.trim() : undefined,
              subject: typeof raw.subject === "string" ? raw.subject : undefined,
              text: typeof raw.text === "string" ? raw.text : undefined,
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

      const results = await executeBatchItems<
        { to?: string; subject?: string; text?: string },
        BatchEmailResult
      >({
        parsed: parsedBatch.data,
        concurrency: 3,
        isFatalStop: (item) =>
          item.status === 429 ||
          item.status === 503 ||
          FATAL_EMAIL_CODES.has(item.code || ""),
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
            const outcome = await sendSingleEmailLead({
              db,
              userId: ownerUid,
              config,
              leadId,
              rawTo: value.to,
              rawSubject: value.subject,
              rawText: value.text,
            });
            return {
              leadId,
              ok: true,
              status: 200,
              from: outcome.from,
              to: outcome.to,
              emailedAt: outcome.emailedAt,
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
            const resolved = resolveApiError(error, "Outreach email could not be sent.");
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
          error: "Email dispatch did not return an outcome.",
        }),
      });

      const sentCount = results.filter((item) => item.ok).length;
      const skippedCount = results.filter((item) => !item.ok && item.skipped).length;
      const failedCount = results.filter((item) => !item.ok && !item.skipped).length;
      const firstFailure = results.find((item) => !item.ok);
      const httpStatus = sentCount > 0 ? 200 : (firstFailure?.status || 400);

      return NextResponse.json(
        {
          batch: true,
          requestedCount: results.length,
          sentCount,
          skippedCount,
          failedCount,
          ...(sentCount === 0 && firstFailure?.error ? { error: firstFailure.error } : {}),
          ...(sentCount === 0 && firstFailure?.code ? { code: firstFailure.code } : {}),
          results,
        },
        { status: httpStatus, headers: { "Cache-Control": "no-store" } },
      );
    }

    const leadId = isValidLeadId(body.leadId) ? body.leadId.trim() : "";
    if (!leadId) {
      return NextResponse.json({ error: "A valid saved lead is required." }, { status: 400 });
    }
    if (isTelecaller) {
      const ownership = await checkLeadOwnershipWithFallback(db, ownerUid, leadId);
      if (!isLeadAssignedToMember(ownership.savedData, user.uid, workspace.actorEmail)) {
        return NextResponse.json({ error: "This lead is not assigned to your team seat." }, { status: 403 });
      }
    }

    const outcome = await sendSingleEmailLead({
      db,
      userId: ownerUid,
      config,
      leadId,
      rawTo: typeof body.to === "string" ? body.to : undefined,
      rawSubject: typeof body.subject === "string" ? body.subject : undefined,
      rawText: typeof body.text === "string" ? body.text : undefined,
    });

    return NextResponse.json(outcome, { headers: { "Cache-Control": "no-store" } });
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

export const POST = withApiRoute("/api/email/send", handlePost);
