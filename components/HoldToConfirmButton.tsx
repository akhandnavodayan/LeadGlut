"use client";

import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from "react";
import {
  HOLD_CONFIRM_MS,
  resolveHoldProgress,
  triggerDetentHaptic,
} from "../lib/motion-feel";

type HoldToConfirmButtonProps = {
  onConfirm: () => void | Promise<void>;
  disabled?: boolean;
  className?: string;
  role?: "button" | "menuitem";
  holdDurationMs?: number;
  idleLabel: ReactNode;
  holdingLabel?: string;
  armedLabel?: string;
  ariaLabel?: string;
  title?: string;
  "data-testid"?: string;
};

const RING_RADIUS = 7.5;
const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS;

/**
 * Tactile Hold-to-Confirm button reserved strictly for destructive actions:
 * - Pointer press-and-hold fills a radial SVG progress ring over `holdDurationMs` (1000ms) before firing.
 * - Releasing early springs back cleanly without side effects and gives a brief hint if tapped quickly.
 * - Keyboard / Assistive-tech Enter or Space arms a two-step accessible confirmation (`Escape` cancels).
 * - Internal lock guards against concurrent double-triggers alongside server-side idempotency.
 */
export function HoldToConfirmButton({
  onConfirm,
  disabled = false,
  className = "",
  role,
  holdDurationMs = HOLD_CONFIRM_MS,
  idleLabel,
  holdingLabel = "Hold…",
  armedLabel = "Press again to confirm",
  ariaLabel,
  title,
  "data-testid": dataTestId,
}: HoldToConfirmButtonProps) {
  const [holding, setHolding] = useState(false);
  const [progress, setProgress] = useState(0);
  const [tapHint, setTapHint] = useState(false);
  const [keyboardArmed, setKeyboardArmed] = useState(false);

  const rafRef = useRef<number | null>(null);
  const confirmTimerRef = useRef<number | null>(null);
  const startedAtRef = useRef<number>(0);
  const firedRef = useRef<boolean>(false);
  const justConfirmedRef = useRef<boolean>(false);
  const armTimerRef = useRef<number | null>(null);
  const hintTimerRef = useRef<number | null>(null);

  const cleanupTimers = useCallback(() => {
    if (rafRef.current !== null) {
      window.cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    if (confirmTimerRef.current !== null) {
      window.clearTimeout(confirmTimerRef.current);
      confirmTimerRef.current = null;
    }
    if (armTimerRef.current !== null) {
      window.clearTimeout(armTimerRef.current);
      armTimerRef.current = null;
    }
    if (hintTimerRef.current !== null) {
      window.clearTimeout(hintTimerRef.current);
      hintTimerRef.current = null;
    }
  }, []);

  useEffect(() => cleanupTimers, [cleanupTimers]);

  const executeConfirm = useCallback(() => {
    if (firedRef.current || disabled) return;
    firedRef.current = true;
    justConfirmedRef.current = true;
    cleanupTimers();
    setHolding(false);
    setProgress(0);
    setKeyboardArmed(false);
    setTapHint(false);
    triggerDetentHaptic(14);
    void Promise.resolve(onConfirm()).finally(() => {
      firedRef.current = false;
      window.setTimeout(() => {
        justConfirmedRef.current = false;
      }, 280);
    });
  }, [cleanupTimers, disabled, onConfirm]);

  const startHold = useCallback(
    (event: ReactPointerEvent<HTMLButtonElement>) => {
      if (disabled || firedRef.current || event.button > 0) return;
      // Touch/mouse uses continuous hold; let keyboard focus manage armed state separately.
      justConfirmedRef.current = false;
      setKeyboardArmed(false);
      setTapHint(false);
      setHolding(true);
      setProgress(0);
      startedAtRef.current = performance.now();

      try {
        event.currentTarget.setPointerCapture(event.pointerId);
      } catch {
        // Ignore synthetic pointer capture rejection
      }

      if (confirmTimerRef.current !== null) {
        window.clearTimeout(confirmTimerRef.current);
      }
      confirmTimerRef.current = window.setTimeout(executeConfirm, Math.max(250, holdDurationMs));

      const tick = (now: number) => {
        const elapsed = now - startedAtRef.current;
        const nextProgress = resolveHoldProgress(elapsed, holdDurationMs);
        setProgress(nextProgress);
        if (nextProgress >= 1) {
          executeConfirm();
          return;
        }
        rafRef.current = window.requestAnimationFrame(tick);
      };
      rafRef.current = window.requestAnimationFrame(tick);
    },
    [disabled, executeConfirm, holdDurationMs],
  );

  const cancelHold = useCallback(
    (showBriefHint: boolean) => {
      if (!holding) return;
      const elapsed = performance.now() - startedAtRef.current;
      if (rafRef.current !== null) {
        window.cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
      if (confirmTimerRef.current !== null) {
        window.clearTimeout(confirmTimerRef.current);
        confirmTimerRef.current = null;
      }
      setHolding(false);
      setProgress(0);
      if (showBriefHint && elapsed < 320 && !firedRef.current && !justConfirmedRef.current) {
        setTapHint(true);
        if (hintTimerRef.current !== null) window.clearTimeout(hintTimerRef.current);
        hintTimerRef.current = window.setTimeout(() => setTapHint(false), 1600);
      }
    },
    [holding],
  );

  const handleKeyDown = (event: ReactKeyboardEvent<HTMLButtonElement>) => {
    if (disabled || firedRef.current) return;
    if (event.key === "Escape" && keyboardArmed) {
      event.preventDefault();
      event.stopPropagation();
      setKeyboardArmed(false);
      return;
    }
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      if (!keyboardArmed) {
        setKeyboardArmed(true);
        if (armTimerRef.current !== null) window.clearTimeout(armTimerRef.current);
        armTimerRef.current = window.setTimeout(() => setKeyboardArmed(false), 4000);
      } else {
        executeConfirm();
      }
    }
  };

  const dashOffset = RING_CIRCUMFERENCE * (1 - progress);

  return (
    <button
      type="button"
      role={role}
      disabled={disabled}
      aria-label={ariaLabel}
      aria-pressed={holding || keyboardArmed}
      title={title || "Hold briefly (or press Enter twice with keyboard)"}
      data-hold-confirm="true"
      data-testid={dataTestId}
      data-holding={holding ? "true" : "false"}
      data-armed={keyboardArmed ? "true" : "false"}
      className={`lg-hold-confirm-btn ${holding ? "is-holding" : ""} ${keyboardArmed ? "is-armed" : ""} ${className}`.trim()}
      onPointerDown={startHold}
      onPointerUp={(e) => {
        try {
          if (e.currentTarget.hasPointerCapture?.(e.pointerId)) {
            e.currentTarget.releasePointerCapture(e.pointerId);
          }
        } catch {
          // Ignore
        }
        cancelHold(true);
      }}
      onPointerCancel={() => cancelHold(false)}
      onPointerLeave={(e) => {
        try {
          if (e.currentTarget.hasPointerCapture?.(e.pointerId)) return;
        } catch {
          // Ignore
        }
        if (holding) cancelHold(false);
      }}
      onKeyDown={handleKeyDown}
      onClick={(event) => {
        // Prevent raw single mouse click bypass; require completed hold or keyboard two-step arm.
        if (event.detail > 0) {
          event.preventDefault();
          if (justConfirmedRef.current) {
            justConfirmedRef.current = false;
            return;
          }
          if (!holding && !firedRef.current) {
            setTapHint(true);
            if (hintTimerRef.current !== null) window.clearTimeout(hintTimerRef.current);
            hintTimerRef.current = window.setTimeout(() => setTapHint(false), 1600);
          }
        }
      }}
    >
      <span className="lg-hold-fill" style={{ transform: `scaleX(${progress})` }} aria-hidden="true" />
      <span className="lg-hold-ring" aria-hidden="true">
        <svg width="18" height="18" viewBox="0 0 18 18">
          <circle className="lg-hold-ring-track" cx="9" cy="9" r={RING_RADIUS} />
          <circle
            className="lg-hold-ring-progress"
            cx="9"
            cy="9"
            r={RING_RADIUS}
            strokeDasharray={RING_CIRCUMFERENCE}
            strokeDashoffset={dashOffset}
          />
        </svg>
      </span>
      <span className="lg-hold-label">
        {keyboardArmed ? armedLabel : holding ? holdingLabel : tapHint ? "Hold to confirm" : idleLabel}
      </span>
    </button>
  );
}
