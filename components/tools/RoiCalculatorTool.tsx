"use client";

import { useMemo, useState } from "react";
import Link from "next/link";

function formatInr(amount: number): string {
  return `₹${Math.round(amount).toLocaleString("en-IN")}`;
}

export function RoiCalculatorTool() {
  const [leadsPerMonth, setLeadsPerMonth] = useState(200);
  const [replyRatePct, setReplyRatePct] = useState(14);
  const [closeFromReplyPct, setCloseFromReplyPct] = useState(15);
  const [avgDealInr, setAvgDealInr] = useState(15000);

  const metrics = useMemo(() => {
    const walletSpend = Math.max(1, leadsPerMonth); // ₹1 per qualified unlocked lead
    const replies = Math.max(0, Math.round((leadsPerMonth * replyRatePct) / 100));
    const closedClients = Math.max(0, Number(((replies * closeFromReplyPct) / 100).toFixed(1)));
    const projectedRevenue = closedClients * avgDealInr;
    const netProfit = projectedRevenue - walletSpend;
    const roiMultiple = walletSpend > 0 ? Number((projectedRevenue / walletSpend).toFixed(1)) : 0;
    const cac = closedClients > 0 ? walletSpend / closedClients : walletSpend;
    return {
      walletSpend,
      replies,
      closedClients,
      projectedRevenue,
      netProfit,
      roiMultiple,
      cac,
    };
  }, [leadsPerMonth, replyRatePct, closeFromReplyPct, avgDealInr]);

  return (
    <section className="tool-panel" aria-label="Lead Generation ROI Calculator">
      <div className="growth-grid-2" style={{ marginTop: 0, alignItems: "start" }}>
        <div style={{ display: "grid", gap: 16 }}>
          <label>
            Qualified Leads Unlocked / Month (₹1 per lead)
            <input
              type="number"
              min={10}
              max={20000}
              step={10}
              value={leadsPerMonth}
              onChange={(e) => setLeadsPerMonth(Math.max(1, Number(e.target.value) || 0))}
            />
          </label>

          <label>
            WhatsApp / SMS / Email Reply Rate (%)
            <input
              type="number"
              min={1}
              max={100}
              value={replyRatePct}
              onChange={(e) => setReplyRatePct(Math.min(100, Math.max(1, Number(e.target.value) || 1)))}
            />
          </label>

          <label>
            Reply-to-Client Close Rate (%)
            <input
              type="number"
              min={1}
              max={100}
              value={closeFromReplyPct}
              onChange={(e) => setCloseFromReplyPct(Math.min(100, Math.max(1, Number(e.target.value) || 1)))}
            />
          </label>

          <label>
            Average Client Retainer / Deal Size (₹)
            <input
              type="number"
              min={1000}
              step={500}
              value={avgDealInr}
              onChange={(e) => setAvgDealInr(Math.max(500, Number(e.target.value) || 500))}
            />
          </label>

          <div className="growth-chip-grid" style={{ marginTop: 0 }}>
            {[8000, 15000, 25000, 50000].map((val) => (
              <button
                key={val}
                type="button"
                className="growth-link-chip"
                onClick={() => setAvgDealInr(val)}
              >
                {formatInr(val)} retainer
              </button>
            ))}
          </div>
        </div>

        <div className="growth-card">
          <span className="panel-kicker">Projected Monthly Economics</span>
          <h2>{metrics.roiMultiple}x Return on Lead Spend</h2>
          <div style={{ display: "grid", gap: 10, marginTop: 6, fontSize: 14 }}>
            <div style={{ display: "flex", justifyContent: "space-between", borderBottom: "1px solid var(--line)", paddingBottom: 8 }}>
              <span>LeadGlut Wallet Spend (@ ₹1/lead)</span>
              <strong>{formatInr(metrics.walletSpend)}</strong>
            </div>
            <div style={{ display: "flex", justifyContent: "space-between", borderBottom: "1px solid var(--line)", paddingBottom: 8 }}>
              <span>Warm Conversations / Replies</span>
              <strong>{metrics.replies}</strong>
            </div>
            <div style={{ display: "flex", justifyContent: "space-between", borderBottom: "1px solid var(--line)", paddingBottom: 8 }}>
              <span>Estimated New Clients Won</span>
              <strong>{metrics.closedClients}</strong>
            </div>
            <div style={{ display: "flex", justifyContent: "space-between", borderBottom: "1px solid var(--line)", paddingBottom: 8 }}>
              <span>Cost per Acquired Client (CAC)</span>
              <strong>{formatInr(metrics.cac)}</strong>
            </div>
            <div style={{ display: "flex", justifyContent: "space-between", fontSize: 16 }}>
              <span>Projected Monthly Revenue</span>
              <strong style={{ color: "#22c55e" }}>{formatInr(metrics.projectedRevenue)}</strong>
            </div>
          </div>
          <p style={{ marginTop: 8 }}>
            Even closing <strong>1 client</strong> pays back up to {Math.round(avgDealInr / Math.max(1, metrics.walletSpend))}x your LeadGlut wallet spend—start with ₹10 or ₹100.
          </p>
          <div className="growth-cta-row">
            <Link className="primary-button" href="/?signup=1">
              Start Discovering at ₹1/Lead <span>→</span>
            </Link>
            <Link className="share-pill-btn" href="/leads">
              Browse 100+ Lead Markets
            </Link>
          </div>
        </div>
      </div>
    </section>
  );
}
