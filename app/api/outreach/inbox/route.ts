import { NextRequest, NextResponse } from "next/server";
import { requireUser } from "../../../../lib/api-auth";
import { isFirestoreQuotaOpen, resolveApiError } from "../../../../lib/api-errors";
import { withApiRoute } from "../../../../lib/api-route";
import { adminServices } from "../../../../lib/firebase-admin";
import { normalizeCallOutcome, normalizeCrmStage, normalizeFollowUpIso, sanitizeCrmNotes } from "../../../../lib/lead-crm";
import { isMongoConfigured, tryMongoCollection } from "../../../../lib/mongo-client";
import { checkLeadOwnershipWithFallback, recordOutreachEvent } from "../../../../lib/outreach-store";
import { enforceRateLimit } from "../../../../lib/rate-limit";
import { isLeadAssignedToMember, resolveWorkspaceForUser } from "../../../../lib/team-store";
import { invalidateCachePrefix } from "../../../../lib/ttl-cache";
import { OutreachInboxPostSchema, parseJsonWithSchema } from "../../../../lib/validation-schemas";

export const runtime = "nodejs";

type InboxMessageItem = {
  id: string;
  direction: "outbound" | "inbound" | "call";
  channel: string;
  status: string;
  text: string;
  subject?: string | null;
  outcome?: string | null;
  timestamp: string;
};

