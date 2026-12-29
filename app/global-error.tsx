"use client";

import { useEffect } from "react";

export default function GlobalErrorBoundary({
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
        message: error?.message || "Root layout failure",
        stack: error?.stack || error?.digest || "",
        route: typeof window !== "undefined" ? window.location.pathname : "/",
        severity: "critical",
        version: process.env.NEXT_PUBLIC_APP_VERSION || undefined,
      }),
    }).catch(() => undefined);
  }, [error]);

  return (
    <html lang="en">
      <body>
        <main className="account-blocked-screen">
          <div className="account-blocked-card">
            <div className="account-blocked-icon">!</div>
            <span className="panel-kicker">Critical recovery</span>
            <h1>Something went wrong loading LeadGlut.</h1>
            <p>
              We automatically logged this issue. Your leads and wallet balance are safe — try retrying below.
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
      </body>
    </html>
  );
}
