"use strict";

const WA_INIT_TIMEOUT_MS = 95_000;
const WA_STUCK_RECOVERY_MS = 120_000;
const MAX_BOOT_RESTORE_SESSIONS = 15;

/**
 * Determine whether a WhatsApp Web disconnect reason reflects an explicit device
 * unlink/logout rather than a transient socket or browser interruption.
 */
function isExplicitWhatsAppLogoutReason(reason) {
  const normalized = String(reason || "").trim().toUpperCase();
  if (!normalized) return false;
  return (
    normalized === "LOGOUT" ||
    normalized === "UNPAIRED" ||
    normalized === "UNPAIRED_IDLE" ||
    normalized.includes("LOGOUT") ||
    normalized.includes("UNPAIRED")
  );
}

/**
 * Bound Chromium/WhatsApp initialization by a fixed timeout and clean up the
 * wedged browser instance if initialization stalls on memory or network spikes.
 */
async function runWithBoundedTimeout(taskPromise, timeoutMs = WA_INIT_TIMEOUT_MS, timeoutMessage, onTimeout) {
  let timer = null;
  let settled = false;
  const guardedTask = Promise.resolve(taskPromise);
  guardedTask.catch(() => undefined);

  const timeoutPromise = new Promise((_, reject) => {
    timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      Promise.resolve()
        .then(() => (typeof onTimeout === "function" ? onTimeout() : undefined))
        .catch(() => undefined);
      const err = new Error(
        timeoutMessage || "WhatsApp Web timed out while initializing browser session.",
      );
      err.code = "WA_INIT_TIMEOUT";
      reject(err);
    }, timeoutMs);
    timer.unref?.();
  });

  try {
    const value = await Promise.race([guardedTask, timeoutPromise]);
    settled = true;
    return value;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/**
 * Identify in-memory WhatsApp runtimes stuck in startup or reconnecting without
 * an active reconnect timer beyond `thresholdMs`.
 */
function findStuckWhatsAppUids(entries, nowMs = Date.now(), thresholdMs = WA_STUCK_RECOVERY_MS) {
  const stuck = [];
  for (const [uid, runtime] of entries) {
    if (!uid || !runtime || runtime.manualUnlink) continue;
    if (runtime.state !== "starting" && runtime.state !== "reconnecting") continue;
    if (runtime.reconnectingScheduled) continue;
    const startedAt = Number(runtime.lastAttemptAt || 0);
    if (startedAt > 0 && nowMs - startedAt > thresholdMs) {
      stuck.push(uid);
    }
  }
  return stuck;
}

module.exports = {
  WA_INIT_TIMEOUT_MS,
  WA_STUCK_RECOVERY_MS,
  MAX_BOOT_RESTORE_SESSIONS,
  isExplicitWhatsAppLogoutReason,
  runWithBoundedTimeout,
  findStuckWhatsAppUids,
};
