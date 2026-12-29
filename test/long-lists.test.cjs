const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

test("long lists skip off-screen paint via content-visibility while keeping Tab & find-in-page accessible", () => {
  const cssSrc = fs.readFileSync(path.join(__dirname, "../app/globals.css"), "utf8");
  const dashSrc = fs.readFileSync(path.join(__dirname, "../components/DashboardClient.tsx"), "utf8");

  assert.match(cssSrc, /\.saved-lead-row[\s\S]{0,160}content-visibility:\s*auto;/);
  assert.match(cssSrc, /contain-intrinsic-size:\s*auto 156px;/);
  assert.match(cssSrc, /\.saved-lead-row\.menu-open[\s\S]{0,120}content-visibility:\s*visible;/);
  // Rows remain real DOM nodes (not virtualized with display:none/unmounted), preserving Tab & browser find-in-page
  assert.doesNotMatch(dashSrc, /react-window|react-virtualized/);
});
