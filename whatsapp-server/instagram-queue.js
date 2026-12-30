"use strict";

const crypto = require("node:crypto");
const { enqueueDeadLetterJob } = require("../lib/dead-letter-queue");
const { computeBackoffWithJitter } = require("../lib/retry");

const DAILY_INSTAGRAM_FOLLOW_LIMIT = 30;
const MAX_ATTEMPTS = 3;
const MAX_ACTIVE_IG_JOBS_PER_USER = Math.max(5, Number(process.env.IG_MAX_QUEUED_PER_USER || 30));
const DEFAULT_FOLLOW_DELAY_MIN_MS = 45_000;
const DEFAULT_FOLLOW_DELAY_MAX_MS = 75_000;

function asDate(value) {
  if (value?.toDate) return value.toDate();
  return value instanceof Date ? value : value ? new Date(value) : null;
}

function instagramFollowJobId(uid, idempotencyKey) {
  return crypto.createHash("sha256").update(`ig:${uid}:${idempotencyKey}`).digest("hex");
}

function resolveFollowDelayMs(env = process.env, randomFn = Math.random) {
  const minRaw = Number(env.INSTAGRAM_FOLLOW_DELAY_MIN_MS ?? DEFAULT_FOLLOW_DELAY_MIN_MS);
  const maxRaw = Number(env.INSTAGRAM_FOLLOW_DELAY_MAX_MS ?? DEFAULT_FOLLOW_DELAY_MAX_MS);
  const minMs = Number.isFinite(minRaw) && minRaw >= 0 ? minRaw : DEFAULT_FOLLOW_DELAY_MIN_MS;
  const maxMs = Number.isFinite(maxRaw) && maxRaw >= minMs ? maxRaw : Math.max(minMs, DEFAULT_FOLLOW_DELAY_MAX_MS);
  if (maxMs === minMs) return minMs;
  return Math.round(minMs + randomFn() * (maxMs - minMs));
}

function queueError(message, status, code) {
  const error = new Error(message);
  error.status = status;
  if (code) error.code = code;
  return error;
}

async function releaseInstagramFollowReservation(transaction, db, job, now, terminalError) {
  const savedRef = db.collection("users").doc(job.userId).collection("savedLeads").doc(job.leadId);
  const userRef = db.collection("users").doc(job.userId);
  const [savedSnapshot, userSnapshot] = await Promise.all([
    transaction.get(savedRef),
    transaction.get(userRef),
  ]);
  if (savedSnapshot.exists && savedSnapshot.get("instagramJobId") === job.id) {
    transaction.set(savedRef, {
      instagramInProgress: false,
      instagramJobId: null,
      instagramStatus: "failed",
      instagramError: terminalError || "Instagram follow failed.",
    }, { merge: true });
  }
  if (userSnapshot.exists && job.followDay) {
    const user = userSnapshot.data() || {};
    if (user.instagramFollowDay === job.followDay) {
      transaction.set(userRef, {
        instagramFollowCount: Math.max(0, Number(user.instagramFollowCount ?? 0) - 1),
        updatedAt: now,
      }, { merge: true });
    }
  }
}

async function releaseInstagramFollowReservationMongo(mongoDb, job, now, terminalError) {
  await mongoDb.collection("saved_leads").updateOne(
    {
      _id: `${job.userId}:${job.leadId}`,
      instagramJobId: job.id,
      $or: [{ instagramFollowedAt: { $exists: false } }, { instagramFollowedAt: null }],
    },
    {
      $set: {
        instagramInProgress: false,
        instagramJobId: null,
        instagramStatus: "failed",
        instagramError: terminalError || "Instagram follow failed.",
        updatedAt: now,
      },
    },
  ).catch(() => undefined);
  await mongoDb.collection("saved_leads").updateOne(
    { _id: `${job.userId}:${job.leadId}`, instagramJobId: job.id, instagramFollowedAt: { $exists: true, $ne: null } },
    { $set: { instagramInProgress: false, instagramJobId: null, instagramError: null, updatedAt: now } },
  ).catch(() => undefined);
  if (job.followDay) {
    await mongoDb.collection("wallet_accounts").updateOne(
      { _id: job.userId, instagramFollowDay: job.followDay, instagramFollowCount: { $gt: 0 } },
      { $inc: { instagramFollowCount: -1 }, $set: { updatedAt: now } },
    ).catch(() => undefined);
  }
}

