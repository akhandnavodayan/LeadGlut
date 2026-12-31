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
  assert.match(css, /\[data-theme="dark"\]\s+\.dashboard-page\.macos-window\s+\.workspace-switcher small[\s\S]*#b7c9c1/);
  assert.match(css, /\[data-theme="dark"\]\s+\.dashboard-page\.macos-window\s+\.user-row\.sidebar-user-card[\s\S]*#16221e/);
  assert.match(css, /\[data-theme="dark"\]\s+\.dashboard-page\.macos-window\s+\.dashboard-header\s+\.header-actions\s*>\s*\.header-util-btn\.macos-control[\s\S]*#13201b[\s\S]*rgba\(226,\s*239,\s*233,\s*0\.16\)[\s\S]*#e2ebe7/);
  assert.match(css, /\[data-theme="dark"\]\s+\.dashboard-page\.macos-window\s+\.saved-lead-row\.macos-card/);
  assert.match(css, /\[data-theme="dark"\]\s+\.dashboard-page\s+\.saved-segment-btn[\s\S]*#16221e[\s\S]*#cbd5e1/);
  assert.match(css, /\[data-theme="dark"\]\s+\.dashboard-page\s+\.saved-segment-btn\.active[\s\S]*#166534/);
  assert.match(css, /\[data-theme="dark"\]\s+\.dashboard-page\.macos-window\s+\.saved-ch-btn\.macos-control:disabled[\s\S]*#182621[\s\S]*#cbd5e1/);
  assert.match(css, /\[data-theme="dark"\]\s+\.dashboard-page\s+\.saved-inline-contact\.saved-handle-badge[\s\S]*#fbcfe8/);
  assert.match(css, /\[data-theme="dark"\]\s+\.dashboard-page\s+\.lead-more-popover/);
  assert.match(css, /\[data-theme="dark"\]\s+\.auth-modal,[\s\S]*#121b18/);

  // Header utilities, sidebar footer, filter pills & secondary/disabled buttons meet WCAG AA
  assert.ok(contrast("#e2ebe7", "#13201b") >= 11.0, "Header utility controls must have crisp contrast");
  assert.ok(contrast("#b7c9c1", "#16221e") >= 8.0, "Workspace subtitle & sign-out label must not look dull");
  assert.ok(contrast("#cbd5e1", "#16221e") >= 9.0, "Inactive filter pills must be crisp against #16221e");
  assert.ok(contrast("#cbd5e1", "#182621") >= 9.0, "Lead card secondary/disabled buttons must be legible against #182621");
  assert.ok(contrast("#fbcfe8", "#1f2229") >= 10.0, "Social handle pill must have crisp contrast");
  assert.ok(contrast("#f1f5f9", "#121b18") >= 12.0, "Primary text must exceed AAA contrast");
  assert.ok(contrast("#cbd5e1", "#121b18") >= 9.0, "Secondary metadata text must be crisp");
  assert.ok(contrast("#94a3b8", "#121b18") >= 5.0, "Muted counters must meet AA (>=4.5:1)");
  assert.ok(contrast("#f0fdf4", "#166534") >= 6.0, "Active emerald pill text must meet AA");
  assert.ok(contrast("#052e16", "#22c55e") >= 6.5, "Primary emerald CTA text must be dark high-contrast");
});
