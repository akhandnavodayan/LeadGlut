"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");

const SITE_ROOT = path.resolve(__dirname, "..");

test("LandingPage intersection observer handles already-visible & tall [data-reveal] sections", () => {
  const landingSrc = fs.readFileSync(
    path.join(SITE_ROOT, "components/pages/LandingPage.tsx"),
    "utf8",
  );
  assert.match(landingSrc, /MutationObserver/);
  assert.match(landingSrc, /record\.addedNodes/);
  assert.doesNotMatch(landingSrc, /getBoundingClientRect|revealVisibleInViewport/);
  assert.match(landingSrc, /threshold:\s*0\.01/);
  assert.match(landingSrc, /rootMargin:\s*"120px 0px 120px 0px"/);

  const autoShowcaseSrc = fs.readFileSync(
    path.join(SITE_ROOT, "components/pages/AutoShowcase.tsx"),
    "utf8",
  );
  assert.doesNotMatch(autoShowcaseSrc, /className="showcase-section reveal"/);

  const adminSrc = fs.readFileSync(
    path.join(SITE_ROOT, "app/admin/page.tsx"),
    "utf8",
  );
  assert.match(adminSrc, /popstate/);
  assert.match(adminSrc, /admin-wallet-settings-grid/);
});

test("DashboardClient includes RBAC-filtered mobile navigation bar and CSS keeps search box compact & CRM footer sticky", () => {
  const dashSrc = fs.readFileSync(
    path.join(SITE_ROOT, "components/DashboardClient.tsx"),
    "utf8",
  );
  assert.match(dashSrc, /className="mobile-dashboard-nav"/);
  assert.match(dashSrc, /allowedNavTabs\.includes\(label\)/);

  const cssSrc = fs.readFileSync(
    path.join(SITE_ROOT, "app/globals.css"),
    "utf8",
  );
  assert.match(cssSrc, /\.saved-toolbar-top\s+\.saved-lead-search\s*\{[\s\S]*max-height:\s*52px/);
  assert.match(cssSrc, /\.crm-modal\s+\.signout-confirm-actions\s*\{[\s\S]*position:\s*sticky/);
  assert.match(cssSrc, /\[data-theme="dark"\]\s+\.info-page/);
  assert.match(cssSrc, /\[data-theme="dark"\]\s+\.landing-page\s+\.price-card/);
  assert.match(cssSrc, /\[data-theme="dark"\]\s+\.admin-report-table tbody tr:nth-child\(even\)/);
  assert.match(cssSrc, /\.admin-wallet-settings-grid/);
  assert.match(cssSrc, /\.landing-footer\s*\{[\s\S]*grid-template-columns:/);
});

test("Nginx upstream keepalive and IPv4-first DNS order are configured", () => {
  const nginxCfg = fs.readFileSync(
    path.join(SITE_ROOT, "scripts/nginx-https.conf"),
    "utf8",
  );
  assert.match(nginxCfg, /upstream leadglut_web_upstream/);
  assert.match(nginxCfg, /keepalive 64;/);

  const ecoPath = path.join(SITE_ROOT, "../ecosystem.config.js");
  if (fs.existsSync(ecoPath)) {
    const ecosystemCfg = fs.readFileSync(ecoPath, "utf8");
    assert.match(ecosystemCfg, /--dns-result-order=ipv4first/);
  }
});
