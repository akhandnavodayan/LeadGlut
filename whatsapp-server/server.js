"use strict";

const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const express = require("express");
const QRCode = require("qrcode");
const mongoose = require("mongoose");
const { cert, getApps, initializeApp } = require("firebase-admin/app");
const { getAuth } = require("firebase-admin/auth");
const { getFirestore } = require("firebase-admin/firestore");
const { Client } = require("whatsapp-web.js");
const { rateLimit } = require("express-rate-limit");
const { MongoStore } = require("wwebjs-mongo");
const { createLogger, resolveRequestId, runWithRequestContext } = require("../lib/structured-logger");
const { extractParentContext, initOpenTelemetry, withSpan } = require("../lib/telemetry");
const { recordRouteLatency } = require("../lib/latency-monitor");
const { PersistentRemoteAuth, hasUsableLocalProfile } = require("./persistent-remote-auth");
const { handlePhoneVerificationMessage } = require("./phone-verification-listener");
const { createAuthOtpHandler } = require("./auth-otp-route");
const {
  MAX_BOOT_RESTORE_SESSIONS,
  WA_INIT_TIMEOUT_MS,
  WA_STUCK_RECOVERY_MS,
  findStuckWhatsAppUids,
  isExplicitWhatsAppLogoutReason,
  runWithBoundedTimeout,
} = require("./whatsapp-recovery");
const { createWhatsAppLinkCoordinator } = require("./whatsapp-link-queue");

const whatsappLinkCoordinator = createWhatsAppLinkCoordinator();
const {
  resolveWhatsAppPuppeteerConfig,
  cleanStaleBrowserLocks,
  isCorruptSessionError,
  describeWhatsAppInitError,
} = require("./browser-config");
const {
  claimNextWhatsAppJob,
  completeWhatsAppJob,
  enqueueWhatsAppJobMongo,
  heartbeatWhatsAppJob,
  markWhatsAppDeliveryStarted,
  retryWhatsAppJob,
  whatsappJobId,
} = require("./job-queue");
const {
  connectInstagramWithCookies,
  disconnectInstagramSession,
  followInstagramProfile,
  loginInstagramAccount,
  sanitizeTargetHandle,
} = require("./instagram-service");
const {
  DAILY_INSTAGRAM_FOLLOW_LIMIT,
  claimNextInstagramFollowJob,
  completeInstagramFollowJob,
  enqueueInstagramFollowJob,
  heartbeatInstagramFollowJob,
  retryOrFailInstagramFollowJob,
} = require("./instagram-queue");
const {
  DAILY_GOOGLE_MESSAGES_LIMIT,
  GoogleMessagesManager,
  normalizeSmsPhone: normalizeGoogleSmsPhone,
} = require("./google-messages-service");
const {
  claimNextGoogleMessagesJob,
  completeGoogleMessagesJob,
  enqueueGoogleMessagesJob,
  getGoogleMessagesSummaryMongo,
  heartbeatGoogleMessagesJob,
  markGoogleMessagesDeliveryStarted,
  retryOrFailGoogleMessagesJob,
} = require("./google-messages-queue");
const {
  enrollLeadInOutreachSequence,
  loadBlockedOutreachUserIds,
  processDueOutreachSequences,
  recordIncomingWhatsAppReply,
  triggerSmartChannelFallback,
} = require("./followups-service");

for (const envPath of [
  path.resolve(__dirname, ".env"),
  path.resolve(__dirname, "../.env.local"),
  path.resolve(__dirname, "../../.env"),
]) {
  if (fs.existsSync(envPath)) {
    try {
      process.loadEnvFile?.(envPath);
    } catch {
      // Optional env fallback when started directly without `--env-file`.
    }
  }
}

const port = Number(process.env.PORT) || 10000;
const host = process.env.HOST || "0.0.0.0";
const apiKey = process.env.WHATSAPP_SERVER_API_KEY;
initOpenTelemetry(process.env.OTEL_WHATSAPP_SERVICE_NAME || "leadglut-whatsapp");
const waLogger = createLogger("leadglut-whatsapp");
const mongoUri = process.env.MONGODB_URI;
const mongoDb = process.env.MONGODB_DB || "leadglut";
const authPath = process.cwd();
const allowedOrigins = (process.env.FRONTEND_ORIGINS || "https://leadglut.in,https://www.leadglut.in")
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
const gmManager = new GoogleMessagesManager({ authRoot: authPath, mongoose });
const WA_RECONNECT_DELAYS_MS = [5_000, 15_000, 30_000, 60_000, 60_000];
let queueTimer;
let queueBusy = false;
let queueIdleDelayMs = 2000;
let igQueueTimer;
let igQueueBusy = false;
let igQueueIdleDelayMs = 3000;
let gmQueueTimer;
let gmQueueBusy = false;
let gmQueueIdleDelayMs = 2500;
let followupTimer;
let watchdogTimer;

function isFirestoreQuotaError(error) {
  return (
    error?.code === 8 ||
    error?.code === "resource-exhausted" ||
    /RESOURCE_EXHAUSTED|Quota exceeded|quota[-_\s]?exceeded|daily.*usage limit|exceeded.*quota/i.test(String(error?.message || ""))
  );
}

function scheduleNextWhatsAppPoll(delayMs = queueIdleDelayMs) {
  if (queueTimer) clearTimeout(queueTimer);
  queueTimer = setTimeout(() => void pollWhatsAppJobs(), delayMs);
  queueTimer.unref?.();
}

function scheduleNextInstagramPoll(delayMs = igQueueIdleDelayMs) {
  if (igQueueTimer) clearTimeout(igQueueTimer);
  igQueueTimer = setTimeout(() => void pollInstagramFollowJobs(), delayMs);
  igQueueTimer.unref?.();
}

function scheduleNextGoogleMessagesPoll(delayMs = gmQueueIdleDelayMs) {
  if (gmQueueTimer) clearTimeout(gmQueueTimer);
  gmQueueTimer = setTimeout(() => void pollGoogleMessagesJobs(), delayMs);
  gmQueueTimer.unref?.();
}

function activeMongoDb() {
  return mongoose.connection?.db || null;
}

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
    const decoded = await runWithBoundedTimeout(
      firebaseAuth.verifyIdToken(token),
      8000,
      "Authentication service timed out. Please try again.",
    );
    return decoded.uid;
  } catch (error) {
    const code = error?.code;
    waLogger.warn("auth.firebase_verify_failed", { code: code || error?.name || "unknown" });
    const isTimeout = code === "WA_INIT_TIMEOUT" || /timed out/i.test(String(error?.message || ""));
    const verificationError = new Error(
      isTimeout
        ? "Authentication service timed out. Please try again."
        : typeof code === "string" && code.startsWith("auth/")
          ? "Authentication failed."
          : "Firebase token verification is temporarily unavailable.",
    );
    verificationError.status = isTimeout
      ? 504
      : typeof code === "string" && code.startsWith("auth/")
        ? 401
        : 503;
    throw verificationError;
  }
}

function whatsappSessionsCollection() {
  return mongoose.connection?.db?.collection("whatsapp_sessions") || null;
}

async function getWhatsAppSessionLink(uid) {
  try {
    const col = whatsappSessionsCollection();
    if (!col) return null;
    return await col.findOne({ _id: uid });
  } catch {
    return null;
  }
}

async function saveWhatsAppSessionLink(uid, fields = {}) {
  try {
    const col = whatsappSessionsCollection();
    if (!col) return;
    const now = new Date();
    await col.updateOne(
      { _id: uid },
      {
        $set: {
          uid,
          clientId: sessionClientId(uid),
          linked: true,
          needsReauth: false,
          phoneNumber: fields.phoneNumber || null,
          lastConnectedAt: now,
          updatedAt: now,
        },
        $setOnInsert: { linkedAt: now },
      },
      { upsert: true },
    );
  } catch (error) {
    waLogger.warn("whatsapp.session_record_failed", { error });
  }
}

