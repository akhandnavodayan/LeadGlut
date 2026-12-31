"use strict";

const crypto = require("node:crypto");
const { enqueueDeadLetterJob } = require("../lib/dead-letter-queue");
const { computeBackoffWithJitter } = require("../lib/retry");
const { DEFAULT_WHATSAPP_LIMIT, computeChannelWarmupLimit } = require("../lib/warmup-pacing");

const MAX_ATTEMPTS = 5;
const MAX_ACTIVE_WA_JOBS_PER_USER = Math.max(5, Number(process.env.WA_MAX_QUEUED_PER_USER || 25));

function asDate(value) {
  if (value?.toDate) return value.toDate();
  return value instanceof Date ? value : value ? new Date(value) : null;
}

function whatsappJobId(uid, idempotencyKey) {
  return crypto.createHash("sha256").update(`${uid}:${idempotencyKey}`).digest("hex");
}

async function releaseContactReservation(transaction, db, job, now) {
  const savedRef = db.collection("users").doc(job.userId).collection("savedLeads").doc(job.leadId);
  const userRef = db.collection("users").doc(job.userId);
  const [savedSnapshot, userSnapshot] = await Promise.all([
    transaction.get(savedRef),
    transaction.get(userRef),
  ]);
  if (savedSnapshot.exists && savedSnapshot.get("contactJobId") === job.id) {
    transaction.set(savedRef, {
      contactInProgress: false,
      contactJobId: null,
      contactStatus: "failed",
    }, { merge: true });
  }
  if (userSnapshot.exists) {
    const user = userSnapshot.data() || {};
    if (user.contactDay === job.contactDay) {
      transaction.set(userRef, {
        contactCount: Math.max(0, Number(user.contactCount ?? 0) - 1),
        updatedAt: now,
      }, { merge: true });
    }
  }
}

async function markUncertainContact(transaction, db, job) {
  const savedRef = db.collection("users").doc(job.userId).collection("savedLeads").doc(job.leadId);
  const savedSnapshot = await transaction.get(savedRef);
  if (savedSnapshot.exists && savedSnapshot.get("contactJobId") === job.id) {
    transaction.set(savedRef, {
      contactInProgress: false,
      contactStatus: "uncertain",
    }, { merge: true });
  }
}

async function releaseContactReservationMongo(mongoDb, job, now) {
  const walletCol = mongoDb.collection("wallet_accounts");
  const savedCol = mongoDb.collection("saved_leads");
  await savedCol.updateOne(
    { _id: `${job.userId}:${job.leadId}`, contactJobId: job.id },
    { $set: { contactInProgress: false, contactJobId: null, contactStatus: "failed", updatedAt: now } },
  ).catch(() => undefined);
  await walletCol.updateOne(
    { _id: job.userId, contactDay: job.contactDay, contactCount: { $gt: 0 } },
    { $inc: { contactCount: -1 }, $set: { updatedAt: now } },
  ).catch(() => undefined);
}

