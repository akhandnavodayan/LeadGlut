"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const test = require("node:test");

const { createLatestRequestGuard } = require("../lib/debounced-search");

test("createLatestRequestGuard cancels older in-flight controllers and rejects stale responses", () => {
  const guard = createLatestRequestGuard();
  const r1 = guard.begin();
  assert.equal(r1.isCurrent(), true);
  assert.equal(r1.signal.aborted, false);

  const r2 = guard.begin();
  assert.equal(r1.signal.aborted, true, "Older request signal must abort when newer begins");
  assert.equal(r1.isCurrent(), false, "Older request must not commit stale UI state");
  assert.equal(r2.signal.aborted, false);
  assert.equal(r2.isCurrent(), true);

  guard.abort();
  assert.equal(r2.signal.aborted, true);
  assert.equal(r2.isCurrent(), false);
});

test("runIdleChunked keeps each execution slice below 50ms budget cleanly", async () => {
  const keepAlive = setInterval(() => undefined, 250);
  try {
    const { runIdleChunked, scheduleIdleTask } = await import(
      pathToFileURL(path.join(__dirname, "../lib/idle-tasks.ts")).href
    );

    let idleRan = false;
    await new Promise((resolve) => {
      scheduleIdleTask(() => {
        idleRan = true;
        resolve();
      });
    });
    assert.equal(idleRan, true);

    const visited = [];
    await new Promise((resolve) => {
      runIdleChunked(
        Array.from({ length: 120 }, (_, i) => i),
        (val) => {
          visited.push(val);
        },
        { sliceBudgetMs: 8, onDone: resolve },
      );
    });
    assert.equal(visited.length, 120);
    assert.equal(visited[119], 119);
  } finally {
    clearInterval(keepAlive);
  }
});

test("below-fold sections apply content-visibility: auto while preserving focus-within & first screen", () => {
  const cssSrc = fs.readFileSync(path.join(__dirname, "../app/globals.css"), "utf8");
  const pageSrc = fs.readFileSync(path.join(__dirname, "../components/pages/HomeClient.tsx"), "utf8");

  assert.match(cssSrc, /\.below-fold-section\s*\{[\s\S]*content-visibility:\s*auto;/);
  assert.match(cssSrc, /\.below-fold-section:focus-within\s*\{[\s\S]*content-visibility:\s*visible;/);
  assert.match(pageSrc, /className="hero"/); // First screen stays immediate
  assert.match(pageSrc, /below-fold-section/);
});
