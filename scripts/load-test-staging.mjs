#!/usr/bin/env node
import { pathToFileURL } from "node:url";

const FORBIDDEN_PROD_HOSTS = new Set([
  "webglut.me",
  "www.webglut.me",
  "webglut.in",
  "www.webglut.in",
]);

export function assertSafeLoadTestTarget(rawUrl) {
  let parsed;
  try {
    parsed = new URL(String(rawUrl || ""));
  } catch {
    throw new Error("Provide a valid staging URL (e.g. https://staging.webglut.me/api/health).");
  }
  const host = parsed.hostname.toLowerCase();
  if (FORBIDDEN_PROD_HOSTS.has(host)) {
    throw new Error(`Refusing to run load test against live production host "${host}". Use staging only.`);
  }
  const allowed =
    host === "localhost" ||
    host === "127.0.0.1" ||
    host.startsWith("staging.");
  if (!allowed) {
    throw new Error(`Target host "${host}" is not recognized as staging or local loopback.`);
  }
  return parsed.toString();
}

function percentile(sorted, pct) {
  if (!sorted.length) return 0;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((pct / 100) * sorted.length) - 1));
  return Number(sorted[idx].toFixed(2));
}

export function classifyFirstBottleneck(stages) {
  if (!stages.length) return { kneeConcurrency: null, cause: "no_data" };
  const baselineP95 = Math.max(5, stages[0].p95Ms);
  for (const stage of stages) {
    if (stage.status429Count > 0 && stage.errorRatePct > 1) {
      return {
        kneeConcurrency: stage.concurrency,
        cause: "Per-IP / per-route rate limit threshold (HTTP 429)",
      };
    }
    if (stage.errorRatePct >= 2 || stage.p95Ms > baselineP95 * 2.5) {
      return {
        kneeConcurrency: stage.concurrency,
        cause: stage.timeoutOr5xxCount > 0
          ? "Upstream timeout / Node single-worker event-loop or DB pool exhaustion"
          : "Single-instance Node event-loop CPU queuing",
      };
    }
  }
  return {
    kneeConcurrency: null,
    cause: "Stable across all tested tiers; test higher concurrency or Playwright/Mongo endpoints on staging VM",
  };
}

export async function runStagedLoadTest({
  targetUrl = process.env.STAGING_LOAD_TARGET || "http://127.0.0.1:3000/api/health",
  concurrencyLevels = [5, 15, 30, 60],
  requestsPerLevel = 40,
  fetchImpl = fetch,
} = {}) {
  const safeUrl = assertSafeLoadTestTarget(targetUrl);
  const stages = [];

  for (const concurrency of concurrencyLevels) {
    const latencies = [];
    let okCount = 0;
    let status429Count = 0;
    let timeoutOr5xxCount = 0;
    let completed = 0;
    const total = Math.max(concurrency, requestsPerLevel);

    const runWorker = async () => {
      while (true) {
        const myIndex = completed;
        completed += 1;
        if (myIndex >= total) return;
        const start = performance.now();
        try {
          const res = await fetchImpl(safeUrl, {
            method: "GET",
            headers: { "user-agent": "LeadGlut-Staging-LoadTest/1.0" },
            signal: AbortSignal.timeout(10_000),
          });
          latencies.push(performance.now() - start);
          if (res.ok) okCount += 1;
          else if (res.status === 429) status429Count += 1;
          else if (res.status >= 500) timeoutOr5xxCount += 1;
        } catch {
          latencies.push(performance.now() - start);
          timeoutOr5xxCount += 1;
        }
      }
    };

    const startedStage = performance.now();
    await Promise.all(Array.from({ length: concurrency }, () => runWorker()));
    const elapsedMs = Math.max(1, performance.now() - startedStage);
    latencies.sort((a, b) => a - b);
    const failed = total - okCount;

    stages.push({
      concurrency,
      totalRequests: total,
      rps: Number(((total / elapsedMs) * 1000).toFixed(1)),
      p50Ms: percentile(latencies, 50),
      p95Ms: percentile(latencies, 95),
      p99Ms: percentile(latencies, 99),
      status429Count,
      timeoutOr5xxCount,
      errorRatePct: Number(((failed / total) * 100).toFixed(2)),
    });
  }

  return {
    targetUrl: safeUrl,
    testedAt: new Date().toISOString(),
    stages,
    firstBottleneck: classifyFirstBottleneck(stages),
  };
}

const isEntrypoint =
  process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;

if (isEntrypoint) {
  runStagedLoadTest()
    .then((report) => console.log(JSON.stringify(report, null, 2)))
    .catch((err) => {
      console.error(JSON.stringify({ event: "load_test.blocked", message: err?.message || String(err) }));
      process.exit(1);
    });
}
