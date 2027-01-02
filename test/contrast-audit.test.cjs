const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

function luminance(hex) {
  const c = hex.replace("#", "");
  const [r, g, b] = [0, 2, 4]
    .map((i) => parseInt(c.slice(i, i + 2), 16) / 255)
    .map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(a, b) {
  const l1 = luminance(a);
  const l2 = luminance(b);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

test("WCAG AA contrast >= 4.5:1 for text & >= 3.0:1 for large text/icons/borders across light and dark modes", () => {
  const css = fs.readFileSync(path.join(__dirname, "../app/globals.css"), "utf8");
  assert.match(css, /::placeholder\s*\{/);
  assert.match(css, /--border-strong:#6b6e87/);
  assert.match(css, /--accent-text:#4f40e8/);

  // Light surface (#ffffff & #f6f5fc lavender mist canvas)
  assert.ok(contrast("#121324", "#ffffff") >= 4.5);
  assert.ok(contrast("#52556b", "#ffffff") >= 4.5);
  assert.ok(contrast("#52556b", "#f6f5fc") >= 4.5);
  assert.ok(contrast("#4f40e8", "#eef0ff") >= 4.5);
  assert.ok(contrast("#ffffff", "#5b4cf5") >= 4.5);
  assert.ok(contrast("#b42318", "#fef3f2") >= 4.5);
  assert.ok(contrast("#15803d", "#dcfce7") >= 4.5);
  assert.ok(contrast("#6b6e87", "#ffffff") >= 3.0, "Interactive border contrast must meet >= 3:1");

  // Dark Slate-Indigo surface (#0e0f17, #151724 & #1b1e2e)
  assert.ok(contrast("#f8fafc", "#151724") >= 4.5);
  assert.ok(contrast("#94a3b8", "#151724") >= 4.5);
  assert.ok(contrast("#cbd5e1", "#1b1e2e") >= 4.5);
  assert.ok(contrast("#a5b4fc", "#151724") >= 4.5);
  assert.ok(contrast("#fca5a5", "#2e161b") >= 4.5);
  assert.ok(contrast("#ffffff", "#5b4cf5") >= 4.5);
  assert.ok(contrast("#64748b", "#151724") >= 3.0);
  assert.ok(contrast("#94a3b8", "#0e0f17") >= 3.0);
});
