"use strict";

const crypto = require("node:crypto");
const { enqueueDeadLetterJob } = require("../lib/dead-letter-queue");
const { computeBackoffWithJitter } = require("../lib/retry");
const { computeChannelWarmupLimit } = require("../lib/warmup-pacing");
const { DAILY_GOOGLE_MESSAGES_LIMIT } = require("./google-messages-service");

const MAX_ATTEMPTS = 3;
const DEFAULT_SMS_DELAY_MS = 12_000;
const MAX_ACTIVE_SMS_JOBS_PER_USER = Math.max(10, Number(process.env.SMS_MAX_QUEUED_PER_USER || 100));

function asDate(value) {
  if (value?.toDate) return value.toDate();
  return value instanceof Date ? value : value ? new Date(value) : null;
}

function googleMessagesJobId(uid, idempotencyKey) {
  return crypto.createHash("sha256").update(`gm:${uid}:${idempotencyKey}`).digest("hex");
}

function resolveSmsDelayMs(env = process.env) {
  const raw = Number(env.GOOGLE_MESSAGES_DELAY_MS ?? DEFAULT_SMS_DELAY_MS);
  return Number.isFinite(raw) && raw >= 0 ? raw : DEFAULT_SMS_DELAY_MS;
}

function queueError(message, status, code) {
  const error = new Error(message);
  error.status = status;
  if (code) error.code = code;
  return error;
}

async function getGoogleMessagesSummaryMongo(mongoDb, uid, now = new Date(), dailyLimit = DAILY_GOOGLE_MESSAGES_LIMIT) {
  const day = now.toISOString().slice(0, 10);
  const [account, sessionDoc, queuedCount] = await Promise.all([
    mongoDb.collection("wallet_accounts").findOne({ _id: uid }).catch(() => null),
    mongoDb.collection("google_messages_sessions").findOne({ _id: uid }).catch(() => null),
    mongoDb.collection("google_messages_jobs").countDocuments({
      userId: uid,
      status: { $in: ["queued", "running", "retrying", "sending"] },
    }).catch(() => 0),
  ]);
  const usedToday = account?.smsDay === day ? Number(account.smsCount ?? 0) : 0;
  const nextSmsAt = asDate(account?.nextGoogleMessagesAt)?.toISOString() || null;
  const warmup = computeChannelWarmupLimit({
    channel: "sms",
    linkedAt: sessionDoc?.linkedAt || null,
    warmupEnabled: sessionDoc?.warmupBypass !== true,
    fullLimit: dailyLimit,
    now,
  });
  return {
    linked: Boolean(sessionDoc?.linked),
    phoneLabel: sessionDoc?.phoneLabel || null,
    dailyLimit: warmup.effectiveLimit,
    fullDailyLimit: dailyLimit,
    usedToday,
    remainingToday: Math.max(0, warmup.effectiveLimit - usedToday),
    warmupActive: warmup.active,
    warmupLabel: warmup.stageLabel,
    warmupBypass: Boolean(sessionDoc?.warmupBypass),
    queuedCount,
    nextSmsAt,
  };
}

