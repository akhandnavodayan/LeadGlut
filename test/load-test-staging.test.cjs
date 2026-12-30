const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

test("load test strictly rejects live production hosts and live messaging routes", async () => {
  const modPath = path.join(__dirname, "../scripts/load-test-staging.mjs");
  const {
    assertSafeLoadTestTarget,
    runStagedLoadTest,
    classifyFirstBottleneck,
  } = await import(pathToFileURL(modPath).href);

  assert.throws(() => assertSafeLoadTestTarget("https://www.webglut.me/api/health"), /live production host/i);
  assert.throws(() => assertSafeLoadTestTarget("https://webglut.me/api/health/live"), /live production host/i);
  assert.throws(() => assertSafeLoadTestTarget("https://webglut.in/api/health"), /live production host/i);
  assert.throws(() => assertSafeLoadTestTarget("http://staging.webglut.me/api/whatsapp/send"), /live messaging route/i);
  assert.throws(() => assertSafeLoadTestTarget("http://127.0.0.1:3010/api/sms/send"), /live messaging route/i);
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
      { concurrency: 50, p95Ms: 12, status429Count: 0, status502Or504Count: 0, timeoutOr5xxCount: 0, errorRatePct: 0 },
      { concurrency: 200, p95Ms: 180, status429Count: 15, status502Or504Count: 0, timeoutOr5xxCount: 0, errorRatePct: 37.5 },
    ]);
    assert.equal(syntheticKnee.kneeConcurrency, 200);
    assert.match(syntheticKnee.cause, /429/);

    const gatewayKnee = classifyFirstBottleneck([
      { concurrency: 50, p95Ms: 15, status429Count: 0, status502Or504Count: 0, timeoutOr5xxCount: 0, errorRatePct: 0 },
      { concurrency: 500, p95Ms: 1600, status429Count: 0, status502Or504Count: 3, timeoutOr5xxCount: 3, errorRatePct: 0.6 },
    ]);
    assert.equal(gatewayKnee.kneeConcurrency, 500);
    assert.match(gatewayKnee.cause, /502\/504/);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test("mixed 5-workflow load ramp runs cleanly across health, ETag 304, paginated search/discover, CRM CAS, and mocked verify", async () => {
  const modPath = path.join(__dirname, "../scripts/load-test-staging.mjs");
  const {
    startLocalMockStagingServer,
    runMixedWorkflowRampTest,
    evaluateStagePassFail,
  } = await import(pathToFileURL(modPath).href);

  const mock = await startLocalMockStagingServer({ artificialDelayMs: 0 });
  try {
    const report = await runMixedWorkflowRampTest({
      baseUrl: mock.baseUrl,
      concurrencyLevels: [10, 25],
      requestsPerLevel: 30,
      mockHmacSecret: mock.hmacSecret,
      bearerToken: "staging-mock-token",
      allowAuthenticatedMutations: true,
    });

    assert.equal(report.mode, "local-mock-test");
    assert.equal(report.stages.length, 2);
    for (const stage of report.stages) {
      assert.equal(stage.verdict.passed, true);
      assert.equal(stage.status502Or504Count, 0);
      assert.equal(stage.unexpectedErrorRatePct, 0);
      assert.ok(stage.workflows.health_live);
      assert.ok(stage.workflows.flags_etag);
      assert.ok(stage.workflows.leads_paginated);
      assert.ok(stage.workflows.discovery_enqueue);
      assert.ok(stage.workflows.crm_patch_cas);
      assert.ok(stage.workflows.recharge_verify_mock);
    }

    const stats = mock.getStats();
    assert.ok(stats.etagHits >= 1, "expected conditional ETag 304 revalidation hits");
    assert.ok(stats.leadVersion > 1, "expected optimistic CAS CRM version increments");
    assert.ok(stats.discoveryJobsCount >= 1, "expected idempotent discovery jobs");

    const badVerdict = evaluateStagePassFail({
      totalRequests: 500,
      p95Ms: 1800,
      status502Or504Count: 1,
      status5xxCount: 1,
      unexpectedErrorRatePct: 0.2,
    });
    assert.equal(badVerdict.passed, false);
    assert.ok(badVerdict.failures.some((f) => /502\/504/.test(f)));
  } finally {
    await mock.close();
  }
});

test("mixed ramp detects first breaking point on upstream socket saturation without touching production", async () => {
  const modPath = path.join(__dirname, "../scripts/load-test-staging.mjs");
  const {
    startLocalMockStagingServer,
    runMixedWorkflowRampTest,
  } = await import(pathToFileURL(modPath).href);

  // Trigger simulated 502 above 15 simultaneous in-flight requests
  const constrained = await startLocalMockStagingServer({
    maxConcurrentSockets: 15,
    artificialDelayMs: 8,
  });
  try {
    const report = await runMixedWorkflowRampTest({
      baseUrl: constrained.baseUrl,
      concurrencyLevels: [10, 40],
      requestsPerLevel: 40,
      mockHmacSecret: constrained.hmacSecret,
      bearerToken: "staging-mock-token",
      allowAuthenticatedMutations: true,
    });

    assert.equal(report.stages[0].status502Or504Count, 0);
    assert.ok(report.stages[1].status502Or504Count > 0);
    assert.equal(report.firstBottleneck.kneeConcurrency, 40);
    assert.match(report.firstBottleneck.cause, /502\/504/);
  } finally {
    await constrained.close();
  }
});

test("mixed ramp enforces Host header safety, sustained stage durations, and circuit-breaker halt", async () => {
  const modPath = path.join(__dirname, "../scripts/load-test-staging.mjs");
  const {
    startLocalMockStagingServer,
    runMixedWorkflowRampTest,
  } = await import(pathToFileURL(modPath).href);

  const mock = await startLocalMockStagingServer({ artificialDelayMs: 0 });
  const unhealthyCb = http.createServer((req, res) => {
    res.writeHead(503, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ ok: false }));
  });
  await new Promise((resolve) => unhealthyCb.listen(0, "127.0.0.1", resolve));
  const cbAddr = unhealthyCb.address();

  try {
    await assert.rejects(
      () =>
        runMixedWorkflowRampTest({
          baseUrl: mock.baseUrl,
          hostHeader: "webglut.me",
          concurrencyLevels: [5],
        }),
      /live production host/i,
    );

    const halted = await runMixedWorkflowRampTest({
      baseUrl: mock.baseUrl,
      hostHeader: "staging.webglut.me",
      concurrencyLevels: [5, 25],
      stageDurationsSec: [0.08, 0.08],
      mockHmacSecret: mock.hmacSecret,
      bearerToken: "staging-mock-token",
      allowAuthenticatedMutations: true,
      circuitBreakerUrl: `http://127.0.0.1:${cbAddr.port}/api/health/live`,
    });

    assert.equal(halted.stages.length, 1, "circuit breaker should halt after first stage before escalating to 25 VUs");
    assert.match(halted.abortedReason || "", /circuit breaker halted/i);
  } finally {
    await Promise.all([
      mock.close(),
      new Promise((resolve) => unhealthyCb.close(resolve)),
    ]);
  }
});
