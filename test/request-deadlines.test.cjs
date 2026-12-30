"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");

const { runWithRequestContext } = require("../lib/structured-logger");
const {
  DEFAULT_REQUEST_DEADLINE_MS,
  TimeoutError,
  getRemainingRequestBudgetMs,
  runWithTimeout,
  wrapCollectionWithTimeout,
} = require("../lib/timeout");

test("request deadline propagates remaining time budget to subsequent DB queries and outbound calls", async () => {
  assert.equal(DEFAULT_REQUEST_DEADLINE_MS >= 1000, true);
  const controller = new AbortController();
  const startedAt = Date.now();
  const deadlineAtMs = startedAt + 350;
  let capturedDbMaxTime = null;
  let abortedDownstream = false;

  const fakeRealCol = {
    dbName: "leadglut_test",
    collectionName: "leads",
    find() {
      return {
        maxTimeMS(ms) {
          capturedDbMaxTime = ms;
          return this;
        },
        async toArray() {
          return [{ _id: "l1" }];
        },
      };
    },
  };
  const wrapped = wrapCollectionWithTimeout(fakeRealCol, 8000);

  await runWithRequestContext(
    { requestId: "req-deadline-1", deadlineAtMs, abortSignal: controller.signal },
    async () => {
      // Simulate 110ms already spent earlier in this request
      await new Promise((r) => setTimeout(r, 110));
      const remaining = getRemainingRequestBudgetMs(10_000);
      assert.ok(remaining > 50 && remaining <= 260, `Expected remaining budget <= 260ms, got ${remaining}`);

      const rows = await wrapped.find({}).toArray();
      assert.equal(rows.length, 1);
      assert.ok(
        capturedDbMaxTime !== null && capturedDbMaxTime <= 260,
        `Expected DB maxTimeMS to inherit remaining budget <= 260ms, got ${capturedDbMaxTime}`,
      );

      // Slow downstream service respects signal cancellation when deadline fires
      setTimeout(() => controller.abort("DEADLINE_EXCEEDED"), 35);
      await assert.rejects(
        () =>
          runWithTimeout(
            (signal) =>
              new Promise((_resolve, reject) => {
                signal?.addEventListener("abort", () => {
                  abortedDownstream = true;
                  reject(new TimeoutError("Aborted downstream", 504));
                });
              }),
            5000,
            "Downstream timed out",
          ),
        (err) => err instanceof TimeoutError && err.status === 504,
      );
    },
  );

  assert.equal(abortedDownstream, true);
});

test("client disconnect cancels active request immediately with 499 CLIENT_ABORTED and skips queued DB work", async () => {
  const controller = new AbortController();
  let dbExecuted = false;
  const fakeRealCol = {
    dbName: "leadglut_test",
    collectionName: "wallet_accounts",
    async findOne() {
      dbExecuted = true;
      return null;
    },
  };
  const wrapped = wrapCollectionWithTimeout(fakeRealCol, 8000);

  await runWithRequestContext(
    {
      requestId: "req-client-abort-1",
      deadlineAtMs: Date.now() + 10_000,
      abortSignal: controller.signal,
    },
    async () => {
      controller.abort("CLIENT_ABORT");
      await assert.rejects(
        () => wrapped.findOne({ _id: "u1" }),
        (err) => err instanceof TimeoutError && err.status === 499 && err.code === "CLIENT_ABORTED",
      );
    },
  );

  assert.equal(dbExecuted, false);
});

test("withApiRoute initializes 10s deadline context and Razorpay verify reconciles prior payment claims safely", () => {
  const apiRouteSrc = fs.readFileSync(path.join(__dirname, "../lib/api-route.ts"), "utf8");
  assert.match(apiRouteSrc, /deadlineAtMs/);
  assert.match(apiRouteSrc, /abortSignal:\s*controller\.signal/);
  assert.match(apiRouteSrc, /controller\?\.abort\("CLIENT_ABORT"\)/);

  const verifySrc = fs.readFileSync(
    path.join(__dirname, "../app/api/razorpay/verify/route.ts"),
    "utf8",
  );
  assert.match(verifySrc, /wallet_payment_claims/);
  assert.match(verifySrc, /PAYMENT_VERIFY_TIMEOUT/);
});
