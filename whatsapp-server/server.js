"use strict";

const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const express = require("express");
const QRCode = require("qrcode");
const chromium = require("@sparticuz/chromium").default;
const mongoose = require("mongoose");
const { cert, getApps, initializeApp } = require("firebase-admin/app");
const { getAuth } = require("firebase-admin/auth");
const { getFirestore } = require("firebase-admin/firestore");
const { Client, RemoteAuth } = require("whatsapp-web.js");
const { rateLimit } = require("express-rate-limit");
const { MongoStore } = require("wwebjs-mongo");
const {
  claimNextWhatsAppJob,
  completeWhatsAppJob,
  heartbeatWhatsAppJob,
  markWhatsAppDeliveryStarted,
  retryWhatsAppJob,
  whatsappJobId,
} = require("./job-queue");

const port = Number(process.env.PORT) || 10000;
const host = process.env.HOST || "0.0.0.0";
const apiKey = process.env.WHATSAPP_SERVER_API_KEY;
const mongoUri = process.env.MONGODB_URI;
const mongoDb = process.env.MONGODB_DB || "leadglut";
const authPath = process.cwd();
const allowedOrigins = (process.env.FRONTEND_ORIGINS || "https://www.webglut.me")
  .split(",")
  .map((origin) => origin.trim())
  .filter(Boolean);

if (!apiKey || apiKey.length < 32) {
  throw new Error("WHATSAPP_SERVER_API_KEY must be configured with at least 32 characters.");
}
if (!mongoUri) {
  throw new Error("MONGODB_URI is required to persist WhatsApp sessions.");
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
  throw new Error("FIREBASE_PROJECT_ID, FIREBASE_CLIENT_EMAIL, and FIREBASE_PRIVATE_KEY are required.");
}

const firebaseApp =
  getApps()[0] ||
  initializeApp({
    credential: cert({ projectId, clientEmail, privateKey }),
  });
const firebaseAuth = getAuth(firebaseApp);
const db = getFirestore(firebaseApp);
const mongoStore = new MongoStore({ mongoose });
const clients = new Map();
let queueTimer;
let queueBusy = false;

fs.mkdirSync(authPath, { recursive: true });

function sessionClientId(uid) {
  const hash = crypto.createHash("sha256").update(uid).digest("hex").slice(0, 32);
  return `leadglut-${hash}`;
}

function remoteSessionName(uid) {
  return `RemoteAuth-${sessionClientId(uid)}`;
}

function getBearerToken(request) {
  const authorization = request.get("authorization") || "";
  if (!authorization.startsWith("Bearer ")) return null;
  return authorization.slice("Bearer ".length).trim() || null;
}

async function authenticatedUid(request) {
  const token = getBearerToken(request);
  if (!token) {
    const error = new Error("Missing Firebase authorization token.");
    error.status = 401;
    throw error;
  }
  try {
    const decoded = await firebaseAuth.verifyIdToken(token);
    return decoded.uid;
  } catch (error) {
    const code = error?.code;
    console.warn(
      "WhatsApp Firebase token verification failed:",
      code || error?.name || "unknown error",
    );
    const verificationError = new Error(
      typeof code === "string" && code.startsWith("auth/")
        ? "Authentication failed."
        : "Firebase token verification is temporarily unavailable.",
    );
    verificationError.status =
      typeof code === "string" && code.startsWith("auth/") ? 401 : 503;
    throw verificationError;
  }
}

function createWhatsAppClient(uid) {
  const clientId = sessionClientId(uid);
  const runtime = {
    client: null,
    state: "starting",
    qrDataUrl: null,
    error: null,
    initialization: null,
  };
  clients.set(uid, runtime);

  runtime.initialization = (async () => {
    const executablePath =
      process.env.PUPPETEER_EXECUTABLE_PATH || (await chromium.executablePath());
    const client = new Client({
      authTimeoutMs: 120000,
      authStrategy: new RemoteAuth({
        clientId,
        dataPath: authPath,
        store: mongoStore,
        backupSyncIntervalMs: 5 * 60 * 1000,
      }),
      puppeteer: {
        headless: true,
        args: [
          ...chromium.args,
          "--no-sandbox",
          "--disable-setuid-sandbox",
          "--disable-dev-shm-usage",
        ],
        executablePath,
      },
    });
    runtime.client = client;

    client.on("qr", (qr) => {
      runtime.state = "qr";
      runtime.error = null;
      QRCode.toDataURL(qr)
        .then((dataUrl) => {
          runtime.qrDataUrl = dataUrl;
        })
        .catch((error) => {
          runtime.error = "Could not render the WhatsApp QR code.";
          console.error("WhatsApp QR rendering failed:", error);
        });
    });
    client.on("authenticated", () => {
      runtime.state = "connecting";
      runtime.qrDataUrl = null;
    });
    client.on("ready", () => {
      runtime.state = "connected";
      runtime.qrDataUrl = null;
      runtime.error = null;
      console.info(`WhatsApp session ready for ${clientId}.`);
    });
    client.on("remote_session_saved", () => {
      console.info(`WhatsApp session backup saved to MongoDB for ${clientId}.`);
    });
    client.on("auth_failure", (message) => {
      runtime.state = "disconnected";
      runtime.qrDataUrl = null;
      runtime.error = "WhatsApp authentication failed. Retry the connection.";
      console.error(`WhatsApp authentication failed for ${clientId}:`, message);
    });
    client.on("disconnected", (reason) => {
      runtime.state = "disconnected";
      runtime.qrDataUrl = null;
      runtime.error = "WhatsApp disconnected. Retry the connection.";
      console.warn(`WhatsApp disconnected for ${clientId}:`, reason);
    });

    console.info(`Using bundled Chromium executable at ${executablePath}.`);
    await client.initialize();
  })().catch((error) => {
    runtime.state = "disconnected";
    runtime.qrDataUrl = null;
    runtime.error = "WhatsApp could not start. Check the service logs and try again.";
    console.error(`WhatsApp initialization failed for ${clientId}:`, error);
  });

  return runtime;
}

