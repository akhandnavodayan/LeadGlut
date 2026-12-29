"use client";

import { useEffect } from "react";

function sendErrorBeacon(payload: {
  message: string;
  stack?: string;
  route?: string;
  severity?: "warn" | "error" | "critical";
}) {
  if (!payload.message || typeof window === "undefined") return;
  try {
    const body = JSON.stringify({
      message: payload.message.slice(0, 350),
      stack: (payload.stack || "").slice(0, 1200),
      route: payload.route || window.location.pathname,
      severity: payload.severity || "error",
      version: process.env.NEXT_PUBLIC_APP_VERSION || "0.1.0",
    });
    if (navigator.sendBeacon) {
      const blob = new Blob([body], { type: "application/json" });
      navigator.sendBeacon("/api/errors", blob);
    } else {
      void fetch("/api/errors", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body,
        keepalive: true,
      }).catch(() => undefined);
    }
  } catch {
    // Never throw inside global error reporter.
  }
}

export function GlobalErrorReporter() {
  useEffect(() => {
    const reported = new Set<string>();
    const onError = (event: ErrorEvent) => {
      const msg = String(event.message || event.error?.message || "");
      if (!msg || /ResizeObserver loop/i.test(msg)) return;
      if (reported.has(msg)) return;
      reported.add(msg);
      sendErrorBeacon({
        message: msg,
        stack: event.error?.stack || `${event.filename || ""}:${event.lineno || 0}`,
        severity: "error",
      });
    };
    const onRejection = (event: PromiseRejectionEvent) => {
      const reason = event.reason;
      const msg =
        reason instanceof Error
          ? reason.message
          : typeof reason === "string"
            ? reason
            : "Unhandled promise rejection";
      if (!msg || reported.has(msg)) return;
      reported.add(msg);
      sendErrorBeacon({
        message: msg,
        stack: reason instanceof Error ? reason.stack : "",
        severity: "error",
      });
    };
    window.addEventListener("error", onError);
    window.addEventListener("unhandledrejection", onRejection);
    return () => {
      window.removeEventListener("error", onError);
      window.removeEventListener("unhandledrejection", onRejection);
    };
  }, []);

  return null;
}
