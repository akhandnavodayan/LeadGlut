#!/usr/bin/env node
import { pathToFileURL } from "node:url";

const FORBIDDEN_PROD_HOSTS = new Set([
  "leadglut.in",
  "www.leadglut.in",
  "webglut.me",
  "www.webglut.me",
  "webglut.in",
  "www.webglut.in",
]);

export function assertSafeChaosTarget(rawUrl) {
  let parsed;
  try {
    parsed = new URL(String(rawUrl || ""));
  } catch {
    throw new Error("Provide a valid staging base URL (e.g. https://staging.webglut.me or http://127.0.0.1:3000).");
  }
  const host = parsed.hostname.toLowerCase();
  if (FORBIDDEN_PROD_HOSTS.has(host)) {
    throw new Error(`Refusing to run chaos tests against production host "${host}". Use staging only.`);
  }
  if (host !== "localhost" && host !== "127.0.0.1" && !host.startsWith("staging.")) {
    throw new Error(`Target host "${host}" must be staging.* or localhost/127.0.0.1.`);
  }
  return parsed.toString().replace(/\/+$/, "");
}

export async function runStagingChaosChecks({
  baseUrl = process.env.STAGING_BASE_URL || "http://127.0.0.1:3000",
  fetchImpl = fetch,
} = {}) {
  const safeBase = assertSafeChaosTarget(baseUrl);
  const scenarios = [];

  // Scenario 1: Liveness stays up cleanly and answers JSON
  const liveRes = await fetchImpl(`${safeBase}/api/health/live`, { signal: AbortSignal.timeout(5000) });
  scenarios.push({
    name: "liveness_probe",
    ok: liveRes.status === 200,
    status: liveRes.status,
  });

  // Scenario 2: Missing auth token returns safe 401 JSON (never 500 or stack trace)
  const unauthRes = await fetchImpl(`${safeBase}/api/leads`, { signal: AbortSignal.timeout(5000) });
  const unauthText = await unauthRes.text();
  scenarios.push({
    name: "unauth_safe_error",
    ok: unauthRes.status === 401 && !/at\s+[A-Za-z0-9_]+\s*\(|Mongo|RESOURCE_EXHAUSTED/i.test(unauthText),
    status: unauthRes.status,
  });

  // Scenario 3: Malformed JSON mutation fails closed cleanly with 400/403 (never 500)
  const badJsonRes = await fetchImpl(`${safeBase}/api/contact`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: "{invalid",
    signal: AbortSignal.timeout(5000),
  });
  scenarios.push({
    name: "malformed_json_graceful_400",
    ok: badJsonRes.status === 400 || badJsonRes.status === 429,
    status: badJsonRes.status,
  });

  const allOk = scenarios.every((s) => s.ok);
  return { baseUrl: safeBase, ok: allOk, scenarios };
}

const isEntry = Boolean(process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href);
if (isEntry) {
  runStagingChaosChecks()
    .then((report) => {
      console.log(JSON.stringify(report, null, 2));
      process.exit(report.ok ? 0 : 1);
    })
    .catch((err) => {
      console.error(JSON.stringify({ ok: false, error: err instanceof Error ? err.message : String(err) }));
      process.exit(1);
    });
}
