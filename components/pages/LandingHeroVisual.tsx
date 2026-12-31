"use client";

import dynamic from "next/dynamic";
import { MotionConfig, motion, useMotionValue, useSpring, useTransform } from "framer-motion";
import { BadgeCheck, Sparkles } from "lucide-react";
import { useEffect, useRef } from "react";

const SageOrbCanvas = dynamic(() => import("./SageOrbCanvas"), {
  ssr: false,
});

export function LandingHeroVisual() {
  const visualRef = useRef<HTMLDivElement>(null);
  const pointerX = useMotionValue(0);
  const pointerY = useMotionValue(0);
  const smoothX = useSpring(pointerX, { stiffness: 90, damping: 22 });
  const smoothY = useSpring(pointerY, { stiffness: 90, damping: 22 });
  const oppositeX = useTransform(smoothX, (value) => value * -0.65);

  useEffect(() => {
    const visual = visualRef.current;
    if (!visual) return;
    const handlePointerMove = (event: PointerEvent) => {
      if (event.pointerType !== "mouse") return;
      const bounds = visual.getBoundingClientRect();
      pointerX.set(((event.clientX - bounds.left) / bounds.width - 0.5) * 2);
      pointerY.set(((event.clientY - bounds.top) / bounds.height - 0.5) * 2);
    };
    const resetPointer = () => {
      pointerX.set(0);
      pointerY.set(0);
    };
    visual.addEventListener("pointermove", handlePointerMove, { passive: true });
    visual.addEventListener("pointerleave", resetPointer);
    return () => {
      visual.removeEventListener("pointermove", handlePointerMove);
      visual.removeEventListener("pointerleave", resetPointer);
    };
  }, [pointerX, pointerY]);

  return (
    <MotionConfig reducedMotion="user">
      <div className="hero-visual landing-orb-visual" ref={visualRef}>
      <div className="glow"></div>
      <div className="orb-canvas" aria-hidden="true">
        <SageOrbCanvas />
      </div>
      <div className="orb-word" aria-hidden="true">
        find
        <br />
        your
        <br />
        fit
      </div>
      <motion.div
        className="float-card card-top glass-status-card"
        style={{ x: smoothX, y: smoothY }}
      >
        <span className="mini-avatar coral">
          <Sparkles size={14} />
        </span>
        <span>
          <span className="font-semibold">New lead match</span>
          <small>Ready to review</small>
        </span>
        <span className="match">High intent</span>
      </motion.div>
      <motion.div
        className="float-card card-bottom glass-status-card"
        style={{ x: oppositeX, y: smoothY }}
      >
        <span className="check-circle">
          <BadgeCheck size={16} />
        </span>
        <span>
          <span className="font-semibold">Workspace ready</span>
          <small>Start reviewing leads</small>
        </span>
      </motion.div>
      <span className="sparkle-one" aria-hidden="true">✦</span>
      <span className="sparkle-two" aria-hidden="true">✦</span>
      </div>
    </MotionConfig>
  );
}
