"use strict";

function getConcurrencyState() {
  if (!globalThis.__leadglutUserChannelSlots) {
    globalThis.__leadglutUserChannelSlots = new Map();
  }
  return globalThis.__leadglutUserChannelSlots;
}

/**
 * Guards per-user per-channel concurrent HTTP submissions (e.g. double-clicks or parallel tabs
 * triggering WhatsApp/SMS/Instagram bulk enqueues simultaneously).
 */
function acquireUserChannelSlot(userId, channel, maxConcurrent = 1) {
  const cleanUid = typeof userId === "string" ? userId.trim() : "";
  const cleanChannel = typeof channel === "string" ? channel.trim() : "default";
  const key = `${cleanUid}:${cleanChannel}`;
  const state = getConcurrencyState();
  const limit = Math.max(1, Math.floor(Number(maxConcurrent) || 1));
  const current = Number(state.get(key) || 0);

  if (current >= limit) {
    return {
      acquired: false,
      activeCount: current,
      maxConcurrent: limit,
      retryAfterSec: 3,
      release: () => undefined,
    };
  }

  state.set(key, current + 1);
  let released = false;
  return {
    acquired: true,
    activeCount: current + 1,
    maxConcurrent: limit,
    retryAfterSec: 0,
    release: () => {
      if (released) return;
      released = true;
      const latest = Number(state.get(key) || 0);
      if (latest <= 1) state.delete(key);
      else state.set(key, latest - 1);
    },
  };
}

function clearUserChannelSlots() {
  getConcurrencyState().clear();
}

module.exports = {
  acquireUserChannelSlot,
  clearUserChannelSlots,
};