async function resetWhatsAppClient(uid) {
  const runtime = clients.get(uid);
  if (!runtime) return;
  clients.delete(uid);
  try {
    await runtime.initialization;
    await runtime.client?.destroy();
  } catch (error) {
    console.warn("WhatsApp client shutdown failed:", error);
  }
}

function normalizeNumber(value) {
  const digits = value.replace(/\D/g, "").replace(/^0+/, "");
  if (/^[6-9]\d{9}$/.test(digits)) return `91${digits}`;
  if (/^91[6-9]\d{9}$/.test(digits)) return digits;
  if (/^[1-9]\d{7,14}$/.test(digits)) return digits;
  return null;
}

function hasValidApiKey(request) {
  const supplied = Buffer.from(request.get("x-api-key") || "");
  const expected = Buffer.from(apiKey);
  return supplied.length === expected.length && crypto.timingSafeEqual(supplied, expected);
}

function httpError(message, status, retryable = false) {
  const error = new Error(message);
  error.status = status;
  error.retryable = retryable;
  return error;
}

async function connectedClient(uid) {
  const hasRemoteSession = await mongoStore.sessionExists({
    session: remoteSessionName(uid),
  });
  if (!hasRemoteSession) {
    throw httpError("WhatsApp is not connected for this account. Connect it once before sending.", 409, false);
  }
  let runtime = clients.get(uid);
  if (!runtime || runtime.state === "disconnected") runtime = createWhatsAppClient(uid);
  const deadline = Date.now() + 120000;
  while (Date.now() < deadline) {
    if (runtime.state === "connected" && runtime.client) return runtime.client;
    if (runtime.state === "disconnected") {
      throw httpError(runtime.error || "WhatsApp could not restore its saved session.", 503, true);
    }
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
  throw httpError("WhatsApp session is still starting. The job will be retried.", 503, true);
}

async function processWhatsAppJob(job) {
  let deliveryStarted = false;
  const heartbeat = setInterval(() => {
    void heartbeatWhatsAppJob(db, job)
      .then((active) => {
        if (!active) console.warn(`WhatsApp job ${job.id} lost its lease.`);
      })
      .catch((error) => console.error(`WhatsApp heartbeat failed for ${job.id}:`, error));
  }, 30000);
  try {
    const client = await connectedClient(job.userId);
    const recipient = await client.getNumberId(job.number);
    if (!recipient) throw httpError("This number is not registered on WhatsApp.", 400, false);

    const started = await markWhatsAppDeliveryStarted(db, job);
    if (!started) return;
    deliveryStarted = true;
    const sent = await client.sendMessage(recipient._serialized, job.message);
    await completeWhatsAppJob(db, job, sent.id?._serialized || null);
  } catch (error) {
    await retryWhatsAppJob(db, job, error, {
      retryable: error?.retryable !== false,
      deliveryStarted,
    });
    console.error(`WhatsApp send job ${job.id} failed:`, error);
  } finally {
    clearInterval(heartbeat);
  }
}

async function pollWhatsAppJobs() {
  if (queueBusy) return;
  queueBusy = true;
  try {
    const job = await claimNextWhatsAppJob(
      db,
      process.env.WHATSAPP_WORKER_ID || `whatsapp-${process.pid}`,
    );
    if (job) await processWhatsAppJob(job);
  } catch (error) {
    console.error("WhatsApp job queue polling failed:", error);
  } finally {
    queueBusy = false;
  }
}

const app = express();
app.disable("x-powered-by");
app.use((request, response, next) => {
  const origin = request.get("origin");
  if (origin && allowedOrigins.includes(origin)) {
    response.setHeader("Access-Control-Allow-Origin", origin);
    response.setHeader("Vary", "Origin");
    response.setHeader("Access-Control-Allow-Headers", "Authorization, Content-Type");
    response.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  } else if (origin) {
    return response.status(403).json({ error: "Origin is not allowed." });
  }
  if (request.method === "OPTIONS") return response.sendStatus(204);
  next();
});
app.use(express.json({ limit: "16kb" }));
app.use("/api/whatsapp", rateLimit({
  windowMs: 60 * 1000,
  limit: 300,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: "WhatsApp service rate limit reached." },
}));

