import crypto from "node:crypto";

const MAX_ATTEMPTS = 5;

function asDate(value) {
  if (value?.toDate) return value.toDate();
  return value instanceof Date ? value : value ? new Date(value) : null;
}

export function discoveryJobId(uid, idempotencyKey) {
  return crypto.createHash("sha256").update(`${uid}:${idempotencyKey}`).digest("hex");
}

export async function claimNextDiscoveryJob(db, workerId, now = new Date(), leaseMs = 180000) {
  const candidates = await db.collection("discoveryJobs")
    .where("status", "in", ["queued", "retrying", "running"])
    .limit(50)
    .get();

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
        transaction.update(candidate.ref, {
          status: "failed",
          error: current.error || "Discovery job exhausted its retry limit.",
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
  const ref = db.collection("discoveryJobs").doc(jobId);
  return db.runTransaction(async (transaction) => {
    const snapshot = await transaction.get(ref);
    if (!snapshot.exists || snapshot.get("status") !== "running" || snapshot.get("leaseId") !== leaseId) {
      return false;
    }
    transaction.update(ref, {
      status: result.found > 0 ? "complete" : "failed",
      found: result.found,
      saved: result.saved,
      ...(result.warning ? { warning: result.warning } : {}),
      ...(result.found > 0 ? {} : { error: "No new matching leads were found." }),
      finishedAt: now,
      leaseId: null,
      leaseExpiresAt: null,
      updatedAt: now,
    });
    return true;
  });
}

export async function retryDiscoveryJob(db, job, leaseId, error, now = new Date()) {
  const ref = db.collection("discoveryJobs").doc(job.id);
  return db.runTransaction(async (transaction) => {
    const snapshot = await transaction.get(ref);
    if (!snapshot.exists || snapshot.get("status") !== "running" || snapshot.get("leaseId") !== leaseId) {
      return false;
    }
    const attempts = Number(snapshot.get("attemptCount") || 1);
    const maxAttempts = Number(snapshot.get("maxAttempts") || MAX_ATTEMPTS);
    const terminal = attempts >= maxAttempts;
    const delayMs = Math.min(5 * 60 * 1000, 10000 * (2 ** Math.max(0, attempts - 1)));
    transaction.update(ref, {
      status: terminal ? "failed" : "retrying",
      error: error instanceof Error ? error.message : "Discovery worker failed.",
      nextAttemptAt: terminal ? null : new Date(now.getTime() + delayMs),
      ...(terminal ? { finishedAt: now } : {}),
      leaseId: null,
      leaseExpiresAt: null,
      updatedAt: now,
    });
    return true;
  });
}

export const discoveryRetryLimit = MAX_ATTEMPTS;
