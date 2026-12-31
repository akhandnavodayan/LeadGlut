"use client";

import { useMemo, useState } from "react";
import { QRCodeSVG } from "qrcode.react";
import QRCode from "qrcode";
import Link from "next/link";
import { CopyPitchButton } from "../seo/CopyPitchButton";

const PRESET_MESSAGES = [
  {
    label: "Hinglish Audit Intro",
    text: "Namaste! Maine Google Maps par aapka business dekha — aapke area ke customers online search kar rahe hain. Kya main 60-sec free website & Maps audit bheju?",
  },
  {
    label: "Website Proposal",
    text: "Hi! Noticed your business has great customer reviews on Google Maps but no mobile website yet. Can I share a quick 1-page demo built for you?",
  },
  {
    label: "Book Appointment",
    text: "Hi team, I would like to book an appointment and ask about pricing.",
  },
];

function sanitizePhone(raw: string): string {
  const digits = raw.replace(/\D+/g, "");
  if (!digits) return "";
  if (digits.length === 10) return `91${digits}`;
  return digits;
}

export function WhatsAppLinkTool() {
  const [rawPhone, setRawPhone] = useState("+91 98765 43210");
  const [message, setMessage] = useState(PRESET_MESSAGES[0].text);
  const [downloading, setDownloading] = useState(false);

  const normalizedPhone = useMemo(() => sanitizePhone(rawPhone), [rawPhone]);
  const generatedLink = useMemo(() => {
    const base = normalizedPhone ? `https://wa.me/${normalizedPhone}` : "https://wa.me/";
    const trimmedMsg = message.trim();
    return trimmedMsg ? `${base}?text=${encodeURIComponent(trimmedMsg)}` : base;
  }, [normalizedPhone, message]);

  const handleDownloadQrPng = async () => {
    setDownloading(true);
    try {
      const dataUrl = await QRCode.toDataURL(generatedLink, {
        width: 512,
        margin: 2,
        color: { dark: "#0f172a", light: "#ffffff" },
      });
      const anchor = document.createElement("a");
      anchor.href = dataUrl;
      anchor.download = `leadglut-whatsapp-qr-${normalizedPhone || "link"}.png`;
      anchor.click();
    } finally {
      setDownloading(false);
    }
  };

  return (
    <section className="tool-panel" aria-label="WhatsApp Link and QR Generator">
      <div className="growth-grid-2" style={{ marginTop: 0, alignItems: "start" }}>
        <div style={{ display: "grid", gap: 16 }}>
          <label>
            WhatsApp Phone Number (with country code, defaults to +91)
            <input
              type="tel"
              inputMode="tel"
              value={rawPhone}
              onChange={(e) => setRawPhone(e.target.value)}
              placeholder="+91 98765 43210"
            />
          </label>

          <label>
            Pre-filled Message (optional)
            <textarea
              rows={4}
              value={message}
              onChange={(e) => setMessage(e.target.value)}
              placeholder="Write the message customers or leads will see pre-filled in WhatsApp..."
            />
          </label>

          <div>
            <span className="panel-kicker">1-Click Pitch Presets</span>
            <div className="growth-chip-grid">
              {PRESET_MESSAGES.map((preset) => (
                <button
                  key={preset.label}
                  type="button"
                  className="growth-link-chip"
                  onClick={() => setMessage(preset.text)}
                >
                  {preset.label}
                </button>
              ))}
            </div>
          </div>

          <div>
            <span className="panel-kicker">Generated Click-to-Chat Link</span>
            <div className="growth-pitch-box" style={{ marginTop: 8, wordBreak: "break-all" }}>
              {generatedLink}
            </div>
            <div className="growth-cta-row">
              <CopyPitchButton text={generatedLink} label="Copy wa.me link" />
              <a
                href={generatedLink}
                target="_blank"
                rel="noopener noreferrer"
                className="share-pill-btn"
              >
                Test in WhatsApp ↗
              </a>
            </div>
          </div>
        </div>

        <div className="growth-card" style={{ alignItems: "center", textAlign: "center" }}>
          <span className="panel-kicker">Instant Scannable QR Code</span>
          <h2>Scan to Open Chat</h2>
          <div
            style={{
              padding: 16,
              borderRadius: 16,
              background: "#ffffff",
              border: "1px solid rgba(15, 23, 42, 0.12)",
              display: "inline-flex",
            }}
          >
            <QRCodeSVG
              value={generatedLink}
              size={196}
              level="M"
              bgColor="#ffffff"
              fgColor="#0f172a"
            />
          </div>
          <p>
            Print on visiting cards, clinic desks, flyers, or agency pitch decks—zero watermark or expiration.
          </p>
          <div className="growth-cta-row" style={{ justifyContent: "center" }}>
            <button
              type="button"
              className="primary-button"
              onClick={() => void handleDownloadQrPng()}
              disabled={downloading}
            >
              {downloading ? "Preparing PNG..." : "Download QR PNG"} <span>↓</span>
            </button>
            <Link className="share-pill-btn" href="/?signup=1">
              Automate Bulk WA Outreach →
            </Link>
          </div>
        </div>
      </div>
    </section>
  );
}