async function enqueueGoogleMessagesJob(
  mongoDb,
  {
    userId,
    leadId,
    to,
    message,
    idempotencyKey,
    now = new Date(),
    dailyLimit = DAILY_GOOGLE_MESSAGES_LIMIT,
  },
) {
  if (!mongoDb) {
    throw queueError("Database is temporarily unavailable for Google Messages SMS.", 503, "MONGODB_UNAVAILABLE");
  }

  const jobsCol = mongoDb.collection("google_messages_jobs");
  const walletCol = mongoDb.collection("wallet_accounts");
  const savedCol = mongoDb.collection("saved_leads");
  const leadsCol = mongoDb.collection("leads");
  const sessionsCol = mongoDb.collection("google_messages_sessions");

  const jobId = googleMessagesJobId(userId, idempotencyKey);
  const cleanLeadId = String(leadId || "").trim();
  const cleanMessage = String(message || "").trim();
  const cleanTo = String(to || "").trim();
  const payloadHash = crypto.createHash("sha256").update(`${cleanLeadId}\n${cleanTo}\n${cleanMessage}`).digest("hex");
  const day = now.toISOString().slice(0, 10);

  const [existingJob, account, sessionDoc, savedDoc, mainLeadDoc] = await Promise.all([
    jobsCol.findOne({ _id: jobId }),
    walletCol.findOne({ _id: userId }),
    sessionsCol.findOne({ _id: userId }),
    savedCol.findOne({ _id: `${userId}:${cleanLeadId}` }),
    leadsCol.findOne({ _id: cleanLeadId }),
  ]);

  if (existingJob) {
    if (existingJob.payloadHash !== payloadHash) {
      throw queueError("Idempotency key was already used for a different SMS message.", 409, "CONFLICT");
    }
    const usedToday = account?.smsDay === day ? Number(account.smsCount ?? 0) : 0;
    return {
      jobId,
      status: existingJob.status,
      attemptCount: existingJob.attemptCount || 0,
      reused: true,
      usedToday,
      dailyLimit,
      remainingToday: Math.max(0, dailyLimit - usedToday),
    };
  }

  if (!sessionDoc || sessionDoc.linked !== true) {
    throw queueError(
      "Link Google Messages on Android (QR code) in Settings → Integrations before sending SMS.",
      409,
      "GOOGLE_MESSAGES_NOT_CONNECTED",
    );
  }
  const ownedLead = savedDoc || (mainLeadDoc && (mainLeadDoc.buyerUid === userId || mainLeadDoc.purchasedBy === userId || mainLeadDoc.buyerId === userId) ? mainLeadDoc : null);
  if (!ownedLead || (!savedDoc?.purchasedAt && !mainLeadDoc?.purchasedAt)) {
    throw queueError("Unlock this lead into Saved leads before sending an SMS.", 403, "LEAD_NOT_PURCHASED");
  }
  if (ownedLead.dndBlocked === true || savedDoc?.dndBlocked === true) {
    throw queueError("This contact is on your workspace DND / opt-out list and was skipped safely.", 409, "CONTACT_OPTED_OUT");
  }
  if (ownedLead.smsInProgress && ownedLead.smsJobId) {
    const active = await jobsCol.findOne({ _id: ownedLead.smsJobId });
    if (active && ["queued", "running", "retrying", "sending"].includes(active.status)) {
      const usedToday = account?.smsDay === day ? Number(account.smsCount ?? 0) : 0;
      const activeUserJobs = typeof jobsCol.countDocuments === "function"
        ? await jobsCol.countDocuments({ userId, status: { $in: ["queued", "running", "retrying", "sending"] } })
        : 1;
      const queuePosition = Math.max(1, activeUserJobs);
      const delaySec = Math.max(5, Math.ceil(resolveSmsDelayMs() / 1000));
      return {
        jobId: active.id || active._id,
        status: active.status,
        queued: ["queued", "retrying"].includes(active.status),
        attemptCount: active.attemptCount || 0,
        reused: true,
        usedToday,
        dailyLimit,
        remainingToday: Math.max(0, dailyLimit - usedToday),
        queuePosition,
        queuedCount: queuePosition,
        maxActivePerUser: MAX_ACTIVE_SMS_JOBS_PER_USER,
        estimatedWaitSec: queuePosition * delaySec,
        message: `Queued (#${queuePosition} in your SMS send queue, est. ~${queuePosition * delaySec}s).`,
      };
    }
  }

  const activeStatuses = ["queued", "running", "retrying", "sending"];
  const activeUserJobs = typeof jobsCol.countDocuments === "function"
    ? await jobsCol.countDocuments({
      userId,
      status: { $in: activeStatuses },
      _id: { $ne: jobId },
    })
    : 0;
  if (activeUserJobs >= MAX_ACTIVE_SMS_JOBS_PER_USER) {
    const error = queueError(
      `Your SMS queue already has ${activeUserJobs} pending messages (max ${MAX_ACTIVE_SMS_JOBS_PER_USER}). Wait for the current batch to finish before adding more.`,
      429,
      "USER_QUEUE_FULL",
    );
    error.retryAfterSec = 30;
    error.queueCount = activeUserJobs;
    error.maxActivePerUser = MAX_ACTIVE_SMS_JOBS_PER_USER;
    throw error;
  }

  // Upsert wallet account cleanly if needed so daily SIM SMS quota counter always succeeds
  if (!account) {
    await walletCol.updateOne(
      { _id: userId },
      { $setOnInsert: { _id: userId, uid: userId, walletBalancePaise: 0, walletBalance: 0, createdAt: now } },
      { upsert: true },
    );
  }

  const warmup = computeChannelWarmupLimit({
    channel: "sms",
    linkedAt: sessionDoc?.linkedAt || null,
    warmupEnabled: sessionDoc?.warmupBypass !== true,
    fullLimit: dailyLimit,
    now,
  });
  const effectiveDailyLimit = Math.min(dailyLimit, warmup.effectiveLimit);

  const updatedAccount = await walletCol.findOneAndUpdate(
    {
      _id: userId,
      $or: [
        { smsDay: { $ne: day } },
        { smsDay: day, smsCount: { $lt: effectiveDailyLimit } },
        { smsDay: day, smsCount: { $exists: false } },
      ],
    },
    [
      {
        $set: {
          smsCount: {
            $add: [{ $cond: [{ $eq: ["$smsDay", day] }, { $ifNull: ["$smsCount", 0] }, 0] }, 1],
          },
          smsDay: day,
          updatedAt: now,
        },
      },
    ],
    { returnDocument: "after" },
  );
  if (!updatedAccount) {
    throw queueError(
      warmup.active
        ? `SIM warm-up limit of ${effectiveDailyLimit} SMS (${warmup.stageLabel}) reached today to keep your SIM safe.`
        : `Daily limit of ${effectiveDailyLimit} SIM SMS via Google Messages has been reached for today. It resets tomorrow.`,
      429,
      "DAILY_SMS_LIMIT_REACHED",
    );
  }

  const nextAllowed = asDate(account?.nextGoogleMessagesAt);
  const nextAttemptAt = nextAllowed && nextAllowed > now ? nextAllowed : now;
  const usedToday = Number(updatedAccount.smsCount ?? 1);

  try {
    await jobsCol.insertOne({
      _id: jobId,
      id: jobId,
      userId,
      leadId: cleanLeadId,
      to: cleanTo,
      message: cleanMessage,
      payloadHash,
      status: "queued",
      attemptCount: 0,
      maxAttempts: MAX_ATTEMPTS,
      smsDay: day,
      nextAttemptAt,
      leaseId: null,
      leaseExpiresAt: null,
      createdAt: now,
      updatedAt: now,
    });
  } catch (error) {
    await walletCol.updateOne(
      { _id: userId, smsDay: day, smsCount: { $gt: 0 } },
      { $inc: { smsCount: -1 }, $set: { updatedAt: now } },
    ).catch(() => undefined);
    if (error?.code === 11000) {
      const concurrent = await jobsCol.findOne({ _id: jobId });
      if (concurrent) {
        return {
          jobId,
          status: concurrent.status,
          attemptCount: concurrent.attemptCount || 0,
          reused: true,
          usedToday: Math.max(0, usedToday - 1),
          dailyLimit,
          remainingToday: Math.max(0, dailyLimit - Math.max(0, usedToday - 1)),
        };
      }
    }
    throw error;
  }

  await savedCol.updateOne(
    { _id: `${userId}:${cleanLeadId}` },
    {
      $set: {
        smsInProgress: true,
        smsJobId: jobId,
        smsStatus: "queued",
        smsProvider: "google_messages",
        smsError: null,
        updatedAt: now,
      },
    },
    { upsert: true },
  );

  const queuePosition = activeUserJobs + 1;
  const delaySec = Math.max(5, Math.ceil(resolveSmsDelayMs() / 1000));
  return {
    jobId,
    status: "queued",
    queued: true,
    attemptCount: 0,
    reused: false,
    usedToday,
    dailyLimit: effectiveDailyLimit,
    fullDailyLimit: dailyLimit,
    warmupActive: warmup.active,
    warmupLabel: warmup.stageLabel,
    remainingToday: Math.max(0, effectiveDailyLimit - usedToday),
    queuePosition,
    queuedCount: queuePosition,
    maxActivePerUser: MAX_ACTIVE_SMS_JOBS_PER_USER,
    estimatedWaitSec: queuePosition * delaySec,
    scheduledFor: nextAttemptAt.toISOString(),
    message: `Queued (#${queuePosition} in your SMS send queue, est. ~${queuePosition * delaySec}s).`,
  };
}

