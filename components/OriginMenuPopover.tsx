"use client";

import { useEffect, useRef, type ReactNode } from "react";
import { AnimatePresence, motion, useReducedMotion } from "framer-motion";
import { GlassSurface } from "./GlassSurface";
import { computeMenuOriginFromRect } from "../lib/glass-refraction";

type OriginMenuPopoverProps = {
  open: boolean;
  anchorEl?: HTMLElement | null;
  onClose: () => void;
  ariaLabel?: string;
  className?: string;
  children: ReactNode;
};

/**
 * Origin-aware frosted glass popover menu:
 * Computes trigger edge orientation so menus expand with a tight spring straight out of their
 * opener button (`transformOrigin: "top right"` or `"bottom right"`) and fold cleanly back on close.
 */
export function OriginMenuPopover({
  open,
  anchorEl,
  onClose,
  ariaLabel = "Contextual actions",
  className = "",
  children,
}: OriginMenuPopoverProps) {
  const prefersReducedMotion = useReducedMotion();
  const menuRef = useRef<HTMLDivElement | null>(null);

  const placementMeta =
    typeof window !== "undefined" && anchorEl
      ? computeMenuOriginFromRect(anchorEl.getBoundingClientRect(), window.innerHeight, 155)
      : { placement: "bottom-end" as const, transformOrigin: "top right" as const };

  useEffect(() => {
    if (!open) return;
    const handleKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        onClose();
      }
    };
    const handlePointer = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (!target) return;
      if (menuRef.current?.contains(target)) return;
      if (anchorEl?.contains(target)) return;
      onClose();
    };
    window.addEventListener("keydown", handleKey);
    window.addEventListener("pointerdown", handlePointer);
    return () => {
      window.removeEventListener("keydown", handleKey);
      window.removeEventListener("pointerdown", handlePointer);
    };
  }, [open, anchorEl, onClose]);

  const springTransition = prefersReducedMotion
    ? { duration: 0.08 }
    : { type: "spring" as const, stiffness: 460, damping: 32, mass: 0.68 };

  return (
    <AnimatePresence>
      {open && (
        <motion.div
          ref={menuRef}
          className={`lg-origin-menu-wrap is-${placementMeta.placement}`}
          initial={{
            opacity: 0,
            scale: prefersReducedMotion ? 1 : 0.84,
            y: prefersReducedMotion ? 0 : placementMeta.placement === "top-end" ? 6 : -6,
          }}
          animate={{ opacity: 1, scale: 1, y: 0 }}
          exit={{
            opacity: 0,
            scale: prefersReducedMotion ? 1 : 0.88,
            y: prefersReducedMotion ? 0 : placementMeta.placement === "top-end" ? 5 : -5,
          }}
          transition={springTransition}
          style={{ transformOrigin: placementMeta.transformOrigin }}
        >
          <GlassSurface
            role="menu"
            aria-label={ariaLabel}
            blur={16}
            tint={0.82}
            edge={0.86}
            bend={10}
            borderRadius={14}
            specularTracking
            className={`lead-more-popover lg-origin-menu-surface ${className}`.trim()}
          >
            {children}
          </GlassSurface>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
