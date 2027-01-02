"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");

const {
  DEFAULT_GLASS_OPTIONS,
  GLASS_SPRING_450,
  applyRubberBandResistance,
  computeMenuOriginFromRect,
  computePillVelocityStretch,
  computeRimDisplacementSample,
  estimateGlassContrast,
  projectCarouselMomentumTarget,
  projectPillDragTarget,
  resolveGlassSurfaceStyle,
  sanitizeSvgId,
  supportsBackdropSvgFilter,
} = require("../lib/glass-refraction");

const ROOT = path.resolve(__dirname, "..");

test("rim displacement bends outer 15-20px bezel and stays zero in center", () => {
  const width = 260;
  const height = 84;
  const radius = 20;

  // Interior center point (>= 18px inside all sides) must have exact zero displacement
  const center = computeRimDisplacementSample(width / 2, height / 2, width, height, radius, 18);
  assert.equal(center.magnitude, 0);
  assert.equal(center.dx, 0);
  assert.equal(center.dy, 0);
  assert.equal(center.rByte, 128);
  assert.equal(center.gByte, 128);

  // Just inside the 18px boundary at x=19, y=height/2 must still be zero
  const innerClean = computeRimDisplacementSample(19, height / 2, width, height, radius, 18);
  assert.equal(innerClean.rByte, 128);
  assert.equal(innerClean.gByte, 128);

  // Outer left bezel (2px from edge) bends strongly toward -X
  const outerLeft = computeRimDisplacementSample(2, height / 2, width, height, radius, 18);
  assert.ok(outerLeft.magnitude > 0.7, `Expected strong outer bend, got ${outerLeft.magnitude}`);
  assert.ok(outerLeft.rByte < 45, `Expected rByte shifted < 45 for left rim, got ${outerLeft.rByte}`);
  assert.equal(outerLeft.gByte, 128);

  // Outer top bezel (3px from top edge) bends strongly toward -Y
  const outerTop = computeRimDisplacementSample(width / 2, 3, width, height, radius, 18);
  assert.ok(outerTop.magnitude > 0.65);
  assert.equal(outerTop.rByte, 128);
  assert.ok(outerTop.gByte < 50);

  // Top-left rounded corner blends radially along diagonal
  const corner = computeRimDisplacementSample(4, 4, width, height, radius, 18);
  assert.ok(corner.dx < 0 && corner.dy < 0);
  assert.ok(corner.rByte < 90 && corner.gByte < 90);
});

test("supportsBackdropSvgFilter enables SVG refraction on Chromium only and protects Safari/Firefox/iOS fallbacks", () => {
  const mockCss = { supports: (prop, val) => prop.includes("backdrop-filter") && val.includes("url") };

  assert.equal(
    supportsBackdropSvgFilter({
      CSS: mockCss,
      userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
    }),
    true,
  );

  assert.equal(
    supportsBackdropSvgFilter({
      CSS: mockCss,
      userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0",
    }),
    true,
  );

  // Desktop Safari, Firefox, and iOS browsers must fall back cleanly without url(#...)
  for (const ua of [
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 14_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15",
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 14.7; rv:133.0) Gecko/20100101 Firefox/133.0",
    "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/131.0.6778.73 Mobile/15E148 Safari/604.1",
  ]) {
    assert.equal(supportsBackdropSvgFilter({ CSS: mockCss, userAgent: ua }), false, `Should disable SVG backdrop url for ${ua}`);
  }

  assert.equal(
    supportsBackdropSvgFilter({
      CSS: mockCss,
      userAgent: "Mozilla/5.0 Chrome/131.0.0.0 Safari/537.36",
      reducedTransparency: true,
    }),
    false,
  );
  // Partial option bag `{ reducedTransparency: false }` must read global CSS/navigator instead of returning false.
  const prevCss = globalThis.CSS;
  const prevNav = globalThis.navigator;
  try {
    Object.defineProperty(globalThis, "CSS", { value: mockCss, configurable: true });
    Object.defineProperty(globalThis, "navigator", {
      value: { userAgent: "Mozilla/5.0 Chrome/131.0.0.0 Safari/537.36" },
      configurable: true,
    });
    assert.equal(supportsBackdropSvgFilter({ reducedTransparency: false }), true);
    assert.equal(supportsBackdropSvgFilter({ reducedTransparency: true }), false);
  } finally {
    if (prevCss === undefined) delete globalThis.CSS;
    else Object.defineProperty(globalThis, "CSS", { value: prevCss, configurable: true });
    if (prevNav === undefined) delete globalThis.navigator;
    else Object.defineProperty(globalThis, "navigator", { value: prevNav, configurable: true });
  }
  assert.equal(supportsBackdropSvgFilter({ CSS: undefined }), false);
});