async function handleGet(request: NextRequest) {
  try {
    const user = await requireUser(request, { allowQuotaFallback: true });
    const rate = enforceRateLimit(`inbox-read:${user.uid}`, 120, 60 * 1000);
    if (!rate.allowed) {
      return NextResponse.json(
        { error: "Too many inbox requests." },
        { status: 429, headers: { "Retry-After": String(rate.retryAfter), "Cache-Control": "no-store" } },
      );
    }

    const { db } = adminServices();
    const workspace = await resolveWorkspaceForUser(db, user);
    const ownerUid = workspace.workspaceOwnerUid;
    const isTelecaller = workspace.isSubAccount && workspace.role === "telecaller";
    const leadId = request.nextUrl.searchParams.get("leadId")?.trim() || "";

    if (!leadId) {
      if (isMongoConfigured()) {
        const [repliesCol, savedCol] = await Promise.all([
          tryMongoCollection<Record<string, unknown>>("outreach_replies"),
          isTelecaller ? tryMongoCollection<Record<string, unknown>>("saved_leads") : Promise.resolve(null),
        ]);
        let filter: Record<string, unknown> = { userId: ownerUid };
        if (isTelecaller) {
          if (!savedCol) {
            return NextResponse.json({ replies: [] }, { headers: { "Cache-Control": "no-store" } });
          }
          const orAssign: Array<Record<string, unknown>> = [{ assignedToUid: user.uid }];
          if (workspace.actorEmail) orAssign.push({ assignedToEmail: workspace.actorEmail });
          const assignedDocs = await savedCol
            .find({ userId: ownerUid, $or: orAssign } as never, { projection: { leadId: 1, id: 1 } } as never)
            .limit(500)
            .toArray()
            .catch(() => []);
          const allowedLeadIds = assignedDocs
            .map((d) => String(d.leadId || d.id || "").trim())
            .filter(Boolean);
          if (allowedLeadIds.length === 0) {
            return NextResponse.json({ replies: [] }, { headers: { "Cache-Control": "no-store" } });
          }
          filter = { userId: ownerUid, leadId: { $in: allowedLeadIds } };
        }
        const docs = repliesCol
          ? await repliesCol
              .find(filter as never)
              .sort({ receivedAt: -1 })
              .limit(30)
              .toArray()
              .catch(() => [])
          : [];
        return NextResponse.json(
          {
            replies: docs.map((doc) => ({
              id: String(doc._id || ""),
              leadId: String(doc.leadId || ""),
              leadName: typeof doc.leadName === "string" ? doc.leadName : null,
              channel: String(doc.channel || "whatsapp"),
              fromPhone: typeof doc.fromPhone === "string" ? doc.fromPhone : null,
              text: String(doc.text || ""),
              optedOut: Boolean(doc.optedOut),
              receivedAt: doc.receivedAt ? new Date(doc.receivedAt as string | Date).toISOString() : null,
            })),
          },
          { headers: { "Cache-Control": "no-store" } },
        );
      }
      return NextResponse.json({ replies: [] }, { headers: { "Cache-Control": "no-store" } });
    }

    const ownership = await checkLeadOwnershipWithFallback(db, ownerUid, leadId);
    if (!ownership.owned) {
      return NextResponse.json({ error: "Lead not found in workspace." }, { status: 403 });
    }
    if (isTelecaller && !isLeadAssignedToMember(ownership.savedData, user.uid, workspace.actorEmail)) {
      return NextResponse.json({ error: "This lead is not assigned to your team seat." }, { status: 403 });
    }

    const messages: InboxMessageItem[] = [];
    if (isMongoConfigured()) {
      const [historyCol, repliesCol] = await Promise.all([
        tryMongoCollection<Record<string, unknown>>("outreach_history"),
        tryMongoCollection<Record<string, unknown>>("outreach_replies"),
      ]);
      const [outboundDocs, inboundDocs] = await Promise.all([
        historyCol
          ? historyCol.find({ userId: ownerUid, leadId } as never).sort({ createdAt: -1 }).limit(40).toArray().catch(() => [])
          : Promise.resolve([]),
        repliesCol
          ? repliesCol.find({ userId: ownerUid, leadId } as never).sort({ receivedAt: -1 }).limit(40).toArray().catch(() => [])
          : Promise.resolve([]),
      ]);

      for (const doc of outboundDocs) {
        const channel = String(doc.channel || "whatsapp");
        const ts = doc.sentAt || doc.createdAt;
        messages.push({
          id: `out_${String(doc._id || messages.length)}`,
          direction: channel === "call" ? "call" : "outbound",
          channel,
          status: String(doc.status || "sent"),
          text: typeof doc.text === "string" && doc.text.trim()
            ? doc.text.trim()
            : channel === "call"
              ? `Call outcome: ${doc.outcome || doc.status || "logged"}`
              : `${channel.toUpperCase()} message (${doc.status || "sent"})`,
          subject: typeof doc.subject === "string" ? doc.subject : null,
          outcome: typeof doc.outcome === "string" ? doc.outcome : null,
          timestamp: ts ? new Date(ts as string | Date).toISOString() : new Date().toISOString(),
        });
      }
      for (const doc of inboundDocs) {
        const ts = doc.receivedAt || doc.createdAt;
        messages.push({
          id: `in_${String(doc._id || messages.length)}`,
          direction: "inbound",
          channel: String(doc.channel || "whatsapp"),
          status: doc.optedOut ? "opted_out" : "received",
          text: String(doc.text || "[Reply received]"),
          timestamp: ts ? new Date(ts as string | Date).toISOString() : new Date().toISOString(),
        });
      }
    }

    // Include latest reply snapshot from saved lead if reply list was empty (e.g. Firestore-only mode)
    const saved = ownership.savedData || {};
    if (messages.every((m) => m.direction !== "inbound") && saved.lastReplyText) {
      messages.push({
        id: `snap_in_${leadId}`,
        direction: "inbound",
        channel: "whatsapp",
        status: "received",
        text: String(saved.lastReplyText),
        timestamp: saved.lastReplyAt
          ? new Date(saved.lastReplyAt as string | Date).toISOString()
          : new Date().toISOString(),
      });
    }

    messages.sort((a, b) => new Date(a.timestamp).getTime() - new Date(b.timestamp).getTime());

    return NextResponse.json(
      {
        leadId,
        unreadReply: Boolean(saved.unreadReply),
        lastCallOutcome: saved.lastCallOutcome || null,
        callCount: Number(saved.callCount || 0),
        messages,
      },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    const resolved = resolveApiError(error, "Could not load outreach inbox.", 500);
    return NextResponse.json(
      { error: resolved.error, ...(resolved.code ? { code: resolved.code } : {}) },
      { status: resolved.status, headers: { "Cache-Control": "no-store" } },
    );
  }
}

async function handlePost(request: NextRequest) {
  try {
    const user = await requireUser(request, { allowQuotaFallback: true });
    const rate = enforceRateLimit(`inbox-write:${user.uid}`, 90, 60 * 1000);
    if (!rate.allowed) {
      return NextResponse.json(
        { error: "Too many inbox actions right now." },
        { status: 429, headers: { "Retry-After": String(rate.retryAfter), "Cache-Control": "no-store" } },
      );
    }

    const parsed = await parseJsonWithSchema(request, OutreachInboxPostSchema);
    if (!parsed.ok) return parsed.response;

    const { db } = adminServices();
    const workspace = await resolveWorkspaceForUser(db, user);
    const ownerUid = workspace.workspaceOwnerUid;
    const isTelecaller = workspace.isSubAccount && workspace.role === "telecaller";
    const { action, leadId, outcome, notes, followUpAt, crmStage } = parsed.data;

    const ownership = await checkLeadOwnershipWithFallback(db, ownerUid, leadId);
    if (!ownership.owned) {
      return NextResponse.json({ error: "Lead not found in workspace." }, { status: 403 });
    }
    if (isTelecaller && !isLeadAssignedToMember(ownership.savedData, user.uid, workspace.actorEmail)) {
      return NextResponse.json({ error: "This lead is not assigned to your team seat." }, { status: 403 });
    }

    const now = new Date();
    if (action === "mark_read") {
      if (isMongoConfigured()) {
        const savedCol = await tryMongoCollection("saved_leads");
        if (savedCol) {
          await savedCol
            .updateOne(
              { _id: `${ownerUid}:${leadId}`, userId: ownerUid } as never,
              { $set: { unreadReply: false, updatedAt: now } } as never,
            )
            .catch(() => undefined);
        }
      }
      if (!isFirestoreQuotaOpen()) {
        await db
          .collection("users")
          .doc(ownerUid)
          .collection("savedLeads")
          .doc(leadId)
          .set({ unreadReply: false, updatedAt: now }, { merge: true })
          .catch(() => undefined);
      }
      invalidateCachePrefix(`leads:saved:${ownerUid}`);
      return NextResponse.json({ ok: true, unreadReply: false }, { headers: { "Cache-Control": "no-store" } });
    }

    const normalizedOutcome = normalizeCallOutcome(outcome || "connected");
    if (!normalizedOutcome) {
      return NextResponse.json({ error: "Invalid call outcome." }, { status: 400 });
    }
    const cleanNote = sanitizeCrmNotes(notes);
    const existingNotes = String(ownership.savedData?.crmNotes || "").trim();
    const callStamp = now.toLocaleDateString("en-IN", { day: "numeric", month: "short" });
    const appendedNote = cleanNote
      ? [existingNotes, `[${callStamp} · Call: ${normalizedOutcome}] ${cleanNote}`].filter(Boolean).join("\n")
      : existingNotes;
    const nextCallCount = Number(ownership.savedData?.callCount || 0) + 1;
    const resolvedStage = crmStage
      ? normalizeCrmStage(crmStage)
      : normalizedOutcome === "won"
        ? "won"
        : normalizedOutcome === "callback"
          ? "followup"
          : undefined;
    const cleanFollowUp = followUpAt !== undefined ? normalizeFollowUpIso(followUpAt) : undefined;

    await recordOutreachEvent(db, {
      uid: ownerUid,
      leadId,
      channel: "call",
      status: normalizedOutcome,
      outcome: normalizedOutcome,
      text: cleanNote || `Logged call: ${normalizedOutcome}`,
      savedFields: {
        lastCallOutcome: normalizedOutcome,
        lastCallAt: now,
        callCount: nextCallCount,
        unreadReply: false,
        ...(cleanNote ? { crmNotes: appendedNote } : {}),
        ...(resolvedStage ? { crmStage: resolvedStage } : {}),
        ...(cleanFollowUp !== undefined ? { followUpAt: cleanFollowUp } : {}),
      },
      now,
    });

    return NextResponse.json(
      {
        ok: true,
        lastCallOutcome: normalizedOutcome,
        callCount: nextCallCount,
        lastCallAt: now.toISOString(),
        ...(resolvedStage ? { crmStage: resolvedStage } : {}),
        ...(cleanNote ? { crmNotes: appendedNote } : {}),
      },
      { status: 201, headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    const resolved = resolveApiError(error, "Inbox action could not be completed.", 500);
    return NextResponse.json(
      { error: resolved.error, ...(resolved.code ? { code: resolved.code } : {}) },
      { status: resolved.status, headers: { "Cache-Control": "no-store" } },
    );
  }
}

export const GET = withApiRoute("/api/outreach/inbox", handleGet);
export const POST = withApiRoute("/api/outreach/inbox", handlePost);
