"use client";

import { useEffect, useRef } from "react";
import { AnimatePresence, motion, useReducedMotion } from "framer-motion";

type RollingNumberProps = {
  value: number;
  prefix?: string;
  suffix?: string;
  locale?: string;
  className?: string;
};

/**
 * Tabular-nums animated counter that rolls only changed digits smoothly vertically
 * while leaving unchanged prefix/punctuation fixed. Respects `prefers-reduced-motion`.
 */
export function RollingNumber({
  value,
  prefix = "",
  suffix = "",
  locale = "en-IN",
  className = "",
}: RollingNumberProps) {
  const prefersReducedMotion = useReducedMotion();
  const safeValue = Number.isFinite(Number(value)) ? Number(value) : 0;
  const prevValueRef = useRef(safeValue);
  const direction = safeValue >= prevValueRef.current ? 1 : -1;

  useEffect(() => {
    prevValueRef.current = safeValue;
  }, [safeValue]);

  const formatted = `${prefix}${safeValue.toLocaleString(locale)}${suffix}`;

  if (prefersReducedMotion) {
    return (
      <span className={`lg-rolling-number ${className}`.trim()} aria-label={formatted}>
        {formatted}
      </span>
    );
  }

  const chars = safeValue.toLocaleString(locale).split("");

  return (
    <span className={`lg-rolling-number ${className}`.trim()} aria-label={formatted}>
      {prefix && <span aria-hidden="true">{prefix}</span>}
      <span className="lg-rolling-digits" aria-hidden="true">
        {chars.map((char, idx) => {
          const isDigit = /\d/.test(char);
          // Anchor key from right-to-left place value so growing from 99 -> 100 animates cleanly
          const slotIndex = chars.length - 1 - idx;
          if (!isDigit) {
            return (
              <span key={`sep-${slotIndex}-${char}`} className="lg-rolling-sep">
                {char}
              </span>
            );
          }
          return (
            <span key={`slot-${slotIndex}`} className="lg-rolling-slot">
              <AnimatePresence mode="popLayout" initial={false}>
                <motion.span
                  key={`${slotIndex}-${char}`}
                  initial={{ y: direction > 0 ? "75%" : "-75%", opacity: 0 }}
                  animate={{ y: "0%", opacity: 1 }}
                  exit={{ y: direction > 0 ? "-75%" : "75%", opacity: 0 }}
                  transition={{ type: "spring", stiffness: 360, damping: 28, mass: 0.68 }}
                  className="lg-rolling-char"
                >
                  {char}
                </motion.span>
              </AnimatePresence>
            </span>
          );
        })}
      </span>
      {suffix && <span aria-hidden="true">{suffix}</span>}
    </span>
  );
}
