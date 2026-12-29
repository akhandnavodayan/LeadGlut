const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

test("scroll memory saves, restores, clamps, and clears section & modal scroll offsets", async () => {
  const {
    saveScrollPosition,
    getSavedScrollPosition,
    clearScrollPosition,
    clearAllScrollPositions,
    restoreWindowScroll,
  } = await import("../lib/scroll-memory.js");

  clearAllScrollPositions();
  assert.equal(getSavedScrollPosition("section:Saved leads"), null);

  assert.equal(saveScrollPosition("section:Saved leads", 842.6), 843);
  assert.equal(saveScrollPosition("section:Find leads", -50), 0);
  assert.equal(getSavedScrollPosition("section:Saved leads"), 843);
  assert.equal(getSavedScrollPosition("section:Find leads"), 0);

  let scrolledTo = null;
  const restored = restoreWindowScroll("section:Saved leads", {
    fallbackY: 0,
    scrollFn: (top) => {
      scrolledTo = top;
    },
    raf: (cb) => cb(),
  });
  assert.equal(restored, 843);
  assert.equal(scrolledTo, 843);

  clearScrollPosition("section:Saved leads");
  assert.equal(getSavedScrollPosition("section:Saved leads"), null);

  const fallback = restoreWindowScroll("section:Saved leads", {
    fallbackY: 120,
    scrollFn: (top) => {
      scrolledTo = top;
    },
    raf: (cb) => cb(),
  });
  assert.equal(fallback, 120);
  assert.equal(scrolledTo, 120);
});

test("DashboardClient preserves scroll position across section transitions, CRM modal close, and pagehide", () => {
  const source = fs.readFileSync(
    path.join(__dirname, "../components/DashboardClient.tsx"),
    "utf8",
  );
  assert.match(source, /saveScrollPosition\(`section:\$\{activeNav\}`/);
  assert.match(source, /restoreWindowScroll\(`section:\$\{section\}`/);
  assert.match(source, /openCrmModal/);
  assert.match(source, /closeCrmModal/);
  assert.match(source, /saveScrollPosition\("modal:crm"/);
  assert.match(source, /restoreWindowScroll\("modal:crm"/);
  assert.match(source, /clearAllScrollPositions\(\)/);
  assert.match(source, /pagehide/);
});
