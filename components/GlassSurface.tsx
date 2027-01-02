"use client";

import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ElementType,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from "react";
import {
  DEFAULT_GLASS_OPTIONS,
  buildRoundedGlassDisplacementDataUrl,
  resolveGlassSurfaceStyle,
  sanitizeSvgId,
  supportsBackdropSvgFilter,
  type GlassTone,
} from "../lib/glass-refraction";

export type GlassEngineMode = "auto" | "chromium-refract" | "standard-blur" | "reduced-transparency";

export type GlassSurfaceProps<T extends ElementType = "div"> = {
  as?: T;
  children?: ReactNode;
  className?: string;
  style?: CSSProperties;
  /** Backdrop Gaussian blur in pixels (default 12px). Never animated. */
  blur?: number;
  /** Translucent tint opacity [0..1] (default 0.62) or custom CSS color/gradient string. */
  tint?: number | string;
  /** Directional 1px top-left specular rim brightness [0..1] (default 0.85). */
  edge?: number;
  /** Outer 15-20px bezel SVG refraction bend strength [0..36] (default 18, 0 disables). */
  bend?: number;
  /** Backdrop saturation percentage (default 180%). */
  saturation?: number;
  /** Width in pixels of outer edge refraction ring (default 18px). */
  bezelPx?: number;
  /** Optional explicit corner radius in pixels (otherwise reads computed border-radius). */
  borderRadius?: number;
  /** Surface contrast tone; `"auto"` tracks `[data-theme="dark"]` automatically. */
  tone?: "auto" | GlassTone;
  /** Lab/testing override; production callers should leave `"auto"`. */
  engineMode?: GlassEngineMode;
  /** Internal lab prop for inspecting low-tint contrast without AA floor clamping. */
  enforceAccessibleFloor?: boolean;
  /** Track pointer movement (and passive tilt when available) for top-left edge highlight shimmer. */
  specularTracking?: boolean;
  /** Exposed for testing / telemetry inspection. */
  "data-testid"?: string;
  id?: string;
  role?: string;
  "aria-label"?: string;
  "aria-live"?: "off" | "polite" | "assertive";
};

function readDocumentThemeTone(): GlassTone {
  if (typeof document === "undefined") return "light";
  return document.documentElement.getAttribute("data-theme") === "dark" ? "dark" : "light";
}

function parsePixelRadius(rawValue: string, width: number, height: number): number {
  const num = parseFloat(rawValue);
  if (!Number.isFinite(num) || num < 0) return 16;
  return Math.min(num, width / 2, height / 2);
}

/**
 * Shared glass primitive for floating surfaces (headers, tab bars, pills, menus, sheets).
 * Renders universal backdrop-filter blur + saturation + 1px directional top-left specular edge + soft shadow
 * everywhere, and progressively adds Chromium-only outer-rim SVG `feDisplacementMap` refraction with slight
 * chromatic red/blue offset (zero distortion in the center).
 */
