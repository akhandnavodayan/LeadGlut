"use client";

import { RotateCcw, X } from "lucide-react";

type InlineRetryAlertProps = {
  message: string;
  onRetry?: () => void;
  retryLabel?: string;
  onDismiss?: () => void;
  className?: string;
  busy?: boolean;
};

export function InlineRetryAlert({
  message,
  onRetry,
  retryLabel = "Retry",
  onDismiss,
  className = "",
  busy = false,
}: InlineRetryAlertProps) {
  if (!message) return null;
  return (
    <div className={`inline-retry-alert ${className}`.trim()} role="alert">
      <span className="inline-retry-text">{message}</span>
      <div className="inline-retry-actions">
        {onRetry && (
          <button
            type="button"
            className="text-button macos-control inline-retry-btn"
            disabled={busy}
            onClick={onRetry}
          >
            <RotateCcw size={13} strokeWidth={2} aria-hidden="true" />
            {busy ? "Retrying…" : retryLabel}
          </button>
        )}
        {onDismiss && (
          <button
            type="button"
            className="icon-button inline-retry-dismiss"
            aria-label="Dismiss error"
            onClick={onDismiss}
          >
            <X size={14} strokeWidth={2} aria-hidden="true" />
          </button>
        )}
      </div>
    </div>
  );
}
