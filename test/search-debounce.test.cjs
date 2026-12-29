"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");

const { SEARCH_DEBOUNCE_MS, createDebouncedAbortSearch } = require("../lib/debounced-search");

test("createDebouncedAbortSearch waits 300ms after the last keystroke and fires a single request", async () => {
  assert.equal(SEARCH_DEBOUNCE_MS, 300);

  const calls = [];
  const results = [];
  const controller = createDebouncedAbortSearch({
    delayMs: 300,
    fetcher: async (query, signal) => {
      calls.push({ query, aborted: signal.aborted, at: Date.now() });
      return `result:${query}`;
    },
    onResult: (res) => results.push(res),
  });

  const startedAt = Date.now();
  controller.trigger("d");
  await new Promise((r) => setTimeout(r, 80));
  controller.trigger("de");
  await new Promise((r) => setTimeout(r, 80));
  controller.trigger("dent");
  assert.equal(calls.length, 0, "Must wait until 300ms after the final keystroke");
  assert.equal(controller.isPending(), true);

  await new Promise((r) => setTimeout(r, 350));
  assert.equal(calls.length, 1);
  assert.equal(calls[0].query, "dent");
  assert.ok(calls[0].at - startedAt >= 280);
  assert.deepEqual(results, ["result:dent"]);
});

test("createDebouncedAbortSearch cancels the older in-flight request when newer input arrives", async () => {
  const abortedQueries = [];
  const receivedResults = [];
  let resolveFirst;

  const controller = createDebouncedAbortSearch({
    delayMs: 25,
    fetcher: (query, signal) =>
      new Promise((resolve, reject) => {
        signal.addEventListener("abort", () => {
          abortedQueries.push(query);
          const err = new Error("Aborted");
          err.name = "AbortError";
          reject(err);
        });
        if (query === "slow") {
          resolveFirst = () => resolve({ query });
        } else {
          setTimeout(() => resolve({ query }), 10);
        }
      }),
    onResult: (res) => receivedResults.push(res.query),
  });

  controller.trigger("slow");
  await new Promise((r) => setTimeout(r, 40));
  assert.equal(controller.hasInFlight(), true);

  // New search cancels the slower older request cleanly
  controller.trigger("fresh");
  await new Promise((r) => setTimeout(r, 60));

  assert.deepEqual(abortedQueries, ["slow"]);
  assert.deepEqual(receivedResults, ["fresh"]);

  // Even if an un-aborted promise resolved late, superseded sequence must be ignored
  resolveFirst?.();
  await new Promise((r) => setTimeout(r, 15));
  assert.deepEqual(receivedResults, ["fresh"]);
  controller.cancel();
});

test("DashboardClient and Admin search boxes wire 300ms debounced AbortController searches", () => {
  const root = path.resolve(__dirname, "..");
  const dashSrc = fs.readFileSync(path.join(root, "components/DashboardClient.tsx"), "utf8");
  const adminSrc = fs.readFileSync(path.join(root, "app/admin/page.tsx"), "utf8");

  assert.match(dashSrc, /createDebouncedAbortSearch/);
  assert.match(dashSrc, /delayMs:\s*SEARCH_DEBOUNCE_MS/);
  assert.match(dashSrc, /debouncedLeadSearch/);
  assert.match(dashSrc, /debouncedSavedSearch/);

  assert.match(adminSrc, /createDebouncedAbortSearch/);
  assert.match(adminSrc, /delayMs:\s*SEARCH_DEBOUNCE_MS/);
  assert.match(adminSrc, /debouncedUserSearch/);
});
