"use strict";

const crypto = require("node:crypto");
const { EventEmitter } = require("node:events");
const { logger } = require("./structured-logger");

const DEFAULT_CHANNEL = "leadglut:workspace-events";
const REDIS_COOLDOWN_MS = 15_000;

function defaultCreateRedisClient(url) {
  let RedisCtor;
  try {
    RedisCtor = require("ioredis");
  } catch {
    return null;
  }
  return new RedisCtor(url, {
    lazyConnect: true,
    connectTimeout: 800,
    maxRetriesPerRequest: 1,
    enableOfflineQueue: false,
    retryStrategy: () => null,
  });
}

function createRealtimeBus(options = {}) {
  const originId = options.originId || crypto.randomUUID();
  const channel = options.channel || DEFAULT_CHANNEL;
  const createRedisClient = typeof options.createRedisClient === "function"
    ? options.createRedisClient
    : defaultCreateRedisClient;

  const emitter = new EventEmitter();
  emitter.setMaxListeners(200);

  let pubClient = null;
  let subClient = null;
  let activeRedisUrl = "";
  let subReady = false;
  let subInitializing = null;
  let redisDownUntil = 0;

  function resolveUrl() {
    if (typeof options.redisUrl === "string") return options.redisUrl.trim();
    return typeof process.env.REDIS_URL === "string" ? process.env.REDIS_URL.trim() : "";
  }

  function resetRedisClients() {
    try { pubClient?.disconnect?.(); } catch { /* ignore */ }
    try { subClient?.disconnect?.(); } catch { /* ignore */ }
    pubClient = null;
    subClient = null;
    subReady = false;
    subInitializing = null;
    activeRedisUrl = "";
  }

  function ensurePubClient() {
    const url = resolveUrl();
    if (!url) return null;
    if (redisDownUntil && Date.now() < redisDownUntil) return null;
    if (activeRedisUrl && activeRedisUrl !== url) resetRedisClients();
    if (!pubClient) {
      activeRedisUrl = url;
      pubClient = createRedisClient(url);
      if (!pubClient) return null;
      pubClient.on?.("error", (err) => {
        const now = Date.now();
        if (!redisDownUntil || now >= redisDownUntil) {
          logger.warn("realtime.redis_pub_unavailable", { error: err?.message || "Redis error" });
        }
        redisDownUntil = now + REDIS_COOLDOWN_MS;
      });
      pubClient.on?.("ready", () => {
        redisDownUntil = 0;
      });
    }
    return pubClient;
  }

  async function ensureSubscriberConnected() {
    const url = resolveUrl();
    if (!url) return false;
    if (redisDownUntil && Date.now() < redisDownUntil) return false;
    if (activeRedisUrl && activeRedisUrl !== url) resetRedisClients();
    if (subReady && subClient) return true;
    if (subInitializing) return subInitializing;

    subInitializing = (async () => {
      try {
        activeRedisUrl = url;
        const client = createRedisClient(url);
        if (!client) return false;
        subClient = client;
        client.on?.("error", (err) => {
          const now = Date.now();
          if (!redisDownUntil || now >= redisDownUntil) {
            logger.warn("realtime.redis_sub_unavailable", { error: err?.message || "Redis error" });
          }
          redisDownUntil = now + REDIS_COOLDOWN_MS;
          subReady = false;
        });
        client.on?.("message", (msgChannel, rawPayload) => {
          if (msgChannel !== channel) return;
          try {
            const parsed = JSON.parse(String(rawPayload || ""));
            if (!parsed || parsed.originId === originId) return;
            if (!parsed.ownerUid || !parsed.event) return;
            emitter.emit(`owner:${parsed.ownerUid}`, {
              event: String(parsed.event),
              data: parsed.data ?? {},
              publishedAt: parsed.publishedAt || new Date().toISOString(),
              crossProcess: true,
            });
          } catch {
            // Ignore malformed pubsub payload
          }
        });
        if (typeof client.connect === "function" && client.status === "wait") {
          await client.connect();
        }
        if (typeof client.subscribe === "function") {
          await client.subscribe(channel);
        }
        subReady = true;
        return true;
      } catch {
        redisDownUntil = Date.now() + REDIS_COOLDOWN_MS;
        subReady = false;
        return false;
      } finally {
        subInitializing = null;
      }
    })();

    return subInitializing;
  }

  async function publishWorkspaceEvent(ownerUid, event, data = {}) {
    const cleanUid = typeof ownerUid === "string" ? ownerUid.trim() : "";
    const cleanEvent = typeof event === "string" ? event.trim() : "";
    if (!cleanUid || !cleanEvent) return false;

    const envelope = {
      originId,
      ownerUid: cleanUid,
      event: cleanEvent,
      data: data ?? {},
      publishedAt: new Date().toISOString(),
    };

    // Always notify same-process listeners synchronously with zero network hop.
    emitter.emit(`owner:${cleanUid}`, {
      event: cleanEvent,
      data: envelope.data,
      publishedAt: envelope.publishedAt,
      crossProcess: false,
    });

    const client = ensurePubClient();
    if (!client) return true;
    try {
      if (typeof client.connect === "function" && client.status === "wait") {
        await client.connect();
      }
      if (typeof client.publish === "function") {
        await client.publish(channel, JSON.stringify(envelope));
      }
    } catch {
      redisDownUntil = Date.now() + REDIS_COOLDOWN_MS;
    }
    return true;
  }

  function subscribeWorkspaceEvents(ownerUid, handler) {
    const cleanUid = typeof ownerUid === "string" ? ownerUid.trim() : "";
    if (!cleanUid || typeof handler !== "function") {
      return () => {};
    }
    const topic = `owner:${cleanUid}`;
    emitter.on(topic, handler);
    void ensureSubscriberConnected().catch(() => false);
    return () => {
      emitter.off(topic, handler);
    };
  }

  function listenerCountForOwner(ownerUid) {
    return emitter.listenerCount(`owner:${String(ownerUid || "").trim()}`);
  }

  async function close() {
    emitter.removeAllListeners();
    try {
      if (subClient && typeof subClient.unsubscribe === "function" && subReady) {
        await subClient.unsubscribe(channel).catch(() => undefined);
      }
    } catch {
      // ignore
    }
    resetRedisClients();
  }

  return {
    originId,
    channel,
    publishWorkspaceEvent,
    subscribeWorkspaceEvents,
    ensureSubscriberConnected,
    listenerCountForOwner,
    close,
  };
}

function getSharedRealtimeBus() {
  if (!globalThis.__leadglutRealtimeBus) {
    globalThis.__leadglutRealtimeBus = createRealtimeBus();
  }
  return globalThis.__leadglutRealtimeBus;
}

module.exports = {
  DEFAULT_CHANNEL,
  createRealtimeBus,
  getSharedRealtimeBus,
  publishWorkspaceEvent: (ownerUid, event, data) =>
    getSharedRealtimeBus().publishWorkspaceEvent(ownerUid, event, data),
  subscribeWorkspaceEvents: (ownerUid, handler) =>
    getSharedRealtimeBus().subscribeWorkspaceEvents(ownerUid, handler),
  closeRealtimeBus: () => getSharedRealtimeBus().close(),
};
