"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { PersistentRemoteAuth, hasUsableLocalProfile } = require("../persistent-remote-auth");

function createMemoryStore(initialSession = false) {
  let exists = initialSession;
  let deletes = 0;
  let extracts = 0;
  return {
    get deletes() {
      return deletes;
    },
    get extracts() {
      return extracts;
    },
    async sessionExists() {
      return exists;
    },
    async save() {
      exists = true;
    },
    async extract() {
      extracts += 1;
    },
    async delete() {
      deletes += 1;
      exists = false;
    },
  };
}

test("PersistentRemoteAuth does NOT wipe MongoDB or local session on transient disconnect or logout", async () => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "leadglut-wa-auth-"));
  const userDataDir = path.join(tempRoot, "RemoteAuth-leadglut-test");
  fs.mkdirSync(path.join(userDataDir, "Default", "IndexedDB"), { recursive: true });
  fs.writeFileSync(path.join(userDataDir, "Default", "IndexedDB", "marker.bin"), "ok");

  const store = createMemoryStore(true);
  const strategy = new PersistentRemoteAuth({
    clientId: "leadglut-test",
    dataPath: tempRoot,
    store,
    backupSyncIntervalMs: 60_000,
  });
  strategy.userDataDir = userDataDir;
  strategy.sessionName = "RemoteAuth-leadglut-test";

  await strategy.disconnect();
  await strategy.logout();

  assert.equal(store.deletes, 0);
  assert.equal(await store.sessionExists({ session: strategy.sessionName }), true);
  assert.equal(hasUsableLocalProfile(userDataDir), true);

  fs.rmSync(tempRoot, { recursive: true, force: true });
});

test("PersistentRemoteAuth preserves non-empty local profile during extractRemoteSession", async () => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "leadglut-wa-local-"));
  const userDataDir = path.join(tempRoot, "RemoteAuth-leadglut-local");
  fs.mkdirSync(path.join(userDataDir, "Default", "Local Storage"), { recursive: true });
  fs.writeFileSync(path.join(userDataDir, "Default", "Local Storage", "leveldb"), "data");

  const store = createMemoryStore(true);
  const strategy = new PersistentRemoteAuth({
    clientId: "leadglut-local",
    dataPath: tempRoot,
    store,
    backupSyncIntervalMs: 60_000,
  });
  strategy.userDataDir = userDataDir;
  strategy.sessionName = "RemoteAuth-leadglut-local";

  await strategy.extractRemoteSession();
  assert.equal(store.extracts, 0);
  assert.equal(fs.existsSync(path.join(userDataDir, "Default", "Local Storage", "leveldb")), true);

  await strategy.forceUnlink();
  assert.equal(store.deletes, 1);
  assert.equal(fs.existsSync(userDataDir), false);

  fs.rmSync(tempRoot, { recursive: true, force: true });
});
