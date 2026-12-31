#!/usr/bin/env node
import crypto from "node:crypto";
import http from "node:http";
import https from "node:https";
import os from "node:os";
import { pathToFileURL } from "node:url";

const FORBIDDEN_PROD_HOSTS = new Set([
  "leadglut.in",
  "www.leadglut.in",
  "webglut.me",
  "www.webglut.me",
  "webglut.in",
  "www.webglut.in",
]);

const FORBIDDEN_OUTREACH_PATH_PREFIXES = [
  "/api/whatsapp/",
  "/api/sms/",
  "/api/instagram/",
  "/api/email/",
];

export const DEFAULT_RAMP_LEVELS = [50, 200, 500, 1000];
export const FIFTEEN_MIN_STAGE_DURATIONS_SEC = [180, 240, 240, 240];

export const LOAD_PASS_THRESHOLDS = Object.freeze({
  max502Or504Count: 0,
  max5xxRatePct: 0.5,
  maxUnexpectedErrorRatePct: 1.0,
  healthLiveMaxP95Ms: 150,
  flagsEtagMaxP95Ms: 200,
  dynamicApiMaxP95Ms: 1500,
  maxPm2WebMemoryMb: 1050, // ceiling before 1200M max_memory_restart
  maxPm2WhatsappMemoryMb: 1300, // ceiling before 1500M max_memory_restart
  minVmFreeMemMb: 180,
});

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
  const pathname = parsed.pathname.toLowerCase();
  if (FORBIDDEN_OUTREACH_PATH_PREFIXES.some((prefix) => pathname.startsWith(prefix))) {
    throw new Error(`Refusing to stress-test live messaging route "${pathname}". Keep WhatsApp/SMS/Instagram untouched.`);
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
    if ((stage.status502Or504Count ?? 0) > 0) {
      return {
        kneeConcurrency: stage.concurrency,
        cause: "Nginx upstream proxy saturation (HTTP 502/504 gateway timeout or reset)",
      };
    }
    if (stage.status429Count > 0 && stage.errorRatePct > 1) {
      return {
        kneeConcurrency: stage.concurrency,
        cause: "Per-IP / per-route rate limit threshold (HTTP 429)",
      };
    }
    if (stage.errorRatePct >= 2 || stage.p95Ms > baselineP95 * 2.5 || stage.p95Ms > LOAD_PASS_THRESHOLDS.dynamicApiMaxP95Ms) {
      let cause = "Single-instance Node event-loop CPU queuing or socket backlog";
      if ((stage.networkErrorCount ?? 0) > 0 && (stage.status5xxCount ?? 0) === 0) {
        cause = "OS/Client TCP socket accept-queue or keep-alive saturation (connection reset before HTTP response)";
      } else if ((stage.status5xxCount ?? stage.timeoutOr5xxCount ?? 0) > 0) {
        cause = "Upstream timeout / Node single-worker event-loop or MongoDB M0 pool exhaustion";
      }
      return {
        kneeConcurrency: stage.concurrency,
        cause,
      };
    }
  }
  return {
    kneeConcurrency: null,
    cause: "Passed all configured concurrency tiers within p95/error budgets.",
  };
}

export function evaluateStagePassFail(stage, thresholds = LOAD_PASS_THRESHOLDS) {
  const failures = [];
  if ((stage.status502Or504Count ?? 0) > thresholds.max502Or504Count) {
    failures.push(`Nginx 502/504 count ${stage.status502Or504Count} > ${thresholds.max502Or504Count}`);
  }
  const server5xxTotal = (stage.status5xxCount ?? 0) + (stage.networkErrorCount ?? 0);
  const server5xxRatePct = stage.totalRequests > 0
    ? ((server5xxTotal || stage.timeoutOr5xxCount || 0) / stage.totalRequests) * 100
    : 0;
  if (server5xxRatePct > thresholds.max5xxRatePct) {
    failures.push(`5xx/timeout rate ${server5xxRatePct.toFixed(2)}% > ${thresholds.max5xxRatePct}%`);
  }
  if ((stage.unexpectedErrorRatePct ?? stage.errorRatePct ?? 0) > thresholds.maxUnexpectedErrorRatePct) {
    failures.push(
      `Unexpected error rate ${(stage.unexpectedErrorRatePct ?? stage.errorRatePct).toFixed(2)}% > ${thresholds.maxUnexpectedErrorRatePct}%`,
    );
  }
  if (stage.p95Ms > thresholds.dynamicApiMaxP95Ms) {
    failures.push(`Overall p95 ${stage.p95Ms}ms > ${thresholds.dynamicApiMaxP95Ms}ms`);
  }
  return {
    passed: failures.length === 0,
    failures,
  };
}

