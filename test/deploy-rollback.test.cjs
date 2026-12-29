"use strict";

const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");

function createTempReleaseEnv() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "leadglut-rollback-"));
  const webDir = path.join(root, "webglut-site");
  fs.mkdirSync(path.join(webDir, ".next"), { recursive: true });
  fs.writeFileSync(path.join(webDir, ".next", "BUILD_ID"), "good-v1");
  return { root, webDir };
}

function runBashAsync(script, env) {
  return new Promise((resolve) => {
    const child = spawn("bash", [script], { env });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => {
      stdout += String(chunk);
    });
    child.stderr.on("data", (chunk) => {
      stderr += String(chunk);
    });
    child.on("close", (code) => {
      resolve({ status: code, stdout, stderr });
    });
  });
}

test("vm-release succeeds when health checks pass and rolls back previous build when health fails", async () => {
  const releaseScript = path.resolve(__dirname, "../scripts/vm-release.sh");
  const { root, webDir } = createTempReleaseEnv();
  const buildIdPath = path.join(webDir, ".next", "BUILD_ID");

  const server = http.createServer((req, res) => {
    const activeBuild = fs.existsSync(buildIdPath) ? fs.readFileSync(buildIdPath, "utf8").trim() : "";
    if (activeBuild !== "broken-v3") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: true }));
    } else {
      res.writeHead(503, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: false }));
    }
  });

  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();

  try {
    const markerFile = path.join(root, "restarts.log");
    const env = {
      ...process.env,
      ROOT_DIR: root,
      WEB_DIR: webDir,
      HEALTH_WEB_URL: `http://127.0.0.1:${port}/api/health`,
      HEALTH_WA_URL: `http://127.0.0.1:${port}/health`,
      HEALTH_ATTEMPTS: "2",
      HEALTH_SLEEP_SEC: "0.05",
      SKIP_BUILD: "1",
      RESTART_CMD: `cat "${buildIdPath}" >> "${markerFile}" && echo "" >> "${markerFile}"`,
    };

    // 1. Simulate healthy release
    const passRes = await runBashAsync(releaseScript, env);
    assert.equal(passRes.status, 0);
    assert.match(passRes.stdout, /Health check passed cleanly/);

    // 2. Simulate broken deploy -> fails health -> automatically restores good-prev and passes recovery health
    fs.writeFileSync(buildIdPath, "good-prev");
    const failRes = await runBashAsync(releaseScript, {
      ...env,
      SKIP_BUILD: "0",
      BUILD_CMD: `printf broken-v3 > "${buildIdPath}"`,
    });
    assert.notEqual(failRes.status, 0);
    assert.match(failRes.stderr, /Restored previous \.next build/);
    assert.match(failRes.stderr, /Previous build recovered and passed health checks/);
    assert.equal(fs.readFileSync(buildIdPath, "utf8"), "good-prev");
    const restarts = fs.readFileSync(markerFile, "utf8").trim().split(/\r?\n/);
    assert.equal(restarts[restarts.length - 1], "good-prev");
  } finally {
    server.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});