async function claimNextGoogleMessagesJob(mongoDb, workerId, now = new Date(), leaseMs = 120_000, { skipUserIds = null } = {}) {
  if (!mongoDb) return { job: null, nextWaitMs: null };
  const jobsCol = mongoDb.collection("google_messages_jobs");
  const walletCol = mongoDb.collection("wallet_accounts");
  const candidates = await jobsCol
    .find({ status: { $in: ["queued", "retrying", "running", "sending"] } })
    .sort({ createdAt: 1 })
    .limit(50)
    .toArray();

  const activeRunningUsers = new Set();
  for (const doc of candidates) {
    const leaseExpiresAt = asDate(doc.leaseExpiresAt);
    if (["running", "sending"].includes(doc.status) && leaseExpiresAt && leaseExpiresAt > now) {
      activeRunningUsers.add(doc.userId);
    }
  }

  let earliestWaitMs = null;

  for (const current of candidates) {
    const jobId = String(current.id || current._id || "");
    if (!jobId || activeRunningUsers.has(current.userId)) continue;
    if (skipUserIds && skipUserIds.has(current.userId)) continue;

    const nextAttemptAt = asDate(current.nextAttemptAt);
    const leaseExpiresAt = asDate(current.leaseExpiresAt);

    if (["running", "sending"].includes(current.status) && current.deliveryStartedAt && (!leaseExpiresAt || leaseExpiresAt <= now)) {
      const updated = await jobsCol.findOneAndUpdate(
        { _id: jobId, status: current.status, leaseId: current.leaseId ?? null },
        {
          $set: {
            status: "uncertain",
            error: "Worker stopped after attempting SMS delivery; check Google Messages on your phone before retrying.",
            leaseId: null,
            leaseExpiresAt: null,
            finishedAt: now,
            updatedAt: now,
          },
        },
        { returnDocument: "after" },
      );
      if (updated) {
        await mongoDb.collection("saved_leads").updateOne(
          { _id: `${current.userId}:${current.leadId}`, smsJobId: jobId },
          { $set: { smsInProgress: false, smsStatus: "uncertain", updatedAt: now } },
        ).catch(() => undefined);
      }
      continue;
    }

    if (["queued", "retrying"].includes(current.status) && nextAttemptAt && nextAttemptAt > now) {
      const waitMs = nextAttemptAt.getTime() - now.getTime();
      earliestWaitMs = earliestWaitMs === null ? waitMs : Math.min(earliestWaitMs, waitMs);
      continue;
    }

    const eligible = current.status === "queued"
      || current.status === "retrying"
      || (current.status === "running" && (!leaseExpiresAt || leaseExpiresAt <= now));
    if (!eligible) continue;

    const account = (await walletCol.findOne({ _id: current.userId }).catch(() => null)) || {};
    const nextSmsAt = asDate(account.nextGoogleMessagesAt);
    if (nextSmsAt && nextSmsAt > now) {
      const waitMs = nextSmsAt.getTime() - now.getTime();
      earliestWaitMs = earliestWaitMs === null ? waitMs : Math.min(earliestWaitMs, waitMs);
      continue;
    }

    const attempts = Number(current.attemptCount ?? 0);
    const maxAttempts = Number(current.maxAttempts ?? MAX_ATTEMPTS);
    if (attempts >= maxAttempts) {
      const failed = await jobsCol.findOneAndUpdate(
        { _id: jobId, status: current.status, leaseId: current.leaseId ?? null },
        {
          $set: {
            status: "failed",
            error: current.error || "Google Messages SMS exhausted its retry limit.",
            leaseId: null,
            leaseExpiresAt: null,
            finishedAt: now,
            updatedAt: now,
          },
        },
        { returnDocument: "after" },
      );
      if (failed) {
        await releaseGoogleMessagesReservation(mongoDb, { ...current, id: jobId }, now, current.error);
      }
      continue;
    }

    const leaseId = crypto.randomUUID();
    const claimed = await jobsCol.findOneAndUpdate(
      { _id: jobId, status: current.status, leaseId: current.leaseId ?? null },
      {
        $set: {
          status: "running",
          attemptCount: attempts + 1,
          leaseId,
          leaseOwner: workerId,
          leaseExpiresAt: new Date(now.getTime() + leaseMs),
          updatedAt: now,
          error: null,
        },
      },
      { returnDocument: "after" },
    );
    if (claimed) {
      return { job: { ...claimed, id: jobId }, nextWaitMs: earliestWaitMs };
    }
  }

  return { job: null, nextWaitMs: earliestWaitMs };
}