async function markWhatsAppSessionUnlinked(uid, fields = {}) {
  try {
    const col = whatsappSessionsCollection();
    if (!col) return;
    await col.updateOne(
      { _id: uid },
      {
        $set: {
          uid,
          clientId: sessionClientId(uid),
          linked: false,
          needsReauth: Boolean(fields.needsReauth),
          unlinkedAt: new Date(),
          updatedAt: new Date(),
        },
      },
      { upsert: true },
    );
  } catch (error) {
    waLogger.warn("whatsapp.session_unlink_mark_failed", { error });
  }
}

async function isWhatsAppSessionPersisted(uid) {
  const [hasRemote, linkDoc] = await Promise.all([
    mongoStore.sessionExists({ session: remoteSessionName(uid) }).catch(() => false),
    getWhatsAppSessionLink(uid),
  ]);
  return Boolean(hasRemote || linkDoc?.linked === true);
}

function clearWhatsAppReconnectTimer(runtime) {
  if (runtime?.reconnectTimer) {
    clearTimeout(runtime.reconnectTimer);
    runtime.reconnectTimer = null;
  }
}

async function destroyClientInstance(runtime) {
  if (!runtime) return;
  try {
    await Promise.race([
      Promise.allSettled([runtime.initialization]).then(() => runtime.client?.destroy()),
      new Promise((resolve) => setTimeout(resolve, 4000)),
    ]);
  } catch (error) {
    waLogger.warn("whatsapp.client_shutdown_warning", { error });
  }
}

async function scheduleWhatsAppAutoReconnect(uid, reasonMessage) {
  const current = clients.get(uid);
  if (!current || current.manualUnlink || current.reconnectingScheduled) return;

  const persisted = await isWhatsAppSessionPersisted(uid);
  if (!persisted) {
    current.state = "disconnected";
    current.qrDataUrl = null;
    current.error = reasonMessage || "WhatsApp disconnected. Scan QR to link again.";
    return;
  }

  const nextAttempt = (current.reconnectAttempts || 0) + 1;
  if (nextAttempt > WA_RECONNECT_DELAYS_MS.length) {
    current.state = "disconnected";
    current.qrDataUrl = null;
    current.error = reasonMessage || "WhatsApp temporarily lost connection. Retrying on next sync.";
    return;
  }

  current.reconnectAttempts = nextAttempt;
  current.state = "reconnecting";
  current.qrDataUrl = null;
  current.error = null;
  current.reconnectingScheduled = true;

  const delayMs = WA_RECONNECT_DELAYS_MS[nextAttempt - 1];
  console.info(`Scheduling WhatsApp reconnect for ${sessionClientId(uid)} in ${delayMs}ms (attempt ${nextAttempt}).`);

  clearWhatsAppReconnectTimer(current);
  current.reconnectTimer = setTimeout(() => {
    void (async () => {
      const latest = clients.get(uid);
      if (!latest || latest.manualUnlink) return;
      latest.reconnectingScheduled = false;
      latest.reconnectTimer = null;
      await destroyClientInstance(latest);
      if (clients.get(uid) === latest && !latest.manualUnlink) {
        clients.delete(uid);
        createWhatsAppClient(uid, {
          qrRequested: false,
          reconnectAttempts: nextAttempt,
        });
      }
    })();
  }, delayMs);
  current.reconnectTimer.unref?.();
}

function createWhatsAppClient(uid, options = {}) {
  const clientId = sessionClientId(uid);
  const existing = clients.get(uid);
  if (existing && options.reconnectAttempts === undefined) {
    clearWhatsAppReconnectTimer(existing);
  }

  const runtime = {
    client: null,
    authStrategy: null,
    state: options.reconnectAttempts ? "reconnecting" : "starting",
    qrDataUrl: null,
    error: null,
    qrRequested: Boolean(options.qrRequested),
    manualUnlink: false,
    reconnectAttempts: Number(options.reconnectAttempts || 0),
    reconnectTimer: null,
    reconnectingScheduled: false,
    lastAttemptAt: Date.now(),
    phoneNumber: null,
    initialization: null,
  };
  clients.set(uid, runtime);

  runtime.initialization = (async () => {
    const puppeteerConfig = await resolveWhatsAppPuppeteerConfig();
    const sessionDir = path.join(authPath, remoteSessionName(uid));
    cleanStaleBrowserLocks(sessionDir);

    const buildClient = () => {
      const authStrategy = new PersistentRemoteAuth({
        clientId,
        dataPath: authPath,
        store: mongoStore,
        backupSyncIntervalMs: 60_000,
        initialSyncDelayMs: 12_000,
      });
      runtime.authStrategy = authStrategy;

      const client = new Client({
        authTimeoutMs: 120000,
        takeoverOnConflict: true,
        takeoverTimeoutMs: 5000,
        authStrategy,
        puppeteer: {
          headless: puppeteerConfig.headless,
          args: puppeteerConfig.args,
          executablePath: puppeteerConfig.executablePath,
        },
      });
      runtime.client = client;

      client.on("qr", (qr) => {
        if (runtime.manualUnlink) return;
        runtime.state = "qr";
        if (!runtime.qrRequested) {
          void getWhatsAppSessionLink(uid).then((linkDoc) => {
            if (linkDoc?.linked) {
              void markWhatsAppSessionUnlinked(uid, { needsReauth: true });
            }
          });
          runtime.error = "WhatsApp phone link expired or was logged out on device. Scan QR to re-link.";
        } else {
          runtime.error = null;
        }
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
        if (runtime.manualUnlink) return;
        runtime.state = "connecting";
        runtime.qrDataUrl = null;
        runtime.error = null;
      });
      client.on("ready", () => {
        if (runtime.manualUnlink) return;
        clearWhatsAppReconnectTimer(runtime);
        runtime.state = "connected";
        runtime.qrDataUrl = null;
        runtime.error = null;
        runtime.qrRequested = false;
        runtime.reconnectAttempts = 0;
        runtime.reconnectingScheduled = false;
        runtime.phoneNumber = client.info?.wid?.user || null;
        void saveWhatsAppSessionLink(uid, { phoneNumber: runtime.phoneNumber });
        console.info(`WhatsApp session ready for ${clientId}.`);
      });
      client.on("remote_session_saved", () => {
        console.info(`WhatsApp session backup saved to MongoDB for ${clientId}.`);
      });
      client.on("message", (incomingMessage) => {
        void handlePhoneVerificationMessage(incomingMessage, {
          sessionPhoneNumber: runtime.phoneNumber || client.info?.wid?.user || null,
        }).catch((error) => {
          waLogger.warn("phone_verification.webhook_failed", {
            error: error?.message || "Phone verification webhook request failed.",
          });
        });
        const currentMongoDb = activeMongoDb();
        if (!currentMongoDb) return;
        void recordIncomingWhatsAppReply(currentMongoDb, db, uid, incomingMessage).catch((err) => {
          console.warn(`Incoming reply match warning for ${clientId}:`, err?.message || err);
        });
      });
      client.on("auth_failure", (message) => {
        if (runtime.manualUnlink) return;
        console.error(`WhatsApp authentication failed for ${clientId}:`, message);
        void scheduleWhatsAppAutoReconnect(uid, "WhatsApp authentication check interrupted. Retrying connection.");
      });
      client.on("disconnected", (reason) => {
        if (runtime.manualUnlink) return;
        console.warn(`WhatsApp disconnected for ${clientId}:`, reason);
        if (isExplicitWhatsAppLogoutReason(reason)) {
          clearWhatsAppReconnectTimer(runtime);
          runtime.reconnectingScheduled = false;
          runtime.state = "disconnected";
          runtime.qrDataUrl = null;
          runtime.error = "WhatsApp was logged out on your phone. Click Connect WhatsApp to scan a new QR.";
          void markWhatsAppSessionUnlinked(uid, { needsReauth: true });
          void destroyClientInstance(runtime).finally(() => {
            const promoted = whatsappLinkCoordinator.releaseLinkSlot(uid);
            if (promoted && !clients.has(promoted.uid)) {
              createWhatsAppClient(promoted.uid, { qrRequested: promoted.qrRequested });
            }
          });
          return;
        }
        void scheduleWhatsAppAutoReconnect(uid, "WhatsApp connection dropped. Reconnecting automatically.");
      });
      return client;
    };

    console.info(
      `Launching WhatsApp Chromium (${puppeteerConfig.source}, headless=${puppeteerConfig.headless}) at ${puppeteerConfig.executablePath}.`,
    );

    const primaryClient = buildClient();
    try {
      await runWithBoundedTimeout(
        primaryClient.initialize(),
        WA_INIT_TIMEOUT_MS,
        "WhatsApp Web timed out while loading.",
        () => primaryClient.destroy().catch(() => undefined),
      );
    } catch (initError) {
      if (!isCorruptSessionError(initError) || hasUsableLocalProfile(sessionDir)) {
        throw initError;
      }
      console.warn(`Corrupt WhatsApp RemoteAuth archive for ${clientId}; resetting corrupt zip and retrying:`, initError);
      await primaryClient.destroy().catch(() => undefined);
      await mongoStore.delete({ session: remoteSessionName(uid) }).catch(() => undefined);
      fs.rmSync(sessionDir, { recursive: true, force: true });
      fs.rmSync(path.join(authPath, `${remoteSessionName(uid)}.zip`), { force: true });
      const freshClient = buildClient();
      await runWithBoundedTimeout(
        freshClient.initialize(),
        WA_INIT_TIMEOUT_MS,
        "WhatsApp Web timed out while loading.",
        () => freshClient.destroy().catch(() => undefined),
      );
    }
  })().catch((error) => {
    if (runtime.manualUnlink) {
      runtime.state = "disconnected";
      return;
    }
    console.error(`WhatsApp initialization failed for ${clientId}:`, error);
    void scheduleWhatsAppAutoReconnect(uid, describeWhatsAppInitError(error));
  });

  return runtime;
}

