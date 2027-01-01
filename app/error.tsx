"use client";

import { useEffect } from "react";
import { BrandMark } from "../components/BrandGlyphs";
import { isChunkLoadError, refreshPoisonedChunkAndReload } from "../lib/chunk-recovery";

export default function AppErrorBoundary({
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
          message: error?.message || "Unexpected React render error",
          stack: error?.stack || error?.digest || "",
          route: typeof window !== "undefined" ? window.location.pathname : "/",
          severity: "critical",
        }),
      }).catch(() => undefined);
    };

    void handleFailure();
    return () => {
      cancelled = true;
    };
  }, [chunkError, error]);

  const handlePrimaryRetry = () => {
    if (chunkError) {
      void refreshPoisonedChunkAndReload(error?.message, { force: true });
      return;
    }
    reset();
  };

  const handleReloadPage = () => {
    if (chunkError) {
      void refreshPoisonedChunkAndReload(error?.message, { force: true });
      return;
    }
    window.location.reload();
  };

  return (
    <main id="main-content" tabIndex={-1} className="account-blocked-screen">
      <div className="account-blocked-card">
        <div className="logo" style={{ marginBottom: 18 }}>
          <BrandMark size={28} />
          <span>leadglut</span>
        </div>
        <div className="account-blocked-icon">!</div>
        <span className="panel-kicker">
          {chunkError ? "App update ready" : "Something went wrong"}
        </span>
        <h1>
          {chunkError
            ? "Refreshing the latest LeadGlut bundle."
            : "We hit an unexpected issue."}
        </h1>
        <p>
          {chunkError
            ? "A new LeadGlut update finished deploying or a script bundle timed out in cache. Click below to load the fresh version—your data and wallet balance are safe."
            : "This error has been automatically logged for our team. Try reloading the screen—your data and wallet balance are safe."}
        </p>
        <div className="account-blocked-actions">
          <button type="button" className="primary-button" onClick={handlePrimaryRetry}>
            {chunkError ? "Load latest version" : "Try again"} <span>→</span>
          </button>
          <button type="button" className="text-button" onClick={handleReloadPage}>
            Reload page
          </button>
        </div>
      </div>
    </main>
  );
}
