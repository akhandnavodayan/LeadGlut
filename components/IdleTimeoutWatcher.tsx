"use client";

import { useEffect, useRef, useState } from "react";
import { Clock } from "lucide-react";
import {
  IDLE_WARNING_WINDOW_MS,
  USER_IDLE_TIMEOUT_MS,
  buildDraftStorageKey,
  computeIdlePhase,
  parseDraftRecord,
  serializeDraftRecord,
} from "../lib/idle-session-core";
import { pushAppToast } from "./ToastViewport";

export function saveLocalDraft(scope: string, uid: string | null | undefined, payload: unknown) {
  if (typeof window === "undefined" || !uid) return;
  try {
    const key = buildDraftStorageKey(scope, uid);
    window.localStorage.setItem(key, serializeDraftRecord(payload));
  } catch {
    // Ignore storage quota / private mode errors
  }
}

export function loadLocalDraft<T = Record<string, unknown>>(
  scope: string,
  uid: string | null | undefined,
): { savedAtMs: number; data: T } | null {
  if (typeof window === "undefined" || !uid) return null;
  try {
    const key = buildDraftStorageKey(scope, uid);
    const parsed = parseDraftRecord<T>(window.localStorage.getItem(key));
    if (!parsed) {
      window.localStorage.removeItem(key);
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export function clearLocalDraft(scope: string, uid: string | null | undefined) {
  if (typeof window === "undefined" || !uid) return;
  try {
    window.localStorage.removeItem(buildDraftStorageKey(scope, uid));
  } catch {
    // Ignore storage errors
  }
}

export function IdleTimeoutWatcher({
  enabled,
  timeoutMs = USER_IDLE_TIMEOUT_MS,
  label = "account",
  onSaveDraft,
  onIdleLogout,
}: {
  enabled: boolean;
  timeoutMs?: number;
  label?: string;
  onSaveDraft?: () => void;
  onIdleLogout: () => Promise<void> | void;
}) {
  const lastActivityRef = useRef<number>(Date.now());
  const draftSavedRef = useRef(false);
  const loggedOutRef = useRef(false);
  const onSaveDraftRef = useRef(onSaveDraft);
  const onIdleLogoutRef = useRef(onIdleLogout);
  const [warningSec, setWarningSec] = useState<number | null>(null);

  onSaveDraftRef.current = onSaveDraft;
  onIdleLogoutRef.current = onIdleLogout;

  const resetActivity = () => {
    lastActivityRef.current = Date.now();
    draftSavedRef.current = false;
    setWarningSec(null);
  };

  useEffect(() => {
    if (!enabled) {
      setWarningSec(null);
      return;
    }
    lastActivityRef.current = Date.now();
    draftSavedRef.current = false;
    loggedOutRef.current = false;

    const events: Array<keyof WindowEventMap> = [
      "pointerdown",
      "keydown",
      "scroll",
      "touchstart",
      "click",
    ];

    const bump = () => {
      // Only clear warning explicitly via "Stay signed in" once countdown starts,
      // or extend normally while still in active window.
      const state = computeIdlePhase({
        lastActivityMs: lastActivityRef.current,
        nowMs: Date.now(),
        timeoutMs,
        warningWindowMs: IDLE_WARNING_WINDOW_MS,
      });
      if (state.phase === "active") {
        lastActivityRef.current = Date.now();
      }
    };

    for (const ev of events) {
      window.addEventListener(ev, bump, { passive: true });
    }

    const timer = window.setInterval(() => {
      if (loggedOutRef.current) return;
      const state = computeIdlePhase({
        lastActivityMs: lastActivityRef.current,
        nowMs: Date.now(),
        timeoutMs,
        warningWindowMs: IDLE_WARNING_WINDOW_MS,
      });
      if (state.phase === "warning") {
        if (!draftSavedRef.current) {
          draftSavedRef.current = true;
          try {
            onSaveDraftRef.current?.();
          } catch {
            // Best-effort draft save
          }
        }
        setWarningSec(state.remainingSec);
      } else if (state.phase === "expired") {
        loggedOutRef.current = true;
        setWarningSec(null);
        try {
          onSaveDraftRef.current?.();
        } catch {
          // Best-effort draft save
        }
        pushAppToast({
          type: "info",
          message: `Signed out of ${label} after inactivity. Unsaved drafts were saved locally.`,
          durationMs: 0,
        });
        void fetch("/api/auth/logout", { method: "POST", keepalive: true }).catch(() => undefined);
        void onIdleLogoutRef.current();
      } else {
        setWarningSec(null);
      }
    }, 5_000);

    return () => {
      window.clearInterval(timer);
      for (const ev of events) {
        window.removeEventListener(ev, bump);
      }
    };
  }, [enabled, timeoutMs, label]);

  if (!enabled || warningSec === null) return null;

  return (
    <div className="idle-warning-banner" role="status" aria-live="polite">
      <div className="idle-warning-copy">
        <Clock size={15} />
        <span>
          Inactive session: signing out of your {label} in <strong>{warningSec}s</strong> (unsaved drafts saved).
        </span>
      </div>
      <button type="button" className="primary-button macos-control" onClick={resetActivity}>
        Stay signed in
      </button>
    </div>
  );
}
