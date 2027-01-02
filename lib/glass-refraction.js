"use strict";

const DEFAULT_GLASS_OPTIONS = Object.freeze({
  blur: 12,
  tint: 0.62,
  edge: 0.85,
  bend: 18,
  saturation: 180,
  bezelPx: 18,
});

const LIGHT_INK_HEX = "#17211d";
const DARK_INK_HEX = "#f1f5f9";
const LIGHT_TINT_RGB = Object.freeze([248, 251, 248]);
const DARK_TINT_RGB = Object.freeze([14, 23, 19]);

const MAX_DISP_CACHE = 48;
const displacementUrlCache = new Map();

function clampNumber(value, min, max, fallback) {
  const num = Number(value);
  if (!Number.isFinite(num)) return fallback;
  return Math.min(max, Math.max(min, num));
}

function srgbChannelToLinear(channel255) {
  const c = clampNumber(channel255, 0, 255, 0) / 255;
  return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

function rgbLuminance(rgb) {
  return (
    0.2126 * srgbChannelToLinear(rgb[0]) +
    0.7152 * srgbChannelToLinear(rgb[1]) +
    0.0722 * srgbChannelToLinear(rgb[2])
  );
}

function hexToRgb(hex) {
  const clean = String(hex || "").replace("#", "").trim();
  if (clean.length !== 6) return [0, 0, 0];
  return [
    parseInt(clean.slice(0, 2), 16),
    parseInt(clean.slice(2, 4), 16),
    parseInt(clean.slice(4, 6), 16),
  ];
}

function blendRgbOverBackdrop(tintRgb, alpha, backdropRgb) {
  const a = clampNumber(alpha, 0, 1, 0.64);
  return [
    tintRgb[0] * a + backdropRgb[0] * (1 - a),
    tintRgb[1] * a + backdropRgb[1] * (1 - a),
    tintRgb[2] * a + backdropRgb[2] * (1 - a),
  ];
}

function contrastRatioRgb(rgbA, rgbB) {
  const l1 = rgbLuminance(rgbA);
  const l2 = rgbLuminance(rgbB);
  const hi = Math.max(l1, l2);
  const lo = Math.min(l1, l2);
  return (hi + 0.05) / (lo + 0.05);
}

/**
 * Estimates worst-case contrast ratio for foreground text on glass tinted over an arbitrary backdrop color.
 */
function estimateGlassContrast(options = {}) {
  const tone = options.tone === "dark" ? "dark" : "light";
  const alpha = clampNumber(options.tintAlpha, 0, 1, DEFAULT_GLASS_OPTIONS.tint);
  const backdropRgb = Array.isArray(options.backdropRgb)
    ? options.backdropRgb
    : tone === "dark"
      ? [255, 255, 255]
      : [0, 0, 0];
  const tintRgb = tone === "dark" ? DARK_TINT_RGB : LIGHT_TINT_RGB;
  const fgRgb = hexToRgb(tone === "dark" ? DARK_INK_HEX : LIGHT_INK_HEX);
  const composite = blendRgbOverBackdrop(tintRgb, alpha, backdropRgb);
  return contrastRatioRgb(fgRgb, composite);
}

/**
 * Computes safe tinted CSS color before backdrop blur so text maintains >= 4.5:1 AA legibility.
 * When `enforceAccessibleFloor` is true (production default), low numeric tints are lifted cleanly to the
 * verified AA readability floor (~0.58 light / ~0.62 dark). Set `enforceAccessibleFloor: false` only
 * in dev diagnostics when inspecting raw alpha levels.
 */
function resolveGlassTintColor({
  tint = DEFAULT_GLASS_OPTIONS.tint,
  tone = "light",
  reducedTransparency = false,
  enforceAccessibleFloor = true,
} = {}) {
  if (reducedTransparency) {
    return tone === "dark" ? "rgb(18, 27, 24)" : "rgb(248, 251, 248)";
  }
  if (typeof tint === "string" && tint.trim()) {
    return tint.trim();
  }
  const minFloor = tone === "dark" ? 0.62 : 0.58;
  const requested = clampNumber(tint, 0, 0.96, DEFAULT_GLASS_OPTIONS.tint);
  const alpha = enforceAccessibleFloor ? Math.max(minFloor, requested) : requested;
  const [r, g, b] = tone === "dark" ? DARK_TINT_RGB : LIGHT_TINT_RGB;
  return `rgba(${r}, ${g}, ${b}, ${Number(alpha.toFixed(3))})`;
}

/**
 * Feature-detects Chromium SVG `url(#...)` support inside `backdrop-filter`.
 * Safari/WebKit and Firefox/Gecko render standard `backdrop-filter: blur(...)` cleanly,
 * whereas combining an unsupported `url(#...)` in Safari can invalidate the entire declaration.
 */
function supportsBackdropSvgFilter(env) {
  const globalSource = typeof globalThis !== "undefined" ? globalThis : {};
  const source = env || {};
  const hasExplicitCss = env && Object.prototype.hasOwnProperty.call(env, "CSS");
  const hasExplicitUa = env && Object.prototype.hasOwnProperty.call(env, "userAgent");
  const hasExplicitNav = env && Object.prototype.hasOwnProperty.call(env, "navigator");

  const win = source.window !== undefined ? source.window : globalSource;
  const cssObj = hasExplicitCss ? source.CSS : win?.CSS;
  const nav = hasExplicitNav ? source.navigator : win?.navigator;
  if (!cssObj || typeof cssObj.supports !== "function") {
    return false;
  }
  if (source.reducedTransparency) {
    return false;
  }
  if (!cssObj.supports("backdrop-filter", "url(#lg-test)") && !cssObj.supports("-webkit-backdrop-filter", "url(#lg-test)")) {
    return false;
  }
  const ua = String(hasExplicitUa ? source.userAgent || "" : nav?.userAgent || "");
  if (!ua) {
    return Boolean(source.isChromiumEngine || win?.chrome);
  }
  // iOS browsers all wrap WebKit without Chromium SVG backdrop refraction.
  if (/(iPad|iPhone|iPod|CriOS|FxiOS|EdgiOS)/i.test(ua)) {
    return false;
  }
  if (/Firefox\//i.test(ua) || (/Gecko\//i.test(ua) && !/like Gecko/i.test(ua))) {
    return false;
  }
  return /(Chrome|Chromium|Edg)\/\d+/i.test(ua);
}

/**
 * Computes signed-distance rounded-rectangle rim refraction vector at pixel `(px, py)`.
 * Outer `bezelPx` (15-20px) bends smoothly along the surface normal; interior >= `bezelPx` is strictly zero `(128, 128)`.
 */
function computeRimDisplacementSample(px, py, width, height, radius, bezelPx = DEFAULT_GLASS_OPTIONS.bezelPx) {
  const w = Math.max(2, Number(width) || 2);
  const h = Math.max(2, Number(height) || 2);
  const r = clampNumber(radius, 0, Math.min(w, h) / 2, 16);
  const bezel = clampNumber(bezelPx, 3, Math.max(3, Math.floor(Math.min(w, h) / 2)), DEFAULT_GLASS_OPTIONS.bezelPx);

  let inwardDist;
  let nx = 0;
  let ny = 0;

  const inLeft = px < r;
  const inRight = px > w - r;
  const inTop = py < r;
  const inBottom = py > h - r;

  if ((inLeft || inRight) && (inTop || inBottom)) {
    const cx = inLeft ? r : w - r;
    const cy = inTop ? r : h - r;
    const vx = px - cx;
    const vy = py - cy;
    const distFromCenter = Math.hypot(vx, vy);
    inwardDist = Math.max(0, r - distFromCenter);
    if (distFromCenter > 1e-4) {
      nx = vx / distFromCenter;
      ny = vy / distFromCenter;
    }
  } else {
    const dLeft = Math.max(0, px);
    const dRight = Math.max(0, w - px);
    const dTop = Math.max(0, py);
    const dBottom = Math.max(0, h - py);
    inwardDist = dLeft;
    nx = -1;
    ny = 0;

    if (dRight < inwardDist) {
      inwardDist = dRight;
      nx = 1;
      ny = 0;
    }
    if (dTop < inwardDist) {
      inwardDist = dTop;
      nx = 0;
      ny = -1;
    }
    if (dBottom < inwardDist) {
      inwardDist = dBottom;
      nx = 0;
      ny = 1;
    }
  }

  if (inwardDist >= bezel) {
    return {
      dx: 0,
      dy: 0,
      magnitude: 0,
      rByte: 128,
      gByte: 128,
      inwardDist,
    };
  }

  const normalizedEdge = clampNumber(1 - inwardDist / bezel, 0, 1, 0);
  // Smooth convex lens shoulder: zero slope at inner bezel boundary, strongest pull near perimeter.
  const magnitude = clampNumber(Math.pow(normalizedEdge, 1.85), 0, 1, 0);
  const dx = nx * magnitude;
  const dy = ny * magnitude;

  return {
    dx,
    dy,
    magnitude,
    rByte: clampNumber(Math.round(128 + dx * 127), 0, 255, 128),
    gByte: clampNumber(Math.round(128 + dy * 127), 0, 255, 128),
    inwardDist,
  };
}

/**
 * Generates and caches a pixel-aligned PNG displacement map data URL for the rounded-rectangle glass rim.
 */
function buildRoundedGlassDisplacementDataUrl(width, height, radius, bezelPx = DEFAULT_GLASS_OPTIONS.bezelPx) {
  if (typeof document === "undefined") return "";
  const w = Math.max(8, Math.round(Number(width) || 0));
  const h = Math.max(8, Math.round(Number(height) || 0));
  const effectiveR = Math.round(clampNumber(radius, 0, Math.min(w, h) / 2, 16));
  const effectiveBezel = Math.round(
    clampNumber(bezelPx, 4, Math.max(4, Math.floor(Math.min(w, h) / 2)), DEFAULT_GLASS_OPTIONS.bezelPx),
  );
  const cacheKey = `${w}x${h}:${effectiveR}:${effectiveBezel}`;
  if (displacementUrlCache.has(cacheKey)) {
    const cached = displacementUrlCache.get(cacheKey);
    displacementUrlCache.delete(cacheKey);
    displacementUrlCache.set(cacheKey, cached);
    return cached;
  }

  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d");
  if (!ctx) return "";

  const img = ctx.createImageData(w, h);
  const data = img.data;

  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) {
      const sample = computeRimDisplacementSample(x + 0.5, y + 0.5, w, h, effectiveR, effectiveBezel);
      const offset = (y * w + x) * 4;
      data[offset] = sample.rByte;
      data[offset + 1] = sample.gByte;
      data[offset + 2] = 128;
      data[offset + 3] = 255;
    }
  }

  ctx.putImageData(img, 0, 0);
  const url = canvas.toDataURL("image/png");
  if (displacementUrlCache.size >= MAX_DISP_CACHE) {
    const oldestKey = displacementUrlCache.keys().next().value;
    if (oldestKey) displacementUrlCache.delete(oldestKey);
  }
  displacementUrlCache.set(cacheKey, url);
  return url;
}

