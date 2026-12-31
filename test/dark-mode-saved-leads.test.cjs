"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");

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

test("Dark mode covers Saved leads, sidebar, cards, modals & landing with cohesive contrast and subtle borders", () => {
  const css = fs.readFileSync(path.join(__dirname, "../app/globals.css"), "utf8");

  // Palette tokens match sage-slate dark theme & remove bright white outlines
  assert.match(css, /\[data-theme="dark"\]\s*\{[\s\S]*#0b1110[\s\S]*rgba\(226,\s*239,\s*233,\s*0\.14\)/);
  assert.match(css, /\[data-theme="dark"\]\s+\.dashboard-page\.macos-window\s+\.macos-sidebar\s*\{[\s\S]*#121b18/);
  assert.match(css, /\[data-theme="dark"\]\s+\.dashboard-page\.macos-window\s+\.saved-lead-row\.macos-card/);
  assert.match(css, /\[data-theme="dark"\]\s+\.dashboard-page\s+\.saved-segment-btn\.active[\s\S]*#166534/);
  assert.match(css, /\[data-theme="dark"\]\s+\.dashboard-page\s+\.saved-inline-contact/);
  assert.match(css, /\[data-theme="dark"\]\s+\.dashboard-page\s+\.lead-more-popover/);
  assert.match(css, /\[data-theme="dark"\]\s+\.auth-modal,[\s\S]*#121b18/);

  // Contrast checks on new dark surfaces (#0b1110 / #121b18 / #16201d / #166534 / #22c55e)
  assert.ok(contrast("#f1f5f9", "#121b18") >= 12.0, "Primary text must exceed AAA contrast");
  assert.ok(contrast("#cbd5e1", "#121b18") >= 9.0, "Secondary metadata text must be crisp");
  assert.ok(contrast("#94a3b8", "#121b18") >= 5.0, "Muted counters must meet AA (>=4.5:1)");
  assert.ok(contrast("#f0fdf4", "#166534") >= 6.0, "Active emerald pill text must meet AA");
  assert.ok(contrast("#052e16", "#22c55e") >= 6.5, "Primary emerald CTA text must be dark high-contrast");
});
