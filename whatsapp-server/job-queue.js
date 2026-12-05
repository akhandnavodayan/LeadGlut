"use strict";

const crypto = require("node:crypto");

const MAX_ATTEMPTS = 5;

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

async function claimNextWhatsAppJob(db, workerId, now = new Date(), leaseMs = 120000) {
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

async function markWhatsAppDeliveryStarted(db, job, now = new Date()) {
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

async function heartbeatWhatsAppJob(db, job, now = new Date(), leaseMs = 120000) {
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

async function completeWhatsAppJob(db, job, messageId, now = new Date()) {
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

async function retryWhatsAppJob(db, job, error, { retryable = true, deliveryStarted = false, now = new Date() } = {}) {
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
    const delayMs = Math.min(5 * 60 * 1000, 10000 * (2 ** Math.max(0, attempts - 1)));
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
  claimNextWhatsAppJob,
  completeWhatsAppJob,
  heartbeatWhatsAppJob,
  markWhatsAppDeliveryStarted,
  retryWhatsAppJob,
  whatsappJobId,
};
