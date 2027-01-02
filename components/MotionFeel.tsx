"use client";

import {
  createContext,
  useContext,
  useEffect,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
} from "react";
import { MotionConfig, motion, useReducedMotion } from "framer-motion";
import {
  FEEL_EASE_CROSSFADE,
  FEEL_SPRING_LARGE,
  SKELETON_HANDOFF_DELAY_MS,
  STACK_RECEDE_RADIUS,
  STACK_RECEDE_SCALE,
} from "../lib/motion-feel";

/**
 * Root motion policy wrapper so the entire app respects system reduced-motion preferences
 * while keeping transform/opacity springs unified.
 */
export function MotionFeelRoot({ children }: { children: ReactNode }) {
  return <MotionConfig reducedMotion="user">{children}</MotionConfig>;
}

/**
 * Suppresses skeleton placeholders if data resolves within 200ms (`delayMs`),
 * preventing harsh skeleton flashes on fast responses.
 */
export function useDelayedSkeleton(loading: boolean, delayMs = SKELETON_HANDOFF_DELAY_MS): boolean {
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    if (!loading) {
      setVisible(false);
      return;
    }
    const timer = window.setTimeout(() => {
      setVisible(true);
    }, Math.max(0, delayMs));
    return () => window.clearTimeout(timer);
  }, [loading, delayMs]);

  return loading && visible;
}

const activeBackTokens: string[] = [];
const pendingCleanupBySheetKey = new Map<string, { timer: number; token: string }>();
let suppressNextPopCount = 0;
const BackDismissClaimedContext = createContext(false);

/**
 * Synchronizes modal/bottom-sheet open state with browser history so mobile hardware/browser
 * Back closes the topmost sheet cleanly without leaving orphaned history entries.
 * Deduplicates nested overlays via BackDismissClaimedContext and tolerates React StrictMode remounts.
 */
export function useModalBackDismiss(
  open: boolean,
  onClose?: () => void,
  sheetKey = "sheet",
) {
  const alreadyClaimed = useContext(BackDismissClaimedContext);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const pushedTokenRef = useRef<string | null>(null);
  const closedByPopRef = useRef(false);

  useEffect(() => {
    if (alreadyClaimed || !open || !onCloseRef.current || typeof window === "undefined") return;

    const pending = pendingCleanupBySheetKey.get(sheetKey);
    let token: string;
    if (pending) {
      window.clearTimeout(pending.timer);
      pendingCleanupBySheetKey.delete(sheetKey);
      token = pending.token;
    } else {
      token = `${sheetKey}:${Date.now()}:${Math.random().toString(36).slice(2, 7)}`;
      activeBackTokens.push(token);
      try {
        const prevState =
          window.history.state && typeof window.history.state === "object"
            ? window.history.state
            : {};
        window.history.pushState(
          { ...prevState, __leadglutSheet: token },
          "",
        );
      } catch {
        const idx = activeBackTokens.lastIndexOf(token);
        if (idx !== -1) activeBackTokens.splice(idx, 1);
        pushedTokenRef.current = null;
        return;
      }
    }

    pushedTokenRef.current = token;
    closedByPopRef.current = false;

    const handlePopState = () => {
      if (suppressNextPopCount > 0) {
        suppressNextPopCount -= 1;
        return;
      }
      const myToken = pushedTokenRef.current;
      if (!myToken) return;
      const topToken = activeBackTokens[activeBackTokens.length - 1];
      if (topToken === myToken) {
        closedByPopRef.current = true;
        onCloseRef.current?.();
      }
    };

    window.addEventListener("popstate", handlePopState);
    return () => {
      window.removeEventListener("popstate", handlePopState);
      const myToken = pushedTokenRef.current;
      pushedTokenRef.current = null;
      if (!myToken) return;

      if (closedByPopRef.current) {
        const idx = activeBackTokens.lastIndexOf(myToken);
        if (idx !== -1) activeBackTokens.splice(idx, 1);
        return;
      }

      const timer = window.setTimeout(() => {
        pendingCleanupBySheetKey.delete(sheetKey);
        const idx = activeBackTokens.lastIndexOf(myToken);
        if (idx !== -1) activeBackTokens.splice(idx, 1);
        if (
          window.history.state &&
          typeof window.history.state === "object" &&
          (window.history.state as { __leadglutSheet?: string }).__leadglutSheet === myToken
        ) {
          suppressNextPopCount += 1;
          try {
            window.history.back();
          } catch {
            suppressNextPopCount = Math.max(0, suppressNextPopCount - 1);
          }
        }
      }, 40);

      pendingCleanupBySheetKey.set(sheetKey, { timer, token: myToken });
    };
  }, [alreadyClaimed, open, sheetKey]);
}

