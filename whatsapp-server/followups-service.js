"use strict";

const crypto = require("node:crypto");
const { isWithinSendWindow, normalizeOutreachAutomationSettings } = require("../lib/sequence-config");
const { renderOutreachTemplate } = require("../lib/outreach-templates");
const { isOptOutMessageText, recordWorkspaceDnd } = require("../lib/dnd-store");
const { dispatchWorkspaceWebhookEvent } = require("../lib/outbound-webhooks");
const { enqueueGoogleMessagesJob } = require("./google-messages-queue");
const { normalizeSmsPhone } = require("./google-messages-service");

function normalizePhoneTail(raw) {
  const digits = String(raw || "").replace(/\D/g, "");
  if (digits.length >= 10) return digits.slice(-10);
  return digits;
}

async function resolveSenderDigits(message) {
  const rawFrom = String(message?.from || "");
  if (rawFrom.endsWith("@g.us") || rawFrom.includes("status@broadcast")) {
    return "";
  }
  const directDigits = rawFrom.replace(/@.+$/, "").replace(/\D/g, "");
  if (directDigits.length >= 10 && !rawFrom.endsWith("@lid")) {
    return directDigits;
  }
  try {
    const contact = await message.getContact();
    const contactNumber = String(contact?.number || contact?.id?.user || "").replace(/\D/g, "");
    if (contactNumber.length >= 8) return contactNumber;
  } catch {
    // Best-effort contact fallback for LID senders
  }
  return directDigits;
}

async function loadUserAutomationSettingsMongo(mongoDb, uid) {
  if (!mongoDb || !uid) return normalizeOutreachAutomationSettings({});
  const doc = await mongoDb.collection("user_outreach_automation").findOne({ _id: uid }).catch(() => null);
  return normalizeOutreachAutomationSettings(doc?.settings || doc || {});
}

async function isUserOutreachBlockedNow(mongoDb, uid, now = new Date()) {
  const settings = await loadUserAutomationSettingsMongo(mongoDb, uid);
  if (settings.pauseAllOutreach) {
    return { blocked: true, reason: "paused", settings };
  }
  if (!isWithinSendWindow(settings, now)) {
    return { blocked: true, reason: "outside_send_window", settings };
  }
  return { blocked: false, reason: null, settings };
}

async function loadBlockedOutreachUserIds(mongoDb, now = new Date()) {
  if (!mongoDb) return new Set();
  const docs = await mongoDb
    .collection("user_outreach_automation")
    .find({ $or: [{ pauseAllOutreach: true }, { respectSendWindow: true }] })
    .limit(500)
    .toArray()
    .catch(() => []);
  const blocked = new Set();
  for (const doc of docs) {
    const settings = normalizeOutreachAutomationSettings(doc?.settings || doc);
    if (settings.pauseAllOutreach || !isWithinSendWindow(settings, now)) {
      if (doc.uid || doc._id) blocked.add(String(doc.uid || doc._id));
    }
  }
  return blocked;
}

