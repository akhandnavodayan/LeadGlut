export type GlassTone = "light" | "dark";

export interface GlassKnobOptions {
  blur?: number;
  tint?: number | string;
  edge?: number;
  bend?: number;
  saturation?: number;
  bezelPx?: number;
}

export interface RimDisplacementSample {
  dx: number;
  dy: number;
  magnitude: number;
  rByte: number;
  gByte: number;
  inwardDist: number;
}

export declare const DEFAULT_GLASS_OPTIONS: Readonly<{
  blur: number;
  tint: number;
  edge: number;
  bend: number;
  saturation: number;
  bezelPx: number;
}>;

export declare const LIGHT_INK_HEX: string;
export declare const DARK_INK_HEX: string;

export declare function estimateGlassContrast(options?: {
  tone?: GlassTone;
  tintAlpha?: number;
  backdropRgb?: [number, number, number];
}): number;

export declare function resolveGlassTintColor(options?: {
  tint?: number | string;
  tone?: GlassTone;
  reducedTransparency?: boolean;
  enforceAccessibleFloor?: boolean;
}): string;

export declare function supportsBackdropSvgFilter(env?: {
  userAgent?: string;
  CSS?: { supports?: (prop: string, val: string) => boolean };
  isChromiumEngine?: boolean;
  reducedTransparency?: boolean;
}): boolean;

export declare function computeRimDisplacementSample(
  px: number,
  py: number,
  width: number,
  height: number,
  radius: number,
  bezelPx?: number,
): RimDisplacementSample;

export declare function buildRoundedGlassDisplacementDataUrl(
  width: number,
  height: number,
  radius: number,
  bezelPx?: number,
): string;

export declare function resolveGlassSurfaceStyle(options?: {
  blur?: number;
  tint?: number | string;
  edge?: number;
  bend?: number;
  saturation?: number;
  tone?: GlassTone;
  filterId?: string;
  refractionActive?: boolean;
  reducedTransparency?: boolean;
  enforceAccessibleFloor?: boolean;
}): Record<string, string | number>;

export interface PillItemRect {
  id: string;
  left: number;
  width: number;
  disabled?: boolean;
}

export declare const GLASS_SPRING_450: Readonly<{
  type: "spring";
  stiffness: number;
  damping: number;
  mass: number;
}>;

export declare function computePillVelocityStretch(velocityPxPerSec?: number): {
  scaleX: number;
  scaleY: number;
};

export declare function projectPillDragTarget(options?: {
  pointerX?: number;
  velocityPxPerSec?: number;
  itemRects?: PillItemRect[];
}): PillItemRect | null;

export declare function computeMenuOriginFromRect(
  triggerRect?: { top: number; bottom: number; left?: number; right?: number } | null,
  viewportHeight?: number,
  estimatedMenuHeight?: number,
): { placement: "bottom-end" | "top-end"; transformOrigin: "top right" | "bottom right" };

export declare function applyRubberBandResistance(
  offsetPx?: number,
  limitPx?: number,
  coefficient?: number,
): number;

export declare function projectCarouselMomentumTarget(options?: {
  scrollLeft?: number;
  velocityPxPerSec?: number;
  snapPositions?: number[];
  timeConstantSec?: number;
}): number;

export declare function sanitizeSvgId(rawId: string): string;