app.get("/health", (_request, response) => {
  response.json({ ok: true });
});

app.get("/api/whatsapp/status", async (request, response) => {
  try {
    const uid = await authenticatedUid(request);
    if (request.query.retry === "1") {
      await resetWhatsAppClient(uid);
    }

    let runtime = clients.get(uid);
    const hasRemoteSession = await mongoStore.sessionExists({
      session: remoteSessionName(uid),
    });
    const shouldRestore = request.query.restore === "1" && hasRemoteSession;
    if (
      request.query.start === "1" ||
      request.query.retry === "1" ||
      shouldRestore
    ) {
      runtime ||= createWhatsAppClient(uid);
    }

    runtime ||= {
      state: "disconnected",
      qrDataUrl: null,
      error: null,
    };

    const state = runtime.state;
    response.setHeader("Cache-Control", "no-store");
    return response.json({
      status:
        state === "connected"
          ? "connected"
          : state === "disconnected"
            ? "disconnected"
            : "connecting",
      state:
        state === "connected"
          ? "ready"
          : state === "qr"
            ? "qr"
            : state === "disconnected"
              ? "disconnected"
              : "starting",
      sessionExists: hasRemoteSession,
      qrDataUrl: runtime.qrDataUrl || null,
      error: runtime.error || null,
    });
  } catch (error) {
    const status = Number(error?.status) || 500;
    return response.status(status).json({
      error:
        status === 401
          ? "Authentication failed."
          : status === 503
            ? "Firebase token verification is temporarily unavailable."
            : "WhatsApp status could not be loaded.",
    });
  }
});

app.post("/api/whatsapp/send", async (request, response) => {
  if (!hasValidApiKey(request)) {
    return response.status(401).json({ error: "Unauthorized." });
  }

  const { userId, leadId, message, idempotencyKey } = request.body || {};
  if (
    typeof userId !== "string" ||
    !userId ||
    typeof leadId !== "string" ||
    !leadId.trim() ||
    leadId.length > 1500 ||
    leadId.includes("/") ||
    typeof message !== "string" ||
    !message.trim() ||
    message.length > 2000 ||
    typeof idempotencyKey !== "string" ||
    !/^[A-Za-z0-9._:-]{8,128}$/.test(idempotencyKey)
  ) {
    return response.status(400).json({ error: "A userId, purchased lead, message, and idempotency key are required." });
  }

  try {
    const jobId = whatsappJobId(userId, idempotencyKey);
    const jobRef = db.collection("whatsapp_send_jobs").doc(jobId);
    const userRef = db.collection("users").doc(userId);
    const savedRef = userRef.collection("savedLeads").doc(leadId.trim());
    const payloadHash = crypto.createHash("sha256")
      .update(`${leadId.trim()}\n${message.trim()}`)
      .digest("hex");
    const day = new Date().toISOString().slice(0, 10);
    const now = new Date();
    const result = await db.runTransaction(async (transaction) => {
      const [jobSnapshot, userSnapshot, savedSnapshot] = await Promise.all([
        transaction.get(jobRef),
        transaction.get(userRef),
        transaction.get(savedRef),
      ]);
      if (jobSnapshot.exists) {
        if (jobSnapshot.get("payloadHash") !== payloadHash) {
          throw httpError("Idempotency key was already used for a different message.", 409, false);
        }
        return { jobId, status: jobSnapshot.get("status"), attemptCount: jobSnapshot.get("attemptCount") || 0 };
      }
      if (!userSnapshot.exists) throw httpError("User account was not found.", 404, false);
      if (!savedSnapshot.exists || !savedSnapshot.get("purchasedAt")) {
        throw httpError("This lead must be purchased before contacting it.", 403, false);
      }

      const saved = savedSnapshot.data() || {};
      if (saved.contactedAt || saved.contactStatus === "sent") {
        throw httpError("This lead has already been contacted.", 409, false);
      }
      if (saved.contactStatus === "uncertain") {
        throw httpError("The previous send has an uncertain outcome. Check WhatsApp before retrying.", 409, false);
      }
      if (saved.contactInProgress && saved.contactJobId) {
        const activeRef = db.collection("whatsapp_send_jobs").doc(saved.contactJobId);
        const activeSnapshot = await transaction.get(activeRef);
        if (activeSnapshot.exists && ["queued", "running", "retrying", "sending"].includes(activeSnapshot.get("status"))) {
          return {
            jobId: activeSnapshot.id,
            status: activeSnapshot.get("status"),
            attemptCount: activeSnapshot.get("attemptCount") || 0,
          };
        }
      }

      const number = normalizeNumber(String(saved.phone || ""));
      if (!number) throw httpError("This lead does not have a valid WhatsApp number.", 400, false);
      const user = userSnapshot.data() || {};
      const contactCount = user.contactDay === day ? Number(user.contactCount ?? 0) : 0;
      if (contactCount >= 20) {
        throw httpError("Daily WhatsApp contact limit of 20 leads has been reached.", 429, false);
      }

      transaction.create(jobRef, {
        id: jobId,
        userId,
        leadId: leadId.trim(),
        number,
        message: message.trim(),
        payloadHash,
        status: "queued",
        attemptCount: 0,
        maxAttempts: 5,
        nextAttemptAt: now,
        contactDay: day,
        createdAt: now,
        updatedAt: now,
      });
      transaction.set(savedRef, {
        contactInProgress: true,
        contactJobId: jobId,
        contactStatus: "queued",
      }, { merge: true });
      transaction.set(userRef, {
        contactDay: day,
        contactCount: contactCount + 1,
        updatedAt: now,
      }, { merge: true });
      return { jobId, status: "queued", attemptCount: 0 };
    });
    return response.status(202).json(result);
  } catch (error) {
    const status = Number(error?.status) || 500;
    return response.status(status).json({ error: error?.message || "WhatsApp job could not be queued." });
  }
});

