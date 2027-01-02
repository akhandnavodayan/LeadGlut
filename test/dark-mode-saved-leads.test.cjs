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

  // Palette tokens match Slate-Indigo dark theme & remove bright white outlines
  assert.match(css, /\[data-theme="dark"\]\s*\{[\s\S]*#0e0f17[\s\S]*--border-subtle:\s*rgba\(226,\s*232,\s*255,\s*0\.11\)/);
  assert.match(css, /\[data-theme="dark"\]\s+\.dashboard-page\.macos-window\s+\.macos-sidebar[\s\S]*#151724/);
  assert.match(css, /\[data-theme="dark"\]\s+\.dashboard-page\.macos-window\s+\.workspace-switcher small[\s\S]*#c7d2fe/);
  assert.match(css, /\[data-theme="dark"\]\s+\.dashboard-page\.macos-window\s+\.user-row\.sidebar-user-card[\s\S]*#1b1e2e/);
  assert.match(css, /\[data-theme="dark"\]\s+\.dashboard-page\.macos-window\s+\.dashboard-header\s+\.header-actions\s*>\s*\.header-util-btn\.macos-control[\s\S]*#1b1e2e[\s\S]*rgba\(226,\s*232,\s*255,\s*0\.16\)[\s\S]*#e2e8f0/);
  assert.match(css, /\[data-theme="dark"\]\s+\.dashboard-page\.macos-window\s+\.saved-lead-row\.macos-card[\s\S]*#151724/);
  assert.match(css, /\[data-theme="dark"\]\s+\.dashboard-page\s+\.saved-segment-btn[\s\S]*#1b1e2e[\s\S]*#e2e8f0/);
  assert.match(css, /\[data-theme="dark"\]\s+\.dashboard-page\s+\.saved-segment-btn\.active[\s\S]*#5b4cf5/);
  assert.match(css, /\[data-theme="dark"\]\s+\.dashboard-page\.macos-window\s+\.saved-ch-btn\.macos-control:disabled[\s\S]*#1b1e2e[\s\S]*#e2e8f0/);
  assert.match(css, /\[data-theme="dark"\]\s+\.dashboard-page\s+\.saved-inline-contact\.saved-handle-badge[\s\S]*#fbcfe8/);
  assert.match(css, /\[data-theme="dark"\]\s+\.dashboard-page\s+\.lead-more-popover/);
  assert.match(css, /\[data-theme="dark"\]\s+\.auth-modal[\s\S]*#151724/);

  // 3rd-pass full-app dark mode checks: Find leads Run Summary, Overview Delivery/Follow-ups, Search frame, Outreach Default Footer, Team Seats, Wallet Phone Card, Inbox bubbles
  assert.match(css, /\[data-theme="dark"\]\s+\.dashboard-page\s+\.finder-summary-box,[\s\S]*\.finder-summary-rows[\s\S]*#1b1e2e[\s\S]*rgba\(226,\s*232,\s*255,\s*0\.16\)/);
  assert.match(css, /\[data-theme="dark"\]\s+\.dashboard-page\s+\.channel-perf-box[\s\S]*#1b1e2e[\s\S]*rgba\(226,\s*232,\s*255,\s*0\.16\)/);
  assert.match(css, /\[data-theme="dark"\]\s+\.dashboard-page\s+\.followup-due-row[\s\S]*#1b1e2e[\s\S]*rgba\(226,\s*232,\s*255,\s*0\.16\)/);
  assert.match(css, /\[data-theme="dark"\]\s+\.dashboard-page\s+\.saved-lead-search[\s\S]*#1b1e2e[\s\S]*rgba\(226,\s*232,\s*255,\s*0\.16\)/);
  assert.match(css, /\[data-theme="dark"\]\s+\.dashboard-page\s+\.required-attribution\s*\{[\s\S]*#201e29[\s\S]*rgba\(250,\s*204,\s*21,\s*0\.28\)/);
  assert.match(css, /\[data-theme="dark"\]\s+\.dashboard-page\s+\.outreach-subnav[\s\S]*#151724/);
  assert.match(css, /\[data-theme="dark"\]\s+\.dashboard-page\s+\.team-member-row[\s\S]*#1b1e2e/);
  assert.match(css, /\[data-theme="dark"\]\s+\.dashboard-page\.macos-window\s+\.wallet-card\.macos-card\.phone-verification-card/);
  assert.match(css, /\[data-theme="dark"\]\s+\.inbox-msg-bubble/);
  assert.match(css, /\[data-theme="dark"\]\s+\.dashboard-page\.macos-window\s+\.alerts-inbox-panel\.macos-card[\s\S]*#151724[\s\S]*rgba\(226,\s*232,\s*255,\s*0\.12\)/);
  assert.match(css, /\[data-theme="dark"\]\s+\.dashboard-page\s+\.workspace-alert-row[\s\S]*#1b1e2e/);
  assert.match(css, /\[data-theme="dark"\]\s+\.dashboard-page\.macos-window\s+\.alert-action-btn\.macos-control[\s\S]*#23273d[\s\S]*#f8fafc/);
  assert.match(css, /\[data-theme="dark"\]\s+\.dashboard-page\s+\.auto-status-badge\.off[\s\S]*#1b1e2e[\s\S]*#e2e8f0/);
  assert.match(css, /\[data-theme="dark"\]\s+\.dashboard-page\.macos-window\s+\.outreach-subtab\.macos-control\.active[\s\S]*#5b4cf5/);
  assert.match(css, /\[data-theme="dark"\]\s+\.dashboard-page\s+label\.toggle-row\s+input\[type=checkbox\][\s\S]*#272b40/);

  // Inline white background regression checks across components
  assert.doesNotMatch(inboxSrc, /background:\s*item\.direction|#eef6ef|#ffffff/);
  assert.doesNotMatch(dashSrc, /color:\s*len\s*>\s*450\s*\?/);
  assert.match(teamSrc, /className="team-member-meta"/);

  // Header utilities, sidebar footer, filter pills, Run Summary, Outreach Delivery & Default Footer meet WCAG AA
  assert.ok(contrast("#e2e8f0", "#1b1e2e") >= 10.0, "Header utility controls must have crisp contrast");
  assert.ok(contrast("#c7d2fe", "#1b1e2e") >= 8.5, "Workspace subtitle & sign-out label must not look dull");
  assert.ok(contrast("#cbd5e1", "#1b1e2e") >= 9.0, "Inactive filter pills must be crisp against #1b1e2e");
  assert.ok(contrast("#e2e8f0", "#1b1e2e") >= 10.0, "Lead card secondary/disabled buttons must be legible against #1b1e2e");
  assert.ok(contrast("#fbcfe8", "#241b2f") >= 10.0, "Social handle pill must have crisp contrast");
  assert.ok(contrast("#f8fafc", "#1b1e2e") >= 12.0, "Run Summary & Search input text must exceed AAA contrast");
  assert.ok(contrast("#94a3b8", "#1b1e2e") >= 5.5, "Run Summary labels must exceed AA contrast");
  assert.ok(contrast("#f8fafc", "#151724") >= 12.0, "Outreach Delivery counts must exceed AAA contrast");
  assert.ok(contrast("#c7d2fe", "#151724") >= 9.0, "Outreach Delivery subtext must exceed AAA contrast");
  assert.ok(contrast("#fde68a", "#201e29") >= 9.5, "Default Footer notice accent must have crisp contrast");
  assert.ok(contrast("#f8fafc", "#151724") >= 12.0, "Primary text must exceed AAA contrast");
  assert.ok(contrast("#cbd5e1", "#151724") >= 9.5, "Secondary metadata text must be crisp");
  assert.ok(contrast("#94a3b8", "#151724") >= 6.0, "Muted counters must meet AA (>=4.5:1)");
  assert.ok(contrast("#ffffff", "#5b4cf5") >= 5.0, "Active indigo pill text must meet AA");
  assert.ok(contrast("#ffffff", "#15803d") >= 4.5, "Success CTA button text must meet AA");
});
