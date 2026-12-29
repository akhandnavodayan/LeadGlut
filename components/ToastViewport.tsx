"use client";

import { useEffect, useState } from "react";
import { AlertCircle, AlertTriangle, CheckCircle2, Info, RotateCcw, X } from "lucide-react";

export type AppToastItem = {
  id: string;
  type: "success" | "error" | "warning" | "info";
  message: string;
  actionLabel?: string;
  onAction?: () => void | Promise<void>;
  durationMs?: number;
};

type ToastListener = (items: AppToastItem[]) => void;

const listeners = new Set<ToastListener>();
let toastItems: AppToastItem[] = [];
const timers = new Map<string, number>();

function emit() {
  for (const listener of listeners) {
    listener([...toastItems]);
  }
}

export function dismissAppToast(id: string) {
  const timer = timers.get(id);
  if (timer) {
    window.clearTimeout(timer);
    timers.delete(id);
  }
  toastItems = toastItems.filter((item) => item.id !== id);
  emit();
}

export function pushAppToast(input: {
  type?: "success" | "error" | "warning" | "info";
  message: string;
  actionLabel?: string;
  onAction?: () => void | Promise<void>;
  durationMs?: number;
}) {
  const text = String(input.message || "").trim();
  if (!text || typeof window === "undefined") return "";
  const id = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const duration =
    typeof input.durationMs === "number"
      ? Math.max(0, input.durationMs)
      : input.type === "error"
        ? 0
        : input.onAction
          ? 9000
          : 4200;
  const item: AppToastItem = {
    id,
    type: input.type || "info",
    message: text,
    actionLabel: input.actionLabel,
    onAction: input.onAction,
    durationMs: duration,
  };
  toastItems = [...toastItems.slice(-3), item];
  emit();
  if (duration > 0) {
    const handle = window.setTimeout(() => dismissAppToast(id), duration);
    timers.set(id, handle);
  }
  return id;
}

export function ToastViewport() {
  const [items, setItems] = useState<AppToastItem[]>(() => [...toastItems]);

  useEffect(() => {
    const listener: ToastListener = (next) => setItems(next);
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  }, []);

  if (items.length === 0) return null;

  return (
    <div className="toast-stack" role="region" aria-label="Notifications">
      {items.map((item) => {
        const Icon =
          item.type === "success"
            ? CheckCircle2
            : item.type === "error"
              ? AlertCircle
              : item.type === "warning"
                ? AlertTriangle
                : Info;
        const isError = item.type === "error";
        return (
          <div
            key={item.id}
            className={`toast-card toast-${item.type}`}
            role={isError ? "alert" : "status"}
            aria-live={isError ? "assertive" : "polite"}
            aria-atomic="true"
          >
            <span className="toast-icon" aria-hidden="true">
              <Icon size={16} strokeWidth={2.1} />
            </span>
            <span className="toast-message">{item.message}</span>
            {item.actionLabel && item.onAction && (
              <button
                type="button"
                className="toast-undo-btn"
                onClick={() => {
                  const fn = item.onAction;
                  dismissAppToast(item.id);
                  if (fn) void fn();
                }}
              >
                <RotateCcw size={12} strokeWidth={2.2} aria-hidden="true" />
                {item.actionLabel}
              </button>
            )}
            <button
              type="button"
              className="toast-close-btn"
              aria-label="Dismiss notification"
              onClick={() => dismissAppToast(item.id)}
            >
              <X size={14} />
            </button>
          </div>
        );
      })}
    </div>
  );
}
