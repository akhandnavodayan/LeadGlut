"use client";

import { useEffect, useState } from "react";

type ProgressiveBlurBackdropProps = {
  direction?: "top" | "bottom";
  maxBlurPx?: number;
  layers?: number;
  className?: string;
};

/**
 * Multi-layer CSS mask-gradient progressive blur for floating headers and docks.
 * Smoothly ramps blur from 0px at the open skirt edge up to `maxBlurPx` (~20px)
 * so scrolling content dissolves without any harsh hard border line.
 */
export function ProgressiveBlurBackdrop({
  direction = "top",
  maxBlurPx = 20,
  layers = 5,
  className = "",
}: ProgressiveBlurBackdropProps) {
  const [reducedTransparency, setReducedTransparency] = useState(false);

  useEffect(() => {
    const mq = window.matchMedia?.("(prefers-reduced-transparency: reduce)");
    const sync = () => setReducedTransparency(Boolean(mq?.matches));
    sync();
    mq?.addEventListener?.("change", sync);
    return () => mq?.removeEventListener?.("change", sync);
  }, []);

  if (reducedTransparency) {
    return null;
  }

  const count = Math.min(6, Math.max(4, layers));
  const stepIndices = Array.from({ length: count }, (_, idx) => idx);

  return (
    <div
      aria-hidden="true"
      className={`lg-progressive-blur is-${direction} ${className}`.trim()}
    >
      {stepIndices.map((idx) => {
        const fraction = (idx + 1) / count;
        const blurPx = Math.round(Math.pow(fraction, 1.55) * maxBlurPx * 10) / 10;
        const startPct = Math.round((idx / count) * 68);
        const midPct = Math.min(92, startPct + 22);
        const fadeOutPct = Math.min(100, midPct + 26);

        const gradientDir = direction === "top" ? "to top" : "to bottom";
        const maskValue = `linear-gradient(${gradientDir}, rgba(0,0,0,0) ${startPct}%, rgba(0,0,0,0.85) ${midPct}%, rgba(0,0,0,1) ${fadeOutPct}%)`;

        return (
          <span
            key={idx}
            className="lg-progressive-blur-layer"
            style={{
              backdropFilter: `blur(${blurPx}px) saturate(165%)`,
              WebkitBackdropFilter: `blur(${blurPx}px) saturate(165%)`,
              maskImage: maskValue,
              WebkitMaskImage: maskValue,
            }}
          />
        );
      })}
      <span className={`lg-progressive-scrim is-${direction}`} />
    </div>
  );
}