/**
 * Resolves exact cross-browser CSS custom properties + `backdrop-filter` declaration for `<GlassSurface>`.
 */
function resolveGlassSurfaceStyle({
  blur = DEFAULT_GLASS_OPTIONS.blur,
  tint = DEFAULT_GLASS_OPTIONS.tint,
  edge = DEFAULT_GLASS_OPTIONS.edge,
  bend = DEFAULT_GLASS_OPTIONS.bend,
  saturation = DEFAULT_GLASS_OPTIONS.saturation,
  tone = "light",
  filterId = "",
  refractionActive = false,
  reducedTransparency = false,
  enforceAccessibleFloor = true,
} = {}) {
  const blurPx = reducedTransparency ? 0 : Math.round(clampNumber(blur, 0, 40, DEFAULT_GLASS_OPTIONS.blur));
  const satPct = Math.round(clampNumber(saturation, 100, 240, DEFAULT_GLASS_OPTIONS.saturation));
  const edgeVal = reducedTransparency ? 0.35 : clampNumber(edge, 0, 1, DEFAULT_GLASS_OPTIONS.edge);
  const bendVal = reducedTransparency ? 0 : clampNumber(bend, 0, 36, DEFAULT_GLASS_OPTIONS.bend);
  const tintBg = resolveGlassTintColor({ tint, tone, reducedTransparency, enforceAccessibleFloor });

  const baseFilter = blurPx > 0 ? `blur(${blurPx}px) saturate(${satPct}%)` : `saturate(${satPct}%)`;
  const canRefract = Boolean(refractionActive && bendVal > 0 && filterId && !reducedTransparency);
  // Apply SVG rim displacement BEFORE CSS blur so crisp backdrop lines visibly refract in the outer 15-20px bezel
  // instead of being smeared into uniform fog prior to displacement.
  const backdropFilter = reducedTransparency
    ? "none"
    : canRefract
      ? `url(#${filterId}) ${baseFilter}`
      : baseFilter;

  const topLeftEdgeAlpha = Number((0.18 + edgeVal * (tone === "dark" ? 0.34 : 0.78)).toFixed(3));
  const midEdgeAlpha = Number((0.06 + edgeVal * (tone === "dark" ? 0.12 : 0.28)).toFixed(3));
  const bottomRightEdgeAlpha = Number((0.03 + edgeVal * (tone === "dark" ? 0.08 : 0.16)).toFixed(3));
  const topInsetAlpha = Number((edgeVal * (tone === "dark" ? 0.24 : 0.88)).toFixed(3));

  return {
    backdropFilter,
    WebkitBackdropFilter: backdropFilter,
    background: tintBg,
    "--gs-edge-tl": `rgba(255, 255, 255, ${topLeftEdgeAlpha})`,
    "--gs-edge-mid": `rgba(255, 255, 255, ${midEdgeAlpha})`,
    "--gs-edge-br": `rgba(255, 255, 255, ${bottomRightEdgeAlpha})`,
    "--gs-inset-top": `rgba(255, 255, 255, ${topInsetAlpha})`,
    "--gs-bend-scale": bendVal,
  };
}

