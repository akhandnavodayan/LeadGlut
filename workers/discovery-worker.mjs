import crypto from "node:crypto";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { cert, getApps, initializeApp } from "firebase-admin/app";
import { getFirestore } from "firebase-admin/firestore";
import apiErrorsModule from "../lib/api-errors.js";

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
import {
  claimNextDiscoveryJob,
  finishDiscoveryJob,
  heartbeatDiscoveryJob,
  retryDiscoveryJob,
} from "./discovery-queue.mjs";
import { processDiscoveryJob } from "./discovery-runner.mjs";

const { isQuotaExceededError, markFirestoreQuotaExceeded } = apiErrorsModule;
const { closeMongoClient, isMongoConfigured } = mongoClientModule;

function firebaseApp() {
  if (getApps().length) return getApps()[0];
  if (process.env.FIREBASE_SERVICE_ACCOUNT_JSON) {
    return initializeApp({ credential: cert(JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT_JSON)) });
  }
  const projectId = process.env.FIREBASE_PROJECT_ID;
  const clientEmail = process.env.FIREBASE_CLIENT_EMAIL;
  const privateKey = process.env.FIREBASE_PRIVATE_KEY
    ?.trim()
    .replace(/^"/, "")
    .replace(/"$/, "")
    .replace(/\\n/g, "\n")
    .replace(/\r\n/g, "\n")
    .trim();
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

async function run() {
  console.info(`Lead discovery worker ${workerId} started.`);
  let idleDelayMs = 3000;
  while (!stopping) {
    let job = null;
    try {
      job = await claimNextDiscoveryJob(db, workerId);
    } catch (error) {
      const isQuota = isQuotaExceededError(error);
      if (isQuota) markFirestoreQuotaExceeded();
      console.error("Discovery queue poll error:", error);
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
      console.info(`Discovery job ${job.id} completed: ${result.found} found, ${result.saved} new.`);
    } catch (error) {
      await retryDiscoveryJob(db, job, job.leaseId, error);
      console.error(`Discovery job ${job.id} failed:`, error);
    } finally {
      clearInterval(heartbeat);
    }
  }
  console.info(`Lead discovery worker ${workerId} drained active work; closing DB connection.`);
  await closeMongoClient();
}

process.on("SIGTERM", () => { stopping = true; });
process.on("SIGINT", () => { stopping = true; });

run().catch((error) => {
  console.error("Discovery worker stopped unexpectedly:", error);
  process.exitCode = 1;
});