/**
 * Wraps the active screen content so opening any sheet/modal gracefully scales the background
 * workspace to 0.92 with rounded corners against a recessed dark backdrop, while keeping
 * `transform: none` at rest so sticky headers and navigation never break.
 */
export function StackRecedeStage({
  active,
  className = "",
  children,
}: {
  active: boolean;
  className?: string;
  children: ReactNode;
}) {
  const prefersReducedMotion = useReducedMotion();
  const isReceded = active && !prefersReducedMotion;
  const [originY, setOriginY] = useState<string>("35vh");

  useEffect(() => {
    if (!isReceded || typeof window === "undefined") return;
    const center = Math.round(window.scrollY + window.innerHeight * 0.38);
    setOriginY(`${Math.max(120, center)}px`);
  }, [isReceded]);

  return (
    <div className={`lg-recede-root${active ? " is-receded" : ""}`}>
      <motion.div
        className={`lg-workspace-stage ${className}`.trim()}
        data-receded={isReceded ? "true" : "false"}
        initial={false}
        style={isReceded ? { transformOrigin: `50% ${originY}` } : undefined}
        animate={{
          scale: isReceded ? STACK_RECEDE_SCALE : 1,
          borderRadius: isReceded ? STACK_RECEDE_RADIUS : 0,
        }}
        transformTemplate={(_, generated) => {
          if (!generated || generated === "none" || generated === "scale(1)" || generated === "translateZ(0)") {
            return "none";
          }
          return generated;
        }}
        transition={
          prefersReducedMotion
            ? { duration: 0.16, ease: FEEL_EASE_CROSSFADE }
            : FEEL_SPRING_LARGE
        }
      >
        {children}
      </motion.div>
    </div>
  );
}

/**
 * Soft dimmed backdrop synced with sheet motion and Back-button dismissal.
 */
export function StackRecedeBackdrop({
  open,
  onClose,
  busy = false,
  className = "",
  children,
  sheetKey = "modal",
}: {
  open: boolean;
  onClose?: () => void;
  busy?: boolean;
  className?: string;
  children: ReactNode;
  sheetKey?: string;
}) {
  const prefersReducedMotion = useReducedMotion();
  useModalBackDismiss(open, !busy ? onClose : undefined, sheetKey);

  useEffect(() => {
    if (!open || busy || !onClose) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        onClose();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [busy, onClose, open]);

  if (!open) return null;

  const handleBackdropClick = (event: ReactMouseEvent<HTMLDivElement>) => {
    if (event.target !== event.currentTarget || busy) return;
    onClose?.();
  };

  return (
    <BackDismissClaimedContext.Provider value={Boolean(open && !busy && onClose)}>
      <motion.div
        className={`modal-backdrop lg-recede-backdrop ${className}`.trim()}
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        exit={{ opacity: 0 }}
        transition={{ duration: prefersReducedMotion ? 0.12 : 0.2, ease: FEEL_EASE_CROSSFADE }}
        onClick={handleBackdropClick}
      >
        {children}
      </motion.div>
    </BackDismissClaimedContext.Provider>
  );
}
