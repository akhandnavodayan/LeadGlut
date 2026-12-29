const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

test("load test strictly rejects live production hosts and detects concurrency bottleneck on local staging target", async () => {
  const modPath = path.join(__dirname, "../scripts/load-test-staging.mjs");
  const { assertSafeLoadTestTarget, runStagedLoadTest, classifyFirstBottleneck } = await import(
    pathToFileURL(modPath).href
  );

  assert.throws(() => assertSafeLoadTestTarget("https://www.webglut.me/api/health"), /live production host/i);
  assert.throws(() => assertSafeLoadTestTarget("https://webglut.in/api/health"), /live production host/i);
  assert.ok(assertSafeLoadTestTarget("https://staging.webglut.me/api/health"));

  const server = http.createServer((req, res) => {
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ ok: true }));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address();

  try {
    const report = await runStagedLoadTest({
      targetUrl: `http://127.0.0.1:${addr.port}/api/health`,
      concurrencyLevels: [2, 4],
      requestsPerLevel: 8,
    });
    assert.equal(report.stages.length, 2);
    assert.equal(report.stages[0].totalRequests, 8);
    assert.equal(report.stages[0].errorRatePct, 0);

    const syntheticKnee = classifyFirstBottleneck([
      { concurrency: 5, p95Ms: 12, status429Count: 0, timeoutOr5xxCount: 0, errorRatePct: 0 },
      { concurrency: 60, p95Ms: 180, status429Count: 15, timeoutOr5xxCount: 0, errorRatePct: 37.5 },
    ]);
    assert.equal(syntheticKnee.kneeConcurrency, 60);
    assert.match(syntheticKnee.cause, /429/);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
