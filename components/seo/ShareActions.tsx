"use client";

import { useState } from "react";
import { Check } from "lucide-react";

export function ShareActions({
  url,
  title,
  text,
}: {
  url: string;
  title: string;
  text: string;
}) {
  const [copied, setCopied] = useState(false);

  const shareText = `${text} ${url}`.trim();
  const whatsappHref = `https://wa.me/?text=${encodeURIComponent(shareText)}`;
  const xHref = `https://twitter.com/intent/tweet?text=${encodeURIComponent(title)}&url=${encodeURIComponent(url)}`;
  const linkedInHref = `https://www.linkedin.com/sharing/share-offsite/?url=${encodeURIComponent(url)}`;

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2200);
    } catch {
      // Clipboard blocked in non-HTTPS contexts
    }
  };

  return (
    <div className="share-actions-row" role="group" aria-label="Share this page">
      <span className="share-actions-label">Share:</span>
      <a
        href={whatsappHref}
        target="_blank"
        rel="noopener noreferrer"
        className="share-pill-btn"
      >
        WhatsApp
      </a>
      <a
        href={linkedInHref}
        target="_blank"
        rel="noopener noreferrer"
        className="share-pill-btn"
        aria-label="Share this page on LinkedIn"
      >
        LinkedIn
      </a>
      <a
        href={xHref}
        target="_blank"
        rel="noopener noreferrer"
        className="share-pill-btn"
      >
        X
      </a>
      <button type="button" className="share-pill-btn" onClick={() => void handleCopy()}>
        {copied ? (
          <span className="inline-icon-text">
            <Check size={13} aria-hidden="true" /> Link copied
          </span>
        ) : (
          "Copy link"
        )}
      </button>
    </div>
  );
}