async function releaseGoogleMessagesReservation(mongoDb, job, now, terminalError) {
  await mongoDb.collection("saved_leads").updateOne(
    {
      _id: `${job.userId}:${job.leadId}`,
      smsJobId: job.id,
      $or: [{ smsSentAt: { $exists: false } }, { smsSentAt: null }],
    },
    {
      $set: {
        smsInProgress: false,
        smsJobId: null,
        smsStatus: "failed",
        smsError: terminalError || "Google Messages SMS failed.",
        updatedAt: now,
      },
    },
  ).catch(() => undefined);
  await mongoDb.collection("saved_leads").updateOne(
    { _id: `${job.userId}:${job.leadId}`, smsJobId: job.id, smsSentAt: { $exists: true, $ne: null } },
    { $set: { smsInProgress: false, smsJobId: null, smsStatus: "sent", smsError: null, updatedAt: now } },
  ).catch(() => undefined);
  if (job.smsDay) {
    await mongoDb.collection("wallet_accounts").updateOne(
      { _id: job.userId, smsDay: job.smsDay, smsCount: { $gt: 0 } },
      { $inc: { smsCount: -1 }, $set: { updatedAt: now } },
    ).catch(() => undefined);
  }
}

async function markGoogleMessagesDeliveryStarted(mongoDb, job, now = new Date()) {
  const updated = await mongoDb.collection("google_messages_jobs").findOneAndUpdate(
    { _id: job.id, status: "running", leaseId: job.leaseId },
    { $set: { status: "sending", deliveryStartedAt: now, updatedAt: now } },
    { returnDocument: "after" },
  );
  return Boolean(updated);
}