app.get("/api/whatsapp/jobs/:jobId", async (request, response) => {
  if (!hasValidApiKey(request)) {
    return response.status(401).json({ error: "Unauthorized." });
  }
  const { jobId } = request.params;
  const userId = request.query.userId;
  if (!/^[a-f\d]{64}$/i.test(jobId) || typeof userId !== "string" || !userId) {
    return response.status(400).json({ error: "A valid userId and jobId are required." });
  }
  try {
    const snapshot = await db.collection("whatsapp_send_jobs").doc(jobId).get();
    if (!snapshot.exists || snapshot.get("userId") !== userId) {
      return response.status(404).json({ error: "WhatsApp job was not found." });
    }
    const job = snapshot.data() || {};
    response.setHeader("Cache-Control", "no-store");
    return response.json({
      jobId: snapshot.id,
      status: job.status,
      attemptCount: job.attemptCount || 0,
      error: job.error || null,
      createdAt: job.createdAt?.toDate?.().toISOString() || null,
      finishedAt: job.finishedAt?.toDate?.().toISOString() || null,
    });
  } catch (error) {
    console.error("WhatsApp job status lookup failed:", error);
    return response.status(500).json({ error: "WhatsApp job status could not be loaded." });
  }
});

app.use((error, _request, response, _next) => {
  if (error instanceof SyntaxError && "body" in error) {
    return response.status(400).json({ error: "Request body must contain valid JSON." });
  }
  console.error("WhatsApp server request failed:", error);
  return response.status(500).json({ error: "Internal server error." });
});

let server;

async function startServer() {
  await mongoose.connect(mongoUri, { dbName: mongoDb });
  console.info("WhatsApp session store connected to MongoDB.");
  queueTimer = setInterval(() => void pollWhatsAppJobs(), 2000);
  queueTimer.unref();
  void pollWhatsAppJobs();
  server = app.listen(port, host, () => {
    console.info(`WhatsApp service listening on port ${port}.`);
    console.info("WhatsApp sessions are backed up to MongoDB.");
    console.info("WhatsApp sessions will use the bundled Chromium binary.");
    console.info("WhatsApp send jobs are polled from Firestore.");
  });
}

async function shutdown(signal) {
  console.info(`${signal} received; closing WhatsApp sessions.`);
  if (queueTimer) clearInterval(queueTimer);
  if (server) {
    await new Promise((resolve) => server.close(resolve));
  }
  await Promise.all(
    [...clients.values()].map((runtime) =>
      runtime.initialization
        .then(() => runtime.client?.destroy())
        .catch((error) => {
          console.warn("WhatsApp client shutdown failed:", error);
        }),
    ),
  );
  await mongoose.disconnect();
  process.exit(0);
}

startServer().catch(async (error) => {
  console.error("WhatsApp service startup failed:", error);
  await mongoose.disconnect();
  process.exitCode = 1;
});

process.on("SIGTERM", () => void shutdown("SIGTERM"));
process.on("SIGINT", () => void shutdown("SIGINT"));