async function enqueueInstagramFollowJobMongo(mongoDb, {
  userId,
  leadId,
  targetHandle,
  targetUrl,
  idempotencyKey,
  now = new Date(),
  dailyLimit = DAILY_INSTAGRAM_FOLLOW_LIMIT,
}) {
  const jobsCol = mongoDb.collection("instagram_follow_jobs");
  const walletCol = mongoDb.collection("wallet_accounts");
  const savedCol = mongoDb.collection("saved_leads");
  const leadsCol = mongoDb.collection("leads");

  const jobId = instagramFollowJobId(userId, idempotencyKey);
  const cleanHandle = String(targetHandle || "").trim().toLowerCase();
  const payloadHash = crypto.createHash("sha256").update(`${leadId}\n${cleanHandle}`).digest("hex");
  const day = now.toISOString().slice(0, 10);

  const [existingJob, account, savedDoc, mainLeadDoc] = await Promise.all([
    jobsCol.findOne({ _id: jobId }),
    walletCol.findOne({ _id: userId }),
    savedCol.findOne({ _id: `${userId}:${leadId}` }),
    leadsCol.findOne({ _id: leadId }),
  ]);

  if (existingJob) {
    if (existingJob.payloadHash !== payloadHash) {
      throw queueError("Idempotency key was already used for a different Instagram follow target.", 409, "CONFLICT");
    }
    const currentCount = account?.instagramFollowDay === day ? Number(account.instagramFollowCount ?? 0) : 0;
    return {
      jobId,
      status: existingJob.status,
      attemptCount: existingJob.attemptCount || 0,
      reused: true,
      usedToday: currentCount,
      dailyLimit,
    };
  }

  if (!account) {
    throw queueError("User account was not found.", 404, "USER_NOT_FOUND");
  }
  const ownedLead = savedDoc || (mainLeadDoc && (mainLeadDoc.buyerUid === userId || mainLeadDoc.purchasedBy === userId || mainLeadDoc.buyerId === userId) ? mainLeadDoc : null);
  if (!ownedLead || (!savedDoc?.purchasedAt && !mainLeadDoc?.purchasedAt)) {
    throw queueError("Unlock this lead into Saved leads before following on Instagram.", 403, "LEAD_NOT_PURCHASED");
  }
  if (ownedLead.dndBlocked === true || savedDoc?.dndBlocked === true) {
    throw queueError("This contact is on your workspace DND / opt-out list.", 409, "CONTACT_OPTED_OUT");
  }
  if (ownedLead.instagramFollowedAt || ownedLead.instagramStatus === "followed" || ownedLead.instagramStatus === "requested") {
    throw queueError("This lead has already been followed on Instagram.", 409, "ALREADY_FOLLOWED");
  }
  if (ownedLead.instagramInProgress && ownedLead.instagramJobId) {
    const active = await jobsCol.findOne({ _id: ownedLead.instagramJobId });
    if (active && ["queued", "running", "retrying"].includes(active.status)) {
      const currentCount = account.instagramFollowDay === day ? Number(account.instagramFollowCount ?? 0) : 0;
      const activeUserJobs = typeof jobsCol.countDocuments === "function"
        ? await jobsCol.countDocuments({ userId, status: { $in: ["queued", "running", "retrying"] } })
        : 1;
      const queuePosition = Math.max(1, activeUserJobs);
      const delaySec = Math.max(15, Math.ceil(resolveFollowDelayMs(process.env, () => 0.5) / 1000));
      return {
        jobId: active.id || active._id,
        status: active.status,
        queued: ["queued", "retrying"].includes(active.status),
        attemptCount: active.attemptCount || 0,
        reused: true,
        usedToday: currentCount,
        dailyLimit,
        queuePosition,
        queuedCount: queuePosition,
        maxActivePerUser: MAX_ACTIVE_IG_JOBS_PER_USER,
        estimatedWaitSec: queuePosition * delaySec,
        message: `Queued (#${queuePosition} in your Instagram follow queue, est. ~${queuePosition * delaySec}s).`,
      };
    }
  }

  const activeStatuses = ["queued", "running", "retrying"];
  const activeUserJobs = typeof jobsCol.countDocuments === "function"
    ? await jobsCol.countDocuments({
      userId,
      status: { $in: activeStatuses },
      _id: { $ne: jobId },
    })
    : 0;
  if (activeUserJobs >= MAX_ACTIVE_IG_JOBS_PER_USER) {
    const error = queueError(
      `Your Instagram follow queue already has ${activeUserJobs} pending leads (max ${MAX_ACTIVE_IG_JOBS_PER_USER}). Wait for the current queue to progress before adding more.`,
      429,
      "USER_QUEUE_FULL",
    );
    error.retryAfterSec = 30;
    error.queueCount = activeUserJobs;
    error.maxActivePerUser = MAX_ACTIVE_IG_JOBS_PER_USER;
    throw error;
  }

  const updatedAccount = await walletCol.findOneAndUpdate(
    {
      _id: userId,
      $or: [
        { instagramFollowDay: { $ne: day } },
        { instagramFollowDay: day, instagramFollowCount: { $lt: dailyLimit } },
        { instagramFollowDay: day, instagramFollowCount: { $exists: false } },
      ],
    },
    [
      {
        $set: {
          instagramFollowCount: {
            $add: [{ $cond: [{ $eq: ["$instagramFollowDay", day] }, { $ifNull: ["$instagramFollowCount", 0] }, 0] }, 1],
          },
          instagramFollowDay: day,
          updatedAt: now,
        },
      },
    ],
    { returnDocument: "after" },
  );
  if (!updatedAccount) {
    throw queueError(
      `Daily Instagram follow limit of ${dailyLimit} leads has been reached. Come back tomorrow.`,
      429,
      "DAILY_LIMIT_REACHED",
    );
  }

  const nextFollowAllowed = asDate(account.nextInstagramFollowAt);
  const nextAttemptAt = nextFollowAllowed && nextFollowAllowed > now ? nextFollowAllowed : now;

  try {
    await jobsCol.insertOne({
      _id: jobId,
      id: jobId,
      userId,
      leadId,
      targetHandle: cleanHandle,
      targetUrl,
      payloadHash,
      status: "queued",
      attemptCount: 0,
      maxAttempts: MAX_ATTEMPTS,
      followDay: day,
      nextAttemptAt,
      leaseId: null,
      leaseExpiresAt: null,
      storage: "mongodb",
      createdAt: now,
      updatedAt: now,
    });
  } catch (error) {
    await walletCol.updateOne(
      { _id: userId, instagramFollowDay: day, instagramFollowCount: { $gt: 0 } },
      { $inc: { instagramFollowCount: -1 }, $set: { updatedAt: now } },
    ).catch(() => undefined);
    if (error?.code === 11000) {
      const concurrent = await jobsCol.findOne({ _id: jobId });
      if (concurrent) {
        if (concurrent.payloadHash !== payloadHash) {
          throw queueError("Idempotency key was already used for a different Instagram follow target.", 409, "CONFLICT");
        }
        return {
          jobId,
          status: concurrent.status,
          attemptCount: concurrent.attemptCount || 0,
          reused: true,
          usedToday: Number(updatedAccount.instagramFollowCount ?? 1) - 1,
          dailyLimit,
        };
      }
    }
    throw error;
  }

  await savedCol.updateOne(
    { _id: `${userId}:${leadId}` },
    {
      $set: {
        instagramInProgress: true,
        instagramJobId: jobId,
        instagramStatus: "queued",
        instagramTargetHandle: cleanHandle,
        instagramError: null,
        updatedAt: now,
      },
    },
    { upsert: true },
  );

  const queuePosition = activeUserJobs + 1;
  const delaySec = Math.max(15, Math.ceil(resolveFollowDelayMs(process.env, () => 0.5) / 1000));
  return {
    jobId,
    status: "queued",
    queued: true,
    attemptCount: 0,
    reused: false,
    usedToday: Number(updatedAccount.instagramFollowCount ?? 1),
    dailyLimit,
    queuePosition,
    queuedCount: queuePosition,
    maxActivePerUser: MAX_ACTIVE_IG_JOBS_PER_USER,
    estimatedWaitSec: queuePosition * delaySec,
    scheduledFor: nextAttemptAt.toISOString(),
    message: `Queued (#${queuePosition} in your Instagram follow queue, est. ~${queuePosition * delaySec}s).`,
  };
}

