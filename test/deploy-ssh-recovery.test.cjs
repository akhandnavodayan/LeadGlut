"use strict";

const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");

function runBashAsync(script, args, env) {
  return new Promise((resolve) => {
    const child = spawn("bash", [script, ...args], { env });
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

test("vm-release.sh defaults to memory-capped build and selective leadglut-web restart", () => {
  const releaseSrc = fs.readFileSync(
    path.join(__dirname, "../scripts/vm-release.sh"),
    "utf8",
  );
  assert.match(releaseSrc, /TARGET_PM2_APP="\$\{TARGET_PM2_APP:-leadglut-web\}"/);
  assert.match(releaseSrc, /--only \$TARGET_PM2_APP --update-env/);
  assert.match(releaseSrc, /--max-old-space-size=900/);
  assert.doesNotMatch(releaseSrc, /pm2 kill/);
});

test("recover-leadglut-web.sh recovers only leadglut-web without touching leadglut-whatsapp", async () => {
  const recoverScript = path.resolve(__dirname, "../scripts/recover-leadglut-web.sh");
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "leadglut-recover-"));
  const webDir = path.join(root, "webglut-site");
  const routeCacheDir = path.join(webDir, ".next/server/route-cache");
  fs.mkdirSync(routeCacheDir, { recursive: true });
  fs.writeFileSync(path.join(webDir, ".next/BUILD_ID"), "recover-test-v1");
  fs.writeFileSync(path.join(root, "ecosystem.config.js"), "module.exports = { apps: [] };");

  const pm2Log = path.join(root, "pm2-calls.log");
  const mockPm2 = path.join(root, "mock-pm2.sh");
  fs.writeFileSync(
    mockPm2,
    `#!/usr/bin/env bash
printf '%s\n' "$*" >> "${pm2Log}"
if [ "$1" = "status" ]; then
  echo "leadglut-web online"
  echo "leadglut-whatsapp online pid=699276"
fi
`,
  );
  fs.chmodSync(mockPm2, 0o755);

  const server = http.createServer((req, res) => {
    if (req.url === "/api/health/live") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: true, status: "alive", service: "leadglut-web" }));
      return;
    }
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ ok: true }));
  });

  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();

  try {
    const baseEnv = {
      ...process.env,
      ROOT_DIR: root,
      WEB_DIR: webDir,
      PM2_CMD: mockPm2,
      CHECK_NGINX_CMD: "echo 'nginx: configuration file ok'",
      HEALTH_LIVE_URL: `http://127.0.0.1:${port}/api/health/live`,
      HEALTH_URL: `http://127.0.0.1:${port}/api/health`,
      WA_HEALTH_URL: `http://127.0.0.1:${port}/health`,
      HEALTH_ATTEMPTS: "3",
      HEALTH_SLEEP_SEC: "0.05",
    };

    const checkOnlyRes = await runBashAsync(recoverScript, ["--check-only"], baseEnv);
    assert.equal(checkOnlyRes.status, 0);
    assert.equal(fs.existsSync(routeCacheDir), true);

    const recoverRes = await runBashAsync(recoverScript, [], baseEnv);
    assert.equal(recoverRes.status, 0);
    assert.match(recoverRes.stdout, /Recovery Verified \(leadglut-web healthy; leadglut-whatsapp untouched\)/);
    assert.equal(fs.existsSync(routeCacheDir), false);

    const pm2Calls = fs.readFileSync(pm2Log, "utf8");
    assert.match(pm2Calls, /startOrRestart .*ecosystem\.config\.js --only leadglut-web --update-env/);
    assert.doesNotMatch(pm2Calls, /leadglut-whatsapp/);
    assert.doesNotMatch(pm2Calls, /pm2 kill|^\s*kill\b/m);
  } finally {
    server.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("host deploy scripts (when present) resolve keys safely without hardcoded Downloads path", () => {
  const deployShPath = path.resolve(__dirname, "../../deploy.sh");
  const stagingShPath = path.resolve(__dirname, "../../deploy-staging.sh");
  if (!fs.existsSync(deployShPath)) return;

  const deploySrc = fs.readFileSync(deployShPath, "utf8");
  assert.doesNotMatch(deploySrc, /Downloads\/leadglut-vm_key\.pem/);
  assert.match(deploySrc, /BatchMode=yes/);
  assert.match(deploySrc, /ConnectTimeout=15/);
  assert.match(deploySrc, /resolve_ssh_key/);
  assert.match(deploySrc, /SSH_READY/);
  assert.match(deploySrc, /wwebjs_temp_session_/);
  assert.match(deploySrc, /TARGET_PM2_APP="\$\{TARGET_PM2_APP:-leadglut-web\}"/);
  assert.doesNotMatch(deploySrc, /pm2 kill/);

  if (fs.existsSync(stagingShPath)) {
    const stagingSrc = fs.readFileSync(stagingShPath, "utf8");
    assert.doesNotMatch(stagingSrc, /Downloads\/leadglut-vm_key\.pem/);
    assert.match(stagingSrc, /BatchMode=yes/);
    assert.match(stagingSrc, /ConnectTimeout=15/);
    assert.match(stagingSrc, /resolve_ssh_key/);
  }
});

test("CI workflow runs whatsapp-server ci cleanly without stripping optional firestore dependencies", () => {
  const ciSrc = fs.readFileSync(path.join(__dirname, "../.github/workflows/ci.yml"), "utf8");
  assert.match(ciSrc, /npm install -g npm@11/);
  assert.match(ciSrc, /npm --prefix whatsapp-server ci\b/);
  assert.doesNotMatch(ciSrc, /npm --prefix whatsapp-server ci\s+--omit=optional/);
  assert.match(ciSrc, /PUPPETEER_SKIP_DOWNLOAD:\s*"true"/);
});