async function heartbeatGoogleMessagesJob(mongoDb, job, now = new Date(), leaseMs = 120_000) {
  const updated = await mongoDb.collection("google_messages_jobs").findOneAndUpdate(
    { _id: job.id, status: { $in: ["running", "sending"] }, leaseId: job.leaseId },
    { $set: { leaseExpiresAt: new Date(now.getTime() + leaseMs), updatedAt: now } },
    { returnDocument: "after" },
  );
  return Boolean(updated);
}

async function completeGoogleMessagesJob(mongoDb, job, outcome = {}, { now = new Date(), delayMs = resolveSmsDelayMs() } = {}) {
  const nextAllowedAt = new Date(now.getTime() + Math.max(0, Number(delayMs) || 0));
  const updated = await mongoDb.collection("google_messages_jobs").findOneAndUpdate(
    { _id: job.id, status: "sending", leaseId: job.leaseId },
    {
      $set: {
        status: "complete",
        messageId: outcome.messageId || null,
        sentAt: now,
        finishedAt: now,
        nextAllowedAt,
        leaseId: null,
        leaseExpiresAt: null,
        updatedAt: now,
      },
    },
    { returnDocument: "after" },
  );
  if (!updated) return false;
  await Promise.all([
    mongoDb.collection("saved_leads").updateOne(
      { _id: `${job.userId}:${job.leadId}` },
      {
        $set: {
          smsStatus: "sent",
          smsSentAt: now,
          smsProvider: "google_messages",
          smsMessageId: outcome.messageId || null,
          smsInProgress: false,
          smsJobId: job.id,
          smsError: null,
          updatedAt: now,
        },
      },
      { upsert: true },
    ),
    mongoDb.collection("wallet_accounts").updateOne(
      { _id: job.userId },
      { $set: { nextGoogleMessagesAt: nextAllowedAt, updatedAt: now } },
      { upsert: true },
    ),
    mongoDb.collection("outreach_history").insertOne({
      userId: job.userId,
      leadId: job.leadId,
      channel: "sms",
      status: "sent",
      recipient: job.to,
      provider: "google_messages",
      messageId: outcome.messageId || null,
      jobId: job.id,
      createdAt: now,
    }),
  ]);
  return true;
}