async function enqueueInstagramFollowJob(db, {
  userId,
  leadId,
  targetHandle,
  targetUrl,
  idempotencyKey,
  now = new Date(),
  dailyLimit = DAILY_INSTAGRAM_FOLLOW_LIMIT,
  mongoDb = null,
}) {
  if (mongoDb) {
    return enqueueInstagramFollowJobMongo(mongoDb, {
      userId,
      leadId,
      targetHandle,
      targetUrl,
      idempotencyKey,
      now,
      dailyLimit,
    });
  }
  const jobId = instagramFollowJobId(userId, idempotencyKey);
  const jobRef = db.collection("instagram_follow_jobs").doc(jobId);
  const userRef = db.collection("users").doc(userId);
  const savedRef = userRef.collection("savedLeads").doc(leadId);
  const cleanHandle = String(targetHandle || "").trim().toLowerCase();
  const payloadHash = crypto
    .createHash("sha256")
    .update(`${leadId}\n${cleanHandle}`)
    .digest("hex");
  const day = now.toISOString().slice(0, 10);

  return db.runTransaction(async (transaction) => {
    const [jobSnapshot, userSnapshot, savedSnapshot] = await Promise.all([
      transaction.get(jobRef),
      transaction.get(userRef),
      transaction.get(savedRef),
    ]);

    if (jobSnapshot.exists) {
      if (jobSnapshot.get("payloadHash") !== payloadHash) {
        throw queueError("Idempotency key was already used for a different Instagram follow target.", 409, "CONFLICT");
      }
      const userData = userSnapshot.data() || {};
      const currentCount = userData.instagramFollowDay === day ? Number(userData.instagramFollowCount ?? 0) : 0;
      return {
        jobId,
        status: jobSnapshot.get("status"),
        attemptCount: jobSnapshot.get("attemptCount") || 0,
        reused: true,
        usedToday: currentCount,
        dailyLimit,
      };
    }

    if (!userSnapshot.exists) {
      throw queueError("User account was not found.", 404, "USER_NOT_FOUND");
    }
    if (!savedSnapshot.exists || !savedSnapshot.get("purchasedAt")) {
      throw queueError("Unlock this lead into Saved leads before following on Instagram.", 403, "LEAD_NOT_PURCHASED");
    }

    const saved = savedSnapshot.data() || {};
    if (saved.dndBlocked === true) {
      throw queueError("This contact is on your workspace DND / opt-out list.", 409, "CONTACT_OPTED_OUT");
    }
    if (
      saved.instagramFollowedAt ||
      saved.instagramStatus === "followed" ||
      saved.instagramStatus === "requested"
    ) {
      throw queueError("This lead has already been followed on Instagram.", 409, "ALREADY_FOLLOWED");
    }

    if (saved.instagramInProgress && saved.instagramJobId) {
      const activeRef = db.collection("instagram_follow_jobs").doc(saved.instagramJobId);
      const activeSnapshot = await transaction.get(activeRef);
      if (
        activeSnapshot.exists &&
        ["queued", "running", "retrying"].includes(activeSnapshot.get("status"))
      ) {
        const userData = userSnapshot.data() || {};
        const currentCount = userData.instagramFollowDay === day ? Number(userData.instagramFollowCount ?? 0) : 0;
        return {
          jobId: activeSnapshot.id,
          status: activeSnapshot.get("status"),
          attemptCount: activeSnapshot.get("attemptCount") || 0,
          reused: true,
          usedToday: currentCount,
          dailyLimit,
        };
      }
    }

    const user = userSnapshot.data() || {};
    const currentCount = user.instagramFollowDay === day ? Number(user.instagramFollowCount ?? 0) : 0;
    if (currentCount >= dailyLimit) {
      throw queueError(
        `Daily Instagram follow limit of ${dailyLimit} leads has been reached. Come back tomorrow.`,
        429,
        "DAILY_LIMIT_REACHED",
      );
    }

    const nextFollowAllowed = asDate(user.nextInstagramFollowAt);
    const nextAttemptAt = nextFollowAllowed && nextFollowAllowed > now ? nextFollowAllowed : now;

    transaction.create(jobRef, {
      id: jobId,
      userId,
      leadId,
      targetHandle: cleanHandle,
      targetUrl,
      payloadHash,
      status: "queued",
      attemptCount: 0,
      maxAttempts: MAX_ATTEMPTS,
      followDay: day,
      nextAttemptAt,
      createdAt: now,
      updatedAt: now,
    });

    transaction.set(savedRef, {
      instagramInProgress: true,
      instagramJobId: jobId,
      instagramStatus: "queued",
      instagramTargetHandle: cleanHandle,
      instagramError: null,
    }, { merge: true });

    transaction.set(userRef, {
      instagramFollowDay: day,
      instagramFollowCount: currentCount + 1,
      updatedAt: now,
    }, { merge: true });

    return {
      jobId,
      status: "queued",
      queued: true,
      attemptCount: 0,
      reused: false,
      usedToday: currentCount + 1,
      dailyLimit,
      maxActivePerUser: MAX_ACTIVE_IG_JOBS_PER_USER,
      scheduledFor: nextAttemptAt.toISOString(),
    };
  });
}

