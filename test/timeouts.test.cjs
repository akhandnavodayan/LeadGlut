"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");

const {
  TimeoutError,
  isTimeoutError,
  runWithTimeout,
  wrapCollectionWithTimeout,
} = require("../lib/timeout");
const { resolveApiError } = require("../lib/api-errors");
const { ClientIntegrationError, sendEmailWithClientIntegration } = require("../lib/client-email");

test("runWithTimeout resolves fast operations and rejects stalled promises with 504 TimeoutError", async () => {
  const keepAlive = setInterval(() => undefined, 250);
  try {
    const fastResult = await runWithTimeout(async () => "ok", 200, "Should not expire");
    assert.equal(fastResult, "ok");

    await assert.rejects(
      () =>
        runWithTimeout(
          () => new Promise(() => undefined),
          25,
          "External service took too long.",
        ),
      (error) => {
        assert.ok(error instanceof TimeoutError);
        assert.equal(error.status, 504);
        assert.equal(error.code, "GATEWAY_TIMEOUT");
        assert.equal(error.message, "External service took too long.");
        const api = resolveApiError(error, "Fallback");
        assert.equal(api.status, 504);
        assert.equal(api.code, "GATEWAY_TIMEOUT");
        assert.equal(api.error, "External service took too long.");
        return true;
      },
    );
  } finally {
    clearInterval(keepAlive);
  }
});

test("isTimeoutError recognizes AbortSignal timeouts, Mongo maxTimeMS (code 50), and DEADLINE_EXCEEDED", () => {
  assert.equal(isTimeoutError(new TimeoutError("slow")), true);
  assert.equal(isTimeoutError({ name: "TimeoutError", message: "The operation was aborted due to timeout" }), true);
  assert.equal(isTimeoutError({ code: "DEADLINE_EXCEEDED", message: "deadline" }), true);
  assert.equal(isTimeoutError({ code: 50, name: "MongoExecutionTimeoutError", message: "operation exceeded time limit" }), true);
  assert.equal(isTimeoutError(new Error("Validation failed")), false);
});

test("wrapCollectionWithTimeout injects maxTimeMS on real cursors/queries and bounds stalled promises", async () => {
  let capturedFindMaxTime = null;
  let capturedFindOneOptions = null;
  const fakeCursor = {
    maxTimeMS(ms) {
      capturedFindMaxTime = ms;
      return this;
    },
    async toArray() {
      return [{ _id: "lead-1" }];
    },
  };
  const fakeRealCollection = {
    dbName: "leadglut_test",
    find() {
      return fakeCursor;
    },
    async findOne(filter, options) {
      capturedFindOneOptions = { filter, options };
      return { _id: "lead-1" };
    },
    async countDocuments() {
      return new Promise(() => undefined);
    },
  };

  const keepAlive = setInterval(() => undefined, 250);
  try {
    const wrapped = wrapCollectionWithTimeout(fakeRealCollection, 60);
    const rows = await wrapped.find({ status: "open" }).toArray();
    assert.deepEqual(rows, [{ _id: "lead-1" }]);
    assert.equal(capturedFindMaxTime, 60);

    const doc = await wrapped.findOne({ _id: "lead-1" });
    assert.deepEqual(doc, { _id: "lead-1" });
    assert.equal(capturedFindOneOptions.options.maxTimeMS, 60);

    await assert.rejects(
      () => wrapped.countDocuments({ status: "open" }),
      (err) => err instanceof TimeoutError && err.status === 504,
    );
  } finally {
    clearInterval(keepAlive);
  }
});

test("sendEmailWithClientIntegration applies SMTP socket timeouts and fails with 504 SMTP_TIMEOUT on hang", async () => {
  let transportConfig = null;
  let closed = false;
  const hangingNodemailer = {
    createTransport(config) {
      transportConfig = config;
      return {
        sendMail() {
          return new Promise(() => undefined);
        },
        close() {
          closed = true;
        },
      };
    },
  };

  const keepAlive = setInterval(() => undefined, 250);
  try {
    await assert.rejects(
      () =>
        sendEmailWithClientIntegration({
          config: {
            configured: true,
            host: "smtp.example.com",
            port: 465,
            secure: true,
            fromEmail: "sales@example.com",
            username: "sales@example.com",
            password: "secret",
          },
          to: "lead@example.com",
          subject: "Website compliance check",
          text: "Hello from LeadGlut",
          nodemailerLib: hangingNodemailer,
          lookup: async () => [{ address: "93.184.216.34", family: 4 }],
          timeoutMs: 30,
        }),
      (error) =>
        error instanceof ClientIntegrationError &&
        error.status === 504 &&
        error.code === "SMTP_TIMEOUT",
    );
  } finally {
    clearInterval(keepAlive);
  }

  assert.equal(transportConfig.connectionTimeout, 12000);
  assert.equal(transportConfig.greetingTimeout, 12000);
  assert.equal(transportConfig.socketTimeout, 15000);
  assert.equal(closed, true);
});

test("critical external service call sites use bounded timeouts", () => {
  const root = path.resolve(__dirname, "..");
  const filesToCheck = [
    ["app/api/razorpay/order/route.ts", /runWithTimeout\(/],
    ["app/api/razorpay/verify/route.ts", /runWithTimeout\(/],
    ["app/api/auth/send-mail/route.ts", /connectionTimeout:\s*10_000/],
    ["app/api/auth/two-factor/route.ts", /connectionTimeout:\s*10_000/],
    ["lib/api-auth.ts", /runWithTimeout\(/],
    ["whatsapp-server/server.js", /runWithBoundedTimeout\(\s*firebaseAuth\.verifyIdToken/],
  ];

  for (const [relPath, pattern] of filesToCheck) {
    const content = fs.readFileSync(path.join(root, relPath), "utf8");
    assert.match(content, pattern, `${relPath} must bind external calls with an explicit timeout`);
  }
});
