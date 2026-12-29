"use client";

import { useEffect } from "react";

export default function AppErrorBoundary({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    void fetch("/api/errors", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        message: error?.message || "Unexpected React render error",
        stack: error?.stack || error?.digest || "",
        route: typeof window !== "undefined" ? window.location.pathname : "/",
        severity: "critical",
      }),
    }).catch(() => undefined);
  }, [error]);

  return (
    <main className="account-blocked-screen">
      <div className="account-blocked-card">
        <div className="account-blocked-icon">!</div>
        <span className="panel-kicker">Something went wrong</span>
        <h1>We hit an unexpected issue.</h1>
        <p>
          This error has been automatically logged for our team. Try reloading the screen—your data and wallet balance are safe.
        </p>
        <div className="account-blocked-actions">
          <button type="button" className="primary-button" onClick={() => reset()}>
            Try again <span>→</span>
          </button>
          <button type="button" className="text-button" onClick={() => window.location.reload()}>
            Reload page
          </button>
        </div>
      </div>
    </main>
  );
}
