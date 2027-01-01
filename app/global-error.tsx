"use client";

import { useEffect } from "react";
import { BrandMark } from "../components/BrandGlyphs";
import { isChunkLoadError, refreshPoisonedChunkAndReload } from "../lib/chunk-recovery";

export default function GlobalErrorBoundary({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  const chunkError = isChunkLoadError(error);

  useEffect(() => {
    let cancelled = false;
    const handleFailure = async () => {
      if (chunkError) {
        const reloading = await refreshPoisonedChunkAndReload(error?.message, {
          throttleMs: 15_000,
        });
        if (reloading || cancelled) return;
      }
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
    };

    void handleFailure();
    return () => {
      cancelled = true;
    };
  }, [chunkError, error]);

  return (
    <html lang="en">
      <body>
        <main id="main-content" tabIndex={-1} className="account-blocked-screen">
          <div className="account-blocked-card">
            <div className="logo" style={{ marginBottom: 18 }}>
              <BrandMark size={28} />
              <span>leadglut</span>
            </div>
            <div className="account-blocked-icon">!</div>
            <span className="panel-kicker">Critical recovery</span>
            <h1>
              {chunkError
                ? "Refreshing the latest LeadGlut bundle."
                : "Something went wrong loading LeadGlut."}
            </h1>
            <p>
              We automatically logged this issue. Your leads and wallet balance are safe — try retrying below.
            </p>
            <div className="account-blocked-actions">
              <button
                type="button"
                className="primary-button"
                onClick={() => {
                  if (chunkError) {
                    void refreshPoisonedChunkAndReload(error?.message, { force: true });
                    return;
                  }
                  reset();
                }}
              >
                {chunkError ? "Load latest version" : "Try again"} <span>→</span>
              </button>
              <button
                type="button"
                className="text-button"
                onClick={() => void refreshPoisonedChunkAndReload(error?.message, { force: true })}
              >
                Reload page
              </button>
            </div>
          </div>
        </main>
      </body>
    </html>
  );
}