test("resolveGlassSurfaceStyle enforces >= 4.5:1 AA contrast, directional top-left edge, and fallback separation", () => {
  const lightMinContrast = estimateGlassContrast({
    tone: "light",
    tintAlpha: DEFAULT_GLASS_OPTIONS.tint,
    backdropRgb: [0, 0, 0],
  });
  const darkMinContrast = estimateGlassContrast({
    tone: "dark",
    tintAlpha: DEFAULT_GLASS_OPTIONS.tint,
    backdropRgb: [255, 255, 255],
  });
  assert.ok(lightMinContrast >= 4.5, `Light glass worst-case contrast ${lightMinContrast} must meet >= 4.5:1`);
  assert.ok(darkMinContrast >= 4.5, `Dark glass worst-case contrast ${darkMinContrast} must meet >= 4.5:1`);

  const refractStyle = resolveGlassSurfaceStyle({
    blur: 18,
    tint: 0.64,
    edge: 0.9,
    bend: 16,
    tone: "light",
    filterId: "lg-glass-refract-r1",
    refractionActive: true,
  });
  assert.match(String(refractStyle.backdropFilter), /^url\(#lg-glass-refract-r1\)\s+blur\(18px\)/);

  const fallbackStyle = resolveGlassSurfaceStyle({
    blur: 18,
    tint: 0.64,
    edge: 0.9,
    bend: 16,
    tone: "light",
    filterId: "lg-glass-refract-r1",
    refractionActive: false,
  });
  assert.doesNotMatch(String(fallbackStyle.backdropFilter), /url\(/);
  assert.equal(fallbackStyle.backdropFilter, "blur(18px) saturate(180%)");

  const reducedStyle = resolveGlassSurfaceStyle({
    reducedTransparency: true,
    tone: "dark",
  });
  assert.equal(reducedStyle.backdropFilter, "none");
  assert.equal(reducedStyle.background, "rgb(18, 27, 24)");
  assert.equal(sanitizeSvgId(":r12ab:"), "r12ab");
});

test("GlassSurface component and dev-only 3-background lab follow Chromium chromatic split & production isolation rules", () => {
  const glassSrc = fs.readFileSync(path.join(ROOT, "components/GlassSurface.tsx"), "utf8");
  const cssSrc = fs.readFileSync(path.join(ROOT, "app/globals.css"), "utf8");
  const labRouteSrc = fs.readFileSync(path.join(ROOT, "app/dev/glass-lab/page.tsx"), "utf8");
  const homeClientSrc = fs.readFileSync(path.join(ROOT, "components/pages/HomeClient.tsx"), "utf8");
  const dashClientSrc = fs.readFileSync(path.join(ROOT, "components/DashboardClient.tsx"), "utf8");

  // Single shared component exposes blur, tint, edge, bend & chromatic RGB channel separation
  // Confirm Chromium objectBoundingBox filter coordinates so Skia executes backdrop-filter: url(#...)
  assert.match(glassSrc, /x="0%"\s+y="0%"\s+width="100%"\s+height="100%"/);
  assert.doesNotMatch(glassSrc, /filterUnits="userSpaceOnUse"/);
  assert.match(glassSrc, /blur = DEFAULT_GLASS_OPTIONS\.blur/);
  assert.match(glassSrc, /tint = DEFAULT_GLASS_OPTIONS\.tint/);
  assert.match(glassSrc, /edge = DEFAULT_GLASS_OPTIONS\.edge/);
  assert.match(glassSrc, /bend = DEFAULT_GLASS_OPTIONS\.bend/);
  assert.match(glassSrc, /feDisplacementMap[\s\S]*scale=\{bendRedScale\}[\s\S]*feDisplacementMap[\s\S]*scale=\{bendGreenScale\}[\s\S]*feDisplacementMap[\s\S]*scale=\{bendBlueScale\}/);
  assert.match(glassSrc, /prefers-reduced-transparency: reduce/);
  assert.match(glassSrc, /prefers-reduced-motion: reduce/);

  // CSS handles top-left specular edge and reduced-transparency solid fallback without animating blur
  assert.match(cssSrc, /\.lg-glass::before\s*\{[\s\S]*135deg/);
  assert.match(cssSrc, /@media\s*\(prefers-reduced-transparency:\s*reduce\)[\s\S]*\.lg-glass/);

  // Lab route is strictly dev-only and excluded from public routes
  assert.match(labRouteSrc, /NODE_ENV === "production"[\s\S]*notFound\(\)/);
  assert.match(labRouteSrc, /index:\s*false[\s\S]*follow:\s*false/);
  assert.doesNotMatch(homeClientSrc, /GlassLabShowcase|glass-lab/);
  assert.doesNotMatch(dashClientSrc, /GlassLabShowcase|glass-lab/);
});

test("Step 2 pill physics cap velocity stretch at 30%, project release target cleanly, and pick viewport-safe menu origins", () => {
  assert.equal(GLASS_SPRING_450.type, "spring");
  assert.ok(GLASS_SPRING_450.stiffness >= 280 && GLASS_SPRING_450.damping >= 20);

  const rest = computePillVelocityStretch(0);
  assert.equal(rest.scaleX, 1);
  assert.equal(rest.scaleY, 1);

  const fast = computePillVelocityStretch(9500);
  assert.equal(fast.scaleX, 1.3, "Horizontal pill stretch must never exceed 30%");
  assert.ok(fast.scaleY < 1 && fast.scaleY > 0.85, "Vertical squash preserves optical pill volume");

  const tabs = [
    { id: "Overview", left: 4, width: 92 },
    { id: "Find leads", left: 100, width: 98 },
    { id: "Saved leads", left: 202, width: 108 },
    { id: "Disabled", left: 314, width: 90, disabled: true },
  ];
  assert.equal(
    projectPillDragTarget({ pointerX: 150, velocityPxPerSec: 0, itemRects: tabs })?.id,
    "Find leads",
  );
  // Flick right from right edge of Find leads lands on Saved leads without jumping to disabled tab
  assert.equal(
    projectPillDragTarget({ pointerX: 190, velocityPxPerSec: 1200, itemRects: tabs })?.id,
    "Saved leads",
  );
  // Mid-drag reversal (velocity 0 back near Overview) returns cleanly to Overview without jumping
  assert.equal(
    projectPillDragTarget({ pointerX: 60, velocityPxPerSec: 0, itemRects: tabs })?.id,
    "Overview",
  );

  // Origin-aware popover flips upward only when near bottom of viewport
  assert.deepEqual(computeMenuOriginFromRect({ top: 180, bottom: 216 }, 840, 260), {
    placement: "bottom-end",
    transformOrigin: "top right",
  });
  assert.deepEqual(computeMenuOriginFromRect({ top: 710, bottom: 746 }, 840, 260), {
    placement: "top-end",
    transformOrigin: "bottom right",
  });
});

test("Step 2 components wire ProgressiveBlur, SearchExpand, LiquidGlassPill, SpecularTracking, OriginMenu, and IslandMorph", () => {
  const dashSrc = fs.readFileSync(path.join(ROOT, "components/DashboardClient.tsx"), "utf8");
  const pillSrc = fs.readFileSync(path.join(ROOT, "components/LiquidGlassPillBar.tsx"), "utf8");
  const searchSrc = fs.readFileSync(path.join(ROOT, "components/ExpandableSearchDock.tsx"), "utf8");
  const blurSrc = fs.readFileSync(path.join(ROOT, "components/ProgressiveBlurBackdrop.tsx"), "utf8");
  const menuSrc = fs.readFileSync(path.join(ROOT, "components/OriginMenuPopover.tsx"), "utf8");
  const feedbackSrc = fs.readFileSync(path.join(ROOT, "components/ActionFeedback.tsx"), "utf8");
  const toastSrc = fs.readFileSync(path.join(ROOT, "components/ToastViewport.tsx"), "utf8");

  assert.match(dashSrc, /<ProgressiveBlurBackdrop/);
  assert.match(dashSrc, /<LiquidGlassPillBar/);
  assert.match(dashSrc, /<ExpandableSearchDock/);
  assert.match(dashSrc, /<OriginMenuPopover/);
  assert.match(dashSrc, /getLastErrorToastAt/);

  assert.match(pillSrc, /scale\(1\.09\)/);
  assert.match(pillSrc, /setPointerCapture/);
  assert.match(searchSrc, /input\.focus/);
  assert.match(searchSrc, /Escape/);
  assert.match(searchSrc, /scrollTo\(\{\s*top:\s*targetY/);
  assert.match(blurSrc, /layers = 5/);
  assert.match(blurSrc, /maskImage:/);
  assert.match(menuSrc, /transformOrigin:\s*placementMeta\.transformOrigin/);
  assert.match(feedbackSrc, /ActionFeedback/);
  assert.match(toastSrc, /getLastErrorToastAt/);
});

test("Step 3 momentum projection, rubber-band resistance, destructive-only HoldToConfirm, and ToggleSquash", () => {
  // 1. Rubber-band resistance diminishes nonlinearly and stays bounded below limitPx
  const smallPull = applyRubberBandResistance(20, 100, 0.55);
  const hugePull = applyRubberBandResistance(5000, 100, 0.55);
  assert.ok(smallPull > 0 && smallPull < 20);
  assert.ok(hugePull > 90 && hugePull < 100, `Rubber-band pull ${hugePull} must stay bounded < 100`);
  assert.equal(applyRubberBandResistance(-50, 100, 0.55), -applyRubberBandResistance(50, 100, 0.55));

  // 2. Carousel momentum projection: soft flick advances 1 card, hard flick advances multiple, always lands on snap
  const snaps = [0, 300, 600, 900];
  assert.equal(
    projectCarouselMomentumTarget({ scrollLeft: 100, velocityPxPerSec: 800, snapPositions: snaps }),
    300,
  );
  assert.equal(
    projectCarouselMomentumTarget({ scrollLeft: 50, velocityPxPerSec: 3200, snapPositions: snaps }),
    900,
  );
  assert.equal(
    projectCarouselMomentumTarget({ scrollLeft: 700, velocityPxPerSec: -2000, snapPositions: snaps }),
    300,
  );

  // 3. Component & guardrail checks: destructive-only HoldToConfirm, ManualUpiPanel normal click untouched
  const dashSrc = fs.readFileSync(path.join(ROOT, "components/DashboardClient.tsx"), "utf8");
  const teamSrc = fs.readFileSync(path.join(ROOT, "components/dashboard/TeamAndBillingPanels.tsx"), "utf8");
  const upiSrc = fs.readFileSync(path.join(ROOT, "components/dashboard/ManualUpiPanel.tsx"), "utf8");
  const crmSrc = fs.readFileSync(path.join(ROOT, "components/dashboard/LeadCrmModal.tsx"), "utf8");
  const holdSrc = fs.readFileSync(path.join(ROOT, "components/HoldToConfirmButton.tsx"), "utf8");
  const rollingSrc = fs.readFileSync(path.join(ROOT, "components/RollingNumber.tsx"), "utf8");
  const cssSrc = fs.readFileSync(path.join(ROOT, "app/globals.css"), "utf8");

  assert.match(dashSrc, /<HoldToConfirmButton[\s\S]*Delete lead/);
  assert.match(dashSrc, /<RollingNumber[\s\S]*value=\{balance\}/);
  assert.match(teamSrc, /<HoldToConfirmButton[\s\S]*Revoke/);
  assert.match(teamSrc, /<HoldToConfirmButton[\s\S]*Cancel Autopay/);
  assert.match(teamSrc, /<MomentumCardDeck/);
  assert.match(teamSrc, /<RollingNumber[\s\S]*value=\{plan\.priceInr\}/);
  assert.doesNotMatch(upiSrc, /HoldToConfirmButton/);
  assert.match(crmSrc, /<RubberBandSheet/);

  assert.match(holdSrc, /setPointerCapture/);
  assert.match(holdSrc, /keyboardArmed/);
  assert.match(rollingSrc, /tabular-nums|lg-rolling-number/);
  assert.match(cssSrc, /@keyframes lg-toggle-squash-on/);
  assert.match(cssSrc, /scroll-snap-type:\s*x mandatory/);
});

test("Step 4 Landing integrates ProgressiveBlur, LiquidGlassPill links, Hero specular cards & SampleLeads MomentumDeck", () => {
  const homeSrc = fs.readFileSync(path.join(ROOT, "components/pages/HomeClient.tsx"), "utf8");
  const heroSrc = fs.readFileSync(path.join(ROOT, "components/pages/LandingHeroVisual.tsx"), "utf8");
  const sampleSrc = fs.readFileSync(path.join(ROOT, "components/pages/SampleLeadsPreview.tsx"), "utf8");
  const pillSrc = fs.readFileSync(path.join(ROOT, "components/LiquidGlassPillBar.tsx"), "utf8");
  const cssSrc = fs.readFileSync(path.join(ROOT, "app/globals.css"), "utf8");

  assert.match(homeSrc, /<ProgressiveBlurBackdrop/);
  assert.match(homeSrc, /className="top-nav lg-landing-top-nav"/);
  assert.match(homeSrc, /<LiquidGlassPillBar[\s\S]*className="nav-links"[\s\S]*href:\s*"\/leads"[\s\S]*href:\s*"\/tools"/);
  assert.match(pillSrc, /<SmartLink/);

  assert.match(heroSrc, /<GlassSurface[\s\S]*specularTracking[\s\S]*card-top/);
  assert.match(heroSrc, /<GlassSurface[\s\S]*specularTracking[\s\S]*card-bottom/);
  assert.doesNotMatch(heroSrc, /framer-motion|SageOrbCanvas|getBoundingClientRect/);

  assert.match(sampleSrc, /<LiquidGlassPillBar[\s\S]*className="sample-preview-tabs"/);
  assert.match(sampleSrc, /<MomentumCardDeck[\s\S]*sample-preview-grid/);
  assert.match(cssSrc, /\.lg-glass\.float-card\s*\{\s*position:\s*absolute;/);
  assert.match(cssSrc, /\.sample-preview-grid\.lg-momentum-deck\.is-carousel/);
});
