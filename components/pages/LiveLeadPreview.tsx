"use client";

import {
  ArrowUpRight,
  BadgeCheck,
  Building2,
  Check,
  LockKeyhole,
  MapPin,
  MoreHorizontal,
  Sparkles,
} from "lucide-react";
import { useState } from "react";

export function LiveLeadPreview() {
  const [unlocked, setUnlocked] = useState(false);
  const [announcement, setAnnouncement] = useState("");

  const unlockPreview = () => {
    setUnlocked(true);
    setAnnouncement("Sample lead unlocked. Preview only — no wallet credits were used.");
  };

  return (
      <section
        className="live-preview-section"
        aria-labelledby="live-preview-title"
      >
        <p className="sr-only" aria-live="polite">{announcement}</p>
        <div className="live-preview-heading">
          <span className="panel-kicker">
            <span className="preview-live-dot" /> A clearer way to find customers
          </span>
          <h2 id="live-preview-title">
            Meet your next
            <br />
            <i>good conversation.</i>
          </h2>
          <p>
            Explore a sample match and see exactly what one credit gets you.
            No surprises, just a useful lead for ₹1.
          </p>
        </div>

        <div className="live-preview-bento">
          <article className="preview-lead-card">
            <div className="preview-window-bar" aria-hidden="true">
              <span className="preview-window-controls">
                <i />
                <i />
                <i />
              </span>
              <span className="preview-window-title">LeadGlut · Live preview</span>
              <MoreHorizontal size={16} />
            </div>
            <div className="preview-card-topline">
              <span className="preview-card-label">
                <Sparkles size={14} /> MATCH FOUND
              </span>
              <span className="preview-match-score">92% fit</span>
            </div>
            <div className="preview-person">
              <div className="preview-avatar">A</div>
              <div>
                <h3>{unlocked ? "Aarav Mehta" : "A•••• M••••"}</h3>
                <p>
                  {unlocked
                    ? "Founder · Fern & Form"
                    : "Founder · Local wellness brand"}
                </p>
              </div>
              <BadgeCheck size={19} className="preview-verified" />
            </div>
            <div className="preview-match-details">
              <span>
                <Building2 size={15} /> Wellness & lifestyle
              </span>
              <span>
                <MapPin size={15} /> Bengaluru, Karnataka
              </span>
            </div>
            <div className={`preview-contact${unlocked ? " is-unlocked" : ""}`}>
              {unlocked ? (
                <>
                  <span>aarav@fernandform.example</span>
                  <span>+91 ••••• 4821</span>
                </>
              ) : (
                <>
                  <span>
                    <span className="preview-blur">
                      aarav@fernandform.example
                    </span>
                  </span>
                  <span>
                    <span className="preview-blur">+91 98765 34821</span>
                  </span>
                  <LockKeyhole size={15} />
                </>
              )}
            </div>
            <button
              className={`preview-unlock-button${unlocked ? " unlocked" : ""}`}
              type="button"
              onClick={unlockPreview}
              disabled={unlocked}
            >
              {unlocked ? (
                <>
                  <Check size={16} /> Sample unlocked
                </>
              ) : (
                <>
                  Unlock sample for ₹1 <ArrowUpRight size={16} />
                </>
              )}
            </button>
            <small className="preview-disclaimer">
              Illustrative sample · No real contact details
            </small>
          </article>

          <aside className="preview-credit-card">
            <span className="preview-credit-icon">
              <Sparkles size={18} />
            </span>
            <span className="preview-credit-kicker">SIMPLE BY DESIGN</span>
            <strong>
              1 credit<span>₹1</span>
            </strong>
            <p>One qualified lead. One clear price. No monthly plans.</p>
            <div className="preview-credit-rule" />
            <div className="preview-credit-detail">
              <span>Lead match</span>
              <span className="font-semibold">1 credit</span>
            </div>
            <div className="preview-credit-detail">
              <span>Hidden fees</span>
              <span className="font-semibold">None</span>
            </div>
          </aside>

          <div className="preview-signal-card">
            <span className="signal-activity">
              <span />
            </span>
            <div>
              <span className="font-semibold">Intent signal detected</span>
              <small>Looking for new wellness suppliers</small>
            </div>
            <span className="signal-check">
              <Check size={14} />
            </span>
          </div>
        </div>
      </section>
  );
}
