"use strict";

const { logger } = require("./structured-logger");

const g = globalThis;
if (typeof g.__leadglutDraining !== "boolean") {
  g.__leadglutDraining = false;
}
if (typeof g.__leadglutInFlightCount !== "number") {
  g.__leadglutInFlightCount = 0;
}

function isShuttingDown() {
  return Boolean(g.__leadglutDraining);
}

function getInFlightRequestCount() {
  return Math.max(0, Number(g.__leadglutInFlightCount || 0));
}

function beginTrackedRequest() {
  g.__leadglutInFlightCount = getInFlightRequestCount() + 1;
  return () => {
    g.__leadglutInFlightCount = Math.max(0, getInFlightRequestCount() - 1);
  };
}

function waitForInFlightDrain(maxWaitMs = 8000, pollIntervalMs = 25) {
  const startedAt = Date.now();
  return new Promise((resolve) => {
    const check = () => {
      const remaining = getInFlightRequestCount();
      if (remaining === 0 || Date.now() - startedAt >= maxWaitMs) {
        resolve({ drained: remaining === 0, remaining });
        return;
      }
      setTimeout(check, pollIntervalMs);
    };
    check();
  });
}

async function performGracefulShutdown({
  signal = "SIGTERM",
  closeConnections,
  maxWaitMs = 8000,
  exitOnComplete = false,
} = {}) {
  if (g.__leadglutDraining) return { alreadyDraining: true };
  g.__leadglutDraining = true;
  logger.info("process.shutdown_start", {
    signal,
    inFlight: getInFlightRequestCount(),
  });

  const drainResult = await waitForInFlightDrain(maxWaitMs);
  if (typeof closeConnections === "function") {
    try {
      await closeConnections();
    } catch (error) {
      logger.warn("process.shutdown_close_error", { error });
    }
  }

  logger.info("process.shutdown_complete", {
    signal,
    drained: drainResult.drained,
    remaining: drainResult.remaining,
  });

  if (exitOnComplete && typeof process?.exit === "function") {
    process.exit(0);
  }
  return drainResult;
}

function resetShutdownStateForTests() {
  g.__leadglutDraining = false;
  g.__leadglutInFlightCount = 0;
}

module.exports = {
  beginTrackedRequest,
  getInFlightRequestCount,
  isShuttingDown,
  performGracefulShutdown,
  resetShutdownStateForTests,
  waitForInFlightDrain,
};