export function GlassSurface<T extends ElementType = "div">({
  as,
  children,
  className = "",
  style,
  blur = DEFAULT_GLASS_OPTIONS.blur,
  tint = DEFAULT_GLASS_OPTIONS.tint,
  edge = DEFAULT_GLASS_OPTIONS.edge,
  bend = DEFAULT_GLASS_OPTIONS.bend,
  saturation = DEFAULT_GLASS_OPTIONS.saturation,
  bezelPx = DEFAULT_GLASS_OPTIONS.bezelPx,
  borderRadius,
  tone = "auto",
  engineMode = "auto",
  enforceAccessibleFloor = true,
  specularTracking = false,
  ...rest
}: GlassSurfaceProps<T>) {
  const Component = (as || "div") as ElementType;
  const hostRef = useRef<HTMLElement | null>(null);
  const specRafRef = useRef<number | null>(null);
  const reactId = useId();
  const filterId = useMemo(() => `lg-glass-refract-${sanitizeSvgId(reactId)}`, [reactId]);

  const [docTone, setDocTone] = useState<GlassTone>("light");
  const [svgSupported, setSvgSupported] = useState(false);
  const [prefersReducedTransparency, setPrefersReducedTransparency] = useState(false);
  const [prefersReducedMotion, setPrefersReducedMotion] = useState(false);
  const [metrics, setMetrics] = useState<{ width: number; height: number; radius: number }>({
    width: 0,
    height: 0,
    radius: typeof borderRadius === "number" ? borderRadius : 16,
  });

  useEffect(() => {
    setDocTone(readDocumentThemeTone());
    const observer = new MutationObserver(() => {
      setDocTone(readDocumentThemeTone());
    });
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["data-theme"],
    });
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    const rtQuery = window.matchMedia?.("(prefers-reduced-transparency: reduce)");
    const rmQuery = window.matchMedia?.("(prefers-reduced-motion: reduce)");

    const syncPreferences = () => {
      const reducedTransp = Boolean(rtQuery?.matches);
      const reducedMot = Boolean(rmQuery?.matches);
      setPrefersReducedTransparency(reducedTransp);
      setPrefersReducedMotion(reducedMot);
      setSvgSupported(supportsBackdropSvgFilter({ reducedTransparency: reducedTransp }));
    };

    syncPreferences();
    rtQuery?.addEventListener?.("change", syncPreferences);
    rmQuery?.addEventListener?.("change", syncPreferences);
    return () => {
      rtQuery?.removeEventListener?.("change", syncPreferences);
      rmQuery?.removeEventListener?.("change", syncPreferences);
    };
  }, []);

  useEffect(() => {
    const el = hostRef.current;
    if (!el) return;

    const measure = () => {
      const rect = el.getBoundingClientRect();
      const w = Math.round(rect.width);
      const h = Math.round(rect.height);
      if (w < 8 || h < 8) return;
      const computedRadius =
        typeof borderRadius === "number"
          ? Math.min(borderRadius, w / 2, h / 2)
          : parsePixelRadius(window.getComputedStyle(el).borderTopLeftRadius, w, h);
      setMetrics((prev) =>
        prev.width === w && prev.height === h && Math.abs(prev.radius - computedRadius) < 0.5
          ? prev
          : { width: w, height: h, radius: computedRadius },
      );
    };

    measure();
    if (typeof ResizeObserver !== "undefined") {
      const ro = new ResizeObserver(measure);
      ro.observe(el);
      return () => ro.disconnect();
    }
    window.addEventListener("resize", measure, { passive: true });
    return () => window.removeEventListener("resize", measure);
  }, [borderRadius]);

  const effectiveTone: GlassTone = tone === "auto" ? docTone : tone;
  const effectiveReducedTransparency =
    engineMode === "reduced-transparency" || (engineMode === "auto" && prefersReducedTransparency);

  const shouldUseRefract =
    !effectiveReducedTransparency &&
    bend > 0 &&
    !prefersReducedMotion &&
    (engineMode === "chromium-refract" || (engineMode === "auto" && svgSupported));

  const displacementUrl = useMemo(() => {
    if (!shouldUseRefract || metrics.width < 12 || metrics.height < 12) return "";
    return buildRoundedGlassDisplacementDataUrl(
      metrics.width,
      metrics.height,
      metrics.radius,
      bezelPx,
    );
  }, [shouldUseRefract, metrics.width, metrics.height, metrics.radius, bezelPx]);

  const activeRefraction = Boolean(shouldUseRefract && displacementUrl);
  const resolvedStyle = useMemo(
    () =>
      resolveGlassSurfaceStyle({
        blur,
        tint,
        edge,
        bend,
        saturation,
        tone: effectiveTone,
        filterId,
        refractionActive: activeRefraction,
        reducedTransparency: effectiveReducedTransparency,
        enforceAccessibleFloor,
      }),
    [
      blur,
      tint,
      edge,
      bend,
      saturation,
      effectiveTone,
      filterId,
      activeRefraction,
      effectiveReducedTransparency,
      enforceAccessibleFloor,
    ],
  );

  const bendRedScale = Number((bend * 1.22).toFixed(2));
  const bendGreenScale = Number(bend.toFixed(2));
  const bendBlueScale = Number((bend * 0.78).toFixed(2));

  const specularEnabled = Boolean(
    specularTracking && !prefersReducedMotion && !effectiveReducedTransparency,
  );

  const scheduleSpecularUpdate = useCallback((xPct: number, yPct: number, active: boolean) => {
    const el = hostRef.current;
    if (!el) return;
    if (specRafRef.current !== null) {
      window.cancelAnimationFrame(specRafRef.current);
    }
    specRafRef.current = window.requestAnimationFrame(() => {
      specRafRef.current = null;
      el.style.setProperty("--gs-spec-x", `${Math.max(4, Math.min(96, xPct)).toFixed(1)}%`);
      el.style.setProperty("--gs-spec-y", `${Math.max(4, Math.min(96, yPct)).toFixed(1)}%`);
      el.style.setProperty("--gs-spec-active", active ? "1" : "0");
    });
  }, []);

  useEffect(() => {
    if (!specularEnabled) return;
    const DeviceOrientationCtor =
      typeof window !== "undefined"
        ? (window.DeviceOrientationEvent as unknown as { requestPermission?: unknown } | undefined)
        : undefined;
    // Only attach passive orientation tracking when no iOS permission gate is needed.
    if (!DeviceOrientationCtor || typeof DeviceOrientationCtor.requestPermission === "function") {
      return;
    }
    const onOrientation = (ev: DeviceOrientationEvent) => {
      if (typeof ev.gamma !== "number" || typeof ev.beta !== "number") return;
      const xPct = 50 + Math.max(-38, Math.min(38, ev.gamma)) * 1.05;
      const yPct = 35 + Math.max(-30, Math.min(30, ev.beta - 35)) * 1.1;
      scheduleSpecularUpdate(xPct, yPct, true);
    };
    window.addEventListener("deviceorientation", onOrientation, { passive: true });
    return () => {
      window.removeEventListener("deviceorientation", onOrientation);
    };
  }, [specularEnabled, scheduleSpecularUpdate]);

  useEffect(() => {
    return () => {
      if (specRafRef.current !== null) {
        window.cancelAnimationFrame(specRafRef.current);
      }
    };
  }, []);

  const handleSpecularMove = useCallback(
    (event: ReactPointerEvent<HTMLElement>) => {
      if (!specularEnabled) return;
      const el = hostRef.current;
      if (!el) return;
      const rect = el.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;
      const xPct = ((event.clientX - rect.left) / rect.width) * 100;
      const yPct = ((event.clientY - rect.top) / rect.height) * 100;
      scheduleSpecularUpdate(xPct, yPct, true);
    },
    [specularEnabled, scheduleSpecularUpdate],
  );

  const handleSpecularLeave = useCallback(() => {
    if (!specularEnabled) return;
    scheduleSpecularUpdate(16, 12, false);
  }, [specularEnabled, scheduleSpecularUpdate]);

  const mergedStyle: CSSProperties = {
    ...(resolvedStyle as CSSProperties),
    ...(typeof borderRadius === "number" ? { borderRadius: `${borderRadius}px` } : {}),
    ...style,
  };

  return (
    <Component
      ref={hostRef}
      data-glass-tone={effectiveTone}
      data-glass-engine={
        effectiveReducedTransparency
          ? "solid-reduced-transparency"
          : activeRefraction
            ? "chromium-refract"
            : "standard-blur"
      }
      data-specular={specularEnabled ? "tracking" : "static"}
      className={`lg-glass ${specularEnabled ? "has-specular" : ""} ${className}`.trim()}
      style={mergedStyle}
      onPointerMove={specularEnabled ? handleSpecularMove : undefined}
      onPointerLeave={specularEnabled ? handleSpecularLeave : undefined}
      {...rest}
    >
      {children}
      {activeRefraction && metrics.width >= 12 && metrics.height >= 12 && (
        <svg
          aria-hidden="true"
          className="lg-glass-filter-svg"
          width={0}
          height={0}
        >
          <defs>
            <filter
              id={filterId}
              x="0%"
              y="0%"
              width="100%"
              height="100%"
              colorInterpolationFilters="sRGB"
            >
              <feImage
                href={displacementUrl}
                x="0%"
                y="0%"
                width="100%"
                height="100%"
                preserveAspectRatio="none"
                result="dispMap"
              />
              <feDisplacementMap
                in="SourceGraphic"
                in2="dispMap"
                scale={bendRedScale}
                xChannelSelector="R"
                yChannelSelector="G"
                result="dispR"
              />
              <feDisplacementMap
                in="SourceGraphic"
                in2="dispMap"
                scale={bendGreenScale}
                xChannelSelector="R"
                yChannelSelector="G"
                result="dispG"
              />
              <feDisplacementMap
                in="SourceGraphic"
                in2="dispMap"
                scale={bendBlueScale}
                xChannelSelector="R"
                yChannelSelector="G"
                result="dispB"
              />
              <feColorMatrix
                in="dispR"
                type="matrix"
                values="1 0 0 0 0  0 0 0 0 0  0 0 0 0 0  0 0 0 1 0"
                result="rOnly"
              />
              <feColorMatrix
                in="dispG"
                type="matrix"
                values="0 0 0 0 0  0 1 0 0 0  0 0 0 0 0  0 0 0 1 0"
                result="gOnly"
              />
              <feColorMatrix
                in="dispB"
                type="matrix"
                values="0 0 0 0 0  0 0 0 0 0  0 0 1 0 0  0 0 0 1 0"
                result="bOnly"
              />
              <feBlend in="rOnly" in2="gOnly" mode="screen" result="rgOnly" />
              <feBlend in="rgOnly" in2="bOnly" mode="screen" result="rgbDispersed" />
              <feComposite in="rgbDispersed" in2="dispG" operator="in" />
            </filter>
          </defs>
        </svg>
      )}
    </Component>
  );
}
