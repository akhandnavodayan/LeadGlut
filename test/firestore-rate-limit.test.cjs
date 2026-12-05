"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const { enforceFirestoreRateLimit } = require("../lib/firestore-rate-limit");
const { FakeFirestore } = require("./fake-firestore.cjs");

test("Firestore rate limits are atomic across concurrent requests and reset after the window", async () => {
  const db = new FakeFirestore();
  const start = new Date("2026-12-01T10:00:00.000Z");
  const results = await Promise.all([
    enforceFirestoreRateLimit(db, "user:lead-search", 2, 60000, start),
    enforceFirestoreRateLimit(db, "user:lead-search", 2, 60000, start),
    enforceFirestoreRateLimit(db, "user:lead-search", 2, 60000, start),
  ]);
  assert.equal(results.filter((result) => result.allowed).length, 2);
  assert.equal(results.filter((result) => !result.allowed).length, 1);
  assert.equal(
    (await enforceFirestoreRateLimit(
      db,
      "user:lead-search",
      2,
      60000,
      new Date(start.getTime() + 60000),
    )).allowed,
    true,
  );
});