const GLASS_SPRING_450 = Object.freeze({
  type: "spring",
  stiffness: 320,
  damping: 26,
  mass: 0.92,
});

/**
 * Computes velocity-proportional horizontal stretch capped strictly at +30% (1.30x)
 * alongside subtle volume-preserving vertical compression.
 */
function computePillVelocityStretch(velocityPxPerSec = 0) {
  const speed = Math.abs(Number(velocityPxPerSec) || 0);
  const extraStretch = Math.min(0.3, speed / 2600);
  const scaleX = Number((1 + extraStretch).toFixed(4));
  const scaleY = Number((1 / Math.sqrt(scaleX)).toFixed(4));
  return { scaleX, scaleY };
}

/**
 * Projects drag release point from pointer X and release velocity onto the nearest tab item.
 * Prevents jumping halfway through a direction reversal by weighting velocity smoothly within bounds.
 */
function projectPillDragTarget({ pointerX = 0, velocityPxPerSec = 0, itemRects = [] } = {}) {
  if (!Array.isArray(itemRects) || itemRects.length === 0) return null;
  const enabled = itemRects.filter((item) => item && !item.disabled);
  const pool = enabled.length > 0 ? enabled : itemRects;
  const first = pool[0];
  const last = pool[pool.length - 1];
  const minX = Number(first.left || 0);
  const maxX = Number(last.left || 0) + Number(last.width || 0);
  const vel = Math.abs(Number(velocityPxPerSec) || 0) < 350 ? 0 : Number(velocityPxPerSec) || 0;
  const projectedOffset = clampNumber(vel * 0.05, -52, 52);
  const projectedX = clampNumber((Number(pointerX) || 0) + projectedOffset, minX, maxX);

  let best = pool[0];
  let bestDist = Infinity;
  for (const item of pool) {
    const center = Number(item.left || 0) + Number(item.width || 0) / 2;
    const dist = Math.abs(projectedX - center);
    if (dist < bestDist) {
      bestDist = dist;
      best = item;
    }
  }
  return best;
}

