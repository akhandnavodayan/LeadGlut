"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const {
  normalizePrivateKeyString,
  parseFirebaseServiceAccountJson,
} = require("../lib/firebase-cert");
const { cleanLeadText } = require("../lib/lead-text");
const {
  clearCache,
  getOrLoadCached,
  invalidateCachePrefix,
} = require("../lib/ttl-cache");

test("firebase cert helper normalizes escaped newlines in JSON and raw keys", () => {
  const header = ["-----BEGIN", "PRIVATE", "KEY-----"].join(" ");
  const footer = ["-----END", "PRIVATE", "KEY-----"].join(" ");
  const escaped = `${header}\\nABC123\\nXYZ\\n${footer}\\n`;
  const normalized = normalizePrivateKeyString(`"${escaped}"`);
  assert.equal(normalized, `${header}\nABC123\nXYZ\n${footer}`);

  const payload = JSON.stringify({
    project_id: "leadglut",
    client_email: "svc@leadglut.iam.gserviceaccount.com",
    private_key: escaped,
  });
  const parsed = parseFirebaseServiceAccountJson(payload);
  assert.equal(
    parsed.private_key,
    `${header}\nABC123\nXYZ\n${footer}`,
  );
});

test("cleanLeadText removes Google Maps PUA icons and zero-width chars cleanly", () => {
  const dirty = "\uE0C8\u00A0 12 MG\u200B Road,   Indiranagar \uE0B0 Bengaluru ";
  assert.equal(cleanLeadText(dirty), "12 MG Road, Indiranagar Bengaluru");
  assert.equal(cleanLeadText(null), "");
});

test("ttl-cache serves stale fallback on transient errors and cascades saved-lead invalidation", async () => {
  clearCache();
  let calls = 0;
  const loader = async () => {
    calls += 1;
    if (calls > 1) {
      throw new Error("Transient upstream failure");
    }
    return { leads: [{ id: "lead-1" }] };
  };

  const first = await getOrLoadCached("leads:saved:u1", 1000, loader, { staleWhileErrorMs: 60_000 });
  assert.deepEqual(first, { leads: [{ id: "lead-1" }] });

  // Populate dependent views and expire only L1 fresh TTL without clearing stale
  await getOrLoadCached("analytics-view:u1:owner:all", 60_000, async () => ({ total: 1 }));
  await getOrLoadCached("alerts-view:u1:owner:all", 60_000, async () => [{ id: "a1" }]);

  // Force L1 entry expiration while leaving staleStore intact
  const state = globalThis.__leadglutCacheState;
  const entry = state.store.get("leads:saved:u1");
  entry.expiresAt = Date.now() - 1;

  const fallback = await getOrLoadCached("leads:saved:u1", 1000, loader, { staleWhileErrorMs: 60_000 });
  assert.deepEqual(fallback, { leads: [{ id: "lead-1" }] });
  assert.equal(calls, 2);

  // Invalidating leads:saved:u1 must also clear analytics-view:u1 and alerts-view:u1
  invalidateCachePrefix("leads:saved:u1");
  assert.equal(state.store.has("analytics-view:u1:owner:all"), false);
  assert.equal(state.store.has("alerts-view:u1:owner:all"), false);
  clearCache();
});

test("hot store & API modules keep Mongo-first fast paths and team_memberships indexes", () => {
  const root = path.resolve(__dirname, "..");
  const mongoClientSrc = fs.readFileSync(path.join(root, "lib/mongo-client.js"), "utf8");
  assert.match(mongoClientSrc, /collection\("team_memberships"\)\.createIndex\(\{\s*ownerUid:\s*1,\s*status:\s*1,\s*createdAt:\s*-1\s*\}\)/);
  assert.match(mongoClientSrc, /collection\("team_memberships"\)\.createIndex\(\{\s*memberEmail:\s*1,\s*status:\s*1\s*\}\)/);

  const walletInitSrc = fs.readFileSync(path.join(root, "app/api/wallet/initialize/route.ts"), "utf8");
  const resolveMatches = walletInitSrc.match(/resolveWorkspaceForUser\(/g) || [];
  assert.equal(resolveMatches.length, 1, "wallet/initialize should resolve workspace only once per request");

  const dashboardSrc = fs.readFileSync(path.join(root, "components/DashboardClient.tsx"), "utf8");
  assert.match(dashboardSrc, /remainingLeadPagesInFlightRef/);
  assert.match(dashboardSrc, /const cleanBasePath = basePath[\s\S]*replace\(\/\(\[\?&\]\)fresh=1/);

  const leadsStoreSrc = fs.readFileSync(path.join(root, "lib/leads-store.ts"), "utf8");
  assert.match(leadsStoreSrc, /SAVED_LEAD_MONGO_PROJECTION/);
  assert.match(leadsStoreSrc, /OWNED_LEAD_FALLBACK_PROJECTION/);
  assert.match(leadsStoreSrc, /if \(leadsCol && \(!mongoHasSaved \|\| !mongoAccount\?\.savedLeadsSyncedAt\)\)/);

  const ttlSrc = fs.readFileSync(path.join(root, "lib/ttl-cache.js"), "utf8");
  assert.match(ttlSrc, /REDIS_MAX_ENTRY_BYTES = 1_048_576/);
});
