"use strict";

function clampInt(value, min, max, fallback) {
  const num = Math.floor(Number(value));
  if (!Number.isFinite(num)) return fallback;
  return Math.max(min, Math.min(max, num));
}

/**
 * Coordinates per-user single-flight WhatsApp Web initialization and bounds
 * simultaneous Chromium instances with an explicit FIFO waiting queue.
 */
function createWhatsAppLinkCoordinator({
  maxActiveLinks = clampInt(process.env.WA_MAX_ACTIVE_BROWSERS, 1, 16, 4),
  maxQueueSize = clampInt(process.env.WA_MAX_LINK_QUEUE, 5, 500, 100),
  estimatedSlotSeconds = clampInt(process.env.WA_LINK_SLOT_SEC, 5, 120, 18),
} = {}) {
  const activeUids = new Set();
  /** @type {Array<{ uid: string, qrRequested: boolean, enqueuedAtMs: number }>} */
  const waitQueue = [];

  function findQueuedIndex(uid) {
    return waitQueue.findIndex((item) => item.uid === uid);
  }

  function formatQueuedPayload(uid, position, length) {
    const estimatedWaitSec = position * estimatedSlotSeconds;
    return {
      granted: false,
      queued: true,
      rejected: false,
      uid,
      status: "connecting",
      state: "queued",
      queuePosition: position,
      queueLength: length,
      estimatedWaitSec,
      activeCount: activeUids.size,
      maxActiveLinks,
      message: `Queued for WhatsApp QR linking (#${position} of ${length} in line, est. ~${estimatedWaitSec}s) while active Chromium slots clear.`,
    };
  }

  function syncActiveUids(liveEntries) {
    if (!liveEntries) return;
    for (const [uid, runtime] of liveEntries) {
      if (runtime && runtime.state !== "disconnected" && !runtime.manualUnlink) {
        activeUids.add(uid);
      } else {
        activeUids.delete(uid);
      }
    }
  }

  function requestLinkSlot(uid, { qrRequested = true, activeRuntime = null } = {}) {
    const cleanUid = typeof uid === "string" ? uid.trim() : "";
    if (!cleanUid) {
      return {
        granted: false,
        queued: false,
        rejected: true,
        status: 400,
        error: "Valid userId is required.",
      };
    }

    if (
      activeUids.has(cleanUid) ||
      (activeRuntime && activeRuntime.state !== "disconnected" && !activeRuntime.manualUnlink)
    ) {
      activeUids.add(cleanUid);
      return {
        granted: true,
        reused: true,
        queued: false,
        rejected: false,
        queuePosition: 0,
        activeCount: activeUids.size,
        maxActiveLinks,
      };
    }

    const existingIdx = findQueuedIndex(cleanUid);
    if (activeUids.size < maxActiveLinks && (existingIdx === -1 || existingIdx === 0)) {
      if (existingIdx >= 0) {
        waitQueue.splice(existingIdx, 1);
      }
      activeUids.add(cleanUid);
      return {
        granted: true,
        reused: false,
        queued: false,
        rejected: false,
        queuePosition: 0,
        activeCount: activeUids.size,
        maxActiveLinks,
      };
    }

    if (existingIdx >= 0) {
      if (qrRequested) waitQueue[existingIdx].qrRequested = true;
      return formatQueuedPayload(cleanUid, existingIdx + 1, waitQueue.length);
    }

    if (waitQueue.length >= maxQueueSize) {
      return {
        granted: false,
        queued: false,
        rejected: true,
        status: 429,
        retryAfterSec: 30,
        code: "WHATSAPP_LINK_QUEUE_FULL",
        error: "WhatsApp linking queue is temporarily full. Please wait 30 seconds and retry.",
      };
    }

    waitQueue.push({
      uid: cleanUid,
      qrRequested: Boolean(qrRequested),
      enqueuedAtMs: Date.now(),
    });
    return formatQueuedPayload(cleanUid, waitQueue.length, waitQueue.length);
  }

  function getQueueStatus(uid) {
    const cleanUid = typeof uid === "string" ? uid.trim() : "";
    const idx = findQueuedIndex(cleanUid);
    if (idx === -1) return null;
    return formatQueuedPayload(cleanUid, idx + 1, waitQueue.length);
  }

  function removeQueued(uid) {
    const cleanUid = typeof uid === "string" ? uid.trim() : "";
    const idx = findQueuedIndex(cleanUid);
    if (idx >= 0) {
      waitQueue.splice(idx, 1);
      return true;
    }
    return false;
  }

  function releaseLinkSlot(uid) {
    const cleanUid = typeof uid === "string" ? uid.trim() : "";
    activeUids.delete(cleanUid);
    removeQueued(cleanUid);
    if (activeUids.size < maxActiveLinks && waitQueue.length > 0) {
      const next = waitQueue.shift();
      if (next) {
        activeUids.add(next.uid);
        return next;
      }
    }
    return null;
  }

  return {
    maxActiveLinks,
    maxQueueSize,
    estimatedSlotSeconds,
    syncActiveUids,
    requestLinkSlot,
    getQueueStatus,
    removeQueued,
    releaseLinkSlot,
    stats: () => ({
      activeCount: activeUids.size,
      maxActiveLinks,
      queueLength: waitQueue.length,
    }),
  };
}

module.exports = {
  createWhatsAppLinkCoordinator,
};