async function retryOrFailGoogleMessagesJob(mongoDb, job, error, { retryable = true, deliveryStarted = false, now = new Date() } = {}) {
  const jobsCol = mongoDb.collection("google_messages_jobs");
  const snapshot = await jobsCol.findOne({ _id: job.id, leaseId: job.leaseId });
  if (!snapshot) return false;
  const errorMessage = error instanceof Error ? error.message : String(error || "Google Messages SMS failed.");
  const attempts = Number(snapshot.attemptCount || 1);
  const maxAttempts = Number(snapshot.maxAttempts || MAX_ATTEMPTS);
  const uncertain = deliveryStarted;
  const terminal = uncertain || !retryable || attempts >= maxAttempts;
  const status = uncertain ? "uncertain" : terminal ? "failed" : "retrying";

  if (terminal) {
    if (uncertain) {
      await mongoDb.collection("saved_leads").updateOne(
        { _id: `${job.userId}:${job.leadId}`, smsJobId: job.id },
        { $set: { smsInProgress: false, smsStatus: "uncertain", smsError: errorMessage, updatedAt: now } },
      ).catch(() => undefined);
    } else {
      await releaseGoogleMessagesReservation(mongoDb, { ...snapshot, id: job.id }, now, errorMessage);
    }
  } else {
    await mongoDb.collection("saved_leads").updateOne(
      { _id: `${job.userId}:${job.leadId}`, smsJobId: job.id },
      { $set: { smsStatus: "retrying", smsInProgress: true, smsError: errorMessage, updatedAt: now } },
    ).catch(() => undefined);
  }

  const delayMs = computeBackoffWithJitter({
    attempt: attempts,
    baseMs: 15_000,
    maxDelayMs: 2 * 60 * 1000,
    jitterRatio: 0.25,
  });
  const updated = await jobsCol.findOneAndUpdate(
    { _id: job.id, leaseId: job.leaseId },
    {
      $set: {
        status,
        error: errorMessage,
        ...(terminal ? { finishedAt: now } : { nextAttemptAt: new Date(now.getTime() + delayMs) }),
        leaseId: null,
        leaseExpiresAt: null,
        updatedAt: now,
      },
    },
    { returnDocument: "after" },
  );
  if (terminal && !uncertain && updated) {
    await enqueueDeadLetterJob({
      mongoDb,
      sourceQueue: "google_messages_jobs",
      sourceJobId: job.id,
      userId: snapshot.userId || job.userId || null,
      payload: { leadId: snapshot.leadId || job.leadId },
      errorMessage,
      attemptCount: attempts,
      now,
    }).catch(() => undefined);
  }
  return Boolean(updated);
}

module.exports = {
  DAILY_GOOGLE_MESSAGES_LIMIT,
  MAX_ATTEMPTS,
  MAX_ACTIVE_SMS_JOBS_PER_USER,
  claimNextGoogleMessagesJob,
  completeGoogleMessagesJob,
  enqueueGoogleMessagesJob,
  getGoogleMessagesSummaryMongo,
  googleMessagesJobId,
  heartbeatGoogleMessagesJob,
  markGoogleMessagesDeliveryStarted,
  resolveSmsDelayMs,
  retryOrFailGoogleMessagesJob,
};