async function claimNextInstagramFollowJobMongo(mongoDb, workerId, now = new Date(), leaseMs = 120_000) {
  const jobsCol = mongoDb.collection("instagram_follow_jobs");
  const walletCol = mongoDb.collection("wallet_accounts");
  const candidates = await jobsCol
    .find({ status: { $in: ["queued", "retrying", "running"] } })
    .sort({ createdAt: 1 })
    .limit(50)
    .toArray();

  const activeRunningUsers = new Set();
  for (const doc of candidates) {
    const leaseExpiresAt = asDate(doc.leaseExpiresAt);
    if (doc.status === "running" && leaseExpiresAt && leaseExpiresAt > now) {
      activeRunningUsers.add(doc.userId);
    }
  }

  let earliestWaitMs = null;

  for (const current of candidates) {
    const jobId = String(current.id || current._id || "");
    if (!jobId || activeRunningUsers.has(current.userId)) continue;

    const nextAttemptAt = asDate(current.nextAttemptAt);
    const leaseExpiresAt = asDate(current.leaseExpiresAt);
    if (["queued", "retrying"].includes(current.status) && nextAttemptAt && nextAttemptAt > now) {
      const waitMs = nextAttemptAt.getTime() - now.getTime();
      earliestWaitMs = earliestWaitMs === null ? waitMs : Math.min(earliestWaitMs, waitMs);
      continue;
    }

    const eligible = current.status === "queued"
      || current.status === "retrying"
      || (current.status === "running" && (!leaseExpiresAt || leaseExpiresAt <= now));
    if (!eligible) continue;

    const userData = (await walletCol.findOne({ _id: current.userId })) || {};
    const nextFollowAllowed = asDate(userData.nextInstagramFollowAt);
    if (nextFollowAllowed && nextFollowAllowed > now) {
      const waitMs = nextFollowAllowed.getTime() - now.getTime();
      earliestWaitMs = earliestWaitMs === null ? waitMs : Math.min(earliestWaitMs, waitMs);
      continue;
    }
    const userLockUntil = asDate(userData.instagramWorkerLockUntil);
    if (
      userLockUntil &&
      userLockUntil > now &&
      userData.instagramWorkerJobId &&
      userData.instagramWorkerJobId !== jobId
    ) {
      activeRunningUsers.add(current.userId);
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
            error: current.error || "Instagram follow exhausted its retry limit.",
            leaseId: null,
            leaseExpiresAt: null,
            finishedAt: now,
            updatedAt: now,
          },
        },
        { returnDocument: "after" },
      );
      if (failed) {
        await releaseInstagramFollowReservationMongo(
          mongoDb,
          { ...current, id: jobId },
          now,
          current.error || "Instagram follow exhausted its retry limit.",
        );
      }
      continue;
    }

    const leaseId = crypto.randomUUID();
    const newLeaseExpiry = new Date(now.getTime() + leaseMs);
    const claimed = await jobsCol.findOneAndUpdate(
      { _id: jobId, status: current.status, leaseId: current.leaseId ?? null },
      {
        $set: {
          status: "running",
          attemptCount: attempts + 1,
          leaseId,
          leaseOwner: workerId,
          leaseExpiresAt: newLeaseExpiry,
          updatedAt: now,
          error: null,
        },
      },
      { returnDocument: "after" },
    );
    if (claimed) {
      await walletCol.updateOne(
        { _id: current.userId },
        { $set: { instagramWorkerJobId: jobId, instagramWorkerLockUntil: newLeaseExpiry, updatedAt: now } },
        { upsert: true },
      );
      return { job: { ...claimed, id: jobId, storage: "mongodb" }, nextWaitMs: earliestWaitMs };
    }
  }

  return { job: null, nextWaitMs: earliestWaitMs };
}