async function enqueueWhatsAppJobMongo(mongoDb, { userId, leadId, message, idempotencyKey, normalizeNumber, reply = false, now = new Date() }) {
  const jobsCol = mongoDb.collection("whatsapp_send_jobs");
  const walletCol = mongoDb.collection("wallet_accounts");
  const savedCol = mongoDb.collection("saved_leads");
  const leadsCol = mongoDb.collection("leads");

  const jobId = whatsappJobId(userId, idempotencyKey);
  const payloadHash = crypto.createHash("sha256").update(`${leadId.trim()}\n${message.trim()}`).digest("hex");
  const day = now.toISOString().slice(0, 10);

  const existingJob = await jobsCol.findOne({ _id: jobId });
  if (existingJob) {
    if (existingJob.payloadHash !== payloadHash) {
      const err = new Error("Idempotency key was already used for a different message.");
      err.status = 409;
      throw err;
    }
    return {
      jobId,
      status: existingJob.status,
      attemptCount: existingJob.attemptCount || 0,
      reused: true,
    };
  }

  const [account, savedDoc, mainLeadDoc, waSession] = await Promise.all([
    walletCol.findOne({ _id: userId }),
    savedCol.findOne({ _id: `${userId}:${leadId.trim()}` }),
    leadsCol.findOne({ _id: leadId.trim() }),
    mongoDb.collection("whatsapp_sessions").findOne({ _id: userId }).catch(() => null),
  ]);

  if (!account) {
    const err = new Error("User account was not found.");
    err.status = 404;
    throw err;
  }
  const ownedLead = savedDoc || (mainLeadDoc && (mainLeadDoc.buyerUid === userId || mainLeadDoc.purchasedBy === userId || mainLeadDoc.buyerId === userId) ? mainLeadDoc : null);
  if (!ownedLead || (!savedDoc?.purchasedAt && !mainLeadDoc?.purchasedAt)) {
    const err = new Error("This lead must be purchased before contacting it.");
    err.status = 403;
    throw err;
  }
  if (ownedLead.dndBlocked === true || savedDoc?.dndBlocked === true) {
    const err = new Error("This contact is on your workspace DND / opt-out list and was skipped safely.");
    err.status = 409;
    err.code = "CONTACT_OPTED_OUT";
    throw err;
  }
  if (!reply && (ownedLead.contactedAt || ownedLead.contactStatus === "sent")) {
    const err = new Error("This lead has already been contacted.");
    err.status = 409;
    throw err;
  }
  if (ownedLead.contactStatus === "uncertain") {
    const err = new Error("The previous send has an uncertain outcome. Check WhatsApp before retrying.");
    err.status = 409;
    throw err;
  }
  if (ownedLead.contactInProgress && ownedLead.contactJobId) {
    const active = await jobsCol.findOne({ _id: ownedLead.contactJobId });
    if (active && ["queued", "running", "retrying", "sending"].includes(active.status)) {
      return {
        jobId: active.id || active._id,
        status: active.status,
        queued: true,
        attemptCount: active.attemptCount || 0,
        reused: true,
        maxActivePerUser: MAX_ACTIVE_WA_JOBS_PER_USER,
        message: "Already queued in your WhatsApp send queue.",
      };
    }
  }

  const activeUserJobs = typeof jobsCol.countDocuments === "function"
    ? await jobsCol.countDocuments({ userId, status: { $in: ["queued", "retrying", "running", "sending"] } }).catch(() => 0)
    : 0;
  if (activeUserJobs >= MAX_ACTIVE_WA_JOBS_PER_USER) {
    const err = new Error(
      `You already have ${activeUserJobs} WhatsApp messages queued (max ${MAX_ACTIVE_WA_JOBS_PER_USER} active per user). Wait a moment before adding more.`,
    );
    err.status = 429;
    err.code = "USER_QUEUE_FULL";
    err.retryAfterSec = 30;
    err.queueCount = activeUserJobs;
    err.maxActivePerUser = MAX_ACTIVE_WA_JOBS_PER_USER;
    throw err;
  }

  const number = normalizeNumber(String(ownedLead.phone || ""));
  if (!number) {
    const err = new Error("This lead does not have a valid WhatsApp number.");
    err.status = 400;
    throw err;
  }

  const warmup = computeChannelWarmupLimit({
    channel: "whatsapp",
    linkedAt: waSession?.linkedAt || null,
    warmupEnabled: waSession?.warmupBypass !== true,
    fullLimit: DEFAULT_WHATSAPP_LIMIT,
    now,
  });
  const effectiveDailyLimit = warmup.effectiveLimit;

  const updatedWallet = await walletCol.findOneAndUpdate(
    {
      _id: userId,
      $or: [
        { contactDay: { $ne: day } },
        { contactDay: day, contactCount: { $lt: effectiveDailyLimit } },
        { contactDay: day, contactCount: { $exists: false } },
      ],
    },
    [
      {
        $set: {
          contactCount: {
            $add: [{ $cond: [{ $eq: ["$contactDay", day] }, { $ifNull: ["$contactCount", 0] }, 0] }, 1],
          },
          contactDay: day,
          updatedAt: now,
        },
      },
    ],
    { returnDocument: "after" },
  );
  if (!updatedWallet) {
    const err = new Error(
      warmup.active
        ? `WhatsApp warm-up limit of ${effectiveDailyLimit} leads (${warmup.stageLabel}) reached today to keep your account safe.`
        : `Daily WhatsApp contact limit of ${effectiveDailyLimit} leads has been reached.`,
    );
    err.status = 429;
    err.code = "DAILY_WHATSAPP_LIMIT_REACHED";
    throw err;
  }

  const jobDoc = {
    _id: jobId,
    id: jobId,
    userId,
    leadId: leadId.trim(),
    number,
    message: message.trim(),
    payloadHash,
    status: "queued",
    attemptCount: 0,
    maxAttempts: MAX_ATTEMPTS,
    nextAttemptAt: now,
    leaseId: null,
    leaseExpiresAt: null,
    contactDay: day,
    storage: "mongodb",
    createdAt: now,
    updatedAt: now,
  };

  try {
    await jobsCol.insertOne(jobDoc);
  } catch (error) {
    await walletCol.updateOne(
      { _id: userId, contactDay: day, contactCount: { $gt: 0 } },
      { $inc: { contactCount: -1 }, $set: { updatedAt: now } },
    ).catch(() => undefined);
    if (error?.code === 11000) {
      const concurrent = await jobsCol.findOne({ _id: jobId });
      if (concurrent) {
        if (concurrent.payloadHash !== payloadHash) {
          const err = new Error("Idempotency key was already used for a different message.");
          err.status = 409;
          throw err;
        }
        return {
          jobId,
          status: concurrent.status,
          attemptCount: concurrent.attemptCount || 0,
          reused: true,
        };
      }
    }
    throw error;
  }

  await savedCol.updateOne(
    { _id: `${userId}:${leadId.trim()}` },
    {
      $set: {
        contactInProgress: true,
        contactJobId: jobId,
        contactStatus: "queued",
        updatedAt: now,
      },
    },
    { upsert: true },
  );

  const queuePosition = activeUserJobs + 1;
  return {
    jobId,
    status: "queued",
    queued: true,
    attemptCount: 0,
    reused: false,
    usedToday: Number(updatedWallet.contactCount ?? 1),
    dailyLimit: effectiveDailyLimit,
    fullDailyLimit: DEFAULT_WHATSAPP_LIMIT,
    warmupActive: warmup.active,
    warmupLabel: warmup.stageLabel,
    queuePosition,
    queuedCount: queuePosition,
    maxActivePerUser: MAX_ACTIVE_WA_JOBS_PER_USER,
    estimatedWaitSec: queuePosition * 8,
    message: `Queued (#${queuePosition} in your WhatsApp send queue, est. ~${queuePosition * 8}s).`,
  };
}

