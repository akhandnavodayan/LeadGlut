import crypto from "node:crypto";
import { cert, getApps, initializeApp } from "firebase-admin/app";
import { getFirestore } from "firebase-admin/firestore";
import {
  claimNextDiscoveryJob,
  finishDiscoveryJob,
  heartbeatDiscoveryJob,
  retryDiscoveryJob,
} from "./discovery-queue.mjs";
import { processDiscoveryJob } from "./discovery-runner.mjs";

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
    throw new Error("Firebase Admin credentials are not configured for the discovery worker.");
  }
  return initializeApp({ credential: cert({ projectId, clientEmail, privateKey }) });
}

const db = getFirestore(firebaseApp());
const workerId = process.env.DISCOVERY_WORKER_ID || `discovery-${crypto.randomUUID()}`;
let stopping = false;

async function run() {
  console.info(`Lead discovery worker ${workerId} started.`);
  while (!stopping) {
    const job = await claimNextDiscoveryJob(db, workerId);
    if (!job) {
      await new Promise((resolve) => setTimeout(resolve, 3000));
      continue;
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
      console.info(`Discovery job ${job.id} completed: ${result.found} found, ${result.saved} new.`);
    } catch (error) {
      await retryDiscoveryJob(db, job, job.leaseId, error);
      console.error(`Discovery job ${job.id} failed:`, error);
    } finally {
      clearInterval(heartbeat);
    }
  }
}

process.on("SIGTERM", () => { stopping = true; });
process.on("SIGINT", () => { stopping = true; });

run().catch((error) => {
  console.error("Discovery worker stopped unexpectedly:", error);
  process.exitCode = 1;
});
