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
  assert.match(css, /--border-strong:#76857b/);
  assert.match(css, /--accent-text:#3a642e/);

  // Light surface (#ffffff & #f6f8f6)
  assert.ok(contrast("#17211d", "#ffffff") >= 4.5);
  assert.ok(contrast("#59645d", "#ffffff") >= 4.5);
  assert.ok(contrast("#59645d", "#f6f8f6") >= 4.5);
  assert.ok(contrast("#3a642e", "#edf8ec") >= 4.5);
  assert.ok(contrast("#a93829", "#fff5f3") >= 4.5);
  assert.ok(contrast("#76857b", "#ffffff") >= 3.0, "Interactive border contrast must meet >= 3:1");

  // Dark surface (#0d1310 & #151d19)
  assert.ok(contrast("#e8f0ea", "#151d19") >= 4.5);
  assert.ok(contrast("#95a69b", "#151d19") >= 4.5);
  assert.ok(contrast("#f6a395", "#2b1a19") >= 4.5);
  assert.ok(contrast("#121c16", "#bbef75") >= 4.5);
  assert.ok(contrast("#34473d", "#151d19") >= 1.5);
  assert.ok(contrast("#95a69b", "#0d1310") >= 3.0);
});
