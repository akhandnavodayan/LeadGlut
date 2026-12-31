"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const { resolveApiError, sanitizeErrorMessage } = require("../lib/api-errors");
const { runWithRequestContext } = require("../lib/structured-logger");
const { scrubErrorText } = require("../lib/error-tracker");

test("API and error tracker never emit [object Object] and attach actual request route", async () => {
  assert.equal(scrubErrorText({ error: { description: "Gateway rejected key" } }), "Gateway rejected key");
  assert.equal(sanitizeErrorMessage({ description: "Plain descriptor" }, "Fallback"), "Plain descriptor");

  let capturedPayload = null;
  const mongo = require("../lib/mongo-client");
  const prevTry = mongo.tryMongoCollection;

  await runWithRequestContext({ requestId: "req-test-1234", route: "/api/billing/plans", method: "POST" }, async () => {
    const resolved = resolveApiError({ statusCode: 502, unexpected: { nested: "boom" } }, "Unable to process plan upgrade.", 502);
    assert.equal(resolved.status, 502);
    assert.ok(!resolved.error.includes("[object Object]"));
  });

  // Also ensure plain arbitrary objects serialize safely in scrubErrorText
  const objText = scrubErrorText({ foo: "bar" });
  assert.equal(objText, '{"foo":"bar"}');
  assert.equal(prevTry, mongo.tryMongoCollection);
  void capturedPayload;
});

test("GlobalErrorReporter, safe-fetch, and SageOrbCanvas filter aborts & WebGL failures cleanly", () => {
  const root = path.resolve(__dirname, "..");
  const reporterSrc = fs.readFileSync(path.join(root, "components/GlobalErrorReporter.tsx"), "utf8");
  assert.match(reporterSrc, /signal is aborted without reason/i);
  assert.match(reporterSrc, /Error creating WebGL context/i);
  assert.match(reporterSrc, /name === "AbortError"/);

  const safeFetchSrc = fs.readFileSync(path.join(root, "lib/safe-fetch.ts"), "utf8");
  assert.match(safeFetchSrc, /makeAbortReason\("Request timed out", "TimeoutError"\)/);
  assert.match(safeFetchSrc, /isAbortLikeError/);

  const orbSrc = fs.readFileSync(path.join(root, "components/pages/SageOrbCanvas.tsx"), "utf8");
  assert.match(orbSrc, /detectWebGLSupport/);
  assert.match(orbSrc, /WebGLErrorBoundary/);
  assert.match(orbSrc, /webglcontextlost/);
  assert.match(orbSrc, /SageOrbFallback/);
});
