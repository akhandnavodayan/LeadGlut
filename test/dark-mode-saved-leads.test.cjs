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
  const inboxSrc = fs.readFileSync(
    path.join(__dirname, "../components/dashboard/LeadInboxModal.tsx"),
    "utf8",
  );
  const dashSrc = fs.readFileSync(
    path.join(__dirname, "../components/DashboardClient.tsx"),
    "utf8",
  );
  const teamSrc = fs.readFileSync(
    path.join(__dirname, "../components/dashboard/TeamAndBillingPanels.tsx"),
    "utf8",
  );

  // Palette tokens match sage-slate dark theme & remove bright white outlines
  assert.match(css, /\[data-theme="dark"\]\s*\{[\s\S]*#0b1110[\s\S]*--border-subtle:\s*rgba\(226,\s*239,\s*233,\s*0\.14\)/);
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

  // 3rd-pass full-app dark mode checks: Find leads Run Summary, Overview Delivery/Follow-ups, Search frame, Outreach Default Footer, Team Seats, Wallet Phone Card, Inbox bubbles
  assert.match(css, /\[data-theme="dark"\]\s+\.dashboard-page\s+\.finder-summary-box,[\s\S]*\.finder-summary-rows[\s\S]*#131f1b[\s\S]*rgba\(226,\s*239,\s*233,\s*0\.14\)/);
  assert.match(css, /\[data-theme="dark"\]\s+\.dashboard-page\s+\.channel-perf-box\s*\{[\s\S]*#15221d[\s\S]*rgba\(226,\s*239,\s*233,\s*0\.14\)/);
  assert.match(css, /\[data-theme="dark"\]\s+\.dashboard-page\s+\.followup-due-row\s*\{[\s\S]*#15221d[\s\S]*rgba\(226,\s*239,\s*233,\s*0\.14\)/);
  assert.match(css, /\[data-theme="dark"\]\s+\.dashboard-page\s+\.saved-lead-search\s*\{[\s\S]*#131f1b[\s\S]*rgba\(226,\s*239,\s*233,\s*0\.16\)/);
  assert.match(css, /\[data-theme="dark"\]\s+\.dashboard-page\s+\.required-attribution\s*\{[\s\S]*#182620[\s\S]*rgba\(250,\s*204,\s*21,\s*0\.25\)/);
  assert.match(css, /\[data-theme="dark"\]\s+\.dashboard-page\s+\.outreach-subnav\s*\{[\s\S]*#121b18/);
  assert.match(css, /\[data-theme="dark"\]\s+\.dashboard-page\s+\.team-member-row\s*\{[\s\S]*#15221d/);
  assert.match(css, /\[data-theme="dark"\]\s+\.dashboard-page\.macos-window\s+\.wallet-card\.macos-card\.phone-verification-card/);
  assert.match(css, /\[data-theme="dark"\]\s+\.inbox-msg-bubble/);
  assert.match(css, /\[data-theme="dark"\]\s+\.dashboard-page\.macos-window\s+\.alerts-inbox-panel\.macos-card[\s\S]*#121b18[\s\S]*rgba\(226,\s*239,\s*233,\s*0\.14\)/);
  assert.match(css, /\[data-theme="dark"\]\s+\.dashboard-page\s+\.workspace-alert-row\s*\{[\s\S]*#15221d/);
  assert.match(css, /\[data-theme="dark"\]\s+\.dashboard-page\.macos-window\s+\.alert-action-btn\.macos-control[\s\S]*#1b2d26[\s\S]*#e2ebe7/);
  assert.match(css, /\[data-theme="dark"\]\s+\.dashboard-page\s+\.auto-status-badge\.off[\s\S]*#182621[\s\S]*#cbd5e1/);
  assert.match(css, /\[data-theme="dark"\]\s+\.dashboard-page\.macos-window\s+\.outreach-subtab\.macos-control\.active[\s\S]*#166534/);
  assert.match(css, /\[data-theme="dark"\]\s+\.dashboard-page\s+label\.toggle-row\s+input\[type=checkbox\][\s\S]*#273831/);

  // Inline white background regression checks across components
  assert.doesNotMatch(inboxSrc, /background:\s*item\.direction|#eef6ef|#ffffff/);
  assert.doesNotMatch(dashSrc, /color:\s*len\s*>\s*450\s*\?/);
  assert.match(teamSrc, /className="team-member-meta"/);

  // Header utilities, sidebar footer, filter pills, Run Summary, Outreach Delivery & Default Footer meet WCAG AA
  assert.ok(contrast("#e2ebe7", "#13201b") >= 11.0, "Header utility controls must have crisp contrast");
  assert.ok(contrast("#b7c9c1", "#16221e") >= 8.0, "Workspace subtitle & sign-out label must not look dull");
  assert.ok(contrast("#cbd5e1", "#16221e") >= 9.0, "Inactive filter pills must be crisp against #16221e");
  assert.ok(contrast("#cbd5e1", "#182621") >= 9.0, "Lead card secondary/disabled buttons must be legible against #182621");
  assert.ok(contrast("#fbcfe8", "#1f2229") >= 10.0, "Social handle pill must have crisp contrast");
  assert.ok(contrast("#f1f5f9", "#131f1b") >= 12.0, "Run Summary & Search input text must exceed AAA contrast");
  assert.ok(contrast("#9fb3aa", "#131f1b") >= 7.0, "Run Summary labels must exceed AA contrast");
  assert.ok(contrast("#f8fafc", "#15221d") >= 12.0, "Outreach Delivery counts must exceed AAA contrast");
  assert.ok(contrast("#9fb3aa", "#15221d") >= 6.5, "Outreach Delivery subtext must exceed AA contrast");
  assert.ok(contrast("#fde68a", "#182620") >= 9.0, "Default Footer notice accent must have crisp contrast");
  assert.ok(contrast("#f1f5f9", "#121b18") >= 12.0, "Primary text must exceed AAA contrast");
  assert.ok(contrast("#cbd5e1", "#121b18") >= 9.0, "Secondary metadata text must be crisp");
  assert.ok(contrast("#94a3b8", "#121b18") >= 5.0, "Muted counters must meet AA (>=4.5:1)");
  assert.ok(contrast("#f0fdf4", "#166534") >= 6.0, "Active emerald pill text must meet AA");
  assert.ok(contrast("#052e16", "#22c55e") >= 6.5, "Primary emerald CTA text must be dark high-contrast");
});
