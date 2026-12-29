"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const { SpanStatusCode } = require("@opentelemetry/api");

const { runWithRequestContext } = require("../lib/structured-logger");
const { wrapCollectionWithTimeout } = require("../lib/timeout");
const {
  extractParentContext,
  getTelemetrySnapshot,
  initOpenTelemetry,
  injectTraceHeaders,
  resetTelemetryForTest,
  withSpan,
} = require("../lib/telemetry");

test("OpenTelemetry links parent request spans, MongoDB child spans, and outbound traceparent headers", async () => {
  initOpenTelemetry("leadglut-test");
  resetTelemetryForTest();

  let outboundHeaders = null;
  const fakeCollection = {
    dbName: "leadglut_test",
    collectionName: "leads",
    async findOne() {
      outboundHeaders = injectTraceHeaders({ "x-custom": "1" });
      return { _id: "lead-1" };
    },
  };
  const wrapped = wrapCollectionWithTimeout(fakeCollection, 200);

  await runWithRequestContext({ requestId: "req-trace-1234", route: "/api/leads", method: "GET" }, async () => {
    await withSpan("HTTP GET /api/leads", { kind: "SERVER", attributes: { apiKey: "secret123" } }, async (rootSpan) => {
      const rootTraceId = rootSpan.spanContext().traceId;
      const rootSpanId = rootSpan.spanContext().spanId;
      assert.match(rootTraceId, /^[0-9a-f]{32}$/);
      assert.match(rootSpanId, /^[0-9a-f]{16}$/);

      await wrapped.findOne({ _id: "lead-1" });
      assert.ok(outboundHeaders.traceparent, "outbound traceparent header must be injected");
      assert.match(outboundHeaders.traceparent, new RegExp(`^00-${rootTraceId}-[0-9a-f]{16}-01$`));
      assert.equal(outboundHeaders["x-request-id"], "req-trace-1234");
    });
  });

  const snapshot = getTelemetrySnapshot(10);
  assert.equal(snapshot.serviceName, "leadglut-test");
  assert.equal(snapshot.totalSpans, 2);
  assert.equal(snapshot.recentTraces.length, 1);

  const trace = snapshot.recentTraces[0];
  assert.equal(trace.requestId, "req-trace-1234");
  assert.equal(trace.spans.length, 2);
  const root = trace.spans.find((s) => s.name === "HTTP GET /api/leads");
  const child = trace.spans.find((s) => s.name === "db.mongodb.leads.findOne");
  assert.ok(root && child);
  assert.equal(child.parentSpanId, root.spanId);
  assert.equal(root.attributes.apiKey, "[REDACTED]");
});

test("extractParentContext resumes remote traceparent traceId and records span errors cleanly", async () => {
  initOpenTelemetry("leadglut-test");
  resetTelemetryForTest();

  const remoteTraceId = "0af7651916cd43dd8448eb211c80319c";
  const remoteSpanId = "b7ad6b7169203331";
  const parentContext = extractParentContext({
    headers: {
      traceparent: `00-${remoteTraceId}-${remoteSpanId}-01`,
    },
  });

  await assert.rejects(
    () =>
      withSpan("external.razorpay.order", { kind: "CLIENT", parentContext }, async () => {
        throw new Error("Upstream 502");
      }),
    /Upstream 502/,
  );

  const snapshot = getTelemetrySnapshot(5);
  assert.equal(snapshot.recentTraces.length, 1);
  const recorded = snapshot.recentTraces[0];
  assert.equal(recorded.traceId, remoteTraceId);
  assert.equal(recorded.spans[0].parentSpanId, remoteSpanId);
  assert.equal(recorded.spans[0].statusCode, SpanStatusCode.ERROR);
});

test("instrumentation.ts registers OpenTelemetry at Next.js server startup", () => {
  const root = path.resolve(__dirname, "..");
  const inst = fs.readFileSync(path.join(root, "instrumentation.ts"), "utf8");
  assert.match(inst, /initOpenTelemetry/);
  assert.match(inst, /NEXT_RUNTIME === "nodejs"/);
});
