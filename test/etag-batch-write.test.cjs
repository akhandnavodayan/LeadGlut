"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");

const { computeStrongEtag, isEtagMatch, jsonWithEtag } = require("../lib/http-etag");
const { executeMongoBulkWrites } = require("../lib/batch-write");

test("jsonWithEtag returns matching ETag on 200 and answers 304 Not Modified on matching If-None-Match", async () => {
  const payload = { leads: [{ id: "l1", name: "Clinic A" }], total: 1 };
  const etag = computeStrongEtag(payload);
  assert.match(etag, /^"[A-Za-z0-9_-]+"$/);
  assert.equal(isEtagMatch(etag, etag), true);
  assert.equal(isEtagMatch(`W/${etag}`, etag), true);

  // First fetch -> 200 JSON with ETag
  const res200 = jsonWithEtag({ headers: new Headers() }, payload, {
    headers: { "Cache-Control": "private, no-store" },
  });
  assert.equal(res200.status, 200);
  assert.equal(res200.headers.get("etag"), etag);
  assert.deepEqual(await res200.json(), payload);

  // Conditional fetch -> 304 Empty body
  const res304 = jsonWithEtag(
    { headers: new Headers({ "if-none-match": etag }) },
    payload,
    { headers: { "Cache-Control": "private, no-store" } },
  );
  assert.equal(res304.status, 304);
  assert.equal(res304.headers.get("etag"), etag);
  assert.equal(await res304.text(), "");
});

test("executeMongoBulkWrites chunks large write batches cleanly and isolates single-row write errors", async () => {
  const recordedBatchSizes = [];
  const fakeCollection = {
    collectionName: "leads",
    async bulkWrite(chunk) {
      recordedBatchSizes.push(chunk.length);
      if (recordedBatchSizes.length === 2) {
        const err = new Error("Duplicate key on row 3");
        err.writeErrors = [{ index: 3, code: 11000, errmsg: "E11000 duplicate key" }];
        throw err;
      }
      return { upsertedCount: chunk.length, modifiedCount: 0 };
    },
  };

  const ops = Array.from({ length: 245 }, (_, i) => ({
    updateOne: { filter: { _id: `lead-${i}` }, update: { $set: { idx: i } }, upsert: true },
  }));

  const summary = await executeMongoBulkWrites(fakeCollection, ops, { batchSize: 100 });
  assert.deepEqual(recordedBatchSizes, [100, 100, 45]);
  assert.equal(summary.batches, 3);
  assert.equal(summary.totalOps, 245);
  assert.equal(summary.failedCount, 1);
  assert.equal(summary.succeededCount, 244);
  assert.equal(summary.errors[0].opIndex, 103);
  assert.equal(summary.errors[0].code, 11000);
});
