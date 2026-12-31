const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const {
  beginTrackedRequest,
  getInFlightRequestCount,
  isShuttingDown,
  performGracefulShutdown,
  resetShutdownStateForTests,
} = require("../lib/graceful-shutdown");

test("graceful shutdown stops accepting new requests, drains in-flight work, and closes DB connections", async () => {
  resetShutdownStateForTests();
  assert.equal(isShuttingDown(), false);
  assert.equal(getInFlightRequestCount(), 0);

  const finishInFlight = beginTrackedRequest();
  assert.equal(getInFlightRequestCount(), 1);

  let closed = false;
  const shutdownPromise = performGracefulShutdown({
    signal: "SIGTERM",
    maxWaitMs: 1000,
    closeConnections: async () => {
      assert.equal(getInFlightRequestCount(), 0, "closeConnections must run only after in-flight requests drain");
      closed = true;
    },
  });

  // Immediately stops taking new work while active request is running
  assert.equal(isShuttingDown(), true);
  assert.equal(closed, false);

  await new Promise((resolve) => setTimeout(resolve, 40));
  finishInFlight();

  const res = await shutdownPromise;
  assert.equal(res.drained, true);
  assert.equal(closed, true);
  resetShutdownStateForTests();

  const ecoPath = path.resolve(__dirname, "../../ecosystem.config.js");
  if (fs.existsSync(ecoPath)) {
    const eco = fs.readFileSync(ecoPath, "utf8");
    assert.match(eco, /kill_timeout:\s*15000/);
  }
});
