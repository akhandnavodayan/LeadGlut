"use client";

import { Component, type ErrorInfo, type ReactNode } from "react";
import { isChunkLoadError, refreshPoisonedChunkAndReload } from "../lib/chunk-recovery";

type SectionErrorBoundaryProps = {
  sectionName: string;
  children: ReactNode;
  onRetry?: () => void;
};

type SectionErrorBoundaryState = {
  hasError: boolean;
  errorMessage: string;
};

/**
 * Isolates rendering errors to a single dashboard panel or section so the rest of the
 * workspace stays usable, reports the crash without personal data, and offers a Retry button.
 */
export class SectionErrorBoundary extends Component<
  SectionErrorBoundaryProps,
  SectionErrorBoundaryState
> {
  state: SectionErrorBoundaryState = {
    hasError: false,
    errorMessage: "",
  };

  static getDerivedStateFromError(error: Error): SectionErrorBoundaryState {
    return {
      hasError: true,
      errorMessage: error?.message || "This section failed to render cleanly.",
    };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    void fetch("/api/errors", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        message: `[${this.props.sectionName}] ${error?.message || "Section render failure"}`.slice(0, 480),
        stack: `${error?.stack || ""}\n${info?.componentStack || ""}`.slice(0, 6000),
        route: typeof window !== "undefined" ? window.location.pathname : "/",
        severity: "error",
        version: process.env.NEXT_PUBLIC_APP_VERSION || undefined,
      }),
    }).catch(() => undefined);
  }

  handleRetry = () => {
    if (isChunkLoadError(this.state.errorMessage)) {
      void refreshPoisonedChunkAndReload(this.state.errorMessage, { force: true });
      return;
    }
    this.setState({ hasError: false, errorMessage: "" });
    this.props.onRetry?.();
  };

  render() {
    if (this.state.hasError) {
      return (
        <section className="section-error-card" role="alert">
          <div className="section-error-copy">
            <span className="panel-kicker">{this.props.sectionName}</span>
            <h3>This panel couldn&apos;t load</h3>
            <p>
              The rest of your workspace is still safe and ready. We logged the issue automatically.
            </p>
          </div>
          <div className="section-error-actions">
            <button type="button" className="primary-button macos-control" onClick={this.handleRetry}>
              Retry section <span>→</span>
            </button>
          </div>
        </section>
      );
    }

    return this.props.children;
  }
}
