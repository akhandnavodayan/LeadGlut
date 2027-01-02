"use client";

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from "react";
import { motion, useReducedMotion } from "framer-motion";
import { GlassSurface } from "./GlassSurface";
import { SmartLink } from "./SmartLink";
import {
  GLASS_SPRING_450,
  computePillVelocityStretch,
  projectPillDragTarget,
  type PillItemRect,
} from "../lib/glass-refraction";
import { FEEL_SPRING_SMALL } from "../lib/motion-feel";

export type LiquidPillItem = {
  id: string;
  label: string;
  href?: string;
  icon?: ReactNode;
  disabled?: boolean;
};

type LiquidGlassPillBarProps = {
  items: LiquidPillItem[];
  activeId: string;
  onSelect: (id: string) => void;
  ariaLabel: string;
  role?: "tablist" | "navigation";
  className?: string;
  buttonClassName?: string;
  activeButtonClassName?: string;
  tone?: "auto" | "light" | "dark";
  springPreset?: "small" | "glass";
};

/**
 * Interactive tab strip with a calm resting indicator pill that lifts into a refracting,
 * speed-stretching (<= 30%) magnifying lens (~1.1x interior) when pressed or dragged across tabs,
 * then settles seamlessly onto the nearest tab with a ~450ms spring without jumping on reversals.
 */
