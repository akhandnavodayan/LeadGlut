#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

export async function probeHealthOnce(url, fetchImpl = fetch, timeoutMs = 8000) {
  const startedAt = Date.now();
  try {
    const res = await fetchImpl(url, {
      method: "GET",
      headers: { "user-agent": "LeadGlut-External-Uptime/1.0" },
      signal: AbortSignal.timeout(timeoutMs),
    });
    const text = await res.text().catch(() => "");
    let json = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      json = null;
    }
    const ok = res.ok && json?.ok === true;
    return {
      ok,
      status: res.status,
      latencyMs: Date.now() - startedAt,
      reason: ok ? null : `HTTP ${res.status}`,
    };
  } catch (error) {
    return {
      ok: false,
      status: 0,
      latencyMs: Date.now() - startedAt,
      reason: error instanceof Error ? error.message : String(error),
    };
  }
}

export async function evaluateExternalUptime({
  url = process.env.UPTIME_TARGET_URL || "https://www.webglut.me/api/health/live",
  retryDelayMs = 15_000,
  threshold = 2,
  stateFile = null,
  fetchImpl = fetch,
  notify = sendUptimeAlert,
} = {}) {
  let state = { consecutiveFailures: 0, lastAlertedAt: null };
  if (stateFile && fs.existsSync(stateFile)) {
    try {
      state = JSON.parse(fs.readFileSync(stateFile, "utf8"));
    } catch {
      state = { consecutiveFailures: 0, lastAlertedAt: null };
    }
  }

  const first = await probeHealthOnce(url, fetchImpl);
  let failures = first.ok ? 0 : Number(state.consecutiveFailures || 0) + 1;

  if (!first.ok && failures < threshold) {
    if (retryDelayMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, retryDelayMs));
    }
    const second = await probeHealthOnce(url, fetchImpl);
    failures = second.ok ? 0 : failures + 1;
  }

  let alerted = false;
  if (failures >= threshold) {
    alerted = await notify({
      url,
      consecutiveFailures: failures,
      reason: first.reason || "Health check failed",
    });
  }

  const nextState = {
    url,
    consecutiveFailures: failures,
    lastCheckedAt: new Date().toISOString(),
    lastAlertedAt: alerted ? new Date().toISOString() : state.lastAlertedAt || null,
  };
  if (stateFile) {
    fs.mkdirSync(path.dirname(stateFile), { recursive: true });
    fs.writeFileSync(stateFile, JSON.stringify(nextState, null, 2));
  }

  return { ok: failures === 0, alerted, ...nextState };
}

export async function sendUptimeAlert({ url, consecutiveFailures, reason }) {
  const webhook = process.env.UPTIME_ALERT_WEBHOOK_URL?.trim();
  if (!webhook) {
    console.error(
      JSON.stringify({
        event: "uptime.alert_triggered",
        url,
        consecutiveFailures,
        reason,
        note: "Set UPTIME_ALERT_WEBHOOK_URL in CI secrets for Discord/Slack/email webhook delivery.",
      }),
    );
    return true;
  }

  const res = await fetch(webhook, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      content: `[LeadGlut DOWN] ${url} failed ${consecutiveFailures} consecutive checks (${reason})`,
      url,
      consecutiveFailures,
      reason,
      detectedAt: new Date().toISOString(),
    }),
    signal: AbortSignal.timeout(8000),
  });
  return res.ok;
}

const isEntrypoint =
  process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;

if (isEntrypoint) {
  evaluateExternalUptime()
    .then((result) => {
      console.log(JSON.stringify(result));
      if (!result.ok && result.alerted) process.exit(1);
    })
    .catch((err) => {
      console.error("Uptime probe failed:", err?.message || err);
      process.exit(1);
    });
}
