import crypto from "node:crypto";
import apiErrorsModule from "../lib/api-errors.js";
import mongoClientModule from "../lib/mongo-client.js";
import walletLedger from "../lib/wallet-ledger.js";
import dlqModule from "../lib/dead-letter-queue.js";
import retryModule from "../lib/retry.js";
import ttlCacheModule from "../lib/ttl-cache.js";

const { enqueueDeadLetterJob } = dlqModule;
const { computeBackoffWithJitter } = retryModule;
const { invalidateCachePrefix } = ttlCacheModule;

const {
  isFirestoreQuotaOpen,
  isQuotaExceededError,
  markFirestoreQuotaExceeded,
  runFirestoreWithGuard,
} = apiErrorsModule;
const { isMongoConfigured, tryMongoCollection } = mongoClientModule;
const {
  applyDiscoveryBillingSettlement,
  prepareDiscoveryBillingSettlement,
  settleMongoDiscoveryJobBilling,
} = walletLedger;

const MAX_ATTEMPTS = 5;

function asDate(value) {
  if (value?.toDate) return value.toDate();
  return value instanceof Date ? value : value ? new Date(value) : null;
}

export function discoveryJobId(uid, idempotencyKey) {
  return crypto.createHash("sha256").update(`${uid}:${idempotencyKey}`).digest("hex");
}

async function claimNextMongoDiscoveryJob(workerId, now = new Date(), leaseMs = 180000) {
  if (!isMongoConfigured()) return null;
  const jobsCol = await tryMongoCollection("discovery_jobs");
  if (!jobsCol) return null;

  const candidates = await jobsCol
    .find({ status: { $in: ["queued", "retrying", "running"] } })
    .sort({ createdAtMs: 1, createdAt: 1 })
    .limit(50)
    .toArray();

  for (const candidate of candidates) {
    const jobId = String(candidate.id || candidate._id || "");
    if (!jobId) continue;
    const nextAttemptAt = asDate(candidate.nextAttemptAt);
    const leaseExpiresAt = asDate(candidate.leaseExpiresAt);
    const isDue = candidate.status === "queued"
      || (candidate.status === "retrying" && (!nextAttemptAt || nextAttemptAt <= now))
      || (candidate.status === "running" && (!leaseExpiresAt || leaseExpiresAt <= now));
    if (!isDue) continue;

    const attempts = Number(candidate.attemptCount ?? 0);
    const maxAttempts = Number(candidate.maxAttempts ?? MAX_ATTEMPTS);
    if (attempts >= maxAttempts) {
      const settled = await settleMongoDiscoveryJobBilling(candidate, Number(candidate.saved ?? 0), now);
      await jobsCol.updateOne(
        {
          _id: jobId,
          status: candidate.status,
          leaseId: candidate.leaseId ?? null,
        },
        {
          $set: {
            status: "failed",
            error: candidate.error || "Discovery job exhausted its retry limit.",
            billingSettled: settled.settled,
            refundedPaise: settled.refundedPaise,
            finishedAt: now,
            leaseId: null,
            leaseExpiresAt: null,
            updatedAt: now,
          },
        },
      );
      continue;
    }

    const leaseId = crypto.randomUUID();
    const claimed = await jobsCol.findOneAndUpdate(
      {
        _id: jobId,
        status: candidate.status,
        leaseId: candidate.leaseId ?? null,
      },
      {
        $set: {
          status: "running",
          attemptCount: attempts + 1,
          leaseId,
          leaseOwner: workerId,
          leaseExpiresAt: new Date(now.getTime() + leaseMs),
          startedAt: candidate.startedAt || now,
          updatedAt: now,
          error: null,
        },
      },
      { returnDocument: "after" },
    );
    if (claimed) {
      if (claimed.userId) {
        invalidateCachePrefix(`discover:job:${claimed.userId}`);
        invalidateCachePrefix(`discover:latest:${claimed.userId}`);
      }
      return {
        ...claimed,
        id: String(claimed.id || claimed._id || jobId),
        storage: "mongodb",
      };
    }
  }
  return null;
}