async function recordIncomingWhatsAppReply(mongoDb, db, uid, message, now = new Date()) {
  if (!mongoDb || !uid || !message || message.fromMe || message.isStatus) {
    return { matchedCount: 0 };
  }
  const fromDigits = await resolveSenderDigits(message);
  const tail = normalizePhoneTail(fromDigits);
  if (!tail || tail.length < 8) {
    return { matchedCount: 0 };
  }

  const bodyText = String(message.body || "").replace(/\s+/g, " ").trim();
  const replyPreview = bodyText
    ? bodyText.slice(0, 240)
    : (message.hasMedia ? "[Media message received]" : "[Reply received]");

  const savedCol = mongoDb.collection("saved_leads");
  const candidates = await savedCol
    .find({ userId: uid, savedDeletedAt: { $exists: false } })
    .project({ _id: 1, leadId: 1, id: 1, phone: 1, crmStage: 1, name: 1 })
    .limit(1000)
    .toArray()
    .catch(() => []);

  const matchedLeads = candidates.filter((lead) => {
    const leadTail = normalizePhoneTail(lead.phone);
    return leadTail && leadTail === tail;
  });

  if (matchedLeads.length === 0) {
    return { matchedCount: 0 };
  }

  const matchedLeadIds = matchedLeads.map((item) => String(item.leadId || item.id || ""));
  const optedOut = isOptOutMessageText(bodyText);
  const seqCol = mongoDb.collection("outreach_sequences");
  const repliesCol = mongoDb.collection("outreach_replies");

  for (const lead of matchedLeads) {
    const leadId = String(lead.leadId || lead.id || "");
    const upgradeStage = !lead.crmStage || lead.crmStage === "new" || lead.crmStage === "contacted";
    await savedCol.updateOne(
      { _id: `${uid}:${leadId}` },
      {
        $set: {
          whatsappReplied: true,
          whatsappRepliedAt: now,
          lastReplyText: replyPreview,
          lastReplyAt: now,
          unreadReply: true,
          ...(optedOut
            ? {
                crmStage: "not_interested",
                dndBlocked: true,
                dndReason: "whatsapp_reply_opt_out",
                dndOptedOutAt: now,
              }
            : upgradeStage
              ? { crmStage: "replied" }
              : {}),
          updatedAt: now,
        },
      },
    ).catch(() => undefined);

    if (optedOut) {
      await recordWorkspaceDnd({
        mongoDb,
        db,
        userId: uid,
        phone: `+${fromDigits}`,
        leadId,
        reason: "whatsapp_reply_opt_out",
        source: "whatsapp_reply",
        now,
      }).catch(() => undefined);
    }

    await repliesCol.insertOne({
      userId: uid,
      leadId,
      leadName: lead.name || null,
      channel: "whatsapp",
      fromPhone: `+${fromDigits}`,
      text: replyPreview,
      optedOut,
      receivedAt: now,
      createdAt: now,
    }).catch(() => undefined);

    if (db) {
      void db.collection("users").doc(uid).collection("savedLeads").doc(leadId).set({
        whatsappReplied: true,
        whatsappRepliedAt: now,
        lastReplyText: replyPreview,
        lastReplyAt: now,
        unreadReply: true,
        ...(optedOut
          ? {
              crmStage: "not_interested",
              dndBlocked: true,
              dndReason: "whatsapp_reply_opt_out",
              dndOptedOutAt: now,
            }
          : upgradeStage
            ? { crmStage: "replied" }
            : {}),
        updatedAt: now,
      }, { merge: true }).catch(() => undefined);
    }
  }

  await seqCol.updateMany(
    { userId: uid, leadId: { $in: matchedLeadIds }, status: "active" },
    {
      $set: {
        status: optedOut ? "opted_out_stopped" : "replied_stopped",
        stoppedReason: optedOut ? "whatsapp_opt_out" : "whatsapp_reply",
        updatedAt: now,
      },
    },
  ).catch(() => undefined);

  void dispatchWorkspaceWebhookEvent({
    mongoDb,
    db,
    userId: uid,
    event: optedOut ? "contact.opted_out" : "lead.replied",
    payload: {
      channel: "whatsapp",
      fromPhone: `+${fromDigits}`,
      leadIds: matchedLeadIds,
      preview: replyPreview,
      optedOut,
    },
  }).catch(() => undefined);

  return { matchedCount: matchedLeads.length, matchedLeadIds, optedOut };
}

async function enrollLeadInOutreachSequence(mongoDb, { userId, leadId, channel = "whatsapp", now = new Date() }) {
  if (!mongoDb || !userId || !leadId) return { enrolled: false };
  const settings = await loadUserAutomationSettingsMongo(mongoDb, userId);
  if (!settings.autoSequenceEnabled) {
    return { enrolled: false, reason: "sequence_disabled" };
  }
  const savedLead = await mongoDb.collection("saved_leads").findOne({ _id: `${userId}:${leadId}` }).catch(() => null);
  if (!savedLead || savedLead.savedDeletedAt || savedLead.whatsappReplied) {
    return { enrolled: false };
  }
  if (savedLead.crmStage === "won" || savedLead.crmStage === "not_interested") {
    return { enrolled: false };
  }

  const nextRunAt = new Date(now.getTime() + settings.step2DelayDays * 24 * 60 * 60 * 1000);
  await mongoDb.collection("outreach_sequences").updateOne(
    { _id: `${userId}:${leadId}` },
    {
      $setOnInsert: {
        userId,
        leadId,
        initialChannel: channel,
        currentStep: 2,
        status: "active",
        nextRunAt,
        enrolledAt: now,
        createdAt: now,
      },
      $set: { updatedAt: now },
    },
    { upsert: true },
  );
  return { enrolled: true, nextRunAt: nextRunAt.toISOString() };
}