/**
 * Computes viewport-aware `transformOrigin` for anchor-originated menus so popovers never clip off-screen.
 */
function computeMenuOriginFromRect(triggerRect, viewportHeight = 900, estimatedMenuHeight = 250) {
  if (!triggerRect) {
    return { placement: "bottom-end", transformOrigin: "top right" };
  }
  const bottom = Number(triggerRect.bottom || 0);
  const vpH = Math.max(320, Number(viewportHeight) || 900);
  const openUpward = vpH - bottom < estimatedMenuHeight && Number(triggerRect.top || 0) > estimatedMenuHeight;
  return openUpward
    ? { placement: "top-end", transformOrigin: "bottom right" }
    : { placement: "bottom-end", transformOrigin: "top right" };
}

/**
 * Apple-style nonlinear diminishing rubber-band pull past container edges.
 * Follows `(c * x * limit) / (limit + c * x)` symmetrically around 0.
 */
function applyRubberBandResistance(offsetPx = 0, limitPx = 110, coefficient = 0.55) {
  const raw = Number(offsetPx) || 0;
  if (raw === 0) return 0;
  const limit = Math.max(16, Number(limitPx) || 110);
  const c = clampNumber(coefficient, 0.1, 0.95, 0.55);
  const abs = Math.abs(raw);
  const resisted = (c * abs * limit) / (limit + c * abs);
  return Number((raw < 0 ? -resisted : resisted).toFixed(2));
}

