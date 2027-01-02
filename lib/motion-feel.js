"use strict";

/**
 * Shared physical feel tokens and pure animation helpers for LeadGlut.
 * One source of truth across desktop, touchsheets, pills, buttons, and skeletons:
 * - Small controls settle around ~300ms with minimal bounce.
 * - Large panels/sheets settle around ~500ms with calm, low-bounce springs.
 * - Animation properties stay strictly on transform and opacity.
 */

const FEEL_SPRING_SMALL = Object.freeze({
  type: "spring",
  stiffness: 460,
  damping: 34,
  mass: 0.9,
});

const FEEL_SPRING_LARGE = Object.freeze({
  type: "spring",
  stiffness: 300,
  damping: 32,
  mass: 1.05,
});

const FEEL_EASE_CROSSFADE = Object.freeze([0.22, 1, 0.36, 1]);

const SKELETON_HANDOFF_DELAY_MS = 200;
const SKELETON_CROSSFADE_S = 0.2;
const CARD_STAGGER_S = 0.05;
const CARD_STAGGER_CAP = 8;

const HOLD_CONFIRM_MS = 1000;

const STACK_RECEDE_SCALE = 0.92;
const STACK_RECEDE_RADIUS = 22;

const WORKSPACE_SECTION_ORDER = Object.freeze([
  "Overview",
  "Find leads",
  "Saved leads",
  "Wallet",
  "Refer & Earn",
  "Subscription",
  "Settings",
]);

const SAVED_FILTER_ORDER = Object.freeze([
  "all",
  "ready",
  "starred",
  "whatsapp_sent",
  "replied",
  "followup",
  "won",
  "no_website",
]);

/**
 * Computes directional slide polarity (+1 moving forward, -1 moving backward)
 * across an ordered list of tab or filter IDs so overlapping exits/enters travel
 * cleanly along the same axis without jumping.
 */
function computeDirectionalSlide(orderList, prevId, nextId) {
  if (!Array.isArray(orderList) || prevId === nextId) return 1;
  const prevIdx = orderList.indexOf(prevId);
  const nextIdx = orderList.indexOf(nextId);
  if (prevIdx === -1 || nextIdx === -1) return 1;
  return nextIdx >= prevIdx ? 1 : -1;
}

/**
 * Clamps normalized progress [0, 1] for 1-second hold-to-confirm controls.
 */
function resolveHoldProgress(elapsedMs, durationMs = HOLD_CONFIRM_MS) {
  const safeDuration = Math.max(250, Number(durationMs) || HOLD_CONFIRM_MS);
  const safeElapsed = Math.max(0, Number(elapsedMs) || 0);
  return Math.min(1, safeElapsed / safeDuration);
}

/**
 * Computes capped per-card reveal delay so visible cards ripple at 50ms steps
 * without making long lists wait seconds to appear.
 */
function resolveCardStaggerDelay(index, cap = CARD_STAGGER_CAP, stepS = CARD_STAGGER_S) {
  const safeIndex = Math.max(0, Number(index) || 0);
  const safeCap = Math.max(0, Number(cap) || 0);
  return Math.min(safeIndex, safeCap) * stepS;
}

/**
 * Safely triggers a light selection haptic tick where navigator.vibrate exists,
 * no-oping cleanly on Safari/iOS or restricted contexts.
 */
function triggerDetentHaptic(durationMs = 8) {
  if (typeof navigator === "undefined" || typeof navigator.vibrate !== "function") {
    return false;
  }
  try {
    return Boolean(navigator.vibrate(Math.max(1, Math.min(40, Math.round(durationMs)))));
  } catch {
    return false;
  }
}

module.exports = {
  CARD_STAGGER_CAP,
  CARD_STAGGER_S,
  FEEL_EASE_CROSSFADE,
  FEEL_SPRING_LARGE,
  FEEL_SPRING_SMALL,
  HOLD_CONFIRM_MS,
  SAVED_FILTER_ORDER,
  SKELETON_CROSSFADE_S,
  SKELETON_HANDOFF_DELAY_MS,
  STACK_RECEDE_RADIUS,
  STACK_RECEDE_SCALE,
  WORKSPACE_SECTION_ORDER,
  computeDirectionalSlide,
  resolveCardStaggerDelay,
  resolveHoldProgress,
  triggerDetentHaptic,
};
