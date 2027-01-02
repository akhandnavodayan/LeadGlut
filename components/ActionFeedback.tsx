"use client";

import { AnimatePresence, motion, useReducedMotion } from "framer-motion";
import { AlertCircle, Check, Loader2 } from "lucide-react";
import { GlassSurface } from "./GlassSurface";
import { GLASS_SPRING_450 } from "../lib/glass-refraction";

type ActionFeedbackProps = {
  state: "idle" | "loading" | "success" | "error";
  message?: string;
};

/**
 * In-page top-center morphing Island pill for server-confirmed action lifecycle.
 * Expands from a compact working capsule into confirmed success or error ONLY after
 * the async request resolves—never spoofing hardware notches or optimistic false positives.
 */
export function ActionFeedback({ state, message }: ActionFeedbackProps) {
  const prefersReducedMotion = useReducedMotion();
  const transition = prefersReducedMotion ? { duration: 0.08 } : GLASS_SPRING_450;

  return (
    <AnimatePresence>
      {state !== "idle" && (
        <div
          className="lg-action-island-region"
          role={state === "error" ? "alert" : "status"}
          aria-live={state === "error" ? "assertive" : "polite"}
          aria-atomic="true"
        >
          <motion.div
            layout
            initial={{ opacity: 0, scale: prefersReducedMotion ? 1 : 0.82, y: prefersReducedMotion ? 0 : -14 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: prefersReducedMotion ? 1 : 0.86, y: prefersReducedMotion ? 0 : -12 }}
            transition={transition}
            className="lg-action-island-motion"
          >
            <GlassSurface
              tone="dark"
              blur={18}
              tint={0.88}
              edge={0.92}
              bend={14}
              borderRadius={999}
              className={`lg-action-island-capsule is-${state}`}
            >
              <motion.span
                layout
                transition={transition}
                className={`lg-action-island-badge is-${state}`}
                aria-hidden="true"
              >
                {state === "loading" ? (
                  <Loader2 size={14} strokeWidth={2.3} className="lg-spin-icon" />
                ) : state === "success" ? (
                  <Check size={14} strokeWidth={2.5} />
                ) : (
                  <AlertCircle size={14} strokeWidth={2.3} />
                )}
              </motion.span>
              <motion.div layout transition={transition} className="lg-action-island-copy">
                <strong>
                  {state === "loading"
                    ? "LeadGlut"
                    : state === "success"
                      ? "Confirmed"
                      : "Action failed"}
                </strong>
                <span>
                  {message ||
                    (state === "loading"
                      ? "Syncing with server…"
                      : state === "success"
                        ? "Saved and confirmed"
                        : "Please try again")}
                </span>
              </motion.div>
            </GlassSurface>
          </motion.div>
        </div>
      )}
    </AnimatePresence>
  );
}
