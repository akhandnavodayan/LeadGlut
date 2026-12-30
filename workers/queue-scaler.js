"use strict";

const os = require("node:os");
const { isMongoConfigured, tryMongoCollection } = require("../lib/mongo-client");

const DEFAULT_MIN_WORKERS = 1;
const DEFAULT_MAX_WORKERS = 4;
const DEFAULT_SCALE_UP_WAIT_MS = 60_000;
const DEFAULT_SCALE_DOWN_COOLDOWN_MS = 120_000;
const DEFAULT_MIN_FREE_MEM_MB = 180;

function resolveWorkerBounds(options = {}) {
  const envMax = Number(process.env.DISCOVERY_MAX_WORKERS || options.maxWorkers || DEFAULT_MAX_WORKERS);
  const minWorkers = Math.max(1, Math.min(4, Math.floor(Number(options.minWorkers ?? DEFAULT_MIN_WORKERS) || 1)));
  const maxWorkers = Math.max(minWorkers, Math.min(8, Math.floor(Number.isFinite(envMax) ? envMax : DEFAULT_MAX_WORKERS)));
  return { minWorkers, maxWorkers };
}

function getSystemFreeMemMb() {
  return Math.round(os.freemem() / (1024 * 1024));
}

/**
 * Computes bounded worker concurrency from queued backlog age, max ceiling, VM memory headroom,
 * and a slow scale-down cooldown so short lulls never thrash active browsers.
 */
function computeTargetWorkerCount(input = {}) {
  const { minWorkers, maxWorkers } = resolveWorkerBounds(input);
  const currentWorkers = Math.max(
    minWorkers,
    Math.min(maxWorkers, Math.floor(Number(input.currentWorkers ?? minWorkers) || minWorkers)),
  );
  const queuedCount = Math.max(0, Math.floor(Number(input.queuedCount ?? 0) || 0));
  const oldestQueuedAgeMs = Math.max(0, Number(input.oldestQueuedAgeMs ?? 0) || 0);
  const scaleUpWaitMs = Math.max(5_000, Number(input.scaleUpWaitMs ?? DEFAULT_SCALE_UP_WAIT_MS) || DEFAULT_SCALE_UP_WAIT_MS);
  const scaleDownCooldownMs = Math.max(
    5_000,
    Number(input.scaleDownCooldownMs ?? DEFAULT_SCALE_DOWN_COOLDOWN_MS) || DEFAULT_SCALE_DOWN_COOLDOWN_MS,
  );
  const nowMs = Number(input.nowMs ?? Date.now()) || Date.now();
  const lastScaleDownAtMs = Number(input.lastScaleDownAtMs ?? 0) || 0;
  const freeMemMb = input.freeMemMb === null || input.freeMemMb === undefined
    ? null
    : Math.max(0, Number(input.freeMemMb) || 0);
  const minFreeMemMb = Math.max(64, Number(input.minFreeMemMb ?? DEFAULT_MIN_FREE_MEM_MB) || DEFAULT_MIN_FREE_MEM_MB);

  // Guard VM RAM and Mongo M0 connections before scaling up
  if (freeMemMb !== null && freeMemMb < minFreeMemMb && currentWorkers > minWorkers) {
    return {
      targetWorkers: currentWorkers - 1,
      scaledDirection: "down",
      reason: `free_mem_low (${freeMemMb}MB < ${minFreeMemMb}MB)`,
    };
  }

  const hasBacklogPressure = queuedCount > currentWorkers && oldestQueuedAgeMs >= scaleUpWaitMs;
  if (hasBacklogPressure && currentWorkers < maxWorkers && (freeMemMb === null || freeMemMb >= minFreeMemMb)) {
    const step = oldestQueuedAgeMs >= scaleUpWaitMs * 2 && queuedCount - currentWorkers >= 2 ? 2 : 1;
    const targetWorkers = Math.min(maxWorkers, Math.min(queuedCount, currentWorkers + step));
    if (targetWorkers > currentWorkers) {
      return {
        targetWorkers,
        scaledDirection: "up",
        reason: `oldest_job_wait_${Math.round(oldestQueuedAgeMs / 1000)}s_queued_${queuedCount}`,
      };
    }
  }

  const backlogSubsided = queuedCount === 0 || (queuedCount < currentWorkers && oldestQueuedAgeMs < scaleUpWaitMs / 2);
  if (backlogSubsided && currentWorkers > minWorkers) {
    const elapsedSinceScaleDown = nowMs - lastScaleDownAtMs;
    if (lastScaleDownAtMs === 0 || elapsedSinceScaleDown >= scaleDownCooldownMs) {
      return {
        targetWorkers: currentWorkers - 1,
        scaledDirection: "down",
        reason: "backlog_drained_slow_scale_down",
      };
    }
  }

  return {
    targetWorkers: currentWorkers,
    scaledDirection: "hold",
    reason: "within_steady_bounds",
  };
}

async function getMongoQueueBacklogStats(now = new Date()) {
  if (!isMongoConfigured()) {
    return { queuedCount: 0, oldestQueuedAgeMs: 0 };
  }
  const jobsCol = await tryMongoCollection("discovery_jobs");
  if (!jobsCol) {
    return { queuedCount: 0, oldestQueuedAgeMs: 0 };
  }

  const filter = { status: { $in: ["queued", "retrying"] }, nextAttemptAt: { $lte: now } };
  const [queuedCount, sampleOldest] = await Promise.all([
    jobsCol.countDocuments(filter).catch(() => 0),
    jobsCol.find(filter).sort({ nextAttemptAt: 1 }).limit(1).toArray().catch(() => []),
  ]);

  let oldestQueuedAgeMs = 0;
  if (sampleOldest.length > 0) {
    const doc = sampleOldest[0];
    const basis = doc.nextAttemptAt || doc.createdAt;
    const basisMs = basis instanceof Date ? basis.getTime() : new Date(basis || now).getTime();
    if (Number.isFinite(basisMs) && basisMs < now.getTime()) {
      oldestQueuedAgeMs = now.getTime() - basisMs;
    }
  }

  return {
    queuedCount: Math.max(0, Number(queuedCount) || 0),
    oldestQueuedAgeMs: Math.max(0, oldestQueuedAgeMs),
  };
}

module.exports = {
  DEFAULT_MAX_WORKERS,
  DEFAULT_MIN_FREE_MEM_MB,
  DEFAULT_MIN_WORKERS,
  DEFAULT_SCALE_DOWN_COOLDOWN_MS,
  DEFAULT_SCALE_UP_WAIT_MS,
  computeTargetWorkerCount,
  getMongoQueueBacklogStats,
  getSystemFreeMemMb,
  resolveWorkerBounds,
};
