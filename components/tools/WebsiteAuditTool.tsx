"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import { CopyPitchButton } from "../seo/CopyPitchButton";

const AUDIT_CHECKS = [
  { id: "hasWebsite", label: "Has an active custom domain website (not just Facebook/Justdial)", weight: 20, gapText: "Missing a dedicated mobile website" },
  { id: "ssl", label: "Site loads cleanly on HTTPS with zero security warnings", weight: 10, gapText: "Missing HTTPS / SSL security badge" },
  { id: "mobileSpeed", label: "Loads under 3 seconds on 4G mobile without layout shift", weight: 12, gapText: "Slow 4G mobile load / layout jumps" },
  { id: "whatsappBtn", label: "Has clickable WhatsApp / Call Now button above the fold", weight: 14, gapText: "No instant WhatsApp CTA above the fold" },
  { id: "leadForm", label: "Includes quick booking / callback capture form", weight: 10, gapText: "Missing instant callback / quote form" },
  { id: "seoMeta", label: "Title & meta description target city + main service keyword", weight: 10, gapText: "Weak local city SEO title & meta tags" },
  { id: "gbpClaimed", label: "Google Business Profile verified with accurate hours & pin", weight: 8, gapText: "Unoptimized Google Business Profile details" },
  { id: "reviews", label: "20+ Google reviews with recent owner replies", weight: 6, gapText: "Low Google Maps review volume / replies" },
  { id: "photos", label: "Fresh photos & local neighborhood trust proof on page", weight: 5, gapText: "Outdated photos & weak trust proof" },
  { id: "schema", label: "LocalBusiness schema & consistent NAP (Name, Address, Phone)", weight: 5, gapText: "Missing LocalBusiness structured schema" },
] as const;

export function WebsiteAuditTool() {
  const [businessName, setBusinessName] = useState("Smile Care Dental Clinic");
  const [cityName, setCityName] = useState("Mumbai");
  const [checked, setChecked] = useState<Record<string, boolean>>({
    hasWebsite: true,
    ssl: true,
    gbpClaimed: true,
    reviews: true,
  });

  const result = useMemo(() => {
    let score = 0;
    const missing: string[] = [];
    for (const item of AUDIT_CHECKS) {
      if (checked[item.id]) {
        score += item.weight;
      } else {
        missing.push(item.gapText);
      }
    }
    const grade = score >= 85 ? "A" : score >= 65 ? "B" : score >= 45 ? "C" : "D";
    const biz = businessName.trim() || "your business";
    const city = cityName.trim() || "your city";
    const topGaps = missing.slice(0, 3);
    const pitch = topGaps.length
      ? `Namaste ${biz} team! I ran a quick digital visibility check for ${city} searches — you scored ${score}/100 (Grade ${grade}). Main quick wins to capture more enquiries:\n• ${topGaps.join("\n• ")}\n\nHappy to share a 2-minute fix checklist with zero obligation. Shall I send it here?`
      : `Namaste ${biz} team! Your digital presence scored ${score}/100 (Grade ${grade}) for ${city}. Want help turning existing Google Maps traffic into automated WhatsApp follow-ups?`;

    return { score, grade, missing, pitch };
  }, [businessName, cityName, checked]);

  const toggleCheck = (id: string) => {
    setChecked((prev) => ({ ...prev, [id]: !prev[id] }));
  };

  return (
    <section className="tool-panel" aria-label="Interactive Website Audit Grader">
      <div className="growth-grid-2" style={{ marginTop: 0, alignItems: "start" }}>
        <div style={{ display: "grid", gap: 14 }}>
          <label>
            Prospect Business Name
            <input
              type="text"
              value={businessName}
              onChange={(e) => setBusinessName(e.target.value)}
              placeholder="e.g., Apex Dental Studio"
            />
          </label>
          <label>
            City / Locality
            <input
              type="text"
              value={cityName}
              onChange={(e) => setCityName(e.target.value)}
              placeholder="e.g., Bengaluru"
            />
          </label>

          <span className="panel-kicker" style={{ marginTop: 4 }}>
            Tick what the prospect currently has
          </span>
          <div style={{ display: "grid", gap: 10 }}>
            {AUDIT_CHECKS.map((item) => (
              <label
                key={item.id}
                style={{
                  display: "flex",
                  alignItems: "flex-start",
                  gap: 10,
                  fontWeight: 500,
                  cursor: "pointer",
                }}
              >
                <input
                  type="checkbox"
                  checked={Boolean(checked[item.id])}
                  onChange={() => toggleCheck(item.id)}
                  style={{ width: 18, height: 18, marginTop: 2, accentColor: "#22c55e" }}
                />
                <span>
                  {item.label} <small style={{ opacity: 0.7 }}>({item.weight} pts)</small>
                </span>
              </label>
            ))}
          </div>
        </div>

        <div className="growth-card">
          <span className="panel-kicker">Instant Scorecard</span>
          <h2>
            {result.score} / 100 · Grade {result.grade}
          </h2>
          <p>
            {result.missing.length} conversion &amp; local SEO gaps detected for{" "}
            <strong>{businessName || "this prospect"}</strong>.
          </p>

          {result.missing.length > 0 && (
            <ul style={{ margin: "6px 0 0", paddingLeft: 18, display: "grid", gap: 6, fontSize: 13.5 }}>
              {result.missing.slice(0, 5).map((gap) => (
                <li key={gap}>{gap}</li>
              ))}
            </ul>
          )}

          <span className="panel-kicker" style={{ marginTop: 10 }}>
            Ready-to-Send WhatsApp Pitch
          </span>
          <div className="growth-pitch-box">{result.pitch}</div>

          <div className="growth-cta-row">
            <CopyPitchButton text={result.pitch} label="Copy audit pitch" />
            <Link
              className="primary-button"
              href={`/?signup=1&city=${encodeURIComponent(cityName.trim() || "Mumbai")}`}
            >
              Auto-Audit Live Leads in LeadGlut <span>→</span>
            </Link>
          </div>
        </div>
      </div>
    </section>
  );
}
