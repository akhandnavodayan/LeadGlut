"use client";

import { useEffect, useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import {
  Bell,
  BookmarkCheck,
  Compass,
  CreditCard,
  Crown,
  Database,
  Home,
  IndianRupee,
  QrCode,
  Search,
  Settings,
  Sparkles,
  TrendingUp,
  Users,
  Wallet,
} from "lucide-react";
import { BrandMark, Logo } from "./BrandGlyphs";
import { OverviewAnalyticsSection } from "./dashboard/OverviewAnalyticsSection";
import { ButtonToProgress } from "./ButtonToProgress";
import { GlassSurface, type GlassEngineMode } from "./GlassSurface";
import { ProgressiveBlurBackdrop } from "./ProgressiveBlurBackdrop";
import { LiquidGlassPillBar } from "./LiquidGlassPillBar";
import { LiquidHeartButton } from "./LiquidHeartButton";
import { StackRecedeBackdrop, StackRecedeStage, useDelayedSkeleton } from "./MotionFeel";
import { ExpandableSearchDock } from "./ExpandableSearchDock";
import { OriginMenuPopover } from "./OriginMenuPopover";
import { ActionFeedback } from "./ActionFeedback";
import { HoldToConfirmButton } from "./HoldToConfirmButton";
import { MomentumCardDeck } from "./MomentumCardDeck";
import { RollingNumber } from "./RollingNumber";
import { RubberBandSheet } from "./RubberBandSheet";
import { pushAppToast } from "./ToastViewport";
import {
  DEFAULT_GLASS_OPTIONS,
  estimateGlassContrast,
  supportsBackdropSvgFilter,
} from "../lib/glass-refraction";
import {
  FEEL_EASE_CROSSFADE,
  SKELETON_CROSSFADE_S,
  resolveCardStaggerDelay,
} from "../lib/motion-feel";

function BrightSceneBackdrop() {
  return (
    <svg
      aria-hidden="true"
      className="glass-lab-stage-bg"
      viewBox="0 0 420 380"
      preserveAspectRatio="xMidYMid slice"
    >
      <defs>
        <linearGradient id="labBrightSky" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stopColor="#fef3c7" />
          <stop offset="48%" stopColor="#bae6fd" />
          <stop offset="100%" stopColor="#bbf7d0" />
        </linearGradient>
        <linearGradient id="labBrightHill" x1="0" y1="0" x2="0.8" y2="1">
          <stop offset="0%" stopColor="#16a34a" />
          <stop offset="100%" stopColor="#0f766e" />
        </linearGradient>
      </defs>
      <rect width="420" height="380" fill="url(#labBrightSky)" />
      <circle cx="325" cy="78" r="54" fill="#fb923c" />
      <circle cx="325" cy="78" r="36" fill="#fde047" />
      <path d="M-20 265 Q 110 150 230 235 T 440 200 L 440 380 L -20 380 Z" fill="url(#labBrightHill)" />
      <path d="M-20 315 Q 150 220 290 295 T 440 270 L 440 380 L -20 380 Z" fill="#f97316" opacity="0.82" />
      {/* High-frequency diagonal stripes & bold lines crossing the outer 18px glass rim */}
      <g stroke="#0f172a" strokeOpacity="0.45" strokeWidth="3">
        <line x1="0" y1="44" x2="420" y2="164" />
        <line x1="0" y1="92" x2="420" y2="212" />
        <line x1="0" y1="140" x2="420" y2="260" />
        <line x1="0" y1="188" x2="420" y2="308" />
        <line x1="40" y1="0" x2="40" y2="380" stroke="#ef4444" strokeOpacity="0.55" />
        <line x1="378" y1="0" x2="378" y2="380" stroke="#2563eb" strokeOpacity="0.55" />
      </g>
      <text x="18" y="348" fill="#ffffff" fontSize="34" fontWeight="800" opacity="0.9">
        SUNLIGHT SCENE
      </text>
    </svg>
  );
}

function DarkSceneBackdrop() {
  return (
    <svg
      aria-hidden="true"
      className="glass-lab-stage-bg"
      viewBox="0 0 420 380"
      preserveAspectRatio="xMidYMid slice"
    >
      <defs>
        <radialGradient id="labDarkGlowA" cx="0.25" cy="0.3" r="0.6">
          <stop offset="0%" stopColor="#22c55e" stopOpacity="0.85" />
          <stop offset="100%" stopColor="#091110" stopOpacity="0" />
        </radialGradient>
        <radialGradient id="labDarkGlowB" cx="0.82" cy="0.72" r="0.55">
          <stop offset="0%" stopColor="#38bdf8" stopOpacity="0.8" />
          <stop offset="100%" stopColor="#091110" stopOpacity="0" />
        </radialGradient>
      </defs>
      <rect width="420" height="380" fill="#070d0c" />
      <rect width="420" height="380" fill="url(#labDarkGlowA)" />
      <rect width="420" height="380" fill="url(#labDarkGlowB)" />
      <circle cx="96" cy="96" r="46" fill="#f43f5e" opacity="0.86" />
      <circle cx="315" cy="245" r="56" fill="#a855f7" opacity="0.78" />
      <circle cx="240" cy="128" r="28" fill="#facc15" opacity="0.9" />
      <g stroke="#34d399" strokeOpacity="0.5" strokeWidth="2.5">
        <line x1="0" y1="68" x2="420" y2="188" />
        <line x1="0" y1="126" x2="420" y2="246" />
        <line x1="0" y1="184" x2="420" y2="304" />
        <line x1="36" y1="0" x2="36" y2="380" stroke="#f8fafc" strokeOpacity="0.38" />
        <line x1="382" y1="0" x2="382" y2="380" stroke="#fb7185" strokeOpacity="0.45" />
      </g>
      <text x="18" y="348" fill="#e2e8f0" fontSize="34" fontWeight="800" opacity="0.85">
        NIGHT NEON SCENE
      </text>
    </svg>
  );
}

export function GlassLabShowcase() {
  const [blur, setBlur] = useState(DEFAULT_GLASS_OPTIONS.blur);
  const [tint, setTint] = useState(DEFAULT_GLASS_OPTIONS.tint);
  const [edge, setEdge] = useState(DEFAULT_GLASS_OPTIONS.edge);
  const [bend, setBend] = useState(DEFAULT_GLASS_OPTIONS.bend);
  const [engineMode, setEngineMode] = useState<GlassEngineMode>("auto");
  const [nativeSupport, setNativeSupport] = useState(false);
  const [labTab, setLabTab] = useState("Saved leads");
  const [labFilter, setLabFilter] = useState("all");
  const [labQuery, setLabQuery] = useState("");
  const [menuOpen, setMenuOpen] = useState(false);
  const [menuAnchor, setMenuAnchor] = useState<HTMLElement | null>(null);
  const [islandState, setIslandState] = useState<"idle" | "loading" | "success" | "error">("idle");
  const [labTheme, setLabTheme] = useState<"light" | "dark">("light");
  const [labToggle, setLabToggle] = useState(true);
  const [labBalance, setLabBalance] = useState(870);
  const [revokeCount, setRevokeCount] = useState(0);
  const [heartLiked, setHeartLiked] = useState(false);
  const [heartFailNext, setHeartFailNext] = useState(false);
  const [progressCalls, setProgressCalls] = useState(0);
  const [progressFailNext, setProgressFailNext] = useState(false);
  const [sheetOpen, setSheetOpen] = useState(false);
  const [skelLoading, setSkelLoading] = useState(false);
  const [skelPhaseLabel, setSkelPhaseLabel] = useState("idle");
  const showDelayedSkel = useDelayedSkeleton(skelLoading, 200);

  const simulateSkeletonLoad = (ms: number) => {
    setSkelLoading(true);
    setSkelPhaseLabel(ms < 200 ? "fast-loading" : "slow-loading");
    window.setTimeout(() => {
      setSkelLoading(false);
      setSkelPhaseLabel("loaded");
    }, ms);
  };

  const handleLabHeartToggle = async () => {
    const next = !heartLiked;
    setHeartLiked(next);
    await new Promise((r) => window.setTimeout(r, 120));
    if (heartFailNext) {
      setHeartLiked(!next);
      pushAppToast({ type: "error", message: "Favorite failed — reverted." });
    }
  };

  useEffect(() => {
    setNativeSupport(supportsBackdropSvgFilter());
    setLabTheme(document.documentElement.getAttribute("data-theme") === "dark" ? "dark" : "light");
  }, []);

  const toggleLabTheme = () => {
    const next = labTheme === "dark" ? "light" : "dark";
    setLabTheme(next);
    document.documentElement.setAttribute("data-theme", next);
  };

  const runIslandDemo = (outcome: "success" | "error") => {
    setIslandState("loading");
    window.setTimeout(() => {
      setIslandState(outcome);
      if (outcome === "success") {
        pushAppToast({ type: "success", message: "Server confirmed save." });
      } else {
        pushAppToast({ type: "error", message: "Server rejected action." });
      }
      window.setTimeout(() => setIslandState("idle"), 1400);
    }, 450);
  };

  const lightWorstContrast = estimateGlassContrast({
    tone: "light",
    tintAlpha: Math.max(0.58, tint),
    backdropRgb: [0, 0, 0],
  });
  const darkWorstContrast = estimateGlassContrast({
    tone: "dark",
    tintAlpha: Math.max(0.62, tint),
    backdropRgb: [255, 255, 255],
  });

  return (
    <>
    <StackRecedeStage active={sheetOpen}>
    <main id="main-content" className="glass-lab-shell">
      <header className="glass-lab-header">
        <div>
          <span className="panel-kicker">Dev-only component verification harness</span>
          <h1>GlassSurface &amp; Refraction Lab</h1>
          <p>
            Isolated 3-background harness verifying blur, tint, 1px top-left edge, Chromium outer-rim bend, and fallbacks.
          </p>
        </div>
        <div className="glass-lab-telemetry">
          <span className="glass-lab-chip">
            Browser: {nativeSupport ? "Chromium SVG Refract" : "Standard Blur Fallback"}
          </span>
          <span className="glass-lab-chip">
            Light AA floor: {lightWorstContrast.toFixed(2)}:1
          </span>
          <span className="glass-lab-chip">
            Dark AA floor: {darkWorstContrast.toFixed(2)}:1
          </span>
        </div>
      </header>

      <section className="glass-lab-controls" aria-label="Glass surface parameters">
        <label className="glass-lab-control">
          <span className="glass-lab-control-head">
            <span>Blur</span>
            <span>{blur}px</span>
          </span>
          <input
            type="range"
            min={0}
            max={32}
            step={1}
            value={blur}
            onChange={(e) => setBlur(Number(e.target.value))}
          />
        </label>

        <label className="glass-lab-control">
          <span className="glass-lab-control-head">
            <span>Tint opacity</span>
            <span>{tint.toFixed(2)}</span>
          </span>
          <input
            type="range"
            min={0.55}
            max={0.92}
            step={0.02}
            value={tint}
            onChange={(e) => setTint(Number(e.target.value))}
          />
        </label>

        <label className="glass-lab-control">
          <span className="glass-lab-control-head">
            <span>Specular edge</span>
            <span>{edge.toFixed(2)}</span>
          </span>
          <input
            type="range"
            min={0}
            max={1}
            step={0.05}
            value={edge}
            onChange={(e) => setEdge(Number(e.target.value))}
          />
        </label>

        <label className="glass-lab-control">
          <span className="glass-lab-control-head">
            <span>Rim bend</span>
            <span>{bend}px</span>
          </span>
          <input
            type="range"
            min={0}
            max={32}
            step={1}
            value={bend}
            onChange={(e) => setBend(Number(e.target.value))}
          />
        </label>

        <label className="glass-lab-control">
          <span>Engine simulation</span>
          <select
            value={engineMode}
            onChange={(e) => setEngineMode(e.target.value as GlassEngineMode)}
          >
            <option value="auto">Auto (live browser check)</option>
            <option value="chromium-refract">Chromium SVG feDisplacementMap</option>
            <option value="standard-blur">Safari / Firefox Blur Fallback</option>
            <option value="reduced-transparency">Reduced Transparency Solid</option>
          </select>
        </label>
      </section>

      <section className="glass-lab-grid" aria-label="Three-background contrast and refraction tests">
        <article className="glass-lab-scene-card">
          <div className="glass-lab-stage">
            <BrightSceneBackdrop />
            <GlassSurface
              className="glass-lab-pill-demo"
              blur={blur}
              tint={tint}
              edge={edge}
              bend={bend}
              borderRadius={999}
              tone="light"
              engineMode={engineMode}
              data-testid="glass-demo-bright-pill"
            >
              <span>LeadGlut Floating Bar</span>
              <span>₹1/lead</span>
            </GlassSurface>
            <GlassSurface
              className="glass-lab-surface-demo"
              blur={blur}
              tint={tint}
              edge={edge}
              bend={bend}
              borderRadius={20}
              tone="light"
              engineMode={engineMode}
              data-testid="glass-demo-bright-card"
            >
              <h2>Bright Photo Scene</h2>
              <p>
                Sharp center copy stays un-warped while the outer 18px rim bends crossing stripes with subtle R/B channel shift.
              </p>
            </GlassSurface>
          </div>
          <div className="glass-lab-scene-meta">
            <strong>1. Bright high-detail backdrop</strong>
            <span>Light ink contrast &gt;= 4.5:1</span>
          </div>
        </article>

        <article className="glass-lab-scene-card">
          <div className="glass-lab-stage">
            <DarkSceneBackdrop />
            <GlassSurface
              className="glass-lab-pill-demo"
              blur={blur}
              tint={tint}
              edge={edge}
              bend={bend}
              borderRadius={999}
              tone="dark"
              engineMode={engineMode}
              data-testid="glass-demo-dark-pill"
            >
              <span>Saved leads · 329</span>
              <span>Active</span>
            </GlassSurface>
            <GlassSurface
              className="glass-lab-surface-demo"
              blur={blur}
              tint={tint}
              edge={edge}
              bend={bend}
              borderRadius={20}
              tone="dark"
              engineMode={engineMode}
              data-testid="glass-demo-dark-card"
            >
              <h2>Dark Neon Scene</h2>
              <p>
                Top-left 1px highlight separates dark glass cleanly while neon highlights refract softly into the perimeter edge.
              </p>
            </GlassSurface>
          </div>
          <div className="glass-lab-scene-meta">
            <strong>2. Dark vibrant backdrop</strong>
            <span>Dark mode tint + specular rim</span>
          </div>
        </article>

        <article className="glass-lab-scene-card">
          <div className="glass-lab-stage is-plain-white">
            <GlassSurface
              className="glass-lab-pill-demo"
              blur={blur}
              tint={tint}
              edge={edge}
              bend={bend}
              borderRadius={999}
              tone="light"
              engineMode={engineMode}
              data-testid="glass-demo-white-pill"
            >
              <span>Plain White Control</span>
              <span>Leave glass minimal</span>
            </GlassSurface>
            <GlassSurface
              className="glass-lab-surface-demo"
              blur={blur}
              tint={tint}
              edge={edge}
              bend={bend}
              borderRadius={20}
              tone="light"
              engineMode={engineMode}
              data-testid="glass-demo-white-card"
            >
              <h2>Plain White Surface</h2>
              <p>
                Over flat <code>#ffffff</code> there is nothing behind the pane to refract — confirming why lists and forms stay crisp matte cards.
              </p>
            </GlassSurface>
          </div>
          <div className="glass-lab-scene-meta">
            <strong>3. Plain white baseline</strong>
            <span>Shows clean border &amp; soft shadow only</span>
          </div>
        </article>
      </section>

      <section className="glass-lab-step2" aria-label="Step 2 Dashboard shell interactive lab">
        <ActionFeedback state={islandState} />
        <div className="glass-lab-step2-head">
          <div>
            <span className="panel-kicker">Step 2 Interactive Harness</span>
            <h2>Dashboard Shell Primitives (Drag Pill, Progressive Blur, Search Expand, Origin Menu &amp; Island Morph)</h2>
          </div>
          <div className="glass-lab-step2-actions">
            <button type="button" className="glass-lab-btn" onClick={toggleLabTheme} data-testid="lab-theme-toggle">
              Theme: {labTheme}
            </button>
            <button type="button" className="glass-lab-btn" onClick={() => runIslandDemo("success")} data-testid="lab-island-success">
              Island Confirm Demo
            </button>
            <button type="button" className="glass-lab-btn" onClick={() => runIslandDemo("error")} data-testid="lab-island-error">
              Island Error Demo
            </button>
          </div>
        </div>

        <div className="glass-lab-scroll-stage" data-testid="lab-scroll-stage">
          <div className="lg-header-progressive-shell">
            <ProgressiveBlurBackdrop direction="top" maxBlurPx={20} layers={5} />
            <GlassSurface
              as="header"
              blur={10}
              tint={0.62}
              edge={0.9}
              bend={12}
              borderRadius={18}
              specularTracking
              className="dashboard-header macos-header lg-header-glass"
              data-testid="lab-progressive-header"
            >
              <div className="dashboard-header-intro">
                <p className="eyebrow">ACTIVE TAB: {labTab.toUpperCase()}</p>
                <h3 style={{ margin: 0, fontSize: 18 }}>Dashboard Shell Preview</h3>
              </div>
              <div style={{ flex: "1 1 320px", maxWidth: 520, minWidth: 0 }}>
                <ExpandableSearchDock
                  query={labQuery}
                  onQueryChange={setLabQuery}
                  onOpenStateChange={(open) => {
                    if (open) setMenuOpen(false);
                  }}
                  placeholder="Expand search & press Esc to restore scroll…"
                  quickItems={[
                    { id: "q-overview", label: "Go to Overview", hint: "Tab", onSelect: () => setLabTab("Overview") },
                    { id: "q-saved", label: "Go to Saved leads", hint: "Tab", onSelect: () => setLabTab("Saved leads") },
                    { id: "q-wallet", label: "Go to Wallet", hint: "Tab", onSelect: () => setLabTab("Wallet") },
                  ]}
                >
                  <LiquidGlassPillBar
                    role="tablist"
                    ariaLabel="Lab workspace tabs"
                    className="saved-segment-track"
                    buttonClassName="saved-segment-btn"
                    activeButtonClassName="active"
                    activeId={labTab}
                    onSelect={setLabTab}
                    items={[
                      { id: "Overview", label: "Overview" },
                      { id: "Find leads", label: "Find leads" },
                      { id: "Saved leads", label: "Saved leads" },
                      { id: "Wallet", label: "Wallet" },
                    ]}
                  />
                </ExpandableSearchDock>
              </div>
            </GlassSurface>
          </div>

          <div className="glass-lab-step2-body">
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: 12 }}>
              <LiquidGlassPillBar
                role="tablist"
                ariaLabel="Saved leads filter demo"
                className="saved-segment-track"
                buttonClassName="saved-segment-btn"
                activeButtonClassName="active"
                activeId={labFilter}
                onSelect={setLabFilter}
                items={[
                  { id: "all", label: "All" },
                  { id: "ready", label: "Ready" },
                  { id: "replied", label: "Replied (14)" },
                  { id: "followup", label: "Follow-ups (3)" },
                  { id: "no_website", label: "No Website" },
                ]}
              />

              <div className="lead-more-menu-wrap">
                <button
                  type="button"
                  className="saved-more-btn macos-control"
                  aria-label="Origin menu demo"
                  aria-expanded={menuOpen}
                  data-testid="lab-origin-menu-trigger"
                  onClick={(e) => {
                    setMenuAnchor(e.currentTarget);
                    setMenuOpen((v) => !v);
                  }}
                >
                  ⋯
                </button>
                <OriginMenuPopover
                  open={menuOpen}
                  anchorEl={menuAnchor}
                  onClose={() => setMenuOpen(false)}
                >
                  <button type="button" role="menuitem" onClick={() => setMenuOpen(false)}>
                    Open Inbox
                  </button>
                  <button type="button" role="menuitem" onClick={() => setMenuOpen(false)}>
                    Mark Deal Won
                  </button>
                  <div className="lead-menu-divider" role="separator" />
                  <button type="button" role="menuitem" className="lead-menu-danger" onClick={() => setMenuOpen(false)}>
                    Delete lead
                  </button>
                </OriginMenuPopover>
              </div>
            </div>

            <div className="glass-lab-demo-cards">
              {[1, 2, 3, 4, 5, 6].map((n) => (
                <div key={n} className="glass-lab-scroll-row">
                  <strong>Lead Sample #{n} — Dental Studio</strong>
                  <span>Scrolling smoothly underneath the progressive-blur header with no seam line ({labFilter}).</span>
                </div>
              ))}
            </div>
          </div>
        </div>
      </section>

      <section className="glass-lab-step2" aria-label="Step 3 Wallet and Settings interactive lab">
        <div className="glass-lab-step2-head">
          <div>
            <span className="panel-kicker">Step 3 Interactive Harness</span>
            <h2>Toggle Squash, Rolling Digits, Hold-to-Confirm &amp; Momentum Card Deck</h2>
          </div>
        </div>
        <div style={{ display: "grid", gap: 16 }}>
          <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: 14 }}>
            <label className="lg-toggle-squash" style={{ minWidth: 260 }}>
              <span>
                <strong style={{ display: "block", fontSize: 13 }}>Auto-save discovered leads</strong>
                <small style={{ fontSize: 11.5, opacity: 0.78 }}>Squashes cleanly on toggle ({labToggle ? "ON" : "OFF"})</small>
              </span>
              <input
                type="checkbox"
                checked={labToggle}
                onChange={(e) => setLabToggle(e.target.checked)}
                data-testid="lab-toggle-squash"
              />
            </label>

            <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
              <span style={{ fontSize: 22, fontWeight: 700 }} data-testid="lab-rolling-price">
                <RollingNumber prefix="₹" value={labBalance} />
              </span>
              <button
                type="button"
                className="glass-lab-btn"
                data-testid="lab-bump-price"
                onClick={() => setLabBalance((prev) => (prev === 870 ? 1249 : 870))}
              >
                Toggle ₹870 / ₹1,249
              </button>
            </div>

            <HoldToConfirmButton
              idleLabel={`Hold to Revoke (${revokeCount})`}
              holdingLabel="Keep holding…"
              armedLabel="Press again to revoke"
              data-testid="lab-hold-revoke"
              onConfirm={() => {
                setRevokeCount((c) => c + 1);
                pushAppToast({ type: "success", message: "Seat revoked after hold confirmation." });
              }}
            />
          </div>

          <MomentumCardDeck className="plans-tier-grid is-carousel" ariaLabel="Step 3 plan card deck">
            {[
              { id: "payg", name: "Pay-As-You-Go", price: 0 },
              { id: "starter", name: "Starter Growth", price: 499 },
              { id: "agency", name: "Agency Pro", price: 999 },
              { id: "scale", name: "Scale Agency", price: 1999 },
            ].map((tier) => (
              <div key={tier.id} className="plan-tier-card" style={{ padding: 16 }}>
                <strong>{tier.name}</strong>
                <div className="plan-tier-price" style={{ fontSize: 22, marginTop: 6 }}>
                  {tier.price === 0 ? "Free" : <RollingNumber prefix="₹" value={labToggle ? tier.price : tier.price + 200} />}
                </div>
                <small style={{ opacity: 0.78 }}>Flick cleanly on phone widths &amp; bounce past ends.</small>
              </div>
            ))}
          </MomentumCardDeck>
        </div>
      </section>

      <section className="glass-lab-step2" aria-label="Step 1 Saved Leads Feel Interactive QA Harness">
        <div className="glass-lab-step2-head">
          <div>
            <span className="panel-kicker">Step 1 Saved Leads Feel QA</span>
            <h2>Skeleton Handoff, Liquid Heart Rollback, 5x Tap Progress &amp; Stack Recede</h2>
          </div>
          <div className="glass-lab-step2-actions">
            <button
              type="button"
              className="glass-lab-btn"
              data-testid="lab-fast-load"
              onClick={() => simulateSkeletonLoad(90)}
            >
              Fast Load (90ms)
            </button>
            <button
              type="button"
              className="glass-lab-btn"
              data-testid="lab-slow-load"
              onClick={() => simulateSkeletonLoad(520)}
            >
              Slow Load (520ms)
            </button>
            <button
              type="button"
              className="glass-lab-btn"
              data-testid="lab-open-sheet"
              onClick={() => setSheetOpen(true)}
            >
              Open Recede Sheet
            </button>
          </div>
        </div>

        <div style={{ display: "grid", gap: 14 }}>
          <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 12 }}>
            <LiquidHeartButton
              active={heartLiked}
              onToggle={() => void handleLabHeartToggle()}
            />
            <label style={{ display: "inline-flex", alignItems: "center", gap: 6, fontSize: 12 }}>
              <input
                type="checkbox"
                checked={heartFailNext}
                onChange={(e) => setHeartFailNext(e.target.checked)}
                data-testid="lab-heart-fail-toggle"
              />
              Simulate heart error
            </label>
            <ButtonToProgress
              type="button"
              className="primary-button macos-control"
              idleLabel={`Save CRM (${progressCalls})`}
              loadingLabel="Saving…"
              successLabel="CRM Saved"
              onAction={async () => {
                setProgressCalls((c) => c + 1);
                await new Promise((r) => window.setTimeout(r, 260));
                if (progressFailNext) throw new Error("Simulated save error");
                return true;
              }}
            />
            <label style={{ display: "inline-flex", alignItems: "center", gap: 6, fontSize: 12 }}>
              <input
                type="checkbox"
                checked={progressFailNext}
                onChange={(e) => setProgressFailNext(e.target.checked)}
                data-testid="lab-progress-fail-toggle"
              />
              Simulate save error
            </label>
          </div>

          <div
            data-testid="lab-skel-container"
            data-skel-shown={showDelayedSkel ? "true" : "false"}
            data-skel-phase={skelPhaseLabel}
          >
            {showDelayedSkel ? (
              <div className="saved-skeleton-stack">
                {[0, 1].map((idx) => (
                  <div className="lead-row-skeleton saved-row-skeleton-card" key={`lab-skel-${idx}`}>
                    <div className="saved-skel-left">
                      <span className="skeleton-block saved-skel-check" />
                      <span className="skeleton-block skeleton-avatar" />
                      <div className="skeleton-copy">
                        <span className="skeleton-block skeleton-title" />
                        <span className="skeleton-block skeleton-subtitle" />
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            ) : (
              <div className="saved-leads-list">
                {["Aarav Dental Clinic", "Sharma Opticals"].map((name, idx) => (
                  <motion.div
                    key={`${skelPhaseLabel}-${name}`}
                    className={`saved-lead saved-lead-row macos-card${heartLiked && idx === 0 ? " is-favorite" : ""}`}
                    initial={{ opacity: 0, y: 6 }}
                    animate={{ opacity: 1, y: 0 }}
                    transition={{
                      duration: SKELETON_CROSSFADE_S,
                      delay: resolveCardStaggerDelay(idx),
                      ease: FEEL_EASE_CROSSFADE,
                    }}
                    style={{ padding: "12px 16px" }}
                  >
                    <div className="saved-lead-left">
                      <strong>{name}</strong>
                      <small style={{ opacity: 0.72 }}>Gomti Nagar · +91 98110 2233{idx}</small>
                    </div>
                  </motion.div>
                ))}
              </div>
            )}
          </div>
        </div>
      </section>
      <section className="glass-lab-step2" aria-label="Full SaaS Overview and Admin Visual Parity Preview">
        <div className="glass-lab-step2-head">
          <div>
            <span className="panel-kicker">Dev-only 1:1 Theme Verification</span>
            <h2>User Dashboard Overview &amp; Admin Shell Parity Preview</h2>
          </div>
        </div>

        <div data-testid="lab-saas-overview-preview" style={{ borderRadius: 20, overflow: "hidden", border: "1px solid rgba(15,23,42,0.08)" }}>
          <div className="dashboard-page macos-window" style={{ minHeight: 740 }}>
            <aside className="sidebar macos-sidebar" style={{ position: "relative", height: "auto" }}>
              <div className="sidebar-brand-wrap">
                <Logo />
              </div>
              <nav className="side-nav" aria-label="Preview navigation">
                <button type="button" className="nav-item macos-nav-item active" style={{ position: "relative" }}>
                  <span className="lg-sidebar-active-pill" aria-hidden="true" />
                  <span className="nav-icon"><Home size={17} strokeWidth={1.8} /></span>
                  <span className="nav-item-label">Overview</span>
                </button>
                <button type="button" className="nav-item macos-nav-item">
                  <span className="nav-icon"><Compass size={17} strokeWidth={1.8} /></span>
                  <span className="nav-item-label">Find leads</span>
                </button>
                <button type="button" className="nav-item macos-nav-item">
                  <span className="nav-icon"><BookmarkCheck size={17} strokeWidth={1.8} /></span>
                  <span className="nav-item-label">Saved leads</span>
                </button>
                <button type="button" className="nav-item macos-nav-item">
                  <span className="nav-icon"><CreditCard size={17} strokeWidth={1.8} /></span>
                  <span className="nav-item-label">Wallet</span>
                </button>
                <button type="button" className="nav-item macos-nav-item">
                  <span className="nav-icon"><Settings size={17} strokeWidth={1.8} /></span>
                  <span className="nav-item-label">Settings</span>
                </button>
              </nav>
              <div className="sidebar-bottom">
                <div className="sidebar-upgrade-card">
                  <div className="sidebar-upgrade-top">
                    <span className="sidebar-upgrade-icon"><Crown size={16} strokeWidth={1.9} /></span>
                    <strong className="sidebar-upgrade-title">Upgrade plan</strong>
                  </div>
                  <p className="sidebar-upgrade-copy">
                    Unlock all features and take your outreach to the next level.
                  </p>
                  <button type="button" className="primary-button sidebar-upgrade-cta macos-control">
                    Upgrade now
                  </button>
                </div>
              </div>
            </aside>
            <section className="dashboard-content macos-content" style={{ minHeight: "auto" }}>
              <header className="dashboard-header macos-header lg-header-glass">
                <div className="dashboard-header-intro">
                  <h1>Overview</h1>
                  <p className="eyebrow dashboard-header-subtitle">Welcome back, Akhand!</p>
                </div>
                <div className="header-actions">
                  <button type="button" className="whatsapp-connected macos-control" disabled>
                    <span className="whatsapp-status-dot" aria-hidden="true" />
                    <span>WhatsApp connected</span>
                  </button>
                  <button type="button" className="macos-control queue-pill-btn header-util-btn header-search-cmd-btn">
                    <Search size={14} aria-hidden="true" />
                    <span>Search…</span>
                    <kbd className="header-search-kbd">⌘K</kbd>
                  </button>
                  <button type="button" className="icon-button macos-control header-util-btn" aria-label="Notifications preview">
                    <Bell size={15} />
                  </button>
                  <span className="avatar macos-control">AP</span>
                </div>
              </header>
              <div className="stats-grid stats-grid-4">
                <article className="stat-card macos-card kpi-saas-card">
                  <span className="kpi-circle-badge is-indigo"><Wallet size={16} strokeWidth={1.9} /></span>
                  <span className="stat-label">Wallet Balance</span>
                  <strong>₹1,450</strong>
                  <span className="stat-meta kpi-delta-row"><span className="kpi-delta-text is-up">↑ 12.5%</span><span>vs last month</span></span>
                </article>
                <article className="stat-card macos-card kpi-saas-card">
                  <span className="kpi-circle-badge is-indigo"><Users size={16} strokeWidth={1.9} /></span>
                  <span className="stat-label">Available Leads</span>
                  <strong>1,240</strong>
                  <span className="stat-meta kpi-delta-row"><span className="kpi-delta-text is-up">↑ 8.2%</span><span>verified pool</span></span>
                </article>
                <article className="stat-card macos-card kpi-saas-card">
                  <span className="kpi-circle-badge is-indigo"><Sparkles size={16} strokeWidth={1.9} /></span>
                  <span className="stat-label">Saved Leads</span>
                  <strong>362</strong>
                  <span className="stat-meta kpi-delta-row"><span className="kpi-delta-text is-up">↑ 14.6%</span><span>vs last month</span></span>
                </article>
                <article className="stat-card macos-card kpi-saas-card">
                  <span className="kpi-circle-badge is-indigo"><TrendingUp size={16} strokeWidth={1.9} /></span>
                  <span className="stat-label">Reply Rate</span>
                  <strong>19.6%</strong>
                  <span className="stat-meta kpi-delta-row"><span className="kpi-delta-text is-up">↑ 4.2%</span><span>vs last month</span></span>
                </article>
              </div>
              <OverviewAnalyticsSection
                alerts={[]}
                isTelecaller={false}
                onAlertAction={() => {}}
                onOpenLeadCrm={() => {}}
                onOpenSavedLeads={() => {}}
                savedLeads={[
                  { id: "1", category: "Dental Clinics", contactedAt: Date.now() - 86_400_000 * 5 },
                  { id: "2", category: "Dental Clinics", contactedAt: Date.now() - 86_400_000 * 4 },
                  { id: "3", category: "Dental Clinics", contactedAt: Date.now() - 86_400_000 * 3, emailedAt: Date.now() - 86_400_000 * 3 },
                  { id: "4", category: "Hair Salons", contactedAt: Date.now() - 86_400_000 * 1, smsSentAt: Date.now() - 86_400_000 * 1 },
                  { id: "5", category: "Real Estate", contactedAt: Date.now(), emailedAt: Date.now(), smsSentAt: Date.now() },
                ]}
                analytics={{
                  funnel: {
                    totalSaved: 362,
                    contactedAny: 184,
                    repliedCount: 41,
                    interestedCount: 22,
                    wonCount: 9,
                    noWebsiteCount: 112,
                    socialOnlyCount: 64,
                    followupDueCount: 4,
                    contactRatePct: 50.8,
                    replyRatePct: 22.3,
                    winRatePct: 4.9,
                  },
                  channels: {
                    whatsapp: { sent: 140, inProgress: 2, failed: 3, replied: 32, deliveryRatePct: 97.9 },
                    sms: { sent: 62, inProgress: 0, failed: 1, deliveryRatePct: 98.4 },
                    email: { sent: 48, inProgress: 0, failed: 0, deliveryRatePct: 100 },
                    instagram: { sent: 28, inProgress: 0, failed: 0, deliveryRatePct: 100 },
                  },
                  roi: { totalSpentRupees: 362, totalTopupRupees: 1500, avgCostPerSavedLead: 1, costPerReply: 9, costPerWon: 40 },
                  topCategories: [
                    { name: "Dental Clinics", total: 142, contacted: 82, replied: 19, won: 4 },
                    { name: "Hair Salons", total: 96, contacted: 54, replied: 11, won: 3 },
                    { name: "Real Estate", total: 74, contacted: 32, replied: 7, won: 2 },
                    { name: "Fitness Studios", total: 50, contacted: 16, replied: 4, won: 0 },
                  ],
                  topCities: [],
                  dueFollowUps: [],
                }}
              />
            </section>
          </div>
        </div>

        <div data-testid="lab-saas-admin-preview" style={{ borderRadius: 20, overflow: "hidden", border: "1px solid rgba(15,23,42,0.08)", marginTop: 18 }}>
          <div className="admin-page admin-shell-saas" style={{ minHeight: 520 }}>
            <aside className="admin-sidebar" style={{ position: "relative", height: "auto" }}>
              <div className="admin-sidebar-top">
                <div className="logo">
                  <BrandMark size={28} />
                  <span>leadglut <small>admin</small></span>
                </div>
                <span className="admin-status">● System live</span>
              </div>
              <nav className="admin-section-menu" aria-label="Admin preview sections">
                <div className="admin-nav-group">
                  <span className="admin-nav-group-label">Operations</span>
                  <button type="button" className="active"><Users size={15} /><span>Users</span></button>
                  <button type="button"><QrCode size={15} /><span>Manual UPI</span><span className="admin-nav-badge">2</span></button>
                  <button type="button"><Wallet size={15} /><span>Wallet &amp; pricing</span></button>
                </div>
              </nav>
            </aside>
            <div className="admin-shell-body">
              <header className="admin-header admin-topbar">
                <div className="admin-topbar-title">
                  <span className="panel-kicker">Control centre</span>
                  <h1>Users</h1>
                  <p>Manage pricing, manual UPI approvals, OTP SMS sender, and your lead library.</p>
                </div>
              </header>
              <div className="admin-stats admin-stats-primary">
                <article className="admin-kpi-primary">
                  <span className="kpi-circle-badge is-indigo"><Database size={16} strokeWidth={1.9} /></span>
                  <span className="stat-label">Total leads</span>
                  <strong>362</strong>
                  <span className="kpi-delta-row"><span className="kpi-delta-text is-up">↑ Library</span><span>verified records</span></span>
                </article>
                <article className="admin-kpi-primary">
                  <span className="kpi-circle-badge is-indigo"><Users size={16} strokeWidth={1.9} /></span>
                  <span className="stat-label">Total users</span>
                  <strong>12</strong>
                  <span className="kpi-delta-row"><span className="kpi-delta-text is-up">↑ 6 active</span><span>in 7 days</span></span>
                </article>
                <article className="admin-kpi-primary">
                  <span className="kpi-circle-badge is-indigo"><IndianRupee size={16} strokeWidth={1.9} /></span>
                  <span className="stat-label">Today&apos;s top-up</span>
                  <strong>₹1,500</strong>
                  <span className="kpi-delta-row"><span className="kpi-delta-text is-up">↑ 2 pending</span><span>UPI queue</span></span>
                </article>
                <article className="admin-kpi-primary">
                  <span className="kpi-circle-badge is-indigo"><CreditCard size={16} strokeWidth={1.9} /></span>
                  <span className="stat-label">Total wallet balance</span>
                  <strong>₹4,820</strong>
                  <span className="kpi-delta-row"><span className="kpi-delta-text is-up">↑ 58%</span><span>verified to paid</span></span>
                </article>
              </div>
              <div className="admin-secondary-stats">
                <div><small>Coupons</small><strong>4</strong></div>
                <div><small>Active 7d</small><strong>6</strong></div>
                <div><small>Inactive 7d</small><strong>4</strong></div>
                <div><small>Inactive 30d</small><strong>2</strong></div>
                <div><small>+91 verified</small><strong>7</strong></div>
                <div><small>Paid users</small><strong>4</strong></div>
                <div><small>Ready to nudge</small><strong>3</strong></div>
                <div><small>Paid conversion</small><strong>57%</strong></div>
              </div>
            </div>
          </div>
        </div>
      </section>
    </main>
    </StackRecedeStage>
    <AnimatePresence>
      {sheetOpen && (
        <StackRecedeBackdrop
          key="lab-recede-backdrop"
          open={sheetOpen}
          onClose={() => setSheetOpen(false)}
          sheetKey="lab-crm-sheet"
        >
          <RubberBandSheet
            open={sheetOpen}
            onClose={() => setSheetOpen(false)}
            sheetKey="lab-crm-sheet-body"
            className="whatsapp-modal crm-modal"
            role="dialog"
            aria-modal="true"
            aria-label="CRM Bottom Sheet Preview"
          >
            <span className="modal-kicker">Stack Recede Sheet</span>
            <h2>Aarav Dental Clinic</h2>
            <p>Background workspace recedes cleanly to 0.92 with rounded corners. Swipe down or press Back/Escape to close.</p>
            <div className="signout-confirm-actions">
              <button
                type="button"
                className="primary-button macos-control"
                data-testid="lab-close-sheet"
                onClick={() => setSheetOpen(false)}
              >
                Done
              </button>
            </div>
          </RubberBandSheet>
        </StackRecedeBackdrop>
      )}
    </AnimatePresence>
    </>
  );
}
