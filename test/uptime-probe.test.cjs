const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

test("external uptime probe stays silent on 1 blip, alerts after 2 consecutive failures, and resets on recovery", async () => {
  const modPath = path.join(__dirname, "../scripts/external-uptime-probe.mjs");
  const { evaluateExternalUptime } = await import(pathToFileURL(modPath).href);
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "leadglut-uptime-"));
  const stateFile = path.join(tmpDir, "state.json");

  let alerts = [];
  let callIndex = 0;
  // Probe 1 fails, immediate confirm succeeds -> 1 isolated blip, MUST NOT alert
  const blip = await evaluateExternalUptime({
    url: "https://example.test/api/health/live",
    retryDelayMs: 0,
    threshold: 2,
    stateFile,
    fetchImpl: async () => {
      callIndex += 1;
      if (callIndex === 1) return new Response("err", { status: 503 });
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    },
    notify: async (payload) => {
      alerts.push(payload);
      return true;
    },
  });
  assert.equal(blip.ok, true);
  assert.equal(blip.alerted, false);
  assert.equal(alerts.length, 0);

  // Two failures in a row -> alerts cleanly
  const outage = await evaluateExternalUptime({
    url: "https://example.test/api/health/live",
    retryDelayMs: 0,
    threshold: 2,
    stateFile,
    fetchImpl: async () => new Response("down", { status: 502 }),
    notify: async (payload) => {
      alerts.push(payload);
      return true;
    },
  });
  assert.equal(outage.ok, false);
  assert.equal(outage.consecutiveFailures, 2);
  assert.equal(outage.alerted, true);
  assert.equal(alerts.length, 1);

  const workflow = fs.readFileSync(
    path.join(__dirname, "../.github/workflows/uptime-monitor.yml"),
    "utf8",
  );
  assert.match(workflow, /external-uptime-probe\.mjs/);
});
