"use client";

import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from "react";
import { motion, useReducedMotion } from "framer-motion";
import {
  GLASS_SPRING_450,
  applyRubberBandResistance,
  projectCarouselMomentumTarget,
} from "../lib/glass-refraction";

type MomentumCardDeckProps = {
  children: ReactNode;
  className?: string;
  ariaLabel?: string;
};

/**
 * Horizontal flick carousel with CSS Scroll Snap, velocity momentum projection,
 * and nonlinear rubber-band overscroll resistance at left/right boundaries.
 * On wide desktop viewports where CSS renders multi-column grid (zero horizontal overflow),
 * behaves transparently with zero drag overhead.
 */
export function MomentumCardDeck({
  children,
  className = "",
  ariaLabel = "Interactive cards",
}: MomentumCardDeckProps) {
  const prefersReducedMotion = useReducedMotion();
  const scrollerRef = useRef<HTMLDivElement | null>(null);
  const [rubberX, setRubberX] = useState(0);
  const [isDragging, setIsDragging] = useState(false);

  const dragRef = useRef<{
    active: boolean;
    pointerId: number | null;
    startX: number;
    startScrollLeft: number;
    lastX: number;
    lastTime: number;
    velocity: number;
    didDrag: boolean;
  }>({
    active: false,
    pointerId: null,
    startX: 0,
    startScrollLeft: 0,
    lastX: 0,
    lastTime: 0,
    velocity: 0,
    didDrag: false,
  });
  const suppressClickRef = useRef(false);

  const getSnapPositions = useCallback(() => {
    const el = scrollerRef.current;
    if (!el) return [0];
    const items = Array.from(el.children) as HTMLElement[];
    if (items.length === 0) return [0];
    const maxScroll = Math.max(0, el.scrollWidth - el.clientWidth);
    const padLeft = parseFloat(window.getComputedStyle(el).paddingLeft || "0") || 0;
    return items.map((child) => Math.max(0, Math.min(maxScroll, child.offsetLeft - padLeft)));
  }, []);

  const canScrollHorizontally = useCallback(() => {
    const el = scrollerRef.current;
    if (!el) return false;
    return el.scrollWidth - el.clientWidth > 8;
  }, []);

  const handlePointerDown = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      if (prefersReducedMotion || event.button > 0 || !canScrollHorizontally()) return;
      // Do not hijack button clicks directly inside cards unless user starts dragging horizontally
      const el = scrollerRef.current;
      if (!el) return;
      dragRef.current = {
        active: true,
        pointerId: event.pointerId,
        startX: event.clientX,
        startScrollLeft: el.scrollLeft,
        lastX: event.clientX,
        lastTime: performance.now(),
        velocity: 0,
        didDrag: false,
      };
      suppressClickRef.current = false;
    },
    [canScrollHorizontally, prefersReducedMotion],
  );

  const handlePointerMove = useCallback((event: ReactPointerEvent<HTMLDivElement>) => {
    const state = dragRef.current;
    const el = scrollerRef.current;
    if (!state.active || !el || event.pointerId !== state.pointerId) return;

    const dx = event.clientX - state.startX;
    if (!state.didDrag && Math.abs(dx) >= 7) {
      state.didDrag = true;
      suppressClickRef.current = true;
      setIsDragging(true);
      try {
        el.setPointerCapture(event.pointerId);
      } catch {
        // Ignore
      }
    }
    if (!state.didDrag) return;

    const now = performance.now();
    const dt = Math.max(8, now - state.lastTime);
    const instVel = -((event.clientX - state.lastX) / dt) * 1000;
    state.velocity = state.velocity * 0.4 + instVel * 0.6;
    state.lastX = event.clientX;
    state.lastTime = now;

    const maxScroll = Math.max(0, el.scrollWidth - el.clientWidth);
    const desiredScroll = state.startScrollLeft - dx;

    if (desiredScroll < 0) {
      el.scrollLeft = 0;
      setRubberX(applyRubberBandResistance(-desiredScroll, 96, 0.55));
    } else if (desiredScroll > maxScroll) {
      el.scrollLeft = maxScroll;
      setRubberX(applyRubberBandResistance(-(desiredScroll - maxScroll), 96, 0.55));
    } else {
      el.scrollLeft = desiredScroll;
      setRubberX(0);
    }
  }, []);

  const handlePointerEnd = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      const state = dragRef.current;
      const el = scrollerRef.current;
      if (!state.active || (state.pointerId !== null && event.pointerId !== state.pointerId)) {
        return;
      }
      if (el && state.didDrag) {
        try {
          if (el.hasPointerCapture?.(event.pointerId)) {
            el.releasePointerCapture(event.pointerId);
          }
        } catch {
          // Ignore
        }
      }

      const wasDragged = state.didDrag;
      const velocity = state.velocity;
      state.active = false;
      state.pointerId = null;
      setIsDragging(false);
      setRubberX(0);

      if (wasDragged && el) {
        const snapPositions = getSnapPositions();
        const targetScroll = projectCarouselMomentumTarget({
          scrollLeft: el.scrollLeft,
          velocityPxPerSec: velocity,
          snapPositions,
        });
        el.scrollTo({
          left: targetScroll,
          behavior: prefersReducedMotion ? "auto" : "smooth",
        });
        window.setTimeout(() => {
          suppressClickRef.current = false;
        }, 60);
      }
    },
    [getSnapPositions, prefersReducedMotion],
  );

  // Subtle vertical rubber-banding at top edge on mobile sheet containers isn't needed here; horizontal only.
  useEffect(() => {
    const el = scrollerRef.current;
    if (!el) return;
    const onClickCapture = (ev: MouseEvent) => {
      if (suppressClickRef.current) {
        ev.preventDefault();
        ev.stopPropagation();
      }
    };
    el.addEventListener("click", onClickCapture, true);
    return () => el.removeEventListener("click", onClickCapture, true);
  }, []);

  return (
    <motion.div
      ref={scrollerRef}
      role="region"
      aria-label={ariaLabel}
      data-momentum-deck="true"
      data-dragging={isDragging ? "true" : "false"}
      className={`lg-momentum-deck ${className}`.trim()}
      animate={{ x: rubberX }}
      transition={isDragging ? { duration: 0 } : prefersReducedMotion ? { duration: 0.01 } : GLASS_SPRING_450}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerEnd}
      onPointerCancel={handlePointerEnd}
    >
      {children}
    </motion.div>
  );
}