async function claimNextInstagramFollowJob(db, workerId, now = new Date(), leaseMs = 120_000, { mongoDb = null, allowFirestore = true } = {}) {
  if (mongoDb) {
    const mongoClaimed = await claimNextInstagramFollowJobMongo(mongoDb, workerId, now, leaseMs);
    if (mongoClaimed?.job || !allowFirestore || !db) return mongoClaimed;
    if (typeof mongoClaimed?.nextWaitMs === "number") {
      return mongoClaimed;
    }
  }
  if (!db || !allowFirestore) return { job: null, nextWaitMs: null };
  const candidates = await db.collection("instagram_follow_jobs")
    .where("status", "in", ["queued", "retrying", "running"])
    .limit(50)
    .get();

  const sorted = [...candidates.docs].sort((a, b) => {
    const aMs = asDate(a.data()?.createdAt)?.getTime() || 0;
    const bMs = asDate(b.data()?.createdAt)?.getTime() || 0;
    return aMs - bMs;
  });

  // Track users with live unexpired running jobs so only one job runs per user at a time.
  const activeRunningUsers = new Set();
  for (const doc of sorted) {
    const data = doc.data() || {};
    const leaseExpiresAt = asDate(data.leaseExpiresAt);
    if (data.status === "running" && leaseExpiresAt && leaseExpiresAt > now) {
      activeRunningUsers.add(data.userId);
    }
  }

  let earliestWaitMs = null;

  for (const candidate of sorted) {
    const candidateData = candidate.data() || {};
    if (activeRunningUsers.has(candidateData.userId)) continue;

    const leaseId = crypto.randomUUID();
    const result = await db.runTransaction(async (transaction) => {
      const userRef = db.collection("users").doc(candidateData.userId);
      const [snapshot, userSnapshot] = await Promise.all([
        transaction.get(candidate.ref),
        transaction.get(userRef),
      ]);
      if (!snapshot.exists) return null;

      const current = snapshot.data() || {};
      const nextAttemptAt = asDate(current.nextAttemptAt);
      const leaseExpiresAt = asDate(current.leaseExpiresAt);

      if (current.status === "running" && leaseExpiresAt && leaseExpiresAt > now) {
        return { busyUser: current.userId };
      }

      if (["queued", "retrying"].includes(current.status) && nextAttemptAt && nextAttemptAt > now) {
        return { waitMs: nextAttemptAt.getTime() - now.getTime() };
      }

      const eligible =
        current.status === "queued" ||
        current.status === "retrying" ||
        (current.status === "running" && (!leaseExpiresAt || leaseExpiresAt <= now));
      if (!eligible) return null;

      // Enforce per-user sequential cooldown between consecutive follows ("ek ke baad ruke fir ek ho").
      const userData = userSnapshot.data() || {};
      const nextFollowAllowed = asDate(userData.nextInstagramFollowAt);
      if (nextFollowAllowed && nextFollowAllowed > now) {
        return { waitMs: nextFollowAllowed.getTime() - now.getTime() };
      }
      const userLockUntil = asDate(userData.instagramWorkerLockUntil);
      if (
        userLockUntil &&
        userLockUntil > now &&
        userData.instagramWorkerJobId &&
        userData.instagramWorkerJobId !== candidate.id
      ) {
        return { busyUser: current.userId };
      }

      const attempts = Number(current.attemptCount ?? 0);
      const maxAttempts = Number(current.maxAttempts ?? MAX_ATTEMPTS);
      if (attempts >= maxAttempts) {
        await releaseInstagramFollowReservation(
          transaction,
          db,
          { ...current, id: candidate.id },
          now,
          current.error || "Instagram follow exhausted its retry limit.",
        );
        transaction.update(candidate.ref, {
          status: "failed",
          error: current.error || "Instagram follow exhausted its retry limit.",
          leaseId: null,
          leaseExpiresAt: null,
          finishedAt: now,
          updatedAt: now,
        });
        return null;
      }

      const newLeaseExpiry = new Date(now.getTime() + leaseMs);
      transaction.update(candidate.ref, {
        status: "running",
        attemptCount: attempts + 1,
        leaseId,
        leaseOwner: workerId,
        leaseExpiresAt: newLeaseExpiry,
        updatedAt: now,
        error: null,
      });
      transaction.set(userRef, {
        instagramWorkerJobId: candidate.id,
        instagramWorkerLockUntil: newLeaseExpiry,
        updatedAt: now,
      }, { merge: true });

      return { job: { ...current, id: candidate.id, attemptCount: attempts + 1, leaseId } };
    });

    if (result?.busyUser) {
      activeRunningUsers.add(result.busyUser);
      continue;
    }
    if (typeof result?.waitMs === "number") {
      earliestWaitMs = earliestWaitMs === null ? result.waitMs : Math.min(earliestWaitMs, result.waitMs);
      continue;
    }
    if (result?.job) {
      return { job: result.job, nextWaitMs: earliestWaitMs };
    }
  }

  return { job: null, nextWaitMs: earliestWaitMs };
}