/**
 * Projects horizontal flick release velocity onto the nearest card snap offset.
 * Soft flicks move one card; hard flicks advance multiple cards cleanly without landing mid-gap.
 */
function projectCarouselMomentumTarget({
  scrollLeft = 0,
  velocityPxPerSec = 0,
  snapPositions = [],
  timeConstantSec = 0.24,
} = {}) {
  if (!Array.isArray(snapPositions) || snapPositions.length === 0) {
    return Math.max(0, Number(scrollLeft) || 0);
  }
  const sorted = [...snapPositions].map((v) => Math.max(0, Number(v) || 0)).sort((a, b) => a - b);
  const current = Math.max(0, Number(scrollLeft) || 0);
  const v = Number(velocityPxPerSec) || 0;

  // Negative velocityPxPerSec means dragging finger left -> content scrolls right (+scrollLeft)
  const projected = clampNumber(
    current + v * clampNumber(timeConstantSec, 0.08, 0.5, 0.24),
    sorted[0],
    sorted[sorted.length - 1],
  );

  let best = sorted[0];
  let bestDist = Infinity;
  for (const pos of sorted) {
    const dist = Math.abs(projected - pos);
    if (dist < bestDist) {
      bestDist = dist;
      best = pos;
    }
  }
  return best;
}

function sanitizeSvgId(rawId) {
  return String(rawId || "glass").replace(/[^a-zA-Z0-9_-]/g, "");
}

module.exports = {
  DEFAULT_GLASS_OPTIONS,
  GLASS_SPRING_450,
  LIGHT_INK_HEX,
  DARK_INK_HEX,
  applyRubberBandResistance,
  buildRoundedGlassDisplacementDataUrl,
  computeMenuOriginFromRect,
  computePillVelocityStretch,
  computeRimDisplacementSample,
  contrastRatioRgb,
  estimateGlassContrast,
  projectCarouselMomentumTarget,
  projectPillDragTarget,
  resolveGlassSurfaceStyle,
  resolveGlassTintColor,
  sanitizeSvgId,
  supportsBackdropSvgFilter,
};