async function resetWhatsAppClient(uid) {
  const runtime = clients.get(uid);
  if (runtime) {
    clearWhatsAppReconnectTimer(runtime);
    clients.delete(uid);
    await destroyClientInstance(runtime);
  }
  const promoted = whatsappLinkCoordinator.releaseLinkSlot(uid);
  if (promoted && !clients.has(promoted.uid)) {
    createWhatsAppClient(promoted.uid, { qrRequested: promoted.qrRequested });
  }
}

async function unlinkWhatsAppClient(uid) {
  const runtime = clients.get(uid);
  if (runtime) {
    runtime.manualUnlink = true;
    clearWhatsAppReconnectTimer(runtime);
    clients.delete(uid);
    if (runtime.authStrategy?.forceUnlink) {
      await runtime.authStrategy.forceUnlink().catch(() => undefined);
    }
    await destroyClientInstance(runtime);
  }
  const sessionName = remoteSessionName(uid);
  await mongoStore.delete({ session: sessionName }).catch(() => undefined);
  await markWhatsAppSessionUnlinked(uid, { needsReauth: false });
  const sessionDir = path.join(authPath, sessionName);
  fs.rmSync(sessionDir, { recursive: true, force: true });
  fs.rmSync(path.join(authPath, `${sessionName}.zip`), { force: true });
  const promoted = whatsappLinkCoordinator.releaseLinkSlot(uid);
  if (promoted && !clients.has(promoted.uid)) {
    createWhatsAppClient(promoted.uid, { qrRequested: promoted.qrRequested });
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
  const persisted = await isWhatsAppSessionPersisted(uid);
  if (!persisted) {
    throw httpError("WhatsApp is not connected for this account. Connect it once before sending.", 409, false);
  }
  let runtime = clients.get(uid);
  if (!runtime || runtime.state === "disconnected" || (runtime.state === "reconnecting" && runtime.reconnectingScheduled)) {
    await resetWhatsAppClient(uid);
    runtime = createWhatsAppClient(uid, { qrRequested: false });
  }
  const deadline = Date.now() + 120000;
  while (Date.now() < deadline) {
    runtime = clients.get(uid) || runtime;
    if (runtime.state === "connected" && runtime.client) return runtime.client;
    if (runtime.state === "qr") {
      throw httpError("WhatsApp session requires re-scanning the QR code from Connect WhatsApp.", 409, false);
    }
    if (runtime.state === "disconnected") {
      throw httpError(runtime.error || "WhatsApp could not restore its saved session.", 503, true);
    }
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
  throw httpError("WhatsApp session is still starting. The job will be retried.", 503, true);
}

async function processWhatsAppJob(job) {
  let deliveryStarted = false;
  const currentMongoDb = activeMongoDb();
  const heartbeat = setInterval(() => {
    void heartbeatWhatsAppJob(db, job, new Date(), 120000, { mongoDb: currentMongoDb })
      .then((active) => {
        if (!active) console.warn(`WhatsApp job ${job.id} lost its lease.`);
      })
      .catch((error) => console.error(`WhatsApp heartbeat failed for ${job.id}:`, error));
  }, 30000);
  try {
    const client = await connectedClient(job.userId);
    const recipient = await client.getNumberId(job.number);
    if (!recipient) throw httpError("This number is not registered on WhatsApp.", 400, false);

    const started = await markWhatsAppDeliveryStarted(db, job, new Date(), { mongoDb: currentMongoDb });
    if (!started) return;
    deliveryStarted = true;
    const sent = await client.sendMessage(recipient._serialized, job.message);
    const completed = await completeWhatsAppJob(db, job, sent?.id?._serialized || null, new Date(), { mongoDb: currentMongoDb });
    if (completed && currentMongoDb) {
      void enrollLeadInOutreachSequence(currentMongoDb, {
        userId: job.userId,
        leadId: job.leadId,
        channel: "whatsapp",
      }).catch(() => undefined);
    }
  } catch (error) {
    await retryWhatsAppJob(db, job, error, {
      retryable: error?.retryable !== false,
      deliveryStarted,
      mongoDb: currentMongoDb,
    });
    if (currentMongoDb && !deliveryStarted) {
      const updatedJob = await currentMongoDb.collection("whatsapp_send_jobs").findOne({ _id: job.id }).catch(() => null);
      if (updatedJob?.status === "failed") {
        void triggerSmartChannelFallback(currentMongoDb, updatedJob).catch(() => undefined);
      }
    }
    console.error(`WhatsApp send job ${job.id} failed:`, error);
  } finally {
    clearInterval(heartbeat);
  }
}

async function pollWhatsAppJobs() {
  if (queueBusy) return;
  queueBusy = true;
  try {
    const currentMongoDb = activeMongoDb();
    const skipUserIds = currentMongoDb ? await loadBlockedOutreachUserIds(currentMongoDb) : null;
    const job = await claimNextWhatsAppJob(
      db,
      process.env.WHATSAPP_WORKER_ID || `whatsapp-${process.pid}`,
      new Date(),
      120000,
      { mongoDb: currentMongoDb, allowFirestore: false, skipUserIds },
    );
    if (job) {
      queueIdleDelayMs = 2000;
      await processWhatsAppJob(job);
    } else {
      queueIdleDelayMs = Math.min(30000, queueIdleDelayMs + 5000);
    }
  } catch (error) {
    queueIdleDelayMs = isFirestoreQuotaError(error) ? 60000 : Math.min(30000, queueIdleDelayMs + 5000);
    console.error("WhatsApp job queue polling failed:", error);
  } finally {
    queueBusy = false;
    scheduleNextWhatsAppPoll(queueIdleDelayMs);
  }
}

async function processInstagramFollowJob(job) {
  const currentMongoDb = activeMongoDb();
  const heartbeat = setInterval(() => {
    void heartbeatInstagramFollowJob(db, job, new Date(), 120_000, { mongoDb: currentMongoDb })
      .then((active) => {
        if (!active) console.warn(`Instagram follow job ${job.id} lost its lease.`);
      })
      .catch((error) => console.error(`Instagram heartbeat failed for ${job.id}:`, error));
  }, 30000);
  try {
    const outcome = await followInstagramProfile({
      uid: job.userId,
      authRoot: authPath,
      mongoose,
      targetHandle: job.targetHandle,
      targetUrl: job.targetUrl,
    });
    await completeInstagramFollowJob(db, job, outcome, { mongoDb: currentMongoDb });
    console.info(`Instagram follow job ${job.id} completed (@${outcome.targetHandle}: ${outcome.followState}).`);
  } catch (error) {
    await retryOrFailInstagramFollowJob(db, job, error, {
      retryable: error?.retryable !== false,
      mongoDb: currentMongoDb,
    });
    console.error(`Instagram follow job ${job.id} failed:`, error);
  } finally {
    clearInterval(heartbeat);
  }
}

async function pollInstagramFollowJobs() {
  if (igQueueBusy) return;
  igQueueBusy = true;
  let nextDelayMs = igQueueIdleDelayMs;
  try {
    const currentMongoDb = activeMongoDb();
    const claimed = await claimNextInstagramFollowJob(
      db,
      process.env.WHATSAPP_WORKER_ID || `instagram-${process.pid}`,
      new Date(),
      120_000,
      { mongoDb: currentMongoDb, allowFirestore: false },
    );
    if (claimed?.job) {
      igQueueIdleDelayMs = 3000;
      await processInstagramFollowJob(claimed.job);
      nextDelayMs = 2500;
    } else if (typeof claimed?.nextWaitMs === "number") {
      igQueueIdleDelayMs = 3000;
      nextDelayMs = Math.max(1000, Math.min(claimed.nextWaitMs + 300, 30_000));
    } else {
      igQueueIdleDelayMs = Math.min(30000, igQueueIdleDelayMs + 5000);
      nextDelayMs = igQueueIdleDelayMs;
    }
  } catch (error) {
    igQueueIdleDelayMs = isFirestoreQuotaError(error) ? 60000 : Math.min(30000, igQueueIdleDelayMs + 5000);
    nextDelayMs = igQueueIdleDelayMs;
    console.error("Instagram follow queue polling failed:", error);
  } finally {
    igQueueBusy = false;
    scheduleNextInstagramPoll(nextDelayMs);
  }
}

async function processGoogleMessagesJob(job) {
  const currentMongoDb = activeMongoDb();
  if (!currentMongoDb) return;
  let deliveryStarted = false;
  const heartbeat = setInterval(() => {
    void heartbeatGoogleMessagesJob(currentMongoDb, job)
      .then((active) => {
        if (!active) console.warn(`Google Messages SMS job ${job.id} lost its lease.`);
      })
      .catch((error) => console.error(`Google Messages heartbeat failed for ${job.id}:`, error));
  }, 30000);
  try {
    const outcome = await gmManager.sendSms({
      uid: job.userId,
      to: job.to,
      text: job.message,
      onDeliveryAttempted: async () => {
        const started = await markGoogleMessagesDeliveryStarted(currentMongoDb, job);
        if (started) deliveryStarted = true;
        return started;
      },
    });
    await completeGoogleMessagesJob(currentMongoDb, job, outcome);
    console.info(`Google Messages SMS job ${job.id} sent to ${job.to}.`);
  } catch (error) {
    await retryOrFailGoogleMessagesJob(currentMongoDb, job, error, {
      retryable: error?.retryable !== false,
      deliveryStarted,
    });
    console.error(`Google Messages SMS job ${job.id} failed:`, error);
  } finally {
    clearInterval(heartbeat);
  }
}

async function pollGoogleMessagesJobs() {
  if (gmQueueBusy) return;
  gmQueueBusy = true;
  let nextDelayMs = gmQueueIdleDelayMs;
  try {
    const currentMongoDb = activeMongoDb();
    const skipUserIds = currentMongoDb ? await loadBlockedOutreachUserIds(currentMongoDb) : null;
    const claimed = await claimNextGoogleMessagesJob(
      currentMongoDb,
      process.env.WHATSAPP_WORKER_ID || `gm-${process.pid}`,
      new Date(),
      120_000,
      { skipUserIds },
    );
    if (claimed?.job) {
      gmQueueIdleDelayMs = 2500;
      await processGoogleMessagesJob(claimed.job);
      nextDelayMs = 1500;
    } else if (typeof claimed?.nextWaitMs === "number") {
      gmQueueIdleDelayMs = 2500;
      nextDelayMs = Math.max(1000, Math.min(claimed.nextWaitMs + 300, 30_000));
    } else {
      gmQueueIdleDelayMs = Math.min(30000, gmQueueIdleDelayMs + 5000);
      nextDelayMs = gmQueueIdleDelayMs;
    }
  } catch (error) {
    gmQueueIdleDelayMs = Math.min(30000, gmQueueIdleDelayMs + 5000);
    nextDelayMs = gmQueueIdleDelayMs;
    console.error("Google Messages queue polling failed:", error);
  } finally {
    gmQueueBusy = false;
    scheduleNextGoogleMessagesPoll(nextDelayMs);
  }
}

const app = express();
app.set("trust proxy", 1);
app.disable("x-powered-by");
app.use((request, response, next) => {
  const requestId = resolveRequestId(request);
  const startedAt = Date.now();
  const route = request.path || "/";
  const parentContext = extractParentContext(request);
  response.setHeader("x-request-id", requestId);
  response.on("finish", () => {
    const durationMs = Date.now() - startedAt;
    const status = response.statusCode || 200;
    if (route !== "/health") {
      recordRouteLatency(`wa:${route}`, request.method, durationMs, status);
    }
    if (route !== "/health" || status >= 400 || durationMs >= 500 || process.env.LOG_HEALTH_CHECKS === "true") {
      const level = status >= 500 ? "error" : status >= 400 ? "warn" : "info";
      waLogger[level]("http.request", { requestId, route, method: request.method, status, durationMs });
    }
  });
  runWithRequestContext({ requestId, route, method: request.method }, () => {
    void withSpan(
      `HTTP ${request.method} ${route}`,
      {
        kind: "SERVER",
        parentContext,
        attributes: {
          "http.method": request.method,
          "http.route": route,
          "http.request_id": requestId,
        },
      },
      (span) => {
        response.setHeader("x-trace-id", span.spanContext().traceId);
        return new Promise((resolve) => {
          let settled = false;
          const finishSpan = () => {
            if (settled) return;
            settled = true;
            span.setAttribute("http.status_code", response.statusCode || 200);
            resolve();
          };
          response.once("finish", finishSpan);
          response.once("close", finishSpan);
          next();
        });
      },
    ).catch(() => undefined);
  });
});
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
app.use("/api/instagram", rateLimit({
  windowMs: 60 * 1000,
  limit: 200,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: "Instagram service rate limit reached." },
}));
app.use("/api/google-messages", rateLimit({
  windowMs: 60 * 1000,
  limit: 300,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: "Google Messages SMS service rate limit reached." },
}));

