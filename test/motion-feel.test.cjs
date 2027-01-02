"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");

const {
  CARD_STAGGER_CAP,
  CARD_STAGGER_S,
  FEEL_SPRING_LARGE,
  FEEL_SPRING_SMALL,
  HOLD_CONFIRM_MS,
  SAVED_FILTER_ORDER,
  SKELETON_HANDOFF_DELAY_MS,
  STACK_RECEDE_SCALE,
  WORKSPACE_SECTION_ORDER,
  computeDirectionalSlide,
  resolveCardStaggerDelay,
  resolveHoldProgress,
  triggerDetentHaptic,
} = require("../lib/motion-feel");

const {
  READABLE_FIELDS,
  projectSavedLeadForRole,
} = require("../lib/field-permissions");

const { LeadsPatchSchema } = require("../lib/validation-schemas-core");

const ROOT = path.resolve(__dirname, "..");

test("motion-feel tokens & helpers keep springs unified, capped stagger, and 1000ms hold progress", () => {
  // Springs use spring physics with low bounce (~300ms small, ~500ms large)
  assert.equal(FEEL_SPRING_SMALL.type, "spring");
  assert.equal(FEEL_SPRING_LARGE.type, "spring");
  assert.ok(FEEL_SPRING_SMALL.stiffness > FEEL_SPRING_LARGE.stiffness);
  assert.equal(SKELETON_HANDOFF_DELAY_MS, 200);
  assert.equal(HOLD_CONFIRM_MS, 1000);
  assert.equal(STACK_RECEDE_SCALE, 0.92);

  // Directional tab & filter slide signs
  assert.equal(
    computeDirectionalSlide(WORKSPACE_SECTION_ORDER, "Overview", "Saved leads"),
    1,
  );
  assert.equal(
    computeDirectionalSlide(WORKSPACE_SECTION_ORDER, "Wallet", "Saved leads"),
    -1,
  );
  assert.equal(
    computeDirectionalSlide(SAVED_FILTER_ORDER, "all", "starred"),
    1,
  );
  assert.equal(
    computeDirectionalSlide(SAVED_FILTER_ORDER, "followup", "ready"),
    -1,
  );
  assert.equal(computeDirectionalSlide(WORKSPACE_SECTION_ORDER, "Unknown", "Overview"), 1);

  // Hold progress clamps strictly [0, 1] for 1000ms fill
  assert.equal(resolveHoldProgress(-50, 1000), 0);
  assert.equal(resolveHoldProgress(500, 1000), 0.5);
  assert.equal(resolveHoldProgress(1250, 1000), 1);

  // Stagger delay increments 50ms per card and caps cleanly
  assert.equal(resolveCardStaggerDelay(0), 0);
  assert.equal(resolveCardStaggerDelay(1), CARD_STAGGER_S);
  assert.equal(resolveCardStaggerDelay(3), 3 * CARD_STAGGER_S);
  assert.equal(resolveCardStaggerDelay(99), CARD_STAGGER_CAP * CARD_STAGGER_S);

  // Haptic helper fails safely in Node/Safari without navigator.vibrate
  const prevNav = globalThis.navigator;
  try {
    Object.defineProperty(globalThis, "navigator", { value: {}, configurable: true });
    assert.equal(triggerDetentHaptic(8), false);

    let vibratedMs = 0;
    Object.defineProperty(globalThis, "navigator", {
      value: {
        vibrate: (ms) => {
          vibratedMs = ms;
          return true;
        },
      },
      configurable: true,
    });
    assert.equal(triggerDetentHaptic(8), true);
    assert.equal(vibratedMs, 8);
  } finally {
    if (prevNav === undefined) delete globalThis.navigator;
    else Object.defineProperty(globalThis, "navigator", { value: prevNav, configurable: true });
  }
});

test("isFavorite persists safely across LeadsPatchSchema and RBAC saved lead projections", () => {
  const validPatch = LeadsPatchSchema.safeParse({ leadId: "lead_123", isFavorite: true });
  assert.equal(validPatch.success, true);

  const invalidPatch = LeadsPatchSchema.safeParse({ leadId: "lead_123", isFavorite: "yes" });
  assert.equal(invalidPatch.success, false);

  assert.ok(READABLE_FIELDS.savedLeadOwner.includes("isFavorite"));
  assert.ok(READABLE_FIELDS.savedLeadTelecaller.includes("isFavorite"));

  const projectedOwner = projectSavedLeadForRole({ id: "l1", name: "Acme", isFavorite: true }, "owner");
  const projectedTele = projectSavedLeadForRole({ id: "l1", name: "Acme", isFavorite: true }, "telecaller");
  assert.equal(projectedOwner.isFavorite, true);
  assert.equal(projectedTele.isFavorite, true);
});