export async function claimNextDiscoveryJob(db, workerId, now = new Date(), leaseMs = 180000) {
  const mongoClaimed = await claimNextMongoDiscoveryJob(workerId, now, leaseMs);
  if (mongoClaimed) return mongoClaimed;
  if (!db || isFirestoreQuotaOpen()) return null;

  let candidates;
  try {
    candidates = await runFirestoreWithGuard(
      () => db.collection("discoveryJobs").where("status", "in", ["queued", "retrying", "running"]).limit(50).get(),
      5000,
    );
  } catch (error) {
    if (isQuotaExceededError(error) || error?.code === "DEADLINE_EXCEEDED") {
      markFirestoreQuotaExceeded();
      return null;
    }
    throw error;
  }

  for (const candidate of candidates.docs) {
    const leaseId = crypto.randomUUID();
    const claimed = await db.runTransaction(async (transaction) => {
      const currentSnapshot = await transaction.get(candidate.ref);
      if (!currentSnapshot.exists) return null;
      const current = currentSnapshot.data() || {};
      const nextAttemptAt = asDate(current.nextAttemptAt);
      const leaseExpiresAt = asDate(current.leaseExpiresAt);
      const isDue = current.status === "queued"
        || (current.status === "retrying" && (!nextAttemptAt || nextAttemptAt <= now))
        || (current.status === "running" && (!leaseExpiresAt || leaseExpiresAt <= now));
      if (!isDue) return null;

      const attempts = Number(current.attemptCount ?? 0);
      const maxAttempts = Number(current.maxAttempts ?? MAX_ATTEMPTS);
      if (attempts >= maxAttempts) {
        const settlement = await prepareDiscoveryBillingSettlement(
          transaction,
          db,
          currentSnapshot,
          Number(current.saved ?? 0),
        );
        const billingUpdate = applyDiscoveryBillingSettlement(transaction, settlement, now);
        transaction.update(candidate.ref, {
          status: "failed",
          error: current.error || "Discovery job exhausted its retry limit.",
          ...(billingUpdate || {}),
          finishedAt: now,
          leaseId: null,
          leaseExpiresAt: null,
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
        startedAt: current.startedAt || now,
        updatedAt: now,
        error: null,
      });
      return { ...current, id: candidate.id, attemptCount: attempts + 1, leaseId };
    });
    if (claimed) return claimed;
  }
  return null;
}

export async function heartbeatDiscoveryJob(db, jobId, leaseId, now = new Date(), leaseMs = 180000) {
  if (isMongoConfigured()) {
    const jobsCol = await tryMongoCollection("discovery_jobs");
    if (jobsCol) {
      const updated = await jobsCol.findOneAndUpdate(
        { _id: jobId, status: "running", leaseId },
        { $set: { leaseExpiresAt: new Date(now.getTime() + leaseMs), updatedAt: now } },
        { returnDocument: "after" },
      );
      if (updated) return true;
      const existsInMongo = await jobsCol.findOne({ _id: jobId }, { projection: { _id: 1 } }).catch(() => null);
      if (existsInMongo) return false;
    }
  }
  if (!db || isFirestoreQuotaOpen()) return false;
  const ref = db.collection("discoveryJobs").doc(jobId);
  return db.runTransaction(async (transaction) => {
    const snapshot = await transaction.get(ref);
    if (!snapshot.exists || snapshot.get("status") !== "running" || snapshot.get("leaseId") !== leaseId) {
      return false;
    }
    transaction.update(ref, {
      leaseExpiresAt: new Date(now.getTime() + leaseMs),
      updatedAt: now,
    });
    return true;
  });
}

export async function finishDiscoveryJob(db, jobId, leaseId, result, now = new Date()) {
  if (isMongoConfigured()) {
    const jobsCol = await tryMongoCollection("discovery_jobs");
    const mongoJob = jobsCol ? await jobsCol.findOne({ _id: jobId }).catch(() => null) : null;
    if (mongoJob) {
      if (mongoJob.status !== "running" || mongoJob.leaseId !== leaseId) {
        return false;
      }
      const saved = Number(result.saved ?? 0);
      const found = Number(result.found ?? 0);
      const billing = await settleMongoDiscoveryJobBilling(mongoJob, saved, now);
      const hasLeads = saved > 0 || found > 0;
      const baseWarning = result.warning || "";
      const refundNote = billing?.refundedPaise > 0
        ? `Unused ₹${billing.refundedPaise / 100} was refunded to your wallet.`
        : "";
      const combinedWarning = [baseWarning, refundNote].filter(Boolean).join(" ") || null;
      const updated = await jobsCol.findOneAndUpdate(
        { _id: jobId, status: "running", leaseId },
        {
          $set: {
            status: hasLeads ? "complete" : "failed",
            found,
            saved,
            candidateCount: Number(result.candidateCount ?? 0),
            skippedNoPhone: Number(result.skippedNoPhone ?? 0),
            skippedInvalidName: Number(result.skippedInvalidName ?? 0),
            alreadyAvailable: Number(result.alreadyAvailable ?? 0),
            ...(Array.isArray(result.providersUsed) ? { providersUsed: result.providersUsed } : {}),
            ...(billing ? {
              billingSettled: Boolean(billing.settled),
              ...(billing.billingSettledAt ? { billingSettledAt: billing.billingSettledAt } : {}),
              ...(typeof billing.finalChargedPaise === "number" ? { finalChargedPaise: billing.finalChargedPaise } : {}),
              refundedPaise: Number(billing.refundedPaise ?? 0),
            } : {}),
            warning: combinedWarning,
            error: hasLeads
              ? null
              : result.skippedNoPhone
                ? `No matching leads with valid Indian mobile numbers were found. ${result.skippedNoPhone} listings had no valid number.`
                : "No new matching leads were found. Try a broader category or another city.",
            finishedAt: now,
            leaseId: null,
            leaseExpiresAt: null,
            updatedAt: now,
          },
        },
        { returnDocument: "after" },
      );
      if (updated && mongoJob.userId) {
        invalidateCachePrefix(`discover:job:${mongoJob.userId}`);
        invalidateCachePrefix(`discover:latest:${mongoJob.userId}`);
        if (saved > 0 && mongoJob.autoSave) {
          invalidateCachePrefix(`leads:saved:${mongoJob.userId}`);
        }
      }
      return Boolean(updated);
    }
  }
  if (!db || isFirestoreQuotaOpen()) return false;
  const ref = db.collection("discoveryJobs").doc(jobId);
  return db.runTransaction(async (transaction) => {
    const snapshot = await transaction.get(ref);
    if (!snapshot.exists || snapshot.get("status") !== "running" || snapshot.get("leaseId") !== leaseId) {
      return false;
    }
    const saved = Number(result.saved ?? 0);
    const found = Number(result.found ?? 0);
    const settlement = await prepareDiscoveryBillingSettlement(transaction, db, snapshot, saved);
    const billingUpdate = applyDiscoveryBillingSettlement(transaction, settlement, now);
    const hasLeads = saved > 0 || found > 0;
    const baseWarning = result.warning || "";
    const refundNote = billingUpdate?.refundedPaise > 0
      ? `Unused ₹${billingUpdate.refundedPaise / 100} was refunded to your wallet.`
      : "";
    const combinedWarning = [baseWarning, refundNote].filter(Boolean).join(" ") || null;
    transaction.update(ref, {
      status: hasLeads ? "complete" : "failed",
      found,
      saved,
      candidateCount: Number(result.candidateCount ?? 0),
      skippedNoPhone: Number(result.skippedNoPhone ?? 0),
      skippedInvalidName: Number(result.skippedInvalidName ?? 0),
      alreadyAvailable: Number(result.alreadyAvailable ?? 0),
      ...(Array.isArray(result.providersUsed) ? { providersUsed: result.providersUsed } : {}),
      ...(billingUpdate || {}),
      warning: combinedWarning,
      error: hasLeads
        ? null
        : result.skippedNoPhone
          ? `No matching leads with valid Indian mobile numbers were found. ${result.skippedNoPhone} listings had no valid number.`
          : "No new matching leads were found. Try a broader category or another city.",
      finishedAt: now,
      leaseId: null,
      leaseExpiresAt: null,
      updatedAt: now,
    });
    return true;
  });
}

export async function retryDiscoveryJob(db, job, leaseId, error, now = new Date()) {
  if (isMongoConfigured()) {
    const jobsCol = await tryMongoCollection("discovery_jobs");
    const mongoJob = jobsCol ? await jobsCol.findOne({ _id: job.id }).catch(() => null) : null;
    if (mongoJob) {
      if (mongoJob.status !== "running" || mongoJob.leaseId !== leaseId) {
        return false;
      }
      const attempts = Number(mongoJob.attemptCount || 1);
      const maxAttempts = Number(mongoJob.maxAttempts || MAX_ATTEMPTS);
      const terminal = attempts >= maxAttempts;
      const delayMs = computeBackoffWithJitter({
        attempt: attempts,
        baseMs: 10_000,
        maxDelayMs: 5 * 60 * 1000,
        jitterRatio: 0.25,
      });
      const billing = terminal
        ? await settleMongoDiscoveryJobBilling(mongoJob, Number(mongoJob.saved ?? 0), now)
        : null;
      const updated = await jobsCol.findOneAndUpdate(
        { _id: job.id, status: "running", leaseId },
        {
          $set: {
            status: terminal ? "failed" : "retrying",
            error: error instanceof Error ? error.message : "Discovery worker failed.",
            nextAttemptAt: terminal ? null : new Date(now.getTime() + delayMs),
            ...(billing ? {
              billingSettled: Boolean(billing.settled),
              ...(billing.billingSettledAt ? { billingSettledAt: billing.billingSettledAt } : {}),
              ...(typeof billing.finalChargedPaise === "number" ? { finalChargedPaise: billing.finalChargedPaise } : {}),
              refundedPaise: Number(billing.refundedPaise ?? 0),
            } : {}),
            ...(terminal ? { finishedAt: now } : {}),
            leaseId: null,
            leaseExpiresAt: null,
            updatedAt: now,
          },
        },
        { returnDocument: "after" },
      );
      if (updated && mongoJob.userId) {
        invalidateCachePrefix(`discover:job:${mongoJob.userId}`);
        invalidateCachePrefix(`discover:latest:${mongoJob.userId}`);
      }
      if (terminal && updated) {
        await enqueueDeadLetterJob({
          sourceQueue: "discovery_jobs",
          sourceJobId: job.id,
          userId: mongoJob.userId || null,
          payload: {
            category: mongoJob.category,
            city: mongoJob.city,
            mode: mongoJob.mode,
          },
          errorMessage: error instanceof Error ? error.message : "Discovery worker failed.",
          attemptCount: attempts,
          now,
        }).catch(() => undefined);
      }
      return Boolean(updated);
    }
  }
  if (!db || isFirestoreQuotaOpen()) return false;
  const ref = db.collection("discoveryJobs").doc(job.id);
  return db.runTransaction(async (transaction) => {
    const snapshot = await transaction.get(ref);
    if (!snapshot.exists || snapshot.get("status") !== "running" || snapshot.get("leaseId") !== leaseId) {
      return false;
    }
    const attempts = Number(snapshot.get("attemptCount") || 1);
    const maxAttempts = Number(snapshot.get("maxAttempts") || MAX_ATTEMPTS);
    const terminal = attempts >= maxAttempts;
    const delayMs = computeBackoffWithJitter({
      attempt: attempts,
      baseMs: 10_000,
      maxDelayMs: 5 * 60 * 1000,
      jitterRatio: 0.25,
    });
    const settlement = terminal
      ? await prepareDiscoveryBillingSettlement(transaction, db, snapshot, Number(snapshot.get("saved") ?? 0))
      : null;
    const billingUpdate = applyDiscoveryBillingSettlement(transaction, settlement, now);
    transaction.update(ref, {
      status: terminal ? "failed" : "retrying",
      error: error instanceof Error ? error.message : "Discovery worker failed.",
      nextAttemptAt: terminal ? null : new Date(now.getTime() + delayMs),
      ...(billingUpdate || {}),
      ...(terminal ? { finishedAt: now } : {}),
      leaseId: null,
      leaseExpiresAt: null,
      updatedAt: now,
    });
    return true;
  });
}

export const discoveryRetryLimit = MAX_ATTEMPTS;