async function heartbeatInstagramFollowJob(db, job, now = new Date(), leaseMs = 120_000, { mongoDb = null } = {}) {
  if (job?.storage === "mongodb" && mongoDb) {
    const nextExpiry = new Date(now.getTime() + leaseMs);
    const updated = await mongoDb.collection("instagram_follow_jobs").findOneAndUpdate(
      { _id: job.id, status: "running", leaseId: job.leaseId },
      { $set: { leaseExpiresAt: nextExpiry, updatedAt: now } },
      { returnDocument: "after" },
    );
    if (!updated) return false;
    await mongoDb.collection("wallet_accounts").updateOne(
      { _id: job.userId },
      { $set: { instagramWorkerJobId: job.id, instagramWorkerLockUntil: nextExpiry, updatedAt: now } },
      { upsert: true },
    ).catch(() => undefined);
    return true;
  }
  const jobRef = db.collection("instagram_follow_jobs").doc(job.id);
  const userRef = db.collection("users").doc(job.userId);
  return db.runTransaction(async (transaction) => {
    const snapshot = await transaction.get(jobRef);
    if (
      !snapshot.exists ||
      snapshot.get("status") !== "running" ||
      snapshot.get("leaseId") !== job.leaseId
    ) {
      return false;
    }
    const nextExpiry = new Date(now.getTime() + leaseMs);
    transaction.update(jobRef, {
      leaseExpiresAt: nextExpiry,
      updatedAt: now,
    });
    transaction.set(userRef, {
      instagramWorkerJobId: job.id,
      instagramWorkerLockUntil: nextExpiry,
      updatedAt: now,
    }, { merge: true });
    return true;
  });
}