test("Step 0 & Step 1 components enforce reduced motion, 1s destructive hold, ButtonToProgress, LiquidHeart & StackRecede", () => {
  const layoutSrc = fs.readFileSync(path.join(ROOT, "app/layout.tsx"), "utf8");
  const feelSrc = fs.readFileSync(path.join(ROOT, "components/MotionFeel.tsx"), "utf8");
  const holdSrc = fs.readFileSync(path.join(ROOT, "components/HoldToConfirmButton.tsx"), "utf8");
  const heartSrc = fs.readFileSync(path.join(ROOT, "components/LiquidHeartButton.tsx"), "utf8");
  const btnProgressSrc = fs.readFileSync(path.join(ROOT, "components/ButtonToProgress.tsx"), "utf8");
  const sheetSrc = fs.readFileSync(path.join(ROOT, "components/RubberBandSheet.tsx"), "utf8");
  const crmSrc = fs.readFileSync(path.join(ROOT, "components/dashboard/LeadCrmModal.tsx"), "utf8");
  const auditSrc = fs.readFileSync(path.join(ROOT, "components/dashboard/LeadAuditQuoteModal.tsx"), "utf8");
  const inboxSrc = fs.readFileSync(path.join(ROOT, "components/dashboard/LeadInboxModal.tsx"), "utf8");
  const queueSrc = fs.readFileSync(path.join(ROOT, "components/dashboard/OutreachQueueModal.tsx"), "utf8");
  const dashSrc = fs.readFileSync(path.join(ROOT, "components/DashboardClient.tsx"), "utf8");
  const cssSrc = fs.readFileSync(path.join(ROOT, "app/globals.css"), "utf8");

  assert.match(layoutSrc, /<MotionFeelRoot>\{children\}<\/MotionFeelRoot>/);
  assert.match(feelSrc, /<MotionConfig reducedMotion="user">/);
  assert.match(feelSrc, /SKELETON_HANDOFF_DELAY_MS/);
  assert.match(feelSrc, /window\.addEventListener\("popstate"/);
  assert.match(feelSrc, /STACK_RECEDE_SCALE/);

  assert.match(holdSrc, /holdDurationMs = HOLD_CONFIRM_MS/);
  assert.match(heartSrc, /<clipPath id=\{clipId\}>/);
  assert.match(heartSrc, /aria-pressed=\{active\}/);
  assert.match(btnProgressSrc, /inFlightRef\.current/);
  assert.match(btnProgressSrc, /pathLength:\s*prefersReducedMotion\s*\?\s*1\s*:\s*0/);
  assert.match(sheetSrc, /useModalBackDismiss/);
  assert.match(sheetSrc, /lg-sheet-grabber/);

  // Saved leads overlays all share StackRecedeBackdrop + RubberBandSheet
  for (const src of [crmSrc, auditSrc, inboxSrc, queueSrc]) {
    assert.match(src, /<StackRecedeBackdrop/);
    assert.match(src, /<RubberBandSheet/);
  }
  assert.match(crmSrc, /<ButtonToProgress/);
  assert.match(auditSrc, /<ButtonToProgress/);
  assert.match(inboxSrc, /<ButtonToProgress/);

  // Saved leads integrates StackRecedeStage, LiquidHeartButton, HoldToConfirm bulk delete & ButtonToProgress
  assert.match(dashSrc, /<StackRecedeStage active=\{hasActiveSheetOverlay\}>/);
  assert.match(dashSrc, /<LiquidHeartButton/);
  assert.match(dashSrc, /toggleLeadFavorite/);
  assert.match(dashSrc, /HoldToConfirmButton[\s\S]*selectedSavedLeadIds\.length/);
  assert.match(dashSrc, /<ButtonToProgress[\s\S]*saveDefaultChannelPitch/);
  assert.match(dashSrc, /useDelayedSkeleton/);

  // Active 0.97 tap scale & 44px mobile touch target sizing & left-stripe removal
  assert.match(cssSrc, /transform:\s*scale\(0\.97\)\s*!important/);
  assert.match(cssSrc, /\.saved-heart-btn[\s\S]*min-height:\s*44px/);
  assert.doesNotMatch(cssSrc, /\.lead-reply-snippet\s*\{[^}]*border-left:\s*2px solid #4f8d59/);
});