async function triggerSmartChannelFallback(mongoDb, job, now = new Date()) {
  if (!mongoDb || !job?.userId || !job?.leadId) return { triggered: false };
  const settings = await loadUserAutomationSettingsMongo(mongoDb, job.userId);
  if (!settings.smartFallbackEnabled) {
    return { triggered: false, reason: "fallback_disabled" };
  }

  const savedLead = await mongoDb.collection("saved_leads").findOne({ _id: `${job.userId}:${job.leadId}` }).catch(() => null);
  if (!savedLead || savedLead.savedDeletedAt) {
    return { triggered: false };
  }

  let queuedSms = false;
  let queuedEmail = false;

  if (
    (settings.fallbackChannel === "sms" || settings.fallbackChannel === "both") &&
    !savedLead.smsSentAt &&
    !savedLead.smsInProgress
  ) {
    const cleanTo = normalizeSmsPhone(savedLead.phone || "");
    if (cleanTo) {
      const renderedText = renderOutreachTemplate(settings.step2Template, savedLead) ||
        `Namaste ${savedLead.name || "ji"}, please check our message regarding ${savedLead.location || "your business"}.`;
      const idempotencyKey = crypto
        .createHash("sha256")
        .update(`fallback_sms:${job.userId}:${job.leadId}:${job.id}`)
        .digest("hex")
        .slice(0, 48);
      try {
        await enqueueGoogleMessagesJob(mongoDb, {
          userId: job.userId,
          leadId: job.leadId,
          to: cleanTo,
          message: renderedText.slice(0, 1600),
          idempotencyKey,
          now,
        });
        queuedSms = true;
      } catch {
        // SMS might not be connected or daily limit reached
      }
    }
  }

  if (
    !queuedSms &&
    (settings.fallbackChannel === "email" || settings.fallbackChannel === "both") &&
    savedLead.email &&
    !savedLead.emailedAt
  ) {
    await mongoDb.collection("outreach_followup_jobs").updateOne(
      { _id: `fb_email:${job.userId}:${job.leadId}:${job.id}` },
      {
        $setOnInsert: {
          userId: job.userId,
          leadId: job.leadId,
          channel: "email",
          reason: "whatsapp_fallback",
          subject: renderOutreachTemplate(settings.step3Subject, savedLead),
          body: renderOutreachTemplate(settings.step3Template, savedLead),
          status: "queued",
          dueAt: now,
          createdAt: now,
        },
        $set: { updatedAt: now },
      },
      { upsert: true },
    ).catch(() => undefined);
    queuedEmail = true;
  }

  return { triggered: queuedSms || queuedEmail, queuedSms, queuedEmail };
}