async function completeInstagramFollowJob(
  db,
  job,
  outcome = {},
  { now = new Date(), delayMs = resolveFollowDelayMs(), mongoDb = null } = {},
) {
  if (job?.storage === "mongodb" && mongoDb) {
    const followStatus = outcome.followState === "requested" ? "requested" : "followed";
    const nextAllowedAt = new Date(now.getTime() + Math.max(0, Number(delayMs) || 0));
    const updated = await mongoDb.collection("instagram_follow_jobs").findOneAndUpdate(
      { _id: job.id, status: "running", leaseId: job.leaseId },
      {
        $set: {
          status: "complete",
          followState: followStatus,
          alreadyFollowing: Boolean(outcome.alreadyFollowing),
          followedAt: now,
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
            instagramFollowedAt: now,
            instagramInProgress: false,
            instagramStatus: followStatus,
            instagramJobId: job.id,
            instagramTargetHandle: outcome.targetHandle || job.targetHandle || null,
            instagramError: null,
            updatedAt: now,
          },
        },
        { upsert: true },
      ),
      mongoDb.collection("wallet_accounts").updateOne(
        { _id: job.userId },
        {
          $set: {
            lastInstagramFollowAt: now,
            nextInstagramFollowAt: nextAllowedAt,
            instagramWorkerJobId: null,
            instagramWorkerLockUntil: null,
            updatedAt: now,
          },
        },
        { upsert: true },
      ),
    ]);
    return true;
  }
  const jobRef = db.collection("instagram_follow_jobs").doc(job.id);
  const userRef = db.collection("users").doc(job.userId);
  const savedRef = userRef.collection("savedLeads").doc(job.leadId);
  const followStatus = outcome.followState === "requested" ? "requested" : "followed";
  const nextAllowedAt = new Date(now.getTime() + Math.max(0, Number(delayMs) || 0));

  return db.runTransaction(async (transaction) => {
    const [jobSnapshot] = await Promise.all([
      transaction.get(jobRef),
      transaction.get(savedRef),
    ]);
    if (
      !jobSnapshot.exists ||
      jobSnapshot.get("status") !== "running" ||
      jobSnapshot.get("leaseId") !== job.leaseId
    ) {
      return false;
    }

    transaction.set(savedRef, {
      instagramFollowedAt: now,
      instagramInProgress: false,
      instagramStatus: followStatus,
      instagramJobId: job.id,
      instagramTargetHandle: outcome.targetHandle || job.targetHandle || null,
      instagramError: null,
    }, { merge: true });

    transaction.set(userRef, {
      lastInstagramFollowAt: now,
      nextInstagramFollowAt: nextAllowedAt,
      instagramWorkerJobId: null,
      instagramWorkerLockUntil: null,
      updatedAt: now,
    }, { merge: true });

    transaction.update(jobRef, {
      status: "complete",
      followState: followStatus,
      alreadyFollowing: Boolean(outcome.alreadyFollowing),
      followedAt: now,
      finishedAt: now,
      nextAllowedAt,
      leaseId: null,
      leaseExpiresAt: null,
      updatedAt: now,
    });
    return true;
  });
}

