"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import { CopyPitchButton } from "../seo/CopyPitchButton";

const DELIVERABLES = [
  { id: "landing", label: "Mobile-First Website / Landing Page + WhatsApp CTA", defaultPrice: 12000 },
  { id: "gbp", label: "Google Business Profile Optimization + Maps SEO", defaultPrice: 6000 },
  { id: "whatsapp", label: "WhatsApp Catalog & Automated Lead Follow-Up Setup", defaultPrice: 5000 },
  { id: "ads", label: "Meta / Google Local Lead Ads Management (Month 1)", defaultPrice: 8000 },
  { id: "crm", label: "Lead Capture Forms + Google Sheets CRM Sync", defaultPrice: 4000 },
] as const;

export function AgencyProposalTool() {
  const [clientName, setClientName] = useState("Apex Dental Studio");
  const [agencyName, setAgencyName] = useState("Webglut Partners");
  const [timelineDays, setTimelineDays] = useState(7);
  const [selected, setSelected] = useState<Record<string, boolean>>({
    landing: true,
    gbp: true,
    whatsapp: true,
  });

  const summary = useMemo(() => {
    const items = DELIVERABLES.filter((d) => selected[d.id]);
    const subtotal = items.reduce((acc, item) => acc + item.defaultPrice, 0);
    const gst = Math.round(subtotal * 0.18);
    const total = subtotal;
    const message = [
      `Namaste ${clientName.trim() || "Team"}! Sharing your quick Growth Package estimate from ${agencyName.trim() || "our agency"}:`,
      "",
      ...items.map((item) => `✅ ${item.label} — ₹${item.defaultPrice.toLocaleString("en-IN")}`),
      "",
      `⏱️ Delivery Timeline: ${timelineDays} days`,
      `💰 Package Investment: ₹${total.toLocaleString("en-IN")} (excl. GST ₹${gst.toLocaleString("en-IN")} if applicable)`,
      "",
      "Reply 'YES' and I will send the secure UPI kickoff link & milestone plan!",
    ].join("\n");

    return { items, subtotal, gst, message };
  }, [clientName, agencyName, timelineDays, selected]);

  return (
    <section className="tool-panel" aria-label="Agency Quote and Proposal Calculator">
      <div className="growth-grid-2" style={{ marginTop: 0, alignItems: "start" }}>
        <div style={{ display: "grid", gap: 14 }}>
          <label>
            Client Business Name
            <input type="text" value={clientName} onChange={(e) => setClientName(e.target.value)} />
          </label>
          <label>
            Your Agency / Freelancer Name
            <input type="text" value={agencyName} onChange={(e) => setAgencyName(e.target.value)} />
          </label>
          <label>
            Delivery Timeline (Days)
            <input
              type="number"
              min={1}
              max={90}
              value={timelineDays}
              onChange={(e) => setTimelineDays(Math.max(1, Number(e.target.value) || 7))}
            />
          </label>

          <span className="panel-kicker">Select Deliverables</span>
          <div style={{ display: "grid", gap: 10 }}>
            {DELIVERABLES.map((item) => (
              <label
                key={item.id}
                style={{ display: "flex", alignItems: "flex-start", gap: 10, fontWeight: 500, cursor: "pointer" }}
              >
                <input
                  type="checkbox"
                  checked={Boolean(selected[item.id])}
                  onChange={() => setSelected((prev) => ({ ...prev, [item.id]: !prev[item.id] }))}
                  style={{ width: 18, height: 18, marginTop: 2, accentColor: "#5b4cf5" }}
                />
                <span>
                  {item.label} <small style={{ opacity: 0.75 }}>(₹{item.defaultPrice.toLocaleString("en-IN")})</small>
                </span>
              </label>
            ))}
          </div>
        </div>

        <div className="growth-card">
          <span className="panel-kicker">Formatted WhatsApp Quote</span>
          <h2>Total: ₹{summary.subtotal.toLocaleString("en-IN")}</h2>
          <p>{summary.items.length} deliverables selected · Est. GST (18%): ₹{summary.gst.toLocaleString("en-IN")}</p>
          <div className="growth-pitch-box">{summary.message}</div>
          <div className="growth-cta-row">
            <CopyPitchButton text={summary.message} label="Copy WhatsApp proposal" />
            <Link className="primary-button" href="/?signup=1">
              Create Hosted Quotes in LeadGlut <span>→</span>
            </Link>
          </div>
        </div>
      </div>
    </section>
  );
}
