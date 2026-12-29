"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");

const {
  ADMIN_IDLE_TIMEOUT_MS,
  DRAFT_TTL_MS,
  IDLE_WARNING_WINDOW_MS,
  USER_IDLE_TIMEOUT_MS,
  buildDraftStorageKey,
  computeIdlePhase,
  parseDraftRecord,
  serializeDraftRecord,
  stripSensitiveDraftFields,
} = require("../lib/idle-session-core");

const PROJECT_ROOT = path.resolve(__dirname, "..");

test("admin idle timeout is strictly shorter than user workspace idle timeout", () => {
  assert.ok(ADMIN_IDLE_TIMEOUT_MS > IDLE_WARNING_WINDOW_MS);
  assert.ok(USER_IDLE_TIMEOUT_MS > ADMIN_IDLE_TIMEOUT_MS);
  assert.equal(ADMIN_IDLE_TIMEOUT_MS, 10 * 60 * 1000);
  assert.equal(USER_IDLE_TIMEOUT_MS, 30 * 60 * 1000);
});

test("computeIdlePhase transitions cleanly from active -> warning -> expired", () => {
  const start = 1_700_000_000_000;
  const active = computeIdlePhase({
    lastActivityMs: start,
    nowMs: start + 5 * 60 * 1000,
    timeoutMs: ADMIN_IDLE_TIMEOUT_MS,
    warningWindowMs: IDLE_WARNING_WINDOW_MS,
  });
  assert.equal(active.phase, "active");

  const warning = computeIdlePhase({
    lastActivityMs: start,
    nowMs: start + ADMIN_IDLE_TIMEOUT_MS - 30_000,
    timeoutMs: ADMIN_IDLE_TIMEOUT_MS,
    warningWindowMs: IDLE_WARNING_WINDOW_MS,
  });
  assert.equal(warning.phase, "warning");
  assert.equal(warning.remainingSec, 30);

  const expired = computeIdlePhase({
    lastActivityMs: start,
    nowMs: start + ADMIN_IDLE_TIMEOUT_MS,
    timeoutMs: ADMIN_IDLE_TIMEOUT_MS,
    warningWindowMs: IDLE_WARNING_WINDOW_MS,
  });
  assert.equal(expired.phase, "expired");
  assert.equal(expired.remainingSec, 0);
});

test("draft serializer strips secrets, preserves user work, and expires stale drafts", () => {
  const now = 1_700_000_000_000;
  const key = buildDraftStorageKey("dashboard", "uid-123");
  assert.equal(key, "leadglut-draft:dashboard:uid-123");

  const stripped = stripSensitiveDraftFields({
    whatsappTemplate: "Hello <Name>",
    emailPasswordInput: "super-secret",
    smsSecret: "api-key-val",
    sessionToken: "jwt-123",
    nested: { apiKey: "123", title: "Valid Draft" },
  });
  assert.equal(stripped.whatsappTemplate, "Hello <Name>");
  assert.equal("emailPasswordInput" in stripped, false);
  assert.equal("smsSecret" in stripped, false);
  assert.equal("sessionToken" in stripped, false);
  assert.equal("apiKey" in stripped.nested, false);
  assert.equal(stripped.nested.title, "Valid Draft");

  const raw = serializeDraftRecord({ discoveryCategory: "Clinics", discoveryCity: "Pune" }, now);
  const loaded = parseDraftRecord(raw, now + 60_000);
  assert.deepEqual(loaded.data, { discoveryCategory: "Clinics", discoveryCity: "Pune" });

  const expired = parseDraftRecord(raw, now + DRAFT_TTL_MS + 1);
  assert.equal(expired, null);
});

test("both DashboardClient and AdminPage mount IdleTimeoutWatcher with draft handlers", () => {
  const dashSrc = fs.readFileSync(path.join(PROJECT_ROOT, "components/DashboardClient.tsx"), "utf8");
  const adminSrc = fs.readFileSync(path.join(PROJECT_ROOT, "app/admin/page.tsx"), "utf8");

  assert.match(dashSrc, /<IdleTimeoutWatcher[\s\S]*timeoutMs=\{USER_IDLE_TIMEOUT_MS\}[\s\S]*onSaveDraft/);
  assert.match(adminSrc, /<IdleTimeoutWatcher[\s\S]*timeoutMs=\{ADMIN_IDLE_TIMEOUT_MS\}[\s\S]*onSaveDraft/);
});