async function retryOrFailInstagramFollowJob(
  db,
  job,
  error,
  { retryable = true, now = new Date(), mongoDb = null } = {},
) {
  if (job?.storage === "mongodb" && mongoDb) {
    const jobsCol = mongoDb.collection("instagram_follow_jobs");
    const snapshot = await jobsCol.findOne({ _id: job.id, leaseId: job.leaseId });
    if (!snapshot) return false;
    const errorMessage = error instanceof Error ? error.message : String(error || "Instagram follow failed.");
    const attempts = Number(snapshot.attemptCount || 1);
    const maxAttempts = Number(snapshot.maxAttempts || MAX_ATTEMPTS);
    const terminal = !retryable || attempts >= maxAttempts;
    const status = terminal ? "failed" : "retrying";

    if (terminal) {
      await releaseInstagramFollowReservationMongo(
        mongoDb,
        { ...job, ...snapshot, id: job.id },
        now,
        errorMessage,
      );
    } else {
      await mongoDb.collection("saved_leads").updateOne(
        { _id: `${job.userId}:${job.leadId}` },
        {
          $set: {
            instagramStatus: "retrying",
            instagramInProgress: true,
            instagramError: errorMessage,
            updatedAt: now,
          },
        },
      ).catch(() => undefined);
    }

    await mongoDb.collection("wallet_accounts").updateOne(
      { _id: job.userId },
      { $set: { instagramWorkerJobId: null, instagramWorkerLockUntil: null, updatedAt: now } },
    ).catch(() => undefined);

    const retryDelayMs = computeBackoffWithJitter({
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
          ...(terminal ? { finishedAt: now } : { nextAttemptAt: new Date(now.getTime() + retryDelayMs) }),
          leaseId: null,
          leaseExpiresAt: null,
          updatedAt: now,
        },
      },
      { returnDocument: "after" },
    );
    if (terminal && updated) {
      await enqueueDeadLetterJob({
        mongoDb,
        sourceQueue: "instagram_follow_jobs",
        sourceJobId: job.id,
        userId: snapshot.userId || job.userId || null,
        payload: { leadId: snapshot.leadId || job.leadId, target: snapshot.targetHandle || job.targetHandle },
        errorMessage,
        attemptCount: attempts,
        now,
      }).catch(() => undefined);
    }
    return Boolean(updated);
  }
  const jobRef = db.collection("instagram_follow_jobs").doc(job.id);
  const userRef = db.collection("users").doc(job.userId);
  const errorMessage = error instanceof Error ? error.message : String(error || "Instagram follow failed.");

  return db.runTransaction(async (transaction) => {
    const snapshot = await transaction.get(jobRef);
    if (!snapshot.exists || snapshot.get("leaseId") !== job.leaseId) return false;
    const attempts = Number(snapshot.get("attemptCount") || 1);
    const maxAttempts = Number(snapshot.get("maxAttempts") || MAX_ATTEMPTS);
    const terminal = !retryable || attempts >= maxAttempts;
    const status = terminal ? "failed" : "retrying";

    if (terminal) {
      await releaseInstagramFollowReservation(
        transaction,
        db,
        { ...job, ...snapshot.data(), id: job.id },
        now,
        errorMessage,
      );
    } else {
      const savedRef = userRef.collection("savedLeads").doc(job.leadId);
      transaction.set(savedRef, {
        instagramStatus: "retrying",
        instagramInProgress: true,
        instagramError: errorMessage,
      }, { merge: true });
    }

    transaction.set(userRef, {
      instagramWorkerJobId: null,
      instagramWorkerLockUntil: null,
      updatedAt: now,
    }, { merge: true });

    const retryDelayMs = computeBackoffWithJitter({
      attempt: attempts,
      baseMs: 15_000,
      maxDelayMs: 2 * 60 * 1000,
      jitterRatio: 0.25,
    });
    transaction.update(jobRef, {
      status,
      error: errorMessage,
      ...(terminal ? { finishedAt: now } : { nextAttemptAt: new Date(now.getTime() + retryDelayMs) }),
      leaseId: null,
      leaseExpiresAt: null,
      updatedAt: now,
    });
    return true;
  });
}

module.exports = {
  DAILY_INSTAGRAM_FOLLOW_LIMIT,
  MAX_ATTEMPTS,
  MAX_ACTIVE_IG_JOBS_PER_USER,
  claimNextInstagramFollowJob,
  completeInstagramFollowJob,
  enqueueInstagramFollowJob,
  heartbeatInstagramFollowJob,
  instagramFollowJobId,
  resolveFollowDelayMs,
  retryOrFailInstagramFollowJob,
};
