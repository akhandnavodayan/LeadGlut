"use client";

import {
  useEffect,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
} from "react";
import { AnimatePresence, motion, useReducedMotion } from "framer-motion";
import { FEEL_EASE_CROSSFADE, FEEL_SPRING_SMALL } from "../lib/motion-feel";

export type ProgressButtonStatus = "idle" | "loading" | "success" | "error";

type ButtonToProgressProps = {
  type?: "button" | "submit";
  className?: string;
  disabled?: boolean;
  busy?: boolean;
  status?: ProgressButtonStatus;
  idleLabel: ReactNode;
  loadingLabel?: ReactNode;
  successLabel?: ReactNode;
  errorLabel?: ReactNode;
  title?: string;
  ariaLabel?: string;
  /**
   * Optional async handler. Return `false` (without throwing) when a caller
   * handles a soft validation/conflict stop so the success checkmark is not drawn.
   */
  onAction?: () => Promise<boolean | void> | boolean | void;
  onClick?: (event: ReactMouseEvent<HTMLButtonElement>) => void;
};

/**
 * Interactive action button that morphs directly into an inline progress spinner,
 * draws an animated SVG checkmark ONLY after server confirmation succeeds,
 * nudges/reverts cleanly on errors, and locks rapid repeated taps.
 */
export function ButtonToProgress({
  type = "button",
  className = "primary-button macos-control",
  disabled = false,
  busy = false,
  status: controlledStatus,
  idleLabel,
  loadingLabel = "Saving…",
  successLabel = "Saved",
  errorLabel,
  title,
  ariaLabel,
  onAction,
  onClick,
}: ButtonToProgressProps) {
  const prefersReducedMotion = useReducedMotion();
  const [internalStatus, setInternalStatus] = useState<ProgressButtonStatus>("idle");
  const inFlightRef = useRef(false);
  const resetTimerRef = useRef<number | null>(null);

  const status: ProgressButtonStatus =
    controlledStatus ?? (busy ? "loading" : internalStatus);

  useEffect(() => {
    return () => {
      if (resetTimerRef.current !== null) {
        window.clearTimeout(resetTimerRef.current);
      }
    };
  }, []);

  const scheduleReset = (delayMs: number) => {
    if (resetTimerRef.current !== null) {
      window.clearTimeout(resetTimerRef.current);
    }
    resetTimerRef.current = window.setTimeout(() => {
      setInternalStatus("idle");
      resetTimerRef.current = null;
    }, delayMs);
  };

  const handleClick = async (event: ReactMouseEvent<HTMLButtonElement>) => {
    if (disabled || busy || inFlightRef.current || status === "loading" || status === "success") {
      event.preventDefault();
      return;
    }

    onClick?.(event);

    if (!onAction) return;

    inFlightRef.current = true;
    setInternalStatus("loading");
    try {
      const outcome = await onAction();
      if (outcome === false) {
        setInternalStatus("idle");
      } else {
        setInternalStatus("success");
        scheduleReset(950);
      }
    } catch {
      setInternalStatus("error");
      scheduleReset(1100);
    } finally {
      inFlightRef.current = false;
    }
  };

  const isLocked = disabled || busy || status === "loading" || status === "success";

  return (
    <motion.button
      type={type}
      disabled={isLocked}
      aria-label={ariaLabel}
      aria-busy={status === "loading"}
      title={title}
      data-progress-button={status}
      className={`lg-progress-btn is-${status} ${className}`.trim()}
      whileTap={
        isLocked || prefersReducedMotion
          ? undefined
          : { scale: 0.97 }
      }
      animate={
        status === "error" && !prefersReducedMotion
          ? { x: [0, -5, 5, -3, 0] }
          : { x: 0 }
      }
      transition={
        status === "error"
          ? { duration: 0.28, ease: FEEL_EASE_CROSSFADE }
          : prefersReducedMotion
            ? { duration: 0.14 }
            : FEEL_SPRING_SMALL
      }
      onClick={(event) => {
        void handleClick(event);
      }}
    >
      <AnimatePresence mode="popLayout" initial={false}>
        {status === "loading" ? (
          <motion.span
            key="loading"
            className="lg-progress-content"
            initial={{ opacity: 0, scale: prefersReducedMotion ? 1 : 0.94 }}
            animate={{ opacity: 1, scale: 1 }}
            exit={{ opacity: 0, scale: prefersReducedMotion ? 1 : 0.94, transition: { duration: 0.06 } }}
            transition={{ duration: 0.14, ease: FEEL_EASE_CROSSFADE }}
          >
            <svg
              className="lg-btn-spinner"
              width="14"
              height="14"
              viewBox="0 0 16 16"
              fill="none"
              aria-hidden="true"
            >
              <circle
                cx="8"
                cy="8"
                r="6"
                stroke="currentColor"
                strokeOpacity="0.28"
                strokeWidth="2"
              />
              <path
                d="M14 8a6 6 0 0 0-6-6"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
              />
            </svg>
            <span>{loadingLabel}</span>
          </motion.span>
        ) : status === "success" ? (
          <motion.span
            key="success"
            className="lg-progress-content"
            initial={{ opacity: 0, scale: prefersReducedMotion ? 1 : 0.92 }}
            animate={{ opacity: 1, scale: 1 }}
            exit={{ opacity: 0, scale: prefersReducedMotion ? 1 : 0.95, transition: { duration: 0.06 } }}
            transition={prefersReducedMotion ? { duration: 0.12 } : FEEL_SPRING_SMALL}
          >
            <svg
              width="15"
              height="15"
              viewBox="0 0 16 16"
              fill="none"
              aria-hidden="true"
            >
              <motion.path
                d="M3.2 8.4L6.4 11.6L12.8 4.8"
                stroke="currentColor"
                strokeWidth="2.1"
                strokeLinecap="round"
                strokeLinejoin="round"
                initial={{ pathLength: prefersReducedMotion ? 1 : 0 }}
                animate={{ pathLength: 1 }}
                transition={{ duration: prefersReducedMotion ? 0.01 : 0.26, ease: FEEL_EASE_CROSSFADE }}
              />
            </svg>
            <span>{successLabel}</span>
          </motion.span>
        ) : status === "error" && errorLabel ? (
          <motion.span
            key="error"
            className="lg-progress-content"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0, transition: { duration: 0.06 } }}
            transition={{ duration: 0.12 }}
          >
            <span>{errorLabel}</span>
          </motion.span>
        ) : (
          <motion.span
            key="idle"
            className="lg-progress-content"
            initial={{ opacity: 0, scale: prefersReducedMotion ? 1 : 0.96 }}
            animate={{ opacity: 1, scale: 1 }}
            exit={{ opacity: 0, scale: prefersReducedMotion ? 1 : 0.96, transition: { duration: 0.06 } }}
            transition={{ duration: 0.12, ease: FEEL_EASE_CROSSFADE }}
          >
            {idleLabel}
          </motion.span>
        )}
      </AnimatePresence>
    </motion.button>
  );
}
