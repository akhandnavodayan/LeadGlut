const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

const SITE_DIR = path.resolve(__dirname, "..");

function hexToRelativeLuminance(hex) {
  const clean = hex.replace("#", "");
  const [r, g, b] = [0, 2, 4]
    .map((offset) => parseInt(clean.slice(offset, offset + 2), 16) / 255)
    .map((channel) =>
      channel <= 0.03928 ? channel / 12.92 : Math.pow((channel + 0.055) / 1.055, 2.4),
    );
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrastRatio(fgHex, bgHex) {
  const l1 = hexToRelativeLuminance(fgHex);
  const l2 = hexToRelativeLuminance(bgHex);
  const lighter = Math.max(l1, l2);
  const darker = Math.min(l1, l2);
  return (lighter + 0.05) / (darker + 0.05);
}

test("#11 Dark mode defaults to system without flash and preserves >= 4.5:1 AA contrast", () => {
  const layoutSrc = fs.readFileSync(path.join(SITE_DIR, "app/layout.tsx"), "utf8");
  const themeScriptSrc = fs.readFileSync(path.join(SITE_DIR, "lib/theme-script.ts"), "utf8");
  const toggleSrc = fs.readFileSync(path.join(SITE_DIR, "components/ThemeToggle.tsx"), "utf8");
  const cssSrc = fs.readFileSync(path.join(SITE_DIR, "app/globals.css"), "utf8");

  assert.match(layoutSrc, /THEME_INIT_SCRIPT/);
  assert.match(themeScriptSrc, /localStorage\.getItem\('leadglut-theme'\)\s*\|\|\s*'system'/);
  assert.match(toggleSrc, /return\s+"system";/);
  assert.match(toggleSrc, /useState<ThemeMode>\("system"\)/);

  // Light mode contrast: #121324 and #52556b on #ffffff / #f6f5fc
  assert.ok(contrastRatio("#121324", "#ffffff") >= 4.5, "light ink must meet WCAG AA");
  assert.match(cssSrc, /--muted:#52556b/);
  assert.ok(contrastRatio("#52556b", "#ffffff") >= 4.5, "light muted must meet WCAG AA");
  assert.ok(contrastRatio("#52556b", "#f6f5fc") >= 4.5, "light muted on canvas must meet WCAG AA");

  // Dark mode contrast: #f8fafc & #94a3b8 on #0e0f17, plus #ffffff on #5b4cf5 CTA
  assert.ok(contrastRatio("#f8fafc", "#0e0f17") >= 4.5, "dark ink must meet WCAG AA");
  assert.ok(contrastRatio("#94a3b8", "#0e0f17") >= 4.5, "dark muted must meet WCAG AA");
  assert.ok(contrastRatio("#ffffff", "#5b4cf5") >= 4.5, "dark/indigo CTA contrast must meet WCAG AA");
  assert.match(cssSrc, /\[data-theme="dark"\] \.button-primary/);
});

test("#12 Interactive buttons meet 44px height and spacing on desktop as well as mobile", () => {
  const cssSrc = fs.readFileSync(path.join(SITE_DIR, "app/globals.css"), "utf8");
  const globalBlockStart = cssSrc.indexOf("/* Accessible 44px button targets");
  const mediaStart = cssSrc.indexOf("@media (max-width: 900px)");
  assert.ok(globalBlockStart !== -1 && mediaStart !== -1 && globalBlockStart < mediaStart);
  const desktopSection = cssSrc.slice(globalBlockStart, mediaStart);
  assert.match(desktopSection, /min-height:\s*44px;/);
  assert.match(desktopSection, /gap:\s*10px;/);
});

test("#13 Error toasts stay persistent (duration 0) and announce via role=alert", () => {
  const toastSrc = fs.readFileSync(path.join(SITE_DIR, "components/ToastViewport.tsx"), "utf8");
  assert.match(toastSrc, /input\.type === "error"\s*\?\s*0/);
  assert.match(toastSrc, /if \(duration > 0\)/);
  assert.match(toastSrc, /role=\{isError \? "alert" : "status"\}/);
  assert.match(toastSrc, /aria-live=\{isError \? "assertive" : "polite"\}/);
});

test("#14 Forms display field-adjacent inline errors while preserving typed input", () => {
  const contactSrc = fs.readFileSync(path.join(SITE_DIR, "components/pages/ContactPage.tsx"), "utf8");
  const resetSrc = fs.readFileSync(path.join(SITE_DIR, "app/reset-password/page.tsx"), "utf8");
  const dashSrc = fs.readFileSync(path.join(SITE_DIR, "components/DashboardClient.tsx"), "utf8");

  assert.match(contactSrc, /validateContactForm/);
  assert.match(contactSrc, /id="contact-email-error"/);
  assert.match(resetSrc, /passwordError/);
  assert.match(resetSrc, /id="reset-confirm-error"/);
  assert.match(dashSrc, /id="profile-business-error"/);
  assert.match(dashSrc, /id="profile-name-error"/);
  assert.match(dashSrc, /finderFieldErrors\.category/);
});

test("#15 Lead deletion updates optimistically with rollback and Undo toast (no confirm modal)", () => {
  const dashSrc = fs.readFileSync(path.join(SITE_DIR, "components/DashboardClient.tsx"), "utf8");
  assert.doesNotMatch(dashSrc, /deleteConfirmLeadIds/);
  assert.match(dashSrc, /const deleteLeadsWithUndo = async/);
  assert.match(dashSrc, /setSavedLeads\(previousSavedLeads\)/);
  assert.match(dashSrc, /actionLabel:\s*"Undo"/);
  assert.match(dashSrc, /onAction:\s*\(\)\s*=>\s*restoreDeletedLeads\(restoredIds\)/);
});

test("#16 XHR upload helper reports byte progress, cancels cleanly, and supports retry", async () => {
  const uploadPath = path.join(SITE_DIR, "lib/upload-with-progress.ts");
  const dashSrc = fs.readFileSync(path.join(SITE_DIR, "components/DashboardClient.tsx"), "utf8");
  const { startUploadWithProgress } = await import(pathToFileURL(uploadPath).href);

  // Verify DashboardClient renders % progress, Cancel, and Retry UI
  assert.match(dashSrc, /className="upload-progress-bar"/);
  assert.match(dashSrc, /Cancel upload/);
  assert.match(dashSrc, /Retry upload/);

  // Simulate XMLHttpRequest upload progress and completion
  const originalXhr = globalThis.XMLHttpRequest;
  try {
    class MockXhrSuccess {
      constructor() {
        this.upload = {};
        this.status = 200;
        this.responseText = JSON.stringify({ photoUrl: "data:image/webp;base64,ok" });
      }
      open() {}
      setRequestHeader() {}
      send() {
        this.upload.onprogress?.({ lengthComputable: true, loaded: 50, total: 100 });
        this.onload?.();
      }
      abort() {
        this.onabort?.();
      }
    }
    globalThis.XMLHttpRequest = MockXhrSuccess;
    const seen = [];
    const handle = startUploadWithProgress({
      url: "/api/profile",
      body: JSON.stringify({ photoUrl: "x" }),
      onProgress: (snap) => seen.push(snap.percent),
    });
    const res = await handle.promise;
    assert.equal(res.status, 200);
    assert.ok(seen.includes(50) && seen.includes(100));

    // Simulate user cancellation
    class MockXhrCancel extends MockXhrSuccess {
      send() {}
    }
    globalThis.XMLHttpRequest = MockXhrCancel;
    const cancelHandle = startUploadWithProgress({
      url: "/api/profile",
      body: JSON.stringify({ photoUrl: "x" }),
    });
    cancelHandle.abort();
    await assert.rejects(() => cancelHandle.promise, /Upload cancelled/);
  } finally {
    globalThis.XMLHttpRequest = originalXhr;
  }
});

test("#17 Network-aware prefetching skips saveData and 2g connections", async () => {
  const helperPath = path.join(SITE_DIR, "lib/smart-prefetch.ts");
  const { shouldPrefetchOnConnection, resolveNextPrefetchProp } = await import(
    pathToFileURL(helperPath).href
  );
  assert.equal(shouldPrefetchOnConnection({ saveData: true, effectiveType: "4g" }), false);
  assert.equal(resolveNextPrefetchProp({ saveData: true }), false);
  assert.equal(shouldPrefetchOnConnection({ saveData: false, effectiveType: "2g" }), false);
  assert.equal(shouldPrefetchOnConnection({ saveData: false, effectiveType: "slow-2g" }), false);
  assert.equal(shouldPrefetchOnConnection({ saveData: false, effectiveType: "4g" }), true);
  assert.equal(resolveNextPrefetchProp({ saveData: false, effectiveType: "4g" }), undefined);

  const infoSrc = fs.readFileSync(path.join(SITE_DIR, "components/pages/InfoPage.tsx"), "utf8");
  assert.match(infoSrc, /SmartLink/);
});

test("#18 DB index audit covers query plans and proves IXSCAN beats COLLSCAN", async () => {
  const scriptPath = path.join(SITE_DIR, "scripts/audit-db-indexes.mjs");
  const clientSrc = fs.readFileSync(path.join(SITE_DIR, "lib/mongo-client.js"), "utf8");
  const docPath = path.join(SITE_DIR, "docs/DB-INDEX-AUDIT.md");
  assert.ok(fs.existsSync(docPath), "DB index audit doc must exist");

  const { compareScanLatency, AUDITED_QUERY_PLANS } = await import(pathToFileURL(scriptPath).href);
  const bench = compareScanLatency();
  assert.equal(bench.unindexedCount, bench.matchedDocs);
  assert.ok(bench.ixscanDocsExamined < bench.collscanDocsExamined);
  assert.ok(AUDITED_QUERY_PLANS.length >= 6);
  assert.match(clientSrc, /saved_leads"\)\.createIndex\(\{ userId: 1, crmStage: 1 \}\)/);
});

test("#19 CDN assetPrefix, private no-store headers, and lazy bundle splitting are configured", () => {
  const nextCfg = fs.readFileSync(path.join(SITE_DIR, "next.config.ts"), "utf8");
  const pageSrc = fs.readFileSync(path.join(SITE_DIR, "components/pages/HomeClient.tsx"), "utf8");
  const dashSrc = fs.readFileSync(path.join(SITE_DIR, "components/DashboardClient.tsx"), "utf8");

  assert.match(nextCfg, /assetPrefix:\s*process\.env\.CDN_URL/);
  assert.match(nextCfg, /source:\s*"\/api\/:path\*"/);
  assert.match(nextCfg, /source:\s*"\/admin\/:path\*"/);
  assert.match(nextCfg, /private, no-store, max-age=0/);
  assert.match(pageSrc, /import \{ LandingHeroVisual \} from/);
  const heroSrc = fs.readFileSync(path.join(SITE_DIR, "components/pages/LandingHeroVisual.tsx"), "utf8");
  assert.doesNotMatch(heroSrc, /framer-motion|SageOrbCanvas|getBoundingClientRect/);
  assert.match(dashSrc, /const TeamManagementCard = dynamic\(/);
  assert.match(dashSrc, /const BillingGstinCard = dynamic\(/);
});

test("anonymous landing defers auth startup and keeps its resources accessible and lightweight", () => {
  const cssSrc = fs.readFileSync(path.join(SITE_DIR, "app/globals.css"), "utf8");
  const homeSrc = fs.readFileSync(path.join(SITE_DIR, "components/pages/HomeClient.tsx"), "utf8");
  const landingSrc = fs.readFileSync(path.join(SITE_DIR, "components/pages/LandingPage.tsx"), "utf8");
  const previewSrc = fs.readFileSync(path.join(SITE_DIR, "components/pages/LiveLeadPreview.tsx"), "utf8");
  const showcaseSrc = fs.readFileSync(path.join(SITE_DIR, "components/pages/AutoShowcase.tsx"), "utf8");
  const shareSrc = fs.readFileSync(path.join(SITE_DIR, "components/seo/ShareActions.tsx"), "utf8");

  assert.doesNotMatch(cssSrc, /fonts\.googleapis\.com/);
  assert.doesNotMatch(cssSrc, /"DM Mono"/);
  assert.match(cssSrc, /ui-monospace,monospace/);
  assert.match(homeSrc, /const hasSessionHint = document\.cookie/);
  assert.match(homeSrc, /if \(hasSessionHint\)\s*\{\s*startAuthListener\(\);/);
  assert.match(homeSrc, /if \(authOpen\) authListenerStarterRef\.current\?\.\(\)/);
  assert.match(homeSrc, /import\("firebase\/auth"\)/);
  assert.doesNotMatch(homeSrc, /^import (?!type\b)[^\n]*from ["']firebase\/auth["']/m);
  assert.match(homeSrc, /pendingVerificationRef\.current = false;\s*syncSessionUiHintCookie\(true\);\s*window\.location\.reload\(\)/);
  assert.doesNotMatch(landingSrc, /router\.prefetch|getBoundingClientRect/);
  assert.doesNotMatch(landingSrc, /IntersectionObserver|MutationObserver/);
  assert.match(cssSrc, /\.reveal\{opacity:1;transform:none;transition:none\}/);
  assert.doesNotMatch(previewSrc, /framer-motion|sonner|<Toaster/);
  assert.doesNotMatch(showcaseSrc, /setInterval/);
  assert.match(cssSrc, /\.showcase-progress span\{[^}]*transition:transform/);
  assert.match(homeSrc, /aria-label=\{`Visit \$\{profile\.label\} profile`\}/);
  assert.match(shareSrc, /aria-label="Share this page on LinkedIn"/);

  for (const color of ["#52556b", "#3f435a", "#64677d"]) {
    assert.ok(cssSrc.includes(color), `${color} must be applied to light-footer text`);
    assert.ok(contrastRatio(color, "#ffffff") >= 4.5, `${color} must meet WCAG AA in the light footer`);
  }
  assert.match(cssSrc, /\.landing-page \.aeo-answer-card \.panel-kicker\s*\{\s*color:\s*#4f40e8;/);
  assert.match(cssSrc, /\.landing-page \.aeo-answer-card p\s*\{\s*color:\s*#52556b;/);
  assert.ok(contrastRatio("#4f40e8", "#ffffff") >= 4.5);
  assert.ok(contrastRatio("#52556b", "#ffffff") >= 4.5);
  assert.match(cssSrc, /\.landing-page \.panel-kicker\s*\{[\s\S]*color:\s*#4f40e8;/);
  assert.match(cssSrc, /\.landing-page \.preview-heading em\s*\{[\s\S]*background:\s*#eef0ff;[\s\S]*color:\s*#4f40e8;/);
  assert.match(cssSrc, /\.landing-page \.preview-sidebar span\.active b\{color:inherit\}/);
  assert.match(cssSrc, /\[data-theme="dark"\] \.landing-page \.panel-kicker\s*\{\s*color:\s*#a5b4fc/);
  assert.ok(contrastRatio("#4f40e8", "#eef0ff") >= 4.5);
  assert.ok(contrastRatio("#a5b4fc", "#0e0f17") >= 4.5);
});
