"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");

const {
  createLogger,
  getRequestId,
  propagateRequestHeaders,
  runWithRequestContext,
  scrubLogData,
} = require("../lib/structured-logger");

test("createLogger emits valid single-line JSON with ts, level, service, event, and requestId", () => {
  const lines = [];
  const log = createLogger("leadglut-test", (_level, line) => lines.push(line));

  const payload = runWithRequestContext({ requestId: "req_12345678", route: "/api/leads" }, () => {
    assert.equal(getRequestId(), "req_12345678");
    const propagated = propagateRequestHeaders({ "Content-Type": "application/json" });
    assert.equal(propagated["x-request-id"], "req_12345678");
    return log.info("leads.fetched", { count: 12 });
  });

  assert.equal(lines.length, 1);
  assert.ok(!lines[0].includes("\n"), "log line must be single-line JSON");
  const parsed = JSON.parse(lines[0]);
  assert.equal(parsed.ts, payload.ts);
  assert.equal(parsed.level, "info");
  assert.equal(parsed.service, "leadglut-test");
  assert.equal(parsed.event, "leads.fetched");
  assert.equal(parsed.requestId, "req_12345678");
  assert.equal(parsed.route, "/api/leads");
  assert.equal(parsed.count, 12);
});

test("scrubLogData and createLogger redact passwords, tokens, API keys, emails, and phones", () => {
  const lines = [];
  const log = createLogger("leadglut-test", (_level, line) => lines.push(line));

  log.error("auth.failed", {
    password: "SuperSecretPassword123!",
    authorization: "Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.payload1234.sig12345",
    email: "owner@example.com",
    phoneNumber: "+919876543210",
    apiKey: "rzp_live_1234567890abcdef",
    nested: {
      sessionCookie: "sessionid=abc123",
      message: "Contact +919876543210 or founder@example.com with token AIzaSyFakeKey123456789012345",
      hasPassword: true,
    },
    err: new Error("Failed for user@example.com mongodb+srv://admin:pass@cluster0.mongodb.net/db"),
  });

  const line = lines[0];
  for (const forbidden of [
    "SuperSecretPassword123!",
    "eyJhbGciOiJIUzI1NiIs",
    "owner@example.com",
    "founder@example.com",
    "9876543210",
    "rzp_live_1234567890abcdef",
    "sessionid=abc123",
    "AIzaSyFakeKey123456789012345",
    "admin:pass@",
  ]) {
    assert.ok(!line.includes(forbidden), `Sensitive value leaked in log line: ${forbidden}`);
  }

  const parsed = JSON.parse(line);
  assert.equal(parsed.password, "[REDACTED]");
  assert.equal(parsed.authorization, "[REDACTED]");
  assert.equal(parsed.email, "[REDACTED]");
  assert.equal(parsed.phoneNumber, "[REDACTED]");
  assert.equal(parsed.apiKey, "[REDACTED]");
  assert.equal(parsed.nested.hasPassword, true);

  const circular = {};
  circular.self = circular;
  assert.equal(scrubLogData(circular).self, "[Circular]");
});

test("middleware and every Next.js API route wire requestId propagation and structured logging", () => {
  const root = path.resolve(__dirname, "..");
  const mwSrc = fs.readFileSync(path.join(root, "middleware.ts"), "utf8");
  assert.match(mwSrc, /matcher:\s*\[[\s\S]*"\/api\/:path\*"[\s\S]*\]/);
  assert.match(mwSrc, /x-request-id/);

  const apiDir = path.join(root, "app/api");
  const walk = (dir) => {
    const out = [];
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) out.push(...walk(full));
      else if (entry.name === "route.ts") out.push(full);
    }
    return out;
  };
  const routes = walk(apiDir);
  assert.ok(routes.length >= 42);
  for (const file of routes) {
    const rel = path.relative(root, file);
    const src = fs.readFileSync(file, "utf8");
    assert.match(src, /withApiRoute\(/, `Route ${rel} must wrap handlers with withApiRoute`);
  }
});
