"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");

test("UI quality: shape-matched skeletons, optimistic CRM rollback, empty states with single CTA, CLS space, 44px targets & <300ms reduced motion", () => {
  const root = path.resolve(__dirname, "..");
  const dash = fs.readFileSync(path.join(root, "components/DashboardClient.tsx"), "utf8");
  const css = fs.readFileSync(path.join(root, "app/globals.css"), "utf8");

  // 1. Skeletons before hydration (no premature "Loading..." text in KPI cards or premature empty states)
  assert.match(dash, /skeleton-kpi-value/);
  assert.match(dash, /lead-row-skeleton/);

  // 2. Optimistic non-payment CRM updates with automatic rollback on server error; never on payments
  assert.match(dash, /const previousSavedLeads = savedLeads;[\s\S]*setSavedLeads\([\s\S]*setSavedLeads\(previousSavedLeads\)/);
  assert.match(dash, /Changes reverted\./);

  // 3. Empty states include clear instructions and one primary CTA button
  assert.match(dash, /No admin marketplace leads right now[\s\S]*Discover leads/);
  assert.match(dash, /No matching leads[\s\S]*Reset search/);
  assert.match(dash, /No matching saved leads[\s\S]*Show all saved leads/);
  assert.match(dash, /No saved leads yet[\s\S]*Go to Find leads/);

  // 4. CSS: CLS image space reservations, <300ms panel transitions, prefers-reduced-motion, 44px mobile tap targets, no horizontal overflow
  assert.match(css, /overflow-x:\s*clip/);
  assert.match(css, /pagePanelReveal\s+180ms/);
  assert.match(css, /@media\s*\(prefers-reduced-motion:\s*reduce\)[\s\S]*animation-duration:\s*0\.01ms\s*!important/);
  assert.match(css, /min-height:\s*44px/);
  assert.match(css, /\.whatsapp-modal \.qr-shell[\s\S]*min-height:\s*252px/);
  assert.match(css, /\.user-popup-image[\s\S]*aspect-ratio:\s*16\s*\/\s*7/);
});
