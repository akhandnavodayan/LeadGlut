"use client";

import { useState } from "react";
import { Check } from "lucide-react";

export function CopyPitchButton({
  text,
  label = "Copy script",
}: {
  text: string;
  label?: string;
}) {
  const [copied, setCopied] = useState(false);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2200);
    } catch {
      // Fallback ignored safely
    }
  };

  return (
    <button
      type="button"
      className="share-pill-btn"
      onClick={() => void handleCopy()}
    >
      {copied ? (
        <span className="inline-icon-text">
          <Check size={13} aria-hidden="true" /> Copied
        </span>
      ) : (
        label
      )}
    </button>
  );
}
