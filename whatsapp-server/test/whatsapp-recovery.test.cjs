"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { cleanStaleBrowserLocks } = require("../browser-config");
const {
  findStuckWhatsAppUids,
  isExplicitWhatsAppLogoutReason,
  runWithBoundedTimeout,
} = require("../whatsapp-recovery");

test("isExplicitWhatsAppLogoutReason distinguishes phone logouts from transient socket drops", () => {
  assert.equal(isExplicitWhatsAppLogoutReason("LOGOUT"), true);
  assert.equal(isExplicitWhatsAppLogoutReason("UNPAIRED"), true);
  assert.equal(isExplicitWhatsAppLogoutReason("CONFLICT"), false);
  assert.equal(isExplicitWhatsAppLogoutReason("NAVIGATION"), false);
  assert.equal(isExplicitWhatsAppLogoutReason(""), false);
});

test("runWithBoundedTimeout rejects and invokes cleanup when startup hangs", async () => {
  const keepAlive = setInterval(() => undefined, 250);
  try {
    let cleanedUp = false;
    const neverResolves = new Promise(() => {});
    await assert.rejects(
      runWithBoundedTimeout(neverResolves, 25, "Custom init timeout", () => {
        cleanedUp = true;
      }),
      (err) => err?.code === "WA_INIT_TIMEOUT" && err?.message === "Custom init timeout",
    );
    assert.equal(cleanedUp, true);

    const fastResult = await runWithBoundedTimeout(Promise.resolve("ok"), 1000, "unused");
    assert.equal(fastResult, "ok");
  } finally {
    clearInterval(keepAlive);
  }
});

test("findStuckWhatsAppUids detects unscheduled startup/reconnecting runtimes past threshold", () => {
  const now = 1_000_000;
  const entries = [
    ["u1", { state: "starting", reconnectingScheduled: false, lastAttemptAt: now - 130_000 }],
    ["u2", { state: "reconnecting", reconnectingScheduled: true, lastAttemptAt: now - 150_000 }],
    ["u3", { state: "reconnecting", reconnectingScheduled: false, lastAttemptAt: now - 140_000 }],
    ["u4", { state: "connected", reconnectingScheduled: false, lastAttemptAt: now - 300_000 }],
    ["u5", { state: "starting", reconnectingScheduled: false, manualUnlink: true, lastAttemptAt: now - 300_000 }],
  ];
  assert.deepEqual(findStuckWhatsAppUids(entries, now, 120_000), ["u1", "u3"]);
});

test("cleanStaleBrowserLocks removes lockfiles from both root and Default profile", () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "leadglut-locks-"));
  const defaultDir = path.join(tempDir, "Default");
  fs.mkdirSync(defaultDir, { recursive: true });
  for (const dir of [tempDir, defaultDir]) {
    for (const file of ["SingletonLock", "SingletonCookie", "SingletonSocket", "DevToolsActivePort"]) {
      fs.writeFileSync(path.join(dir, file), "lock");
    }
  }
  cleanStaleBrowserLocks(tempDir);
  for (const dir of [tempDir, defaultDir]) {
    for (const file of ["SingletonLock", "SingletonCookie", "SingletonSocket", "DevToolsActivePort"]) {
      assert.equal(fs.existsSync(path.join(dir, file)), false);
    }
  }
  fs.rmSync(tempDir, { recursive: true, force: true });
});