/**
 * Starts a non-destructive in-process mock HTTP server mirroring LeadGlut's staging API contracts:
 * - GET /api/health/live
 * - GET /api/flags (with strong ETag + 304 Not Modified support)
 * - GET /api/leads?page=1&limit=25&q=...
 * - POST /api/leads/discover (idempotent enqueue via Idempotency-Key)
 * - PATCH /api/leads (optimistic version CAS returning 200 or 409 VERSION_CONFLICT)
 * - POST /api/razorpay/verify (mocked HMAC-SHA256 verification without touching Razorpay or DB)
 */
export async function startLocalMockStagingServer({
  maxConcurrentSockets = 0,
  artificialDelayMs = 2,
  soft429WindowLimit = 0,
} = {}) {
  let leadVersion = 1;
  let etagHits = 0;
  const discoveryJobs = new Map();
  const mockFlags = {
    flags: {
      discoveryManual: true,
      discoveryAutoIndia: true,
      whatsappOutreach: true,
      googleMessagesSms: true,
      emailOutreach: true,
      instagramAutoFollow: true,
    },
  };
  const flagsBody = JSON.stringify(mockFlags);
  const flagsEtag = `"${crypto.createHash("sha256").update(flagsBody).digest("base64url").slice(0, 27)}"`;
  const mockLeads = Array.from({ length: 60 }, (_, idx) => ({
    id: `staging-lead-${idx + 1}`,
    name: `Sample Dental Clinic ${idx + 1}`,
    category: "dental",
    crmStage: "new",
    version: idx === 0 ? leadVersion : 1,
  }));
  const hmacSecret = "mock-staging-razorpay-secret";
  let inFlight = 0;
  let windowCount = 0;

  const readJsonBody = (req) =>
    new Promise((resolve) => {
      const chunks = [];
      req.on("data", (chunk) => chunks.push(chunk));
      req.on("end", () => {
        try {
          resolve(JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}"));
        } catch {
          resolve({});
        }
      });
    });

  const server = http.createServer(async (req, res) => {
    inFlight += 1;
    windowCount += 1;
    try {
      if (maxConcurrentSockets > 0 && inFlight > maxConcurrentSockets) {
        res.writeHead(502, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "Simulated upstream overload (502)" }));
        return;
      }
      if (soft429WindowLimit > 0 && windowCount > soft429WindowLimit && req.url?.startsWith("/api/leads/discover")) {
        res.writeHead(429, { "Content-Type": "application/json", "Retry-After": "15" });
        res.end(JSON.stringify({ error: "Rate limit simulated (429)" }));
        return;
      }

      if (artificialDelayMs > 0) {
        await new Promise((r) => setTimeout(r, artificialDelayMs));
      }

      const parsed = new URL(req.url || "/", "http://127.0.0.1");
      if (req.method === "GET" && parsed.pathname === "/api/health/live") {
        res.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "private, no-store" });
        res.end(JSON.stringify({ ok: true, status: "alive", mock: true }));
        return;
      }

      if (req.method === "GET" && parsed.pathname === "/api/flags") {
        const ifNoneMatch = String(req.headers["if-none-match"] || "").replace(/^W\//i, "").trim();
        if (ifNoneMatch && ifNoneMatch === flagsEtag) {
          etagHits += 1;
          res.writeHead(304, { ETag: flagsEtag, "Cache-Control": "private, no-store" });
          res.end();
          return;
        }
        res.writeHead(200, { "Content-Type": "application/json", ETag: flagsEtag, "Cache-Control": "private, no-store" });
        res.end(flagsBody);
        return;
      }

      if (req.method === "GET" && parsed.pathname === "/api/leads") {
        const page = Math.max(1, Number(parsed.searchParams.get("page") || 1));
        const limit = Math.min(100, Math.max(1, Number(parsed.searchParams.get("limit") || 25)));
        const q = (parsed.searchParams.get("q") || "").trim().toLowerCase();
        const filtered = q ? mockLeads.filter((l) => l.name.toLowerCase().includes(q)) : mockLeads;
        const start = (page - 1) * limit;
        const items = filtered.slice(start, start + limit);
        res.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "private, no-store" });
        res.end(JSON.stringify({ leads: items, pagination: { page, limit, total: filtered.length, hasMore: start + limit < filtered.length } }));
        return;
      }

      if (req.method === "POST" && parsed.pathname === "/api/leads/discover") {
        const body = await readJsonBody(req);
        const idemKey = String(body.idempotencyKey || req.headers["idempotency-key"] || "");
        if (!idemKey || idemKey.length < 8) {
          res.writeHead(400, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ error: "Missing idempotencyKey" }));
          return;
        }
        if (!discoveryJobs.has(idemKey)) {
          discoveryJobs.set(idemKey, {
            id: `mock-job-${discoveryJobs.size + 1}`,
            status: "queued",
            category: body.category || "dental clinics",
            city: body.city || "Delhi",
            deduplicated: false,
          });
        }
        const job = discoveryJobs.get(idemKey);
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ job, deduplicated: true }));
        return;
      }

      if (req.method === "PATCH" && parsed.pathname === "/api/leads") {
        const body = await readJsonBody(req);
        if (typeof body.expectedVersion === "number" && body.expectedVersion !== leadVersion) {
          res.writeHead(409, { "Content-Type": "application/json" });
          res.end(JSON.stringify({
            code: "VERSION_CONFLICT",
            error: "Concurrent CRM edit detected.",
            conflict: { id: "staging-lead-1", version: leadVersion },
          }));
          return;
        }
        leadVersion += 1;
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ updatedCount: 1, version: leadVersion }));
        return;
      }

      if (req.method === "POST" && parsed.pathname === "/api/razorpay/verify") {
        const body = await readJsonBody(req);
        const orderId = String(body.razorpay_order_id || "");
        const paymentId = String(body.razorpay_payment_id || "");
        const signature = String(body.razorpay_signature || "");
        const expectedHex = crypto.createHmac("sha256", hmacSecret).update(`${orderId}|${paymentId}`).digest("hex");
        const expBuf = Buffer.from(expectedHex, "hex");
        const recBuf = Buffer.from(signature, "hex");
        if (recBuf.length !== expBuf.length || !crypto.timingSafeEqual(expBuf, recBuf)) {
          res.writeHead(400, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ error: "Invalid payment signature." }));
          return;
        }
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ credited: false, mocked: true, alreadyVerified: true }));
        return;
      }

      res.writeHead(404, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "Not found" }));
    } finally {
      inFlight -= 1;
    }
  });

  server.maxConnections = 4096;
  await new Promise((resolve) => server.listen({ port: 0, host: "127.0.0.1", backlog: 2048 }, resolve));
  const address = server.address();
  return {
    baseUrl: `http://127.0.0.1:${address.port}`,
    hmacSecret,
    getStats: () => ({ leadVersion, etagHits, discoveryJobsCount: discoveryJobs.size }),
    close: () => new Promise((resolve) => server.close(resolve)),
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
    let status502Or504Count = 0;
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
          else if (res.status === 502 || res.status === 504) {
            status502Or504Count += 1;
            timeoutOr5xxCount += 1;
          } else if (res.status >= 500) {
            timeoutOr5xxCount += 1;
          }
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
      status502Or504Count,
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

function sendNodeHttpRequest(fullUrl, { method = "GET", headers = {}, body, timeoutMs = 10_000, agent } = {}) {
  return new Promise((resolve, reject) => {
    const parsed = new URL(fullUrl);
    const mod = parsed.protocol === "https:" ? https : http;
    const req = mod.request(
      parsed,
      {
        method,
        headers,
        agent,
        timeout: timeoutMs,
      },
      (res) => {
        res.on("data", () => undefined);
        res.on("end", () => {
          resolve({
            status: res.statusCode || 0,
            etag: typeof res.headers.etag === "string" ? res.headers.etag : "",
          });
        });
      },
    );
    req.on("timeout", () => {
      req.destroy(new Error("Request timeout"));
    });
    req.on("error", reject);
    if (body) req.write(body);
    req.end();
  });
}

/**
 * Ramps across virtual users (default 50 -> 200 -> 500 -> 1000) mixing all 5 LeadGlut workflows:
 * 1) GET /api/health/live
 * 2) GET /api/flags + conditional ETag 304 check
 * 3) GET /api/leads?page=1&limit=25&q=dental + POST /api/leads/discover (idempotent enqueue)
 * 4) PATCH /api/leads (CRM update with expectedVersion CAS)
 * 5) POST /api/razorpay/verify (mocked signature verification — never charges money or hits live Razorpay)
 */
export async function runMixedWorkflowRampTest({
  baseUrl = process.env.STAGING_BASE_URL || "http://127.0.0.1:3010",
  hostHeader = process.env.STAGING_HOST_HEADER || "",
  concurrencyLevels = DEFAULT_RAMP_LEVELS,
  requestsPerLevel,
  stageDurationsSec = null,
  bearerToken = process.env.STAGING_BEARER_TOKEN || "",
  testLeadId = process.env.STAGING_TEST_LEAD_ID || "staging-lead-1",
  allowAuthenticatedMutations = process.env.STAGING_ALLOW_WRITES === "1",
  mockHmacSecret = "",
  circuitBreakerUrl = process.env.STAGING_CIRCUIT_BREAKER_URL || "",
  circuitBreakerMaxMs = 1000,
  minVmFreeMemMb = 180,
  fetchImpl = fetch,
  timeoutMs = 10_000,
} = {}) {
  const safeBase = assertSafeLoadTestTarget(baseUrl).replace(/\/+$/, "");
  if (hostHeader) {
    assertSafeLoadTestTarget(`http://${hostHeader.replace(/^https?:\/\//i, "")}/api/health/live`);
  }
  // Validate every target route path up front so messaging routes can never be hit
  for (const p of [
    "/api/health/live",
    "/api/flags",
    "/api/leads",
    "/api/leads/discover",
    "/api/razorpay/verify",
  ]) {
    assertSafeLoadTestTarget(`${safeBase}${p}`);
  }

  const useNodeHttp = fetchImpl === fetch;
  const stages = [];
  let abortedReason = null;

  // Prime one ETag lookup cleanly before concurrent stages start so conditional 304 checks run immediately.
  let primedEtag = "";
  try {
    const primeHeaders = {
      "user-agent": "LeadGlut-Staging-Ramp/1.0",
      ...(hostHeader ? { Host: hostHeader } : {}),
    };
    if (useNodeHttp) {
      const primeRes = await sendNodeHttpRequest(`${safeBase}/api/flags`, {
        method: "GET",
        headers: primeHeaders,
        timeoutMs,
      });
      if (primeRes.status === 200 && primeRes.etag) primedEtag = primeRes.etag;
    } else {
      const primeRes = await fetchImpl(`${safeBase}/api/flags`, {
        method: "GET",
        headers: primeHeaders,
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (primeRes.status === 200) {
        primedEtag = primeRes.headers.get("etag") || "";
      }
      await primeRes.arrayBuffer().catch(() => undefined);
    }
  } catch {
    // Non-fatal: stage checks will capture endpoint availability.
  }

  for (let stageIdx = 0; stageIdx < concurrencyLevels.length; stageIdx += 1) {
    const concurrency = concurrencyLevels[stageIdx];
    const durationSec = Array.isArray(stageDurationsSec) && Number(stageDurationsSec[stageIdx]) > 0
      ? Number(stageDurationsSec[stageIdx])
      : 0;
    const total = durationSec > 0
      ? Number.MAX_SAFE_INTEGER
      : Math.max(concurrency * 2, Number(requestsPerLevel || concurrency * 2));

    const keepAliveAgent = useNodeHttp
      ? new (safeBase.startsWith("https:") ? https : http).Agent({
          keepAlive: true,
          maxSockets: Math.min(concurrency, 1024),
        })
      : undefined;

    const latencies = [];
    const byWorkflow = new Map();
    let lastKnownEtag = primedEtag;
    let status2xxOr304 = 0;
    let status401Count = 0;
    let status409Count = 0;
    let status429Count = 0;
    let status502Or504Count = 0;
    let status5xxCount = 0;
    let networkErrorCount = 0;
    let unexpectedErrorCount = 0;
    let completedCount = 0;
    let nextIdx = 0;
    const deadlineAt = durationSec > 0 ? Date.now() + durationSec * 1000 : 0;

    const recordMetric = (workflow, status, durationMs, ok) => {
      completedCount += 1;
      latencies.push(durationMs);
      let stats = byWorkflow.get(workflow);
      if (!stats) {
        stats = { requests: 0, latencies: [], okCount: 0, rate429Count: 0, err5xxCount: 0, netErrCount: 0 };
        byWorkflow.set(workflow, stats);
      }
      stats.requests += 1;
      stats.latencies.push(durationMs);
      if (ok) stats.okCount += 1;
      if (status === 429) stats.rate429Count += 1;
      else if (status >= 500) stats.err5xxCount += 1;
      else if (status === 0) stats.netErrCount += 1;
    };

    const runVirtualUser = async (vuIdx) => {
      // Smooth sub-millisecond dial-up above 64 VUs prevents kernel SYN-backlog drops on loopback tests
      if (concurrency > 64) {
        const rampSpreadMs = Math.min(800, Math.floor(concurrency * 0.5));
        const delayMs = Math.floor((vuIdx / concurrency) * rampSpreadMs);
        if (delayMs > 0) await new Promise((r) => setTimeout(r, delayMs));
      }
      while (true) {
        if (deadlineAt > 0 && Date.now() >= deadlineAt) return;
        const idx = nextIdx;
        nextIdx += 1;
        if (deadlineAt === 0 && idx >= total) return;

        const mod = idx % 10;
        const headers = {
          "user-agent": "LeadGlut-Staging-Ramp/1.0",
          ...(hostHeader ? { Host: hostHeader } : {}),
          ...(bearerToken ? { Authorization: `Bearer ${bearerToken}` } : {}),
        };

        let workflow = "health_live";
        let path = "/api/health/live";
        let method = "GET";
        let body = undefined;
        let expectedStatuses = new Set([200]);

        if (mod <= 2) {
          workflow = "health_live";
          path = "/api/health/live";
        } else if (mod <= 5) {
          workflow = "flags_etag";
          path = "/api/flags";
          if (lastKnownEtag && idx % 2 === 1) {
            headers["If-None-Match"] = lastKnownEtag;
          }
          expectedStatuses = new Set([200, 304]);
        } else if (mod === 6) {
          workflow = "leads_paginated";
          path = "/api/leads?page=1&limit=25&q=dental";
          expectedStatuses = bearerToken ? new Set([200, 304]) : new Set([401]);
        } else if (mod === 7) {
          workflow = "discovery_enqueue";
          path = "/api/leads/discover";
          method = "POST";
          headers["Content-Type"] = "application/json";
          const idem = `loadtest-discover-${concurrency}-${Math.floor(idx / 5)}`;
          body = JSON.stringify({
            category: "dental clinics",
            city: "Delhi",
            limit: 5,
            mode: "manual",
            autoSave: false,
            idempotencyKey: idem,
          });
          // Without STAGING_ALLOW_WRITES=1 on live staging, a missing token or unconfigured flag returns 401/402/403 cleanly
          expectedStatuses = bearerToken && allowAuthenticatedMutations
            ? new Set([200, 402, 429])
            : new Set([401, 402, 403]);
        } else if (mod === 8) {
          workflow = "crm_patch_cas";
          path = "/api/leads";
          method = "PATCH";
          headers["Content-Type"] = "application/json";
          body = JSON.stringify({
            leadIds: [testLeadId],
            crmStage: "followup",
            crmNotes: `staging-cas-${idx}`,
            expectedVersion: 1,
          });
          // Both 200 (winner) and 409 VERSION_CONFLICT (loser keeping teammate data intact) prove CAS works!
          expectedStatuses = bearerToken
            ? new Set([200, 409, 404, 429])
            : new Set([401]);
        } else {
          workflow = "recharge_verify_mock";
          path = "/api/razorpay/verify";
          method = "POST";
          headers["Content-Type"] = "application/json";
          const orderId = `order_mock_${concurrency}_${idx}`;
          const paymentId = `pay_mock_${concurrency}_${idx}`;
          const sig = mockHmacSecret
            ? crypto.createHmac("sha256", mockHmacSecret).update(`${orderId}|${paymentId}`).digest("hex")
            : "0".repeat(64);
          body = JSON.stringify({
            razorpay_order_id: orderId,
            razorpay_payment_id: paymentId,
            razorpay_signature: sig,
          });
          // Invalid test signature safely terminates at HMAC timingSafeEqual (400) before contacting Razorpay!
          expectedStatuses = mockHmacSecret
            ? new Set([200, 409])
            : bearerToken
              ? new Set([400, 429])
              : new Set([401, 400]);
        }

        const start = performance.now();
        let status = 0;
        try {
          let etagHeader = "";
          if (useNodeHttp) {
            const res = await sendNodeHttpRequest(`${safeBase}${path}`, {
              method,
              headers,
              body,
              timeoutMs,
              agent: keepAliveAgent,
            });
            status = res.status;
            etagHeader = res.etag;
          } else {
            const res = await fetchImpl(`${safeBase}${path}`, {
              method,
              headers,
              ...(body ? { body } : {}),
              signal: AbortSignal.timeout(timeoutMs),
            });
            status = res.status;
            etagHeader = res.headers.get("etag") || "";
            await res.arrayBuffer().catch(() => undefined);
          }

          if (workflow === "flags_etag" && status === 200 && etagHeader) {
            lastKnownEtag = etagHeader;
          }
          const dur = performance.now() - start;

          if (status >= 200 && status < 400) status2xxOr304 += 1;
          else if (status === 401) status401Count += 1;
          else if (status === 409) status409Count += 1;
          else if (status === 429) status429Count += 1;
          else if (status === 502 || status === 504) {
            status502Or504Count += 1;
            status5xxCount += 1;
          } else if (status >= 500) {
            status5xxCount += 1;
          }

          const isExpected = expectedStatuses.has(status);
          if (!isExpected && status !== 429) unexpectedErrorCount += 1;
          recordMetric(workflow, status, dur, isExpected);
        } catch {
          const dur = performance.now() - start;
          networkErrorCount += 1;
          unexpectedErrorCount += 1;
          recordMetric(workflow, status, dur, false);
        }
      }
    };

    const startedAt = performance.now();
    await Promise.all(Array.from({ length: concurrency }, (_, vuIdx) => runVirtualUser(vuIdx)));
    keepAliveAgent?.destroy();
    const elapsedMs = Math.max(1, performance.now() - startedAt);
    latencies.sort((a, b) => a - b);

    const workflowSummary = {};
    for (const [name, stats] of byWorkflow.entries()) {
      stats.latencies.sort((a, b) => a - b);
      workflowSummary[name] = {
        requests: stats.requests,
        okPct: Number(((stats.okCount / Math.max(1, stats.requests)) * 100).toFixed(2)),
        p95Ms: percentile(stats.latencies, 95),
        rate429Count: stats.rate429Count,
        err5xxCount: stats.err5xxCount,
        netErrCount: stats.netErrCount,
      };
    }

    const totalCompleted = Math.max(1, completedCount);
    const unexpectedErrorRatePct = Number(((unexpectedErrorCount / totalCompleted) * 100).toFixed(2));
    const stage = {
      concurrency,
      totalRequests: completedCount,
      durationMs: Math.round(elapsedMs),
      rps: Number(((completedCount / elapsedMs) * 1000).toFixed(1)),
      p50Ms: percentile(latencies, 50),
      p95Ms: percentile(latencies, 95),
      p99Ms: percentile(latencies, 99),
      status2xxOr304,
      status401Count,
      status409Count,
      status429Count,
      status502Or504Count,
      status5xxCount,
      networkErrorCount,
      timeoutOr5xxCount: status5xxCount + networkErrorCount,
      unexpectedErrorRatePct,
      errorRatePct: unexpectedErrorRatePct,
      workflows: workflowSummary,
    };
    stage.verdict = evaluateStagePassFail(stage);
    stages.push(stage);

    // Production safety circuit breaker between stages
    const freeMemMb = Math.round(os.freemem() / (1024 * 1024));
    if (circuitBreakerUrl && freeMemMb < minVmFreeMemMb) {
      abortedReason = `Circuit breaker triggered at ${concurrency} VUs: freeMemMb=${freeMemMb}MB < ${minVmFreeMemMb}MB`;
      break;
    }
    if (circuitBreakerUrl) {
      const cbStart = performance.now();
      try {
        const cbRes = await sendNodeHttpRequest(circuitBreakerUrl, { method: "GET", timeoutMs: 3000 });
        const cbMs = Math.round(performance.now() - cbStart);
        stage.circuitBreaker = { ok: cbRes.status === 200 && cbMs <= circuitBreakerMaxMs, status: cbRes.status, latencyMs: cbMs, freeMemMb };
        if (cbRes.status !== 200 || cbMs > circuitBreakerMaxMs) {
          abortedReason = `Circuit breaker halted before higher tier: ${circuitBreakerUrl} status=${cbRes.status} (${cbMs}ms > ${circuitBreakerMaxMs}ms)`;
          break;
        }
      } catch (err) {
        abortedReason = `Circuit breaker halted: ${err?.message || "probe failed"}`;
        break;
      }
    }
    if (status502Or504Count > 5 || unexpectedErrorRatePct > 15) {
      abortedReason = `Stopped escalation at ${concurrency} VUs due to breaking-point saturation (${status502Or504Count} 502/504, ${unexpectedErrorRatePct}% errors).`;
      break;
    }
  }

  return {
    mode: mockHmacSecret ? "local-mock-test" : "staging-http",
    baseUrl: safeBase,
    ...(hostHeader ? { hostHeader } : {}),
    testedAt: new Date().toISOString(),
    thresholds: LOAD_PASS_THRESHOLDS,
    stages,
    abortedReason,
    firstBottleneck: classifyFirstBottleneck(stages),
  };
}

const isEntrypoint =
  process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;

if (isEntrypoint) {
  const argv = process.argv.slice(2);
  const args = new Set(argv);
  const getArgVal = (name) => {
    const prefix = `--${name}=`;
    const found = argv.find((a) => a.startsWith(prefix));
    return found ? found.slice(prefix.length) : "";
  };
  const useMockServer = args.has("--mock-server");
  const useMixedRamp = useMockServer || args.has("--ramp");
  const plan15m = args.has("--plan-15m");
  const durSec = Number(getArgVal("duration-sec") || 0);
  const stageDurationsSec = plan15m
    ? FIFTEEN_MIN_STAGE_DURATIONS_SEC
    : durSec > 0
      ? DEFAULT_RAMP_LEVELS.map(() => durSec)
      : null;

  const main = async () => {
    if (useMockServer) {
      const mock = await startLocalMockStagingServer();
      try {
        const levels = args.has("--quick") ? [50, 200] : DEFAULT_RAMP_LEVELS;
        const report = await runMixedWorkflowRampTest({
          baseUrl: mock.baseUrl,
          concurrencyLevels: levels,
          stageDurationsSec: stageDurationsSec ? stageDurationsSec.slice(0, levels.length) : null,
          mockHmacSecret: mock.hmacSecret,
          bearerToken: "mock-staging-token",
          allowAuthenticatedMutations: true,
        });
        console.log(JSON.stringify({ ...report, mockStats: mock.getStats() }, null, 2));
      } finally {
        await mock.close();
      }
      return;
    }

    if (useMixedRamp) {
      const levels = args.has("--quick") ? [50, 200] : DEFAULT_RAMP_LEVELS;
      const report = await runMixedWorkflowRampTest({
        concurrencyLevels: levels,
        stageDurationsSec: stageDurationsSec ? stageDurationsSec.slice(0, levels.length) : null,
        hostHeader: getArgVal("host") || undefined,
        circuitBreakerUrl: getArgVal("circuit-breaker") || undefined,
      });
      console.log(JSON.stringify(report, null, 2));
      return;
    }

    const report = await runStagedLoadTest();
    console.log(JSON.stringify(report, null, 2));
  };

  main().catch((err) => {
    console.error(JSON.stringify({ event: "load_test.blocked", message: err?.message || String(err) }));
    process.exit(1);
  });
}