async function claimNextWhatsAppJobMongo(mongoDb, workerId, now = new Date(), leaseMs = 120000, skipUserIds = null) {
  const jobsCol = mongoDb.collection("whatsapp_send_jobs");
  const candidates = await jobsCol
    .find({ status: { $in: ["queued", "retrying", "running", "sending"] } })
    .sort({ createdAt: 1 })
    .limit(50)
    .toArray();

  for (const current of candidates) {
    if (skipUserIds && skipUserIds.has(current.userId)) continue;
    const jobId = String(current.id || current._id || "");
    if (!jobId) continue;
    const nextAttemptAt = asDate(current.nextAttemptAt);
    const leaseExpiresAt = asDate(current.leaseExpiresAt);
    const eligible = current.status === "queued"
      || (current.status === "retrying" && (!nextAttemptAt || nextAttemptAt <= now))
      || (["running", "sending"].includes(current.status) && (!leaseExpiresAt || leaseExpiresAt <= now));
    if (!eligible) continue;

    if (["running", "sending"].includes(current.status) && current.deliveryStartedAt) {
      const updated = await jobsCol.findOneAndUpdate(
        { _id: jobId, status: current.status, leaseId: current.leaseId ?? null },
        {
          $set: {
            status: "uncertain",
            error: "The worker stopped after attempting delivery; check WhatsApp before retrying.",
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
          { _id: `${current.userId}:${current.leadId}`, contactJobId: jobId },
          { $set: { contactInProgress: false, contactStatus: "uncertain", updatedAt: now } },
        ).catch(() => undefined);
      }
      continue;
    }

    const attempts = Number(current.attemptCount ?? 0);
    const maxAttempts = Number(current.maxAttempts ?? MAX_ATTEMPTS);
    if (attempts >= maxAttempts) {
      const updated = await jobsCol.findOneAndUpdate(
        { _id: jobId, status: current.status, leaseId: current.leaseId ?? null },
        {
          $set: {
            status: "failed",
            error: current.error || "WhatsApp worker exhausted its retry limit.",
            leaseId: null,
            leaseExpiresAt: null,
            finishedAt: now,
            updatedAt: now,
          },
        },
        { returnDocument: "after" },
      );
      if (updated) {
        await releaseContactReservationMongo(mongoDb, { ...current, id: jobId }, now);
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
      return { ...claimed, id: jobId, storage: "mongodb" };
    }
  }
  return null;
}

async function claimNextWhatsAppJob(db, workerId, now = new Date(), leaseMs = 120000, { mongoDb = null, allowFirestore = true, skipUserIds = null } = {}) {
  if (mongoDb) {
    const mongoClaimed = await claimNextWhatsAppJobMongo(mongoDb, workerId, now, leaseMs, skipUserIds);
    if (mongoClaimed) return mongoClaimed;
  }
  if (!db || !allowFirestore) return null;
  const candidates = await db.collection("whatsapp_send_jobs")
    .where("status", "in", ["queued", "retrying", "running", "sending"])
    .limit(50)
    .get();

  for (const candidate of candidates.docs) {
    const leaseId = crypto.randomUUID();
    const result = await db.runTransaction(async (transaction) => {
      const snapshot = await transaction.get(candidate.ref);
      if (!snapshot.exists) return null;
      const current = snapshot.data() || {};
      const nextAttemptAt = asDate(current.nextAttemptAt);
      const leaseExpiresAt = asDate(current.leaseExpiresAt);
      const eligible = current.status === "queued"
        || (current.status === "retrying" && (!nextAttemptAt || nextAttemptAt <= now))
        || (["running", "sending"].includes(current.status) && (!leaseExpiresAt || leaseExpiresAt <= now));
      if (!eligible) return null;

      if (["running", "sending"].includes(current.status) && current.deliveryStartedAt) {
        await markUncertainContact(transaction, db, { ...current, id: candidate.id });
        transaction.update(candidate.ref, {
          status: "uncertain",
          error: "The worker stopped after attempting delivery; check WhatsApp before retrying.",
          leaseId: null,
          leaseExpiresAt: null,
          finishedAt: now,
          updatedAt: now,
        });
        return { uncertain: true };
      }

      const attempts = Number(current.attemptCount ?? 0);
      const maxAttempts = Number(current.maxAttempts ?? MAX_ATTEMPTS);
      if (attempts >= maxAttempts) {
        await releaseContactReservation(transaction, db, { ...current, id: candidate.id }, now);
        transaction.update(candidate.ref, {
          status: "failed",
          error: current.error || "WhatsApp worker exhausted its retry limit.",
          leaseId: null,
          leaseExpiresAt: null,
          finishedAt: now,
          updatedAt: now,
        });
        return null;
      }

      transaction.update(candidate.ref, {
        status: "running",
        attemptCount: attempts + 1,
        leaseId,
        leaseOwner: workerId,
        leaseExpiresAt: new Date(now.getTime() + leaseMs),
        updatedAt: now,
        error: null,
      });
      return { ...current, id: candidate.id, attemptCount: attempts + 1, leaseId };
    });
    if (result?.uncertain) continue;
    if (result) return result;
  }
  return null;
}

async function markWhatsAppDeliveryStarted(db, job, now = new Date(), { mongoDb = null } = {}) {
  if (job?.storage === "mongodb" && mongoDb) {
    const updated = await mongoDb.collection("whatsapp_send_jobs").findOneAndUpdate(
      { _id: job.id, status: "running", leaseId: job.leaseId },
      { $set: { status: "sending", deliveryStartedAt: now, updatedAt: now } },
      { returnDocument: "after" },
    );
    return Boolean(updated);
  }
  const ref = db.collection("whatsapp_send_jobs").doc(job.id);
  return db.runTransaction(async (transaction) => {
    const snapshot = await transaction.get(ref);
    if (!snapshot.exists || snapshot.get("status") !== "running" || snapshot.get("leaseId") !== job.leaseId) {
      return false;
    }
    transaction.update(ref, {
      status: "sending",
      deliveryStartedAt: now,
      updatedAt: now,
    });
    return true;
  });
}

async function heartbeatWhatsAppJob(db, job, now = new Date(), leaseMs = 120000, { mongoDb = null } = {}) {
  if (job?.storage === "mongodb" && mongoDb) {
    const updated = await mongoDb.collection("whatsapp_send_jobs").findOneAndUpdate(
      { _id: job.id, status: { $in: ["running", "sending"] }, leaseId: job.leaseId },
      { $set: { leaseExpiresAt: new Date(now.getTime() + leaseMs), updatedAt: now } },
      { returnDocument: "after" },
    );
    return Boolean(updated);
  }
  const ref = db.collection("whatsapp_send_jobs").doc(job.id);
  return db.runTransaction(async (transaction) => {
    const snapshot = await transaction.get(ref);
    if (
      !snapshot.exists ||
      !["running", "sending"].includes(snapshot.get("status")) ||
      snapshot.get("leaseId") !== job.leaseId
    ) {
      return false;
    }
    transaction.update(ref, {
      leaseExpiresAt: new Date(now.getTime() + leaseMs),
      updatedAt: now,
    });
    return true;
  });
}

async function completeWhatsAppJob(db, job, messageId, now = new Date(), { mongoDb = null } = {}) {
  if (job?.storage === "mongodb" && mongoDb) {
    const updated = await mongoDb.collection("whatsapp_send_jobs").findOneAndUpdate(
      { _id: job.id, status: "sending", leaseId: job.leaseId },
      {
        $set: {
          status: "complete",
          messageId: messageId || null,
          sentAt: now,
          finishedAt: now,
          leaseId: null,
          leaseExpiresAt: null,
          updatedAt: now,
        },
      },
      { returnDocument: "after" },
    );
    if (!updated) return false;
    await mongoDb.collection("saved_leads").updateOne(
      { _id: `${job.userId}:${job.leadId}` },
      {
        $set: {
          contactedAt: now,
          contactInProgress: false,
          contactStatus: "sent",
          contactJobId: job.id,
          updatedAt: now,
        },
      },
      { upsert: true },
    );
    return true;
  }
  const jobRef = db.collection("whatsapp_send_jobs").doc(job.id);
  const savedRef = db.collection("users").doc(job.userId).collection("savedLeads").doc(job.leadId);
  return db.runTransaction(async (transaction) => {
    const [jobSnapshot, savedSnapshot] = await Promise.all([
      transaction.get(jobRef),
      transaction.get(savedRef),
    ]);
    if (!jobSnapshot.exists || jobSnapshot.get("status") !== "sending" || jobSnapshot.get("leaseId") !== job.leaseId) {
      return false;
    }
    transaction.set(savedRef, {
      contactedAt: now,
      contactInProgress: false,
      contactStatus: "sent",
      contactJobId: job.id,
    }, { merge: true });
    transaction.update(jobRef, {
      status: "complete",
      messageId: messageId || null,
      sentAt: now,
      finishedAt: now,
      leaseId: null,
      leaseExpiresAt: null,
      updatedAt: now,
    });
    return true;
  });
}

async function retryWhatsAppJob(db, job, error, { retryable = true, deliveryStarted = false, now = new Date(), mongoDb = null } = {}) {
  if (job?.storage === "mongodb" && mongoDb) {
    const jobsCol = mongoDb.collection("whatsapp_send_jobs");
    const snapshot = await jobsCol.findOne({ _id: job.id, leaseId: job.leaseId });
    if (!snapshot) return false;
    const attempts = Number(snapshot.attemptCount || 1);
    const maxAttempts = Number(snapshot.maxAttempts || MAX_ATTEMPTS);
    const uncertain = deliveryStarted;
    const terminal = uncertain || !retryable || attempts >= maxAttempts;
    const status = uncertain ? "uncertain" : terminal ? "failed" : "retrying";
    if (terminal) {
      if (uncertain) {
        await mongoDb.collection("saved_leads").updateOne(
          { _id: `${job.userId}:${job.leadId}`, contactJobId: job.id },
          { $set: { contactInProgress: false, contactStatus: "uncertain", updatedAt: now } },
        ).catch(() => undefined);
      } else {
        await releaseContactReservationMongo(mongoDb, { ...snapshot, id: job.id }, now);
      }
    }
    const delayMs = computeBackoffWithJitter({
      attempt: attempts,
      baseMs: 10_000,
      maxDelayMs: 5 * 60 * 1000,
      jitterRatio: 0.25,
    });
    const updated = await jobsCol.findOneAndUpdate(
      { _id: job.id, leaseId: job.leaseId },
      {
        $set: {
          status,
          error: error instanceof Error ? error.message : "WhatsApp worker failed.",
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
        sourceQueue: "whatsapp_send_jobs",
        sourceJobId: job.id,
        userId: snapshot.userId || job.userId || null,
        payload: { leadId: snapshot.leadId || job.leadId },
        errorMessage: error instanceof Error ? error.message : "WhatsApp worker failed.",
        attemptCount: attempts,
        now,
      }).catch(() => undefined);
    }
    return Boolean(updated);
  }
  const jobRef = db.collection("whatsapp_send_jobs").doc(job.id);
  return db.runTransaction(async (transaction) => {
    const snapshot = await transaction.get(jobRef);
    if (!snapshot.exists || snapshot.get("leaseId") !== job.leaseId) return false;
    const attempts = Number(snapshot.get("attemptCount") || 1);
    const maxAttempts = Number(snapshot.get("maxAttempts") || MAX_ATTEMPTS);
    const uncertain = deliveryStarted;
    const terminal = uncertain || !retryable || attempts >= maxAttempts;
    const status = uncertain ? "uncertain" : terminal ? "failed" : "retrying";
    if (terminal) {
      if (uncertain) {
        await markUncertainContact(transaction, db, { ...job, ...snapshot.data(), id: job.id });
      } else {
        await releaseContactReservation(transaction, db, { ...job, ...snapshot.data(), id: job.id }, now);
      }
    }
    const delayMs = computeBackoffWithJitter({
      attempt: attempts,
      baseMs: 10_000,
      maxDelayMs: 5 * 60 * 1000,
      jitterRatio: 0.25,
    });
    transaction.update(jobRef, {
      status,
      error: error instanceof Error ? error.message : "WhatsApp worker failed.",
      ...(terminal ? { finishedAt: now } : { nextAttemptAt: new Date(now.getTime() + delayMs) }),
      leaseId: null,
      leaseExpiresAt: null,
      updatedAt: now,
    });
    return true;
  });
}

module.exports = {
  MAX_ATTEMPTS,
  MAX_ACTIVE_WA_JOBS_PER_USER,
  claimNextWhatsAppJob,
  completeWhatsAppJob,
  enqueueWhatsAppJobMongo,
  heartbeatWhatsAppJob,
  markWhatsAppDeliveryStarted,
  retryWhatsAppJob,
  whatsappJobId,
};
