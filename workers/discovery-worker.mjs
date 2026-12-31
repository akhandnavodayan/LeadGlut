import crypto from "node:crypto";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { cert, getApps, initializeApp } from "firebase-admin/app";
import { getFirestore } from "firebase-admin/firestore";
import apiErrorsModule from "../lib/api-errors.js";
import firebaseCertModule from "../lib/firebase-cert.js";

for (const envUrl of [
  new URL("../.env.local", import.meta.url),
  new URL("../../.env", import.meta.url),
]) {
  const envPath = fileURLToPath(envUrl);
  if (existsSync(envPath)) {
    try {
      process.loadEnvFile?.(envPath);
    } catch {
      // Optional env fallback when worker runs directly without `--env-file`.
    }
  }
}
import mongoClientModule from "../lib/mongo-client.js";
import realtimeBusModule from "../lib/realtime-bus.js";
import {
  claimNextDiscoveryJob,
  finishDiscoveryJob,
  heartbeatDiscoveryJob,
  retryDiscoveryJob,
} from "./discovery-queue.mjs";
import { processDiscoveryJob } from "./discovery-runner.mjs";
import queueScalerModule from "./queue-scaler.js";

const { isQuotaExceededError, markFirestoreQuotaExceeded } = apiErrorsModule;
const { closeMongoClient, isMongoConfigured } = mongoClientModule;
const { closeRealtimeBus, publishWorkspaceEvent } = realtimeBusModule;
const {
  computeTargetWorkerCount,
  getMongoQueueBacklogStats,
  getSystemFreeMemMb,
  resolveWorkerBounds,
} = queueScalerModule;

const { normalizePrivateKeyString, parseFirebaseServiceAccountJson } = firebaseCertModule;

function firebaseApp() {
  if (getApps().length) return getApps()[0];
  if (process.env.FIREBASE_SERVICE_ACCOUNT_JSON) {
    return initializeApp({ credential: cert(parseFirebaseServiceAccountJson(process.env.FIREBASE_SERVICE_ACCOUNT_JSON)) });
  }
  const projectId = process.env.FIREBASE_PROJECT_ID;
  const clientEmail = process.env.FIREBASE_CLIENT_EMAIL;
  const privateKey = typeof process.env.FIREBASE_PRIVATE_KEY === "string"
    ? normalizePrivateKeyString(process.env.FIREBASE_PRIVATE_KEY)
    : undefined;
  if (!projectId || !clientEmail || !privateKey) {
    if (isMongoConfigured()) return null;
    throw new Error("Firebase Admin credentials are not configured for the discovery worker.");
  }
  return initializeApp({ credential: cert({ projectId, clientEmail, privateKey }) });
}

const app = firebaseApp();
const db = app ? getFirestore(app) : null;
const workerId = process.env.DISCOVERY_WORKER_ID || `discovery-${crypto.randomUUID()}`;
let stopping = false;

