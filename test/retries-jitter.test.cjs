const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const {
  canRetryOperation,
  computeBackoffWithJitter,
  isRetryableTransientFailure,
  retryIdempotent,
} = require("../lib/retry");

test("computeBackoffWithJitter grows exponentially, adds bounded jitter, and respects maxDelayMs", () => {
  const zeroJitter1 = computeBackoffWithJitter({ attempt: 1, baseMs: 1000, jitterRatio: 0 });
  const zeroJitter2 = computeBackoffWithJitter({ attempt: 2, baseMs: 1000, jitterRatio: 0 });
  const zeroJitter3 = computeBackoffWithJitter({ attempt: 3, baseMs: 1000, jitterRatio: 0 });
  assert.equal(zeroJitter1, 1000);
  assert.equal(zeroJitter2, 2000);
  assert.equal(zeroJitter3, 4000);

  const minJitter = computeBackoffWithJitter({
    attempt: 2,
    baseMs: 1000,
    jitterRatio: 0.25,
    random: () => 0,
  });
  const maxJitter = computeBackoffWithJitter({
    attempt: 2,
    baseMs: 1000,
    jitterRatio: 0.25,
    random: () => 1,
  });
  assert.equal(minJitter, 1500);
  assert.equal(maxJitter, 2500);
  assert.notEqual(minJitter, maxJitter);

  const capped = computeBackoffWithJitter({
    attempt: 10,
    baseMs: 10_000,
    maxDelayMs: 60_000,
    jitterRatio: 0.25,
    random: () => 1,
  });
  assert.equal(capped, 60_000);
});

test("retryIdempotent retries transient GET/idempotent failures, stops at maxAttempts, and never retries unsafe POST", async () => {
  const recordedDelays = [];
  let calls = 0;
  const result = await retryIdempotent({
    method: "GET",
    maxAttempts: 4,
    baseMs: 200,
    jitterRatio: 0.2,
    random: () => 0.75,
    sleep: async (ms) => {
      recordedDelays.push(ms);
    },
    fn: async () => {
      calls += 1;
      if (calls < 3) {
        const err = new Error("upstream busy");
        err.status = 503;
        throw err;
      }
      return "ok";
    },
  });
  assert.equal(result, "ok");
  assert.equal(calls, 3);
  assert.equal(recordedDelays.length, 2);
  assert.ok(recordedDelays[1] > recordedDelays[0], "backoff must increase across retries");

  // Stops after maxAttempts
  let exhaustedCalls = 0;
  await assert.rejects(
    () =>
      retryIdempotent({
        method: "GET",
        maxAttempts: 2,
        sleep: async () => {},
        fn: async () => {
          exhaustedCalls += 1;
          const err = new Error("still down");
          err.status = 502;
          throw err;
        },
      }),
    /still down/,
  );
  assert.equal(exhaustedCalls, 2);

  // Refuses retries for non-idempotent POST without idempotencyKey
  assert.equal(canRetryOperation({ method: "POST" }), false);
  assert.equal(canRetryOperation({ method: "POST", idempotencyKey: "pay-123" }), true);
  let unsafePostCalls = 0;
  await assert.rejects(
    () =>
      retryIdempotent({
        method: "POST",
        maxAttempts: 4,
        sleep: async () => {},
        fn: async () => {
          unsafePostCalls += 1;
          const err = new Error("timeout");
          err.status = 504;
          throw err;
        },
      }),
    /timeout/,
  );
  assert.equal(unsafePostCalls, 1);

  // Never retries client validation errors
  let clientErrCalls = 0;
  await assert.rejects(
    () =>
      retryIdempotent({
        method: "GET",
        maxAttempts: 4,
        sleep: async () => {},
        fn: async () => {
          clientErrCalls += 1;
          const err = new Error("bad request");
          err.status = 400;
          throw err;
        },
      }),
    /bad request/,
  );
  assert.equal(clientErrCalls, 1);
  assert.equal(isRetryableTransientFailure({ status: 400 }), false);
  assert.equal(isRetryableTransientFailure({ code: "ECONNRESET" }), true);
});

test("retryIdempotent safely retries worker POST transport failures when an idempotency key is present", async () => {
  let calls = 0;
  const result = await retryIdempotent({
    method: "POST",
    idempotencyKey: "wa-lead-123",
    maxAttempts: 2,
    jitterRatio: 0,
    sleep: async () => {},
    fn: async () => {
      calls += 1;
      if (calls === 1) {
        const error = new TypeError("fetch failed");
        error.cause = { code: "ECONNRESET" };
        throw error;
      }
      return "queued";
    },
  });

  assert.equal(result, "queued");
  assert.equal(calls, 2);
});

test("background queues and status reads wire computeBackoffWithJitter and retryIdempotent", () => {
  const files = [
    "../workers/discovery-queue.mjs",
    "../whatsapp-server/job-queue.js",
    "../whatsapp-server/google-messages-queue.js",
    "../whatsapp-server/instagram-queue.js",
  ];
  for (const rel of files) {
    const content = fs.readFileSync(path.join(__dirname, rel), "utf8");
    assert.match(content, /computeBackoffWithJitter/);
  }
  const waApi = fs.readFileSync(path.join(__dirname, "../lib/whatsapp-api.ts"), "utf8");
  assert.match(waApi, /retryIdempotent/);
  for (const rel of [
    "../app/api/whatsapp/send/route.ts",
    "../app/api/sms/send/route.ts",
  ]) {
    const route = fs.readFileSync(path.join(__dirname, rel), "utf8");
    assert.match(route, /retryIdempotent/);
    assert.match(route, /idempotencyKey/);
  }
});
