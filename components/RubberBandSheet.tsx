"use client";

import {
  useCallback,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from "react";
import { motion, useReducedMotion } from "framer-motion";
import { GLASS_SPRING_450, applyRubberBandResistance } from "../lib/glass-refraction";
import { FEEL_EASE_CROSSFADE, FEEL_SPRING_LARGE } from "../lib/motion-feel";
import { useModalBackDismiss } from "./MotionFeel";

type RubberBandSheetProps = {
  children: ReactNode;
  open?: boolean;
  onClose?: () => void;
  closeDisabled?: boolean;
  showGrabber?: boolean;
  sheetKey?: string;
  className?: string;
  role?: string;
  "aria-modal"?: boolean | "true" | "false";
  "aria-labelledby"?: string;
  "aria-label"?: string;
  onClick?: (event: ReactMouseEvent<HTMLDivElement>) => void;
};

/**
 * Scrollable modal/bottom sheet wrapper with:
 * - Vertical rubber-band edge elasticity past top/bottom boundaries.
 * - Direct 1:1 finger swipe-down tracking when pulled from top (`scrollTop <= 1` or header grabber)
 *   and velocity-projected dismissal (`onClose`) with spring settle.
 * - Browser/mobile Back-button (`popstate`) closing via `useModalBackDismiss`.
 */
export function RubberBandSheet({
  children,
  open = true,
  onClose,
  closeDisabled = false,
  showGrabber = true,
  sheetKey = "modal-sheet",
  className = "",
  onClick,
  ...rest
}: RubberBandSheetProps) {
  const prefersReducedMotion = useReducedMotion();
  const sheetRef = useRef<HTMLDivElement | null>(null);
  const [pullY, setPullY] = useState(0);
  const [pulling, setPulling] = useState(false);
  const [dismissing, setDismissing] = useState(false);

  useModalBackDismiss(
    Boolean(open && onClose),
    closeDisabled ? undefined : onClose,
    sheetKey,
  );

  const dragRef = useRef<{
    active: boolean;
    pointerId: number | null;
    startY: number;
    lastY: number;
    lastTime: number;
    velocityY: number;
    wasAtTop: boolean;
    wasAtBottom: boolean;
    startedInHeader: boolean;
  }>({
    active: false,
    pointerId: null,
    startY: 0,
    lastY: 0,
    lastTime: 0,
    velocityY: 0,
    wasAtTop: false,
    wasAtBottom: false,
    startedInHeader: false,
  });

  const handlePointerDown = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      if (prefersReducedMotion || event.button > 0 || dismissing) return;
      const target = event.target as HTMLElement | null;
      if (
        target &&
        /^(INPUT|TEXTAREA|SELECT|OPTION|BUTTON|A)$/i.test(target.tagName)
      ) {
        return;
      }
      const el = sheetRef.current;
      if (!el) return;
      const rect = el.getBoundingClientRect();
      const startedInHeader =
        Boolean(target?.closest("[data-sheet-handle='true']")) ||
        event.clientY - rect.top <= 44;
      const atTop = el.scrollTop <= 1;
      const atBottom = el.scrollTop + el.clientHeight >= el.scrollHeight - 1;
      const now = performance.now();

      dragRef.current = {
        active: true,
        pointerId: event.pointerId,
        startY: event.clientY,
        lastY: event.clientY,
        lastTime: now,
        velocityY: 0,
        wasAtTop: atTop,
        wasAtBottom: atBottom,
        startedInHeader,
      };
    },
    [dismissing, prefersReducedMotion],
  );

  const handlePointerMove = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      const state = dragRef.current;
      const el = sheetRef.current;
      if (!state.active || !el || event.pointerId !== state.pointerId) return;

      const dy = event.clientY - state.startY;
      const now = performance.now();
      const dt = Math.max(8, now - state.lastTime);
      const instantVy = ((event.clientY - state.lastY) / dt) * 1000;
      state.velocityY = state.velocityY * 0.45 + instantVy * 0.55;
      state.lastY = event.clientY;
      state.lastTime = now;

      const atTop = el.scrollTop <= 1;
      const atBottom = el.scrollTop + el.clientHeight >= el.scrollHeight - 1;

      if ((atTop && state.wasAtTop || state.startedInHeader) && dy > 6) {
        setPulling(true);
        const dragDelta = dy - 6;
        if (onClose && !closeDisabled) {
          // Track downward swipe directly under finger with gentle soft friction beyond 180px
          const directOffset =
            dragDelta <= 180
              ? dragDelta
              : 180 + (dragDelta - 180) * 0.45;
          setPullY(directOffset);
        } else {
          setPullY(applyRubberBandResistance(dragDelta, 84, 0.48));
        }
      } else if (atBottom && state.wasAtBottom && dy < -6) {
        setPulling(true);
        setPullY(applyRubberBandResistance(dy + 6, 84, 0.48));
      } else if (pulling) {
        setPullY(0);
      }
    },
    [closeDisabled, onClose, pulling],
  );

  const finishPull = useCallback(() => {
    const state = dragRef.current;
    if (!state.active) return;
    const velocity = state.velocityY;
    const currentOffset = pullY;
    state.active = false;
    state.pointerId = null;
    setPulling(false);

    if (
      onClose &&
      !closeDisabled &&
      currentOffset > 0 &&
      (currentOffset > 110 || (currentOffset > 28 && velocity > 520))
    ) {
      setDismissing(true);
      setPullY(360);
      window.setTimeout(() => {
        setDismissing(false);
        setPullY(0);
        onClose();
      }, 145);
      return;
    }

    setPullY(0);
  }, [closeDisabled, onClose, pullY]);

  const dismissOpacity = dismissing
    ? 0
    : pullY > 40 && onClose
      ? Math.max(0.72, 1 - (pullY - 40) / 680)
      : 1;

  return (
    <motion.div
      ref={sheetRef}
      data-rubber-sheet="true"
      className={`lg-rubber-sheet ${className}`.trim()}
      initial={
        prefersReducedMotion
          ? { opacity: 0 }
          : { opacity: 0, y: 24, scale: 0.985 }
      }
      animate={{
        opacity: dismissOpacity,
        y: pullY,
        scale: 1,
      }}
      exit={
        prefersReducedMotion
          ? { opacity: 0 }
          : { opacity: 0, y: 24, scale: 0.985 }
      }
      transition={
        pulling
          ? { duration: 0 }
          : prefersReducedMotion
            ? { duration: 0.14, ease: FEEL_EASE_CROSSFADE }
            : onClose
              ? FEEL_SPRING_LARGE
              : GLASS_SPRING_450
      }
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={finishPull}
      onPointerCancel={finishPull}
      onClick={onClick}
      {...rest}
    >
      {showGrabber && onClose && (
        <span
          className="lg-sheet-grabber"
          data-sheet-handle="true"
          aria-hidden="true"
        />
      )}
      {children}
    </motion.div>
  );
}
