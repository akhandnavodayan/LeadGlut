"use client";

import { useId } from "react";
import { motion, useReducedMotion } from "framer-motion";
import { FEEL_EASE_CROSSFADE, FEEL_SPRING_SMALL, triggerDetentHaptic } from "../lib/motion-feel";

type LiquidHeartButtonProps = {
  active: boolean;
  disabled?: boolean;
  busy?: boolean;
  label?: string;
  className?: string;
  onToggle: () => void | Promise<void>;
};

const HEART_PATH =
  "M12 20.65C11.7 20.65 11.41 20.54 11.18 20.34C6.52 16.22 3.5 13.48 3.5 9.65C3.5 6.84 5.66 4.75 8.42 4.75C9.96 4.75 11.44 5.47 12 6.53C12.56 5.47 14.04 4.75 15.58 4.75C18.34 4.75 20.5 6.84 20.5 9.65C20.5 13.48 17.48 16.22 12.82 20.34C12.59 20.54 12.3 20.65 12 20.65Z";

/**
 * Optimistic liquid-fill heart button:
 * - Responds instantly (`scale(0.97)` on press + single spring bounce on favorite).
 * - Fills smoothly from bottom to top using an SVG `<clipPath>` liquid column.
 * - Falls back cleanly to fade transition when reduced motion is enabled.
 */
export function LiquidHeartButton({
  active,
  disabled = false,
  busy = false,
  label,
  className = "",
  onToggle,
}: LiquidHeartButtonProps) {
  const prefersReducedMotion = useReducedMotion();
  const rawId = useId();
  const clipId = `lg-heart-clip-${rawId.replace(/[^a-zA-Z0-9_-]/g, "")}`;

  const accessibleLabel =
    label || (active ? "Remove priority favorite" : "Mark lead as priority favorite");

  return (
    <motion.button
      type="button"
      disabled={disabled}
      aria-pressed={active}
      aria-label={accessibleLabel}
      title={accessibleLabel}
      data-liquid-heart={active ? "active" : "idle"}
      data-syncing={busy ? "true" : "false"}
      className={`saved-heart-btn macos-control${active ? " active" : ""}${className ? ` ${className}` : ""}`}
      whileTap={disabled || prefersReducedMotion ? undefined : { scale: 0.97 }}
      animate={
        prefersReducedMotion
          ? { scale: 1 }
          : active
            ? { scale: [1, 1.24, 0.95, 1] }
            : { scale: 1 }
      }
      transition={
        prefersReducedMotion
          ? { duration: 0.14 }
          : active
            ? { type: "tween", duration: 0.36, times: [0, 0.36, 0.72, 1], ease: FEEL_EASE_CROSSFADE }
            : FEEL_SPRING_SMALL
      }
      onClick={() => {
        if (disabled) return;
        triggerDetentHaptic(6);
        void onToggle();
      }}
    >
      <svg
        width="17"
        height="17"
        viewBox="0 0 24 24"
        fill="none"
        aria-hidden="true"
        className="lg-liquid-heart-svg"
      >
        <defs>
          <clipPath id={clipId}>
            <path d={HEART_PATH} />
          </clipPath>
        </defs>
        <g clipPath={`url(#${clipId})`}>
          <motion.rect
            x="2"
            width="20"
            height="22"
            rx="4"
            fill="currentColor"
            initial={false}
            animate={{
              y: active ? 2 : 22,
              opacity: active ? 1 : 0.25,
            }}
            transition={
              prefersReducedMotion
                ? { duration: 0.16, ease: FEEL_EASE_CROSSFADE }
                : FEEL_SPRING_SMALL
            }
          />
        </g>
        <path
          d={HEART_PATH}
          stroke="currentColor"
          strokeWidth="1.8"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    </motion.button>
  );
}