async function processDueOutreachSequences(mongoDb, { nextInternalUrl, apiKey, now = new Date() } = {}) {
  if (!mongoDb) return { processed: 0 };
  const seqCol = mongoDb.collection("outreach_sequences");
  const followupCol = mongoDb.collection("outreach_followup_jobs");
  let processed = 0;

  // 1. Advance active multi-day sequences whose nextRunAt <= now
  const dueSequences = await seqCol
    .find({ status: "active", nextRunAt: { $lte: now } })
    .limit(20)
    .toArray()
    .catch(() => []);

  for (const seq of dueSequences) {
    const blocked = await isUserOutreachBlockedNow(mongoDb, seq.userId, now);
    if (blocked.blocked) continue;
    const { settings } = blocked;
    const savedLead = await mongoDb.collection("saved_leads").findOne({ _id: `${seq.userId}:${seq.leadId}` }).catch(() => null);
    if (
      !savedLead ||
      savedLead.savedDeletedAt ||
      savedLead.whatsappReplied ||
      savedLead.crmStage === "won" ||
      savedLead.crmStage === "not_interested"
    ) {
      await seqCol.updateOne(
        { _id: seq._id },
        { $set: { status: "stopped", stoppedReason: "completed_or_replied", updatedAt: now } },
      ).catch(() => undefined);
      continue;
    }

    if (seq.currentStep === 2) {
      if (settings.step2Channel === "sms" && savedLead.phone && !savedLead.smsSentAt && !savedLead.smsInProgress) {
        const to = normalizeSmsPhone(savedLead.phone);
        if (to) {
          const text = renderOutreachTemplate(settings.step2Template, savedLead);
          await enqueueGoogleMessagesJob(mongoDb, {
            userId: seq.userId,
            leadId: seq.leadId,
            to,
            message: text.slice(0, 1600),
            idempotencyKey: `seq2_${seq.userId}_${seq.leadId}`.replace(/[^A-Za-z0-9._:-]/g, "_").slice(0, 64),
            now,
          }).catch(() => undefined);
          processed += 1;
        }
      } else if (settings.step2Channel === "email" && savedLead.email && !savedLead.emailedAt) {
        await followupCol.updateOne(
          { _id: `seq2_email:${seq.userId}:${seq.leadId}` },
          {
            $setOnInsert: {
              userId: seq.userId,
              leadId: seq.leadId,
              channel: "email",
              reason: "sequence_step_2",
              subject: renderOutreachTemplate(settings.step3Subject, savedLead),
              body: renderOutreachTemplate(settings.step2Template, savedLead),
              status: "queued",
              dueAt: now,
              createdAt: now,
            },
            $set: { updatedAt: now },
          },
          { upsert: true },
        ).catch(() => undefined);
      }

      const step3Due = new Date(now.getTime() + Math.max(1, settings.step3DelayDays - settings.step2DelayDays) * 24 * 60 * 60 * 1000);
      await seqCol.updateOne(
        { _id: seq._id },
        { $set: { currentStep: 3, nextRunAt: step3Due, lastStepAt: now, updatedAt: now } },
      ).catch(() => undefined);
    } else if (seq.currentStep >= 3) {
      if (savedLead.email && !savedLead.emailedAt) {
        await followupCol.updateOne(
          { _id: `seq3_email:${seq.userId}:${seq.leadId}` },
          {
            $setOnInsert: {
              userId: seq.userId,
              leadId: seq.leadId,
              channel: "email",
              reason: "sequence_step_3",
              subject: renderOutreachTemplate(settings.step3Subject, savedLead),
              body: renderOutreachTemplate(settings.step3Template, savedLead),
              status: "queued",
              dueAt: now,
              createdAt: now,
            },
            $set: { updatedAt: now },
          },
          { upsert: true },
        ).catch(() => undefined);
      }
      await seqCol.updateOne(
        { _id: seq._id },
        { $set: { status: "completed", finishedAt: now, updatedAt: now } },
      ).catch(() => undefined);
    }
  }

  // 2. Dispatch queued email follow-up / fallback tasks via internal Next.js dispatcher
  if (nextInternalUrl && apiKey) {
    const emailTasks = await followupCol
      .find({ status: "queued", channel: "email", dueAt: { $lte: now } })
      .limit(10)
      .toArray()
      .catch(() => []);

    for (const task of emailTasks) {
      const blocked = await isUserOutreachBlockedNow(mongoDb, task.userId, now);
      if (blocked.blocked) continue;
      try {
        const res = await fetch(`${nextInternalUrl.replace(/\/+$/, "")}/api/sequences`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "x-worker-api-key": apiKey,
          },
          body: JSON.stringify({
            action: "dispatch_followup_email",
            userId: task.userId,
            leadId: task.leadId,
            subject: task.subject,
            body: task.body,
          }),
          signal: AbortSignal.timeout(15_000),
        });
        if (res.ok) {
          await followupCol.updateOne(
            { _id: task._id },
            { $set: { status: "complete", sentAt: new Date(), updatedAt: new Date() } },
          ).catch(() => undefined);
          processed += 1;
        } else {
          const payload = await res.json().catch(() => ({}));
          await followupCol.updateOne(
            { _id: task._id },
            { $set: { status: "failed", error: payload.error || "Email dispatch failed.", updatedAt: new Date() } },
          ).catch(() => undefined);
        }
      } catch (err) {
        await followupCol.updateOne(
          { _id: task._id },
          { $set: { status: "failed", error: err?.message || "Email dispatch failed.", updatedAt: new Date() } },
        ).catch(() => undefined);
      }
    }
  }

  return { processed };
}

module.exports = {
  enrollLeadInOutreachSequence,
  isUserOutreachBlockedNow,
  loadBlockedOutreachUserIds,
  loadUserAutomationSettingsMongo,
  processDueOutreachSequences,
  recordIncomingWhatsAppReply,
  triggerSmartChannelFallback,
};
