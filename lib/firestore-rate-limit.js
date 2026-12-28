"use strict";

const { createHash } = require("node:crypto");
const { runFirestoreWithGuard } = require("./api-errors");

function asDate(value) {
  if (value?.toDate) return value.toDate();
  return value instanceof Date ? value : value ? new Date(value) : null;
}

async function enforceFirestoreRateLimit(db, key, limit, windowMs, now = new Date()) {
  const id = createHash("sha256").update(key).digest("hex");
  const ref = db.collection("apiRateLimits").doc(id);
  return runFirestoreWithGuard(
    () =>
      db.runTransaction(async (transaction) => {
        const snapshot = await transaction.get(ref);
        const current = snapshot.data() || {};
        const resetAt = asDate(current.resetAt);
        if (!snapshot.exists || !resetAt || resetAt.getTime() <= now.getTime()) {
          transaction.set(ref, {
            count: 1,
            resetAt: new Date(now.getTime() + windowMs),
            updatedAt: now,
          });
          return { allowed: true, retryAfter: 0 };
        }

        const count = Number(current.count);
        if (!Number.isSafeInteger(count) || count < 0) {
          throw new Error("Stored rate limit state is invalid.");
        }
        if (count >= limit) {
          return {
            allowed: false,
            retryAfter: Math.max(1, Math.ceil((resetAt.getTime() - now.getTime()) / 1000)),
          };
        }
        transaction.update(ref, { count: count + 1, updatedAt: now });
        return { allowed: true, retryAfter: 0 };
      }),
    2500,
  );
}

module.exports = { enforceFirestoreRateLimit };