async function runSlot(slotState) {
  let idleDelayMs = 3000;
  while (!stopping && !slotState.stopRequested) {
    let job = null;
    try {
      job = await claimNextDiscoveryJob(db, slotState.slotWorkerId);
    } catch (error) {
      const isQuota = isQuotaExceededError(error);
      if (isQuota) markFirestoreQuotaExceeded();
      console.error(`Discovery queue poll error (${slotState.slotWorkerId}):`, error);
      idleDelayMs = isQuota && !isMongoConfigured() ? 60000 : Math.min(30000, idleDelayMs + 5000);
      await new Promise((resolve) => setTimeout(resolve, idleDelayMs));
      continue;
    }
    if (!job) {
      await new Promise((resolve) => setTimeout(resolve, idleDelayMs));
      idleDelayMs = Math.min(30000, idleDelayMs + 5000);
      continue;
    }
    idleDelayMs = 3000;

    if (job.userId) {
      void publishWorkspaceEvent(String(job.userId), "discovery_job", {
        id: job.id,
        status: "running",
        found: Number(job.found ?? 0),
        saved: Number(job.saved ?? 0),
        message: "Discovery worker running...",
      });
    }

    const heartbeat = setInterval(() => {
      void heartbeatDiscoveryJob(db, job.id, job.leaseId)
        .then((active) => {
          if (!active) console.warn(`Discovery job ${job.id} lost its lease.`);
        })
        .catch((error) => console.error(`Discovery heartbeat failed for ${job.id}:`, error));
    }, 30000);
    try {
      const result = await processDiscoveryJob(db, job, job.leaseId);
      await finishDiscoveryJob(db, job.id, job.leaseId, result);
      if (job.userId) {
        void publishWorkspaceEvent(String(job.userId), "discovery_job", {
          id: job.id,
          status: "complete",
          found: Number(result.found ?? 0),
          saved: Number(result.saved ?? 0),
          message: `Completed: ${result.found} found, ${result.saved} new.`,
          autoSave: Boolean(job.autoSave),
        });
      }
      console.info(`Discovery job ${job.id} (${slotState.slotWorkerId}) completed: ${result.found} found, ${result.saved} new.`);
    } catch (error) {
      await retryDiscoveryJob(db, job, job.leaseId, error);
      if (job.userId) {
        void publishWorkspaceEvent(String(job.userId), "discovery_job", {
          id: job.id,
          status: "retrying",
          error: error?.message || "Retrying discovery job",
        });
      }
      console.error(`Discovery job ${job.id} (${slotState.slotWorkerId}) failed:`, error);
    } finally {
      clearInterval(heartbeat);
    }
  }
}

async function run() {
  const { minWorkers, maxWorkers } = resolveWorkerBounds();
  console.info(`Lead discovery worker ${workerId} started (min=${minWorkers}, max=${maxWorkers}).`);

  const activeSlots = new Map();
  let nextSlotNum = 1;
  let lastScaleDownAtMs = 0;

  const spawnSlot = () => {
    const slotNum = nextSlotNum++;
    const slotState = {
      slotNum,
      slotWorkerId: `${workerId}-w${slotNum}`,
      stopRequested: false,
      promise: null,
    };
    slotState.promise = runSlot(slotState).finally(() => {
      activeSlots.delete(slotNum);
    });
    activeSlots.set(slotNum, slotState);
  };

  for (let i = 0; i < minWorkers; i += 1) {
    spawnSlot();
  }

  while (!stopping) {
    await new Promise((resolve) => setTimeout(resolve, 15000));
    if (stopping) break;

    const backlog = await getMongoQueueBacklogStats().catch(() => ({ queuedCount: 0, oldestQueuedAgeMs: 0 }));
    const freeMemMb = getSystemFreeMemMb();
    const nowMs = Date.now();
    const decision = computeTargetWorkerCount({
      queuedCount: backlog.queuedCount,
      oldestQueuedAgeMs: backlog.oldestQueuedAgeMs,
      currentWorkers: activeSlots.size,
      minWorkers,
      maxWorkers,
      freeMemMb,
      lastScaleDownAtMs,
      nowMs,
    });

    if (decision.scaledDirection === "up" && decision.targetWorkers > activeSlots.size) {
      const toAdd = decision.targetWorkers - activeSlots.size;
      for (let i = 0; i < toAdd; i += 1) {
        spawnSlot();
      }
      console.info(`Discovery pool scaled up -> ${activeSlots.size} workers (${decision.reason}).`);
    } else if (decision.scaledDirection === "down" && activeSlots.size > decision.targetWorkers) {
      const candidates = [...activeSlots.values()].filter((s) => !s.stopRequested);
      const excess = candidates.slice(decision.targetWorkers);
      for (const slot of excess.slice(0, 1)) {
        slot.stopRequested = true;
      }
      lastScaleDownAtMs = nowMs;
      console.info(`Discovery pool scaling down slowly -> target ${decision.targetWorkers} (${decision.reason}).`);
    }
  }

  await Promise.allSettled([...activeSlots.values()].map((slot) => slot.promise));
  console.info(`Lead discovery worker ${workerId} drained active work; closing DB connection.`);
  await closeRealtimeBus();
  await closeMongoClient();
}

process.on("SIGTERM", () => { stopping = true; });
process.on("SIGINT", () => { stopping = true; });

run().catch((error) => {
  console.error("Discovery worker stopped unexpectedly:", error);
  process.exitCode = 1;
});