app.get("/health/live", (_request, response) => {
  response.setHeader("Cache-Control", "no-store");
  return response.status(200).json({
    ok: true,
    status: "alive",
    service: "leadglut-whatsapp",
    uptimeSec: Math.round(process.uptime()),
    memoryMb: Math.round(process.memoryUsage().rss / (1024 * 1024)),
    ts: new Date().toISOString(),
  });
});

app.get("/health", async (_request, response) => {
  const readyState = mongoose.connection?.readyState ?? 0;
  let mongoOk = readyState === 1;
  if (mongoOk) {
    try {
      await mongoose.connection.db.admin().ping();
    } catch {
      mongoOk = false;
    }
  }
  const activeWhatsApp = [...clients.values()].filter(
    (runtime) => runtime && runtime.state !== "disconnected",
  ).length;
  const memMb = Math.round(process.memoryUsage().rss / (1024 * 1024));
  response.setHeader("Cache-Control", "no-store");
  return response.status(mongoOk ? 200 : 503).json({
    ok: mongoOk,
    service: "leadglut-whatsapp",
    uptimeSec: Math.round(process.uptime()),
    mongoState: readyState,
    activeWhatsAppSessions: activeWhatsApp,
    memoryMb: memMb,
  });
});

app.get("/api/whatsapp/status", async (request, response) => {
  try {
    const uid =
      hasValidApiKey(request) &&
      typeof request.query?.userId === "string" &&
      request.query.userId.trim()
        ? request.query.userId.trim()
        : await authenticatedUid(request);
    if (request.query.retry === "1") {
      await resetWhatsAppClient(uid);
    }

    let runtime = clients.get(uid);
    if (
      runtime &&
      (runtime.state === "starting" || runtime.state === "reconnecting") &&
      !runtime.reconnectingScheduled &&
      runtime.lastAttemptAt &&
      Date.now() - runtime.lastAttemptAt > WA_STUCK_RECOVERY_MS
    ) {
      console.warn(`Resetting wedged WhatsApp runtime (${runtime.state}) for ${sessionClientId(uid)}.`);
      await resetWhatsAppClient(uid);
      runtime = undefined;
    }
    const [hasRemoteSession, linkDoc] = await Promise.all([
      mongoStore.sessionExists({ session: remoteSessionName(uid) }).catch(() => false),
      getWhatsAppSessionLink(uid),
    ]);
    const sessionPersisted = Boolean(hasRemoteSession || linkDoc?.linked === true);
    const shouldRestore =
      request.query.restore === "1" &&
      sessionPersisted &&
      linkDoc?.linked !== false;
    const wantsStart = request.query.start === "1" || request.query.retry === "1";

    if (wantsStart) {
      if (runtime?.state === "disconnected" || (runtime?.state === "reconnecting" && runtime.reconnectingScheduled)) {
        await resetWhatsAppClient(uid);
        runtime = undefined;
      } else if (runtime) {
        runtime.qrRequested = true;
      }
    } else if (
      shouldRestore &&
      runtime?.state === "disconnected" &&
      (!runtime.lastAttemptAt ||
        (Number(runtime.reconnectAttempts || 0) < WA_RECONNECT_DELAYS_MS.length
          ? Date.now() - runtime.lastAttemptAt > 30_000
          : Date.now() - runtime.lastAttemptAt > 5 * 60_000))
    ) {
      await resetWhatsAppClient(uid);
      runtime = undefined;
    }

    whatsappLinkCoordinator.syncActiveUids(clients.entries());

    if (wantsStart || shouldRestore) {
      if (!runtime) {
        const slot = whatsappLinkCoordinator.requestLinkSlot(uid, {
          qrRequested: wantsStart,
          activeRuntime: null,
        });
        if (slot.rejected) {
          if (slot.retryAfterSec) {
            response.setHeader("Retry-After", String(slot.retryAfterSec));
          }
          return response.status(slot.status || 429).json({
            error: slot.error,
            ...(slot.code ? { code: slot.code } : {}),
            queued: false,
          });
        }
        if (slot.queued) {
          response.setHeader("Cache-Control", "no-store");
          return response.json({
            status: "connecting",
            state: "queued",
            queued: true,
            queuePosition: slot.queuePosition,
            queueLength: slot.queueLength,
            estimatedWaitSec: slot.estimatedWaitSec,
            message: slot.message,
            sessionExists: sessionPersisted,
            linked: Boolean(linkDoc?.linked === true || hasRemoteSession),
            phoneNumber: linkDoc?.phoneNumber || null,
            qrDataUrl: null,
            error: null,
          });
        }
        runtime = createWhatsAppClient(uid, { qrRequested: wantsStart });
      }
    } else if (!runtime || runtime.state === "disconnected") {
      const queuedTicket = whatsappLinkCoordinator.getQueueStatus(uid);
      if (queuedTicket) {
        response.setHeader("Cache-Control", "no-store");
        return response.json({
          status: "connecting",
          state: "queued",
          queued: true,
          queuePosition: queuedTicket.queuePosition,
          queueLength: queuedTicket.queueLength,
          estimatedWaitSec: queuedTicket.estimatedWaitSec,
          message: queuedTicket.message,
          sessionExists: sessionPersisted,
          linked: Boolean(linkDoc?.linked === true || hasRemoteSession),
          phoneNumber: linkDoc?.phoneNumber || null,
          qrDataUrl: null,
          error: null,
        });
      }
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
            : state === "reconnecting"
              ? "reconnecting"
              : state === "disconnected"
                ? "disconnected"
                : "starting",
      sessionExists: sessionPersisted,
      linked: Boolean(linkDoc?.linked === true || (hasRemoteSession && state !== "qr")),
      phoneNumber: linkDoc?.phoneNumber || runtime.phoneNumber || null,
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

app.post("/api/whatsapp/disconnect", async (request, response) => {
  try {
    let uid = null;
    if (hasValidApiKey(request) && typeof request.body?.userId === "string" && request.body.userId.trim()) {
      uid = request.body.userId.trim();
    } else {
      uid = await authenticatedUid(request);
    }
    await unlinkWhatsAppClient(uid);
    return response.json({
      disconnected: true,
      state: "disconnected",
      linked: false,
      sessionExists: false,
    });
  } catch (error) {
    const status = Number(error?.status) || 500;
    return response.status(status).json({
      error: error?.message || "WhatsApp could not be unlinked.",
    });
  }
});

app.post("/api/whatsapp/send", async (request, response) => {
  if (!hasValidApiKey(request)) {
    return response.status(401).json({ error: "Unauthorized." });
  }

  const { userId, leadId, message, idempotencyKey, reply } = request.body || {};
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
    const currentMongoDb = activeMongoDb();
    if (currentMongoDb) {
      const result = await enqueueWhatsAppJobMongo(currentMongoDb, {
        userId,
        leadId,
        message,
        idempotencyKey,
        normalizeNumber,
        reply: Boolean(reply),
      });
      scheduleNextWhatsAppPoll(200);
      return response.status(202).json(result);
    }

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
        return {
          jobId,
          status: jobSnapshot.get("status"),
          attemptCount: jobSnapshot.get("attemptCount") || 0,
          reused: true,
        };
      }
      if (!userSnapshot.exists) throw httpError("User account was not found.", 404, false);
      if (!savedSnapshot.exists || !savedSnapshot.get("purchasedAt")) {
        throw httpError("This lead must be purchased before contacting it.", 403, false);
      }

      const saved = savedSnapshot.data() || {};
      if (!reply && (saved.contactedAt || saved.contactStatus === "sent")) {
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
            reused: true,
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
      return { jobId, status: "queued", attemptCount: 0, reused: false };
    });
    scheduleNextWhatsAppPoll(200);
    return response.status(202).json(result);
  } catch (error) {
    const status = Number(error?.status) || 500;
    if (status === 429) {
      response.setHeader("Retry-After", String(Number(error?.retryAfterSec) || 30));
    }
    return response.status(status).json({
      error: error?.message || "WhatsApp job could not be queued.",
      ...(error?.code ? { code: error.code } : {}),
      ...(typeof error?.queueCount === "number" ? { queueCount: error.queueCount } : {}),
      ...(typeof error?.maxActivePerUser === "number" ? { maxActivePerUser: error.maxActivePerUser } : {}),
    });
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
    const currentMongoDb = activeMongoDb();
    if (currentMongoDb) {
      const mongoJob = await currentMongoDb.collection("whatsapp_send_jobs").findOne({ _id: jobId }).catch(() => null);
      if (mongoJob) {
        if (mongoJob.userId !== userId) {
          return response.status(404).json({ error: "WhatsApp job was not found." });
        }
        response.setHeader("Cache-Control", "no-store");
        return response.json({
          jobId: mongoJob.id || mongoJob._id || jobId,
          status: mongoJob.status,
          attemptCount: mongoJob.attemptCount || 0,
          error: mongoJob.error || null,
          createdAt: mongoJob.createdAt ? new Date(mongoJob.createdAt).toISOString() : null,
          finishedAt: mongoJob.finishedAt ? new Date(mongoJob.finishedAt).toISOString() : null,
        });
      }
    }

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

app.post("/api/instagram/login", async (request, response) => {
  if (!hasValidApiKey(request)) {
    return response.status(401).json({ error: "Unauthorized." });
  }
  const { userId, loginId, password, twoFactorCode, checkTwoFactorApproval, fallbackHandle } = request.body || {};
  if (typeof userId !== "string" || !userId || typeof loginId !== "string" || !loginId.trim()) {
    return response.status(400).json({ error: "userId and Instagram login ID are required." });
  }
  if (!twoFactorCode && !checkTwoFactorApproval && (typeof password !== "string" || !password)) {
    return response.status(400).json({ error: "Instagram password is required." });
  }
  try {
    const result = await loginInstagramAccount({
      uid: userId,
      authRoot: authPath,
      mongoose,
      loginId: loginId.trim(),
      password: typeof password === "string" ? password : "",
      twoFactorCode: typeof twoFactorCode === "string" ? twoFactorCode.trim() : "",
      checkTwoFactorApproval: Boolean(checkTwoFactorApproval),
      fallbackHandle: typeof fallbackHandle === "string" ? fallbackHandle.trim() : "",
    });
    if (result.requiresTwoFactor) {
      return response.status(202).json(result);
    }
    return response.json(result);
  } catch (error) {
    const status = Number(error?.status) || 500;
    return response.status(status).json({
      error: error?.message || "Instagram login could not be completed.",
      authState: error?.authState || "disconnected",
      ...(error?.requiresTwoFactor ? { requiresTwoFactor: true } : {}),
    });
  }
});

app.post("/api/instagram/session", async (request, response) => {
  if (!hasValidApiKey(request)) {
    return response.status(401).json({ error: "Unauthorized." });
  }
  const { userId, sessionCookie, fallbackHandle } = request.body || {};
  if (typeof userId !== "string" || !userId || typeof sessionCookie !== "string" || !sessionCookie.trim()) {
    return response.status(400).json({ error: "userId and Instagram session cookie are required." });
  }
  try {
    const result = await connectInstagramWithCookies({
      uid: userId,
      authRoot: authPath,
      mongoose,
      sessionCookie: sessionCookie.trim(),
      fallbackHandle: typeof fallbackHandle === "string" ? fallbackHandle.trim() : "",
    });
    return response.json(result);
  } catch (error) {
    const status = Number(error?.status) || 500;
    return response.status(status).json({
      error: error?.message || "Instagram session cookie could not be verified.",
      authState: error?.authState || "disconnected",
    });
  }
});

app.post("/api/instagram/disconnect", async (request, response) => {
  if (!hasValidApiKey(request)) {
    return response.status(401).json({ error: "Unauthorized." });
  }
  const { userId } = request.body || {};
  if (typeof userId !== "string" || !userId) {
    return response.status(400).json({ error: "userId is required." });
  }
  try {
    await disconnectInstagramSession({ uid: userId, authRoot: authPath, mongoose });
    return response.json({ disconnected: true });
  } catch (error) {
    return response.status(500).json({ error: error?.message || "Instagram session could not be disconnected." });
  }
});

app.post("/api/instagram/follow", async (request, response) => {
  if (!hasValidApiKey(request)) {
    return response.status(401).json({ error: "Unauthorized." });
  }
  const { userId, leadId, target, idempotencyKey } = request.body || {};
  const targetHandle = sanitizeTargetHandle(target);
  if (
    typeof userId !== "string" ||
    !userId ||
    typeof leadId !== "string" ||
    !leadId.trim() ||
    leadId.length > 1500 ||
    leadId.includes("/") ||
    !targetHandle ||
    typeof idempotencyKey !== "string" ||
    !/^[A-Za-z0-9._:-]{8,128}$/.test(idempotencyKey)
  ) {
    return response.status(400).json({ error: "A valid userId, purchased lead, Instagram handle, and idempotency key are required." });
  }
  try {
    const igCol = mongoose.connection?.db?.collection("instagram_sessions");
    const sessionDoc = igCol ? await igCol.findOne({ _id: userId }).catch(() => null) : null;
    if (!sessionDoc || sessionDoc.linked !== true) {
      return response.status(409).json({
        error: "Connect your Instagram ID and password in Settings → Integrations before queuing follows.",
        code: "INSTAGRAM_NOT_CONNECTED",
      });
    }

    const result = await enqueueInstagramFollowJob(db, {
      userId,
      leadId: leadId.trim(),
      targetHandle,
      targetUrl: `https://www.instagram.com/${targetHandle}/`,
      idempotencyKey,
      dailyLimit: DAILY_INSTAGRAM_FOLLOW_LIMIT,
      mongoDb: activeMongoDb(),
    });
    scheduleNextInstagramPoll(250);
    return response.status(202).json(result);
  } catch (error) {
    const status = Number(error?.status) || 500;
    if (status === 429) {
      response.setHeader("Retry-After", String(Number(error?.retryAfterSec) || 30));
    }
    return response.status(status).json({
      error: error?.message || "Instagram follow job could not be queued.",
      ...(error?.code ? { code: error.code } : {}),
      ...(typeof error?.queueCount === "number" ? { queueCount: error.queueCount } : {}),
      ...(typeof error?.maxActivePerUser === "number" ? { maxActivePerUser: error.maxActivePerUser } : {}),
    });
  }
});

app.get("/api/instagram/jobs/:jobId", async (request, response) => {
  if (!hasValidApiKey(request)) {
    return response.status(401).json({ error: "Unauthorized." });
  }
  const { jobId } = request.params;
  const userId = request.query.userId;
  if (!/^[a-f\d]{64}$/i.test(jobId) || typeof userId !== "string" || !userId) {
    return response.status(400).json({ error: "A valid userId and jobId are required." });
  }
  try {
    const currentMongoDb = activeMongoDb();
    if (currentMongoDb) {
      const mongoJob = await currentMongoDb.collection("instagram_follow_jobs").findOne({ _id: jobId }).catch(() => null);
      if (mongoJob) {
        if (mongoJob.userId !== userId) {
          return response.status(404).json({ error: "Instagram follow job was not found." });
        }
        response.setHeader("Cache-Control", "no-store");
        return response.json({
          jobId: mongoJob.id || mongoJob._id || jobId,
          leadId: mongoJob.leadId,
          targetHandle: mongoJob.targetHandle,
          status: mongoJob.status,
          followState: mongoJob.followState || null,
          attemptCount: mongoJob.attemptCount || 0,
          error: mongoJob.error || null,
          nextAttemptAt: mongoJob.nextAttemptAt ? new Date(mongoJob.nextAttemptAt).toISOString() : null,
          finishedAt: mongoJob.finishedAt ? new Date(mongoJob.finishedAt).toISOString() : null,
        });
      }
    }

    const snapshot = await db.collection("instagram_follow_jobs").doc(jobId).get();
    if (!snapshot.exists || snapshot.get("userId") !== userId) {
      return response.status(404).json({ error: "Instagram follow job was not found." });
    }
    const job = snapshot.data() || {};
    response.setHeader("Cache-Control", "no-store");
    return response.json({
      jobId: snapshot.id,
      leadId: job.leadId,
      targetHandle: job.targetHandle,
      status: job.status,
      followState: job.followState || null,
      attemptCount: job.attemptCount || 0,
      error: job.error || null,
      nextAttemptAt: job.nextAttemptAt?.toDate?.().toISOString() || null,
      finishedAt: job.finishedAt?.toDate?.().toISOString() || null,
    });
  } catch (error) {
    console.error("Instagram job status lookup failed:", error);
    return response.status(500).json({ error: "Instagram job status could not be loaded." });
  }
});

app.get("/api/google-messages/status", async (request, response) => {
  try {
    let uid = null;
    if (hasValidApiKey(request) && typeof request.query.userId === "string" && request.query.userId.trim()) {
      uid = request.query.userId.trim();
    } else {
      uid = await authenticatedUid(request);
    }
    const currentMongoDb = activeMongoDb();
    const retry = request.query.retry === "1";
    const wantsStart = request.query.start === "1" || retry;
    const linkDoc = await gmManager.getSessionLinkDoc(uid);
    const shouldRestore = request.query.restore === "1" && Boolean(linkDoc?.linked);

    let runtime = gmManager.clients.get(uid);
    if (wantsStart || shouldRestore) {
      runtime = await gmManager.startOrRestoreClient(uid, {
        qrRequested: wantsStart,
        retry,
      });
    }

    const summary = currentMongoDb
      ? await getGoogleMessagesSummaryMongo(currentMongoDb, uid)
      : { linked: Boolean(linkDoc?.linked), dailyLimit: DAILY_GOOGLE_MESSAGES_LIMIT, usedToday: 0, remainingToday: DAILY_GOOGLE_MESSAGES_LIMIT, queuedCount: 0, nextSmsAt: null };

    const state = runtime?.state || "disconnected";
    response.setHeader("Cache-Control", "no-store");
    return response.json({
      status: state === "ready" ? "connected" : state === "disconnected" ? "disconnected" : "connecting",
      state,
      linked: Boolean(linkDoc?.linked || state === "ready"),
      sessionExists: Boolean(linkDoc?.linked || runtime),
      phoneLabel: linkDoc?.phoneLabel || runtime?.phoneLabel || null,
      qrDataUrl: runtime?.qrDataUrl || null,
      authStep: runtime?.authStep || null,
      authPrompt: runtime?.authPrompt || null,
      hasCodeInput: Boolean(runtime?.hasCodeInput),
      error: runtime?.error || null,
      dailyLimit: summary.dailyLimit,
      usedToday: summary.usedToday,
      remainingToday: summary.remainingToday,
      queuedCount: summary.queuedCount,
      nextSmsAt: summary.nextSmsAt,
    });
  } catch (error) {
    const status = Number(error?.status) || 500;
    return response.status(status).json({
      error: status === 401 ? "Authentication failed." : "Google Messages status could not be loaded.",
    });
  }
});

app.post("/api/google-messages/auth", async (request, response) => {
  try {
    let uid = null;
    if (hasValidApiKey(request) && typeof request.body?.userId === "string" && request.body.userId.trim()) {
      uid = request.body.userId.trim();
    } else {
      uid = await authenticatedUid(request);
    }
    const currentMongoDb = activeMongoDb();
    const { email, password, code, reset } = request.body || {};
    const runtime = await gmManager.submitGoogleAuthStep(uid, {
      email: typeof email === "string" ? email : "",
      password: typeof password === "string" ? password : "",
      code: typeof code === "string" ? code : "",
      reset: Boolean(reset),
    });
    const linkDoc = await gmManager.getSessionLinkDoc(uid);
    const summary = currentMongoDb
      ? await getGoogleMessagesSummaryMongo(currentMongoDb, uid)
      : { linked: Boolean(linkDoc?.linked), dailyLimit: DAILY_GOOGLE_MESSAGES_LIMIT, usedToday: 0, remainingToday: DAILY_GOOGLE_MESSAGES_LIMIT, queuedCount: 0, nextSmsAt: null };
    const state = runtime?.state || "disconnected";
    response.setHeader("Cache-Control", "no-store");
    return response.json({
      status: state === "ready" ? "connected" : state === "disconnected" ? "disconnected" : "connecting",
      state,
      linked: Boolean(linkDoc?.linked || state === "ready"),
      sessionExists: Boolean(linkDoc?.linked || runtime),
      phoneLabel: linkDoc?.phoneLabel || runtime?.phoneLabel || null,
      qrDataUrl: runtime?.qrDataUrl || null,
      authStep: runtime?.authStep || null,
      authPrompt: runtime?.authPrompt || null,
      hasCodeInput: Boolean(runtime?.hasCodeInput),
      error: runtime?.error || null,
      dailyLimit: summary.dailyLimit,
      usedToday: summary.usedToday,
      remainingToday: summary.remainingToday,
      queuedCount: summary.queuedCount,
      nextSmsAt: summary.nextSmsAt,
    });
  } catch (error) {
    const status = Number(error?.status) || 500;
    return response.status(status).json({
      error: error?.message || "Google Messages sign-in step failed.",
    });
  }
});

app.post("/api/google-messages/disconnect", async (request, response) => {
  try {
    let uid = null;
    if (hasValidApiKey(request) && typeof request.body?.userId === "string" && request.body.userId.trim()) {
      uid = request.body.userId.trim();
    } else {
      uid = await authenticatedUid(request);
    }
    await gmManager.disconnect(uid);
    return response.json({
      disconnected: true,
      state: "disconnected",
      linked: false,
    });
  } catch (error) {
    const status = Number(error?.status) || 500;
    return response.status(status).json({
      error: error?.message || "Google Messages could not be disconnected.",
    });
  }
});

app.get("/api/google-messages/summary", async (request, response) => {
  if (!hasValidApiKey(request)) {
    return response.status(401).json({ error: "Unauthorized." });
  }
  const userId = typeof request.query.userId === "string" ? request.query.userId.trim() : "";
  if (!userId) {
    return response.status(400).json({ error: "userId is required." });
  }
  try {
    const currentMongoDb = activeMongoDb();
    if (!currentMongoDb) {
      return response.status(503).json({ error: "Database is temporarily unreachable." });
    }
    const summary = await getGoogleMessagesSummaryMongo(currentMongoDb, userId);
    return response.json(summary, { headers: { "Cache-Control": "no-store" } });
  } catch {
    return response.status(500).json({ error: "Google Messages SMS quota could not be loaded." });
  }
});

app.post(
  "/api/google-messages/auth-otp",
  createAuthOtpHandler({
    hasValidApiKey,
    manager: { sendSms: (args) => gmManager.sendSms(args), normalizeSmsPhone: normalizeGoogleSmsPhone },
    getSenderUid: async (request) => {
      try {
        const db = activeMongoDb();
        if (db) {
          const doc = await db.collection("app_config").findOne({ _id: "sms_otp_sender" });
          const dbSenderUid = typeof doc?.otpSenderUid === "string" ? doc.otpSenderUid.trim() : "";
          if (dbSenderUid) return dbSenderUid;
        }
      } catch {
        // Fallback safely to internal worker request/env
      }
      const internalSenderUid =
        typeof request?.body?.senderUid === "string" ? request.body.senderUid.trim() : "";
      return internalSenderUid || process.env.PHONE_OTP_SMS_SENDER_UID || "";
    },
  }),
);

app.post("/api/google-messages/send", async (request, response) => {
  if (!hasValidApiKey(request)) {
    return response.status(401).json({ error: "Unauthorized." });
  }
  const { userId, leadId, to, message, idempotencyKey } = request.body || {};
  const normalizedTo = normalizeGoogleSmsPhone(to);
  if (
    typeof userId !== "string" ||
    !userId ||
    typeof leadId !== "string" ||
    !leadId.trim() ||
    leadId.length > 1500 ||
    leadId.includes("/") ||
    !normalizedTo ||
    typeof message !== "string" ||
    message.trim().length < 2 ||
    message.length > 1600 ||
    typeof idempotencyKey !== "string" ||
    !/^[A-Za-z0-9._:-]{8,128}$/.test(idempotencyKey)
  ) {
    return response.status(400).json({
      error: "A valid userId, leadId, phone number, message, and idempotency key are required.",
    });
  }
  try {
    const currentMongoDb = activeMongoDb();
    const result = await enqueueGoogleMessagesJob(currentMongoDb, {
      userId,
      leadId: leadId.trim(),
      to: normalizedTo,
      message: message.trim(),
      idempotencyKey,
      dailyLimit: DAILY_GOOGLE_MESSAGES_LIMIT,
    });
    scheduleNextGoogleMessagesPoll(250);
    return response.status(202).json({
      ...result,
      to: normalizedTo,
      provider: "google_messages",
    });
  } catch (error) {
    const status = Number(error?.status) || 500;
    if (status === 429) {
      response.setHeader("Retry-After", String(Number(error?.retryAfterSec) || 30));
    }
    return response.status(status).json({
      error: error?.message || "Google Messages SMS could not be queued.",
      ...(error?.code ? { code: error.code } : {}),
      ...(typeof error?.queueCount === "number" ? { queueCount: error.queueCount } : {}),
      ...(typeof error?.maxActivePerUser === "number" ? { maxActivePerUser: error.maxActivePerUser } : {}),
    });
  }
});

app.get("/api/google-messages/jobs/:jobId", async (request, response) => {
  if (!hasValidApiKey(request)) {
    return response.status(401).json({ error: "Unauthorized." });
  }
  const { jobId } = request.params;
  const userId = request.query.userId;
  if (!/^[a-f\d]{64}$/i.test(jobId) || typeof userId !== "string" || !userId) {
    return response.status(400).json({ error: "A valid userId and jobId are required." });
  }
  try {
    const currentMongoDb = activeMongoDb();
    const mongoJob = currentMongoDb
      ? await currentMongoDb.collection("google_messages_jobs").findOne({ _id: jobId }).catch(() => null)
      : null;
    if (!mongoJob || mongoJob.userId !== userId) {
      return response.status(404).json({ error: "Google Messages SMS job was not found." });
    }
    response.setHeader("Cache-Control", "no-store");
    return response.json({
      jobId: mongoJob.id || mongoJob._id || jobId,
      leadId: mongoJob.leadId,
      to: mongoJob.to,
      status: mongoJob.status,
      attemptCount: mongoJob.attemptCount || 0,
      error: mongoJob.error || null,
      nextAttemptAt: mongoJob.nextAttemptAt ? new Date(mongoJob.nextAttemptAt).toISOString() : null,
      finishedAt: mongoJob.finishedAt ? new Date(mongoJob.finishedAt).toISOString() : null,
    });
  } catch {
    return response.status(500).json({ error: "Google Messages SMS job status could not be loaded." });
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

async function restoreLinkedWhatsAppSessionsOnBoot() {
  try {
    const col = whatsappSessionsCollection();
    if (!col) return;
    const linkedDocs = await col
      .find({ linked: true })
      .sort({ lastConnectedAt: -1, updatedAt: -1 })
      .limit(MAX_BOOT_RESTORE_SESSIONS)
      .toArray();
    if (!linkedDocs.length) return;
    console.info(`Auto-restoring ${linkedDocs.length} linked WhatsApp session(s)...`);
    linkedDocs.forEach((doc, index) => {
      if (!doc?.uid || clients.has(doc.uid)) return;
      const timer = setTimeout(() => {
        if (!clients.has(doc.uid)) {
          const slot = whatsappLinkCoordinator.requestLinkSlot(doc.uid, { qrRequested: false });
          if (slot.granted) {
            createWhatsAppClient(doc.uid, { qrRequested: false });
          }
        }
      }, index * 2000);
      timer.unref?.();
    });
  } catch (error) {
    console.warn("WhatsApp boot auto-restore warning:", error?.message || error);
  }
}

function startWhatsAppWatchdog() {
  if (watchdogTimer) clearInterval(watchdogTimer);
  watchdogTimer = setInterval(() => {
    void (async () => {
      for (const stuckUid of findStuckWhatsAppUids(clients.entries(), Date.now(), WA_STUCK_RECOVERY_MS)) {
        console.warn(`Watchdog detected stuck WhatsApp startup for ${sessionClientId(stuckUid)}; resetting.`);
        const stuckRuntime = clients.get(stuckUid);
        if (!stuckRuntime || stuckRuntime.manualUnlink) continue;
        await destroyClientInstance(stuckRuntime);
        if (clients.get(stuckUid) === stuckRuntime && !stuckRuntime.manualUnlink) {
          stuckRuntime.state = "disconnected";
          stuckRuntime.qrDataUrl = null;
          stuckRuntime.error = "WhatsApp session startup timed out. Click Connect WhatsApp or Retry to reconnect.";
        }
      }
      for (const [uid, runtime] of clients.entries()) {
        if (!runtime || runtime.manualUnlink || runtime.state !== "connected" || !runtime.client) continue;
        const browserAlive = runtime.client.pupBrowser?.isConnected?.() !== false;
        if (!browserAlive) {
          console.warn(`Watchdog detected dead WhatsApp browser for ${sessionClientId(uid)}; reconnecting.`);
          void scheduleWhatsAppAutoReconnect(uid, "WhatsApp browser restarted unexpectedly. Reconnecting.");
          continue;
        }
        const waState = await Promise.race([
          runtime.client.getState().catch(() => null),
          new Promise((resolve) => setTimeout(() => resolve("CHECK_TIMEOUT"), 8000)),
        ]);
        if (
          waState &&
          waState !== "CHECK_TIMEOUT" &&
          !["CONNECTED", "OPENING", "PAIRING", "CONFLICT"].includes(waState)
        ) {
          console.warn(`Watchdog detected WA state ${waState} for ${sessionClientId(uid)}; reconnecting.`);
          void scheduleWhatsAppAutoReconnect(uid, "WhatsApp connection state dropped. Reconnecting.");
        }
      }
    })();
  }, 60_000);
  watchdogTimer.unref?.();
}

async function startServer() {
  const maxPoolSize = Math.max(5, Math.min(50, Number(process.env.WHATSAPP_MONGO_MAX_POOL || 15)));
  const minPoolSize = Math.max(1, Math.min(maxPoolSize, Number(process.env.WHATSAPP_MONGO_MIN_POOL || 2)));
  await mongoose.connect(mongoUri, {
    dbName: mongoDb,
    maxPoolSize,
    minPoolSize,
    maxIdleTimeMS: 30_000,
    serverSelectionTimeoutMS: 5_000,
    socketTimeoutMS: 15_000,
  });
  waLogger.info("db.mongo_connected");
  try {
    const browserConfig = await resolveWhatsAppPuppeteerConfig();
    waLogger.info("whatsapp.chromium_verified", {
      source: browserConfig.source,
      headless: Boolean(browserConfig.headless),
    });
  } catch (error) {
    waLogger.warn("whatsapp.chromium_precheck_failed", { error });
  }
  void restoreLinkedWhatsAppSessionsOnBoot();
  void gmManager.restoreLinkedSessionsOnBoot();
  startWhatsAppWatchdog();
  void pollWhatsAppJobs();
  void pollInstagramFollowJobs();
  void pollGoogleMessagesJobs();
  const nextInternalUrl = process.env.NEXT_INTERNAL_URL || "http://127.0.0.1:3000";
  followupTimer = setInterval(() => {
    const currentMongoDb = activeMongoDb();
    if (!currentMongoDb) return;
    void processDueOutreachSequences(currentMongoDb, { nextInternalUrl, apiKey }).catch((err) => {
      waLogger.warn("followup.sequence_runner_warning", { error: err });
    });
  }, 120_000);
  followupTimer.unref?.();
  server = app.listen(port, host, () => {
    waLogger.info("whatsapp.service_started", { port });
  });
}

async function shutdown(signal) {
  waLogger.info("whatsapp.shutdown_started", { signal });
  if (queueTimer) clearTimeout(queueTimer);
  if (igQueueTimer) clearTimeout(igQueueTimer);
  if (gmQueueTimer) clearTimeout(gmQueueTimer);
  if (followupTimer) clearInterval(followupTimer);
  if (watchdogTimer) clearInterval(watchdogTimer);
  if (server) {
    await new Promise((resolve) => server.close(resolve));
  }
  await Promise.all([
    gmManager.closeAll(),
    ...[...clients.values()].map(async (runtime) => {
      clearWhatsAppReconnectTimer(runtime);
      if (runtime.state === "connected" && runtime.authStrategy?.safeStoreRemoteSession) {
        await Promise.race([
          runtime.authStrategy.safeStoreRemoteSession({ allowAfterDestroy: true }),
          new Promise((resolve) => setTimeout(resolve, 6000)),
        ]).catch(() => undefined);
      }
      await destroyClientInstance(runtime);
    }),
  ]);
  await mongoose.disconnect();
  process.exit(0);
}

startServer().catch(async (error) => {
  waLogger.error("whatsapp.startup_failed", { error });
  await mongoose.disconnect();
  process.exitCode = 1;
});

process.on("SIGTERM", () => void shutdown("SIGTERM"));
process.on("SIGINT", () => void shutdown("SIGINT"));