export function LiquidGlassPillBar({
  items,
  activeId,
  onSelect,
  ariaLabel,
  role = "tablist",
  className = "",
  buttonClassName = "",
  activeButtonClassName = "active",
  tone = "auto",
  springPreset = "small",
}: LiquidGlassPillBarProps) {
  const prefersReducedMotion = useReducedMotion();
  const trackRef = useRef<HTMLDivElement | null>(null);
  const buttonRefs = useRef<Record<string, HTMLElement | null>>({});
  const [rects, setRects] = useState<PillItemRect[]>([]);
  const [isPressed, setIsPressed] = useState(false);
  const [isDragging, setIsDragging] = useState(false);
  const [dragLeft, setDragLeft] = useState<number | null>(null);
  const [dragWidth, setDragWidth] = useState<number | null>(null);
  const [hoverTargetId, setHoverTargetId] = useState<string | null>(null);
  const [stretch, setStretch] = useState<{ scaleX: number; scaleY: number }>({
    scaleX: 1,
    scaleY: 1,
  });

  const dragStateRef = useRef<{
    active: boolean;
    pointerId: number | null;
    startClientX: number;
    startPillLeft: number;
    currentLeft: number;
    currentWidth: number;
    pillWidth: number;
    lastClientX: number;
    lastTime: number;
    velocity: number;
    didMove: boolean;
  }>({
    active: false,
    pointerId: null,
    startClientX: 0,
    startPillLeft: 0,
    currentLeft: 0,
    currentWidth: 80,
    pillWidth: 80,
    lastClientX: 0,
    lastTime: 0,
    velocity: 0,
    didMove: false,
  });
  const suppressClickRef = useRef(false);

  const measureRects = useCallback(() => {
    const track = trackRef.current;
    if (!track) return;
    const next: PillItemRect[] = [];
    for (const item of items) {
      const btn = buttonRefs.current[item.id];
      if (!btn) continue;
      next.push({
        id: item.id,
        left: btn.offsetLeft,
        width: btn.offsetWidth,
        disabled: item.disabled,
      });
    }
    setRects((prev) => {
      if (
        prev.length === next.length &&
        prev.every(
          (p, i) =>
            p.id === next[i].id &&
            Math.abs(p.left - next[i].left) < 0.5 &&
            Math.abs(p.width - next[i].width) < 0.5,
        )
      ) {
        return prev;
      }
      return next;
    });
  }, [items]);

  useEffect(() => {
    measureRects();
    const track = trackRef.current;
    if (!track) return;
    if (typeof ResizeObserver !== "undefined") {
      const ro = new ResizeObserver(() => measureRects());
      ro.observe(track);
      for (const item of items) {
        const btn = buttonRefs.current[item.id];
        if (btn) ro.observe(btn);
      }
      return () => ro.disconnect();
    }
    window.addEventListener("resize", measureRects, { passive: true });
    return () => window.removeEventListener("resize", measureRects);
  }, [items, measureRects]);

  const activeRect = useMemo(
    () => rects.find((r) => r.id === activeId) || rects[0] || null,
    [rects, activeId],
  );

  const trackWidth = useMemo(() => {
    if (rects.length === 0) return 0;
    const last = rects[rects.length - 1];
    return Math.max(0, last.left + last.width);
  }, [rects]);

  const interpolateWidthAt = useCallback(
    (centerX: number): number => {
      if (rects.length === 0) return 80;
      const clamped = projectPillDragTarget({
        pointerX: centerX,
        velocityPxPerSec: 0,
        itemRects: rects,
      });
      return clamped ? clamped.width : 80;
    },
    [rects],
  );

  const handleTrackPointerDown = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      if (prefersReducedMotion || event.button > 0 || rects.length === 0) return;
      const track = trackRef.current;
      if (!track) return;
      const trackBox = track.getBoundingClientRect();
      const localX = event.clientX - trackBox.left + track.scrollLeft;

      // Locate pressed tab or start from current active pill
      const pressedRect =
        rects.find((r) => localX >= r.left && localX <= r.left + r.width) || activeRect;
      if (!pressedRect) return;

      const startLeft = pressedRect.left;
      const startW = pressedRect.width;
      const now = performance.now();

      dragStateRef.current = {
        active: true,
        pointerId: event.pointerId,
        startClientX: event.clientX,
        startPillLeft: startLeft,
        currentLeft: startLeft,
        currentWidth: startW,
        pillWidth: startW,
        lastClientX: event.clientX,
        lastTime: now,
        velocity: 0,
        didMove: false,
      };
      suppressClickRef.current = false;
      setIsPressed(true);
      setHoverTargetId(pressedRect.id);
    },
    [activeRect, prefersReducedMotion, rects],
  );

  const handleTrackPointerMove = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      const state = dragStateRef.current;
      if (!state.active || event.pointerId !== state.pointerId || rects.length === 0) return;
      const track = trackRef.current;
      if (!track) return;

      const dx = event.clientX - state.startClientX;
      if (!state.didMove && Math.abs(dx) >= 6) {
        state.didMove = true;
        suppressClickRef.current = true;
        setIsDragging(true);
        try {
          track.setPointerCapture(event.pointerId);
        } catch {
          // Pointer capture unsupported in synthetic environments
        }
      }

      if (!state.didMove) return;

      const now = performance.now();
      const dt = Math.max(8, now - state.lastTime);
      const instantVelocity = ((event.clientX - state.lastClientX) / dt) * 1000;
      const reversed =
        state.velocity !== 0 &&
        instantVelocity !== 0 &&
        Math.sign(state.velocity) !== Math.sign(instantVelocity);
      state.velocity = reversed ? instantVelocity : state.velocity * 0.45 + instantVelocity * 0.55;
      state.lastClientX = event.clientX;
      state.lastTime = now;

      const firstLeft = rects[0].left;
      const last = rects[rects.length - 1];
      const maxLeft = Math.max(firstLeft, last.left + last.width - state.pillWidth);
      const rawLeft = state.startPillLeft + dx;

      // Rubber-band edge resistance beyond the first/last tab
      let clampedLeft = rawLeft;
      if (rawLeft < firstLeft) {
        clampedLeft = firstLeft - (firstLeft - rawLeft) * 0.24;
      } else if (rawLeft > maxLeft) {
        clampedLeft = maxLeft + (rawLeft - maxLeft) * 0.24;
      }

      const pointerCenter = clampedLeft + state.pillWidth / 2;
      const dynamicWidth = interpolateWidthAt(pointerCenter);
      const clampedDynamicLeft =
        clampedLeft + (state.pillWidth - dynamicWidth) * 0.5;
      const nearest = projectPillDragTarget({
        pointerX: pointerCenter,
        velocityPxPerSec: 0,
        itemRects: rects,
      });

      state.currentLeft = clampedDynamicLeft;
      state.currentWidth = dynamicWidth;
      setDragLeft(clampedDynamicLeft);
      setDragWidth(dynamicWidth);
      setHoverTargetId(nearest?.id || null);
      setStretch(computePillVelocityStretch(state.velocity));
    },
    [interpolateWidthAt, rects],
  );

  const finishDrag = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      const state = dragStateRef.current;
      if (!state.active || (state.pointerId !== null && event.pointerId !== state.pointerId)) {
        return;
      }
      const track = trackRef.current;
      if (track && state.didMove) {
        try {
          if (track.hasPointerCapture?.(event.pointerId)) {
            track.releasePointerCapture(event.pointerId);
          }
        } catch {
          // Ignore synthetic release errors
        }
      }

      const wasDragged = state.didMove;
      const currentLeft = state.currentLeft;
      const currentW = state.currentWidth || state.pillWidth;
      const target = wasDragged
        ? projectPillDragTarget({
            pointerX: currentLeft + currentW / 2,
            velocityPxPerSec: state.velocity,
            itemRects: rects,
          })
        : null;

      dragStateRef.current.active = false;
      dragStateRef.current.pointerId = null;
      setIsPressed(false);
      setIsDragging(false);
      setDragLeft(null);
      setDragWidth(null);
      setHoverTargetId(null);
      setStretch({ scaleX: 1, scaleY: 1 });

      if (wasDragged && target && target.id !== activeId) {
        onSelect(target.id);
      }

      if (wasDragged) {
        window.setTimeout(() => {
          suppressClickRef.current = false;
        }, 50);
      } else {
        suppressClickRef.current = false;
      }
    },
    [activeId, onSelect, rects],
  );

  const pillTargetLeft = isDragging && dragLeft !== null ? dragLeft : (activeRect?.left ?? 0);
  const pillTargetWidth = isDragging && dragWidth !== null ? dragWidth : (activeRect?.width ?? 0);
  const isLifted = (isPressed || isDragging) && !prefersReducedMotion;
  const highlightedId = isDragging && hoverTargetId ? hoverTargetId : activeId;

  const pillTransition = prefersReducedMotion
    ? { duration: 0.01 }
    : isDragging
      ? { type: "spring" as const, stiffness: 520, damping: 36, mass: 0.55 }
      : springPreset === "small"
        ? FEEL_SPRING_SMALL
        : GLASS_SPRING_450;

  return (
    <div
      ref={trackRef}
      role={role}
      aria-label={ariaLabel}
      data-glass-pill="true"
      data-dragging={isDragging ? "true" : "false"}
      className={`lg-pill-bar ${className}`.trim()}
      onPointerDown={handleTrackPointerDown}
      onPointerMove={handleTrackPointerMove}
      onPointerUp={finishDrag}
      onPointerCancel={finishDrag}
    >
      {activeRect && pillTargetWidth > 0 && (
        <motion.div
          aria-hidden="true"
          className={`lg-pill-indicator${isLifted ? " is-lifted" : ""}`}
          initial={false}
          animate={{
            x: pillTargetLeft,
            width: pillTargetWidth,
            scaleX: isLifted ? stretch.scaleX : 1,
            scaleY: isLifted ? stretch.scaleY * 1.16 : 1,
          }}
          transition={pillTransition}
        >
          <GlassSurface
            blur={isLifted ? 6 : 12}
            tint={isLifted ? 0.34 : 0.64}
            edge={isLifted ? 1 : 0.78}
            bend={isLifted ? 22 : 6}
            tone={tone}
            borderRadius={999}
            enforceAccessibleFloor={!isLifted}
            className="lg-pill-glass-lens"
          >
            {isLifted && trackWidth > 0 && (
              <div
                className="lg-pill-magnifier-track"
                style={{
                  width: `${trackWidth}px`,
                  transform: `translate3d(${-pillTargetLeft}px, 0, 0) scale(1.09)`,
                }}
              >
                {items.map((item) => (
                  <span
                    key={`mag-${item.id}`}
                    className="lg-pill-magnifier-item"
                    style={{
                      width: `${rects.find((r) => r.id === item.id)?.width || 80}px`,
                    }}
                  >
                    {item.icon}
                    <span>{item.label}</span>
                  </span>
                ))}
              </div>
            )}
          </GlassSurface>
        </motion.div>
      )}

      {items.map((item) => {
        const isSelected = highlightedId === item.id;
        const itemClass = `lg-pill-btn ${buttonClassName} ${isSelected ? activeButtonClassName : ""}`.trim();
        const onItemClick = (event: { preventDefault: () => void }) => {
          if (suppressClickRef.current) {
            event.preventDefault();
            return;
          }
          if (item.id !== activeId) {
            onSelect(item.id);
          }
        };

        if (item.href) {
          const isHashLink = item.href.startsWith("#");
          return (
            <span
              key={item.id}
              ref={(el) => {
                buttonRefs.current[item.id] = el;
              }}
              className="lg-pill-link-wrap"
            >
              {isHashLink ? (
                <a
                  href={item.href}
                  aria-current={role === "navigation" && activeId === item.id ? "page" : undefined}
                  className={itemClass}
                  onClick={onItemClick}
                >
                  {item.icon}
                  <span>{item.label}</span>
                </a>
              ) : (
                <SmartLink
                  href={item.href}
                  aria-current={role === "navigation" && activeId === item.id ? "page" : undefined}
                  className={itemClass}
                  onClick={onItemClick}
                >
                  {item.icon}
                  <span>{item.label}</span>
                </SmartLink>
              )}
            </span>
          );
        }

        return (
          <button
            key={item.id}
            ref={(el) => {
              buttonRefs.current[item.id] = el;
            }}
            type="button"
            role={role === "tablist" ? "tab" : undefined}
            aria-selected={role === "tablist" ? activeId === item.id : undefined}
            aria-current={role === "navigation" && activeId === item.id ? "page" : undefined}
            disabled={item.disabled}
            className={itemClass}
            onClick={onItemClick}
          >
            {item.icon}
            <span>{item.label}</span>
          </button>
        );
      })}
    </div>
  );
}
