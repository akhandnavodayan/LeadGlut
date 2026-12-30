"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");

const {
  AUDIT_COLLECTION,
  listAuditLogs,
  recordAuditEvent,
  verifyAuditChain,
} = require("../lib/audit-log");
const { MONGO_RLS_POLICIES } = require("../lib/mongo-rls");

function createAppendOnlyAuditCollection() {
  const docs = [];
  return {
    docs,
    find() {
      let sortOrder = 1;
      let limitVal = Infinity;
      const items = [...docs];
      return {
        sort(spec) {
          if (spec && spec.seq === -1) sortOrder = -1;
          return this;
        },
        limit(n) {
          limitVal = Number(n);
          return this;
        },
        async toArray() {
          const ordered = [...items].sort((a, b) => sortOrder * (Number(a.seq) - Number(b.seq)));
          return ordered.slice(0, limitVal);
        },
      };
    },
    async insertOne(doc) {
      docs.push(JSON.parse(JSON.stringify(doc)));
      return { acknowledged: true, insertedId: doc._id };
    },
  };
}

test("recordAuditEvent builds an append-only SHA-256 hash chain and scrubs secrets", async () => {
  const col = createAppendOnlyAuditCollection();

  const r1 = await recordAuditEvent({
    col,
    actorUid: "admin-1",
    actorRole: "admin",
    action: "admin.promo_credited",
    targetType: "wallet",
    targetId: "user-42",
    ip: "203.0.113.77",
    details: { amountPaise: 50000, apiKey: "rzp_live_secret_do_not_log", password: "raw" },
  });
  const r2 = await recordAuditEvent({
    col,
    actorUid: "user-42",
    actorRole: "user",
    action: "wallet.topup_verified",
    targetType: "wallet",
    targetId: "user-42",
    ip: "203.0.113.77",
    details: { orderId: "order_99", amountPaise: 10000 },
  });
  const r3 = await recordAuditEvent({
    col,
    actorUid: "admin-1",
    actorRole: "admin",
    action: "admin.user_blocked",
    targetType: "user",
    targetId: "user-99",
    ip: "198.51.100.12",
    details: { mode: "permanent" },
  });

  assert.equal(r1.recorded, true);
  assert.equal(r1.seq, 1);
  assert.equal(r1.prevHash, "GENESIS");
  assert.equal(r2.seq, 2);
  assert.equal(r2.prevHash, r1.entryHash);
  assert.equal(r3.seq, 3);
  assert.equal(r3.prevHash, r2.entryHash);

  const feed = await listAuditLogs({ col, limit: 20 });
  assert.equal(feed.entries.length, 3);
  assert.equal(feed.integrity.valid, true);
  assert.equal(feed.entries[0].seq, 3);
  assert.equal(feed.entries[2].details.apiKey, "[REDACTED]");
  assert.equal(feed.entries[2].details.password, "[REDACTED]");
  assert.equal(feed.entries[2].ip, "203.0.113.0/24");

  // Tampering with details breaks entry_hash_tampered
  const tamperedAmount = JSON.parse(JSON.stringify(col.docs));
  tamperedAmount[1].details.amountPaise = 999999;
  const tamperedRes = verifyAuditChain(tamperedAmount);
  assert.equal(tamperedRes.valid, false);
  assert.equal(tamperedRes.brokenIndex, 1);
  assert.equal(tamperedRes.reason, "entry_hash_tampered");

  // Deleting a middle row breaks sequence continuity
  const deletedMid = [col.docs[0], col.docs[2]];
  const gapRes = verifyAuditChain(deletedMid);
  assert.equal(gapRes.valid, false);
  assert.equal(gapRes.reason, "missing_sequence_gap");
});

test("audit_logs enforces admin_only RLS and never uses update/delete operations", () => {
  assert.equal(AUDIT_COLLECTION, "audit_logs");
  assert.equal(MONGO_RLS_POLICIES.audit_logs?.mode, "admin_only");

  const libSrc = fs.readFileSync(path.join(__dirname, "../lib/audit-log.js"), "utf8");
  assert.doesNotMatch(libSrc, /\b(?:updateOne|updateMany|deleteOne|deleteMany|findOneAndDelete|findOneAndUpdate)\b/);

  const adminSrc = fs.readFileSync(path.join(__dirname, "../app/api/admin/route.ts"), "utf8");
  assert.match(adminSrc, /auditLogs:\s*auditFeed\.entries/);
});
