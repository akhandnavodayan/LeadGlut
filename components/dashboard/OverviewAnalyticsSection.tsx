"use client";

import { useMemo, useState } from "react";
import {
  AtSign,
  Briefcase,
  Layers,
  Mail,
  MessageCircle,
  Smartphone,
  Sparkles,
} from "lucide-react";
import type { OutreachAnalyticsResult } from "../../lib/analytics";

export type WorkspaceAlertItem = {
  id: string;
  severity: "warning" | "info" | "success";
  title: string;
  description: string;
  actionLabel?: string;
  actionTarget?: "wallet" | "integrations" | "saved_replied" | "saved_followup";
};

export type OverviewActivityLead = {
  id: string;
  category?: string;
  location?: string;
  contactedAt?: unknown;
  emailedAt?: unknown;
  smsSentAt?: unknown;
  instagramFollowedAt?: unknown;
};

export type OverviewWalletTx = {
  id?: string;
  type: string;
  amount: number;
  createdAtIso?: string | null;
  createdAt?: { seconds?: number; _seconds?: number } | string | null;
};

function parseTimestampMs(raw: unknown): number | null {
  if (!raw) return null;
  if (typeof raw === "number" && Number.isFinite(raw)) {
    return raw < 1e12 ? raw * 1000 : raw;
  }
  if (typeof raw === "string") {
    const ms = Date.parse(raw);
    return Number.isFinite(ms) ? ms : null;
  }
  if (typeof raw === "object") {
    const rec = raw as { seconds?: number; _seconds?: number; toDate?: () => Date };
    if (typeof rec.toDate === "function") {
      try {
        return rec.toDate().getTime();
      } catch {
        return null;
      }
    }
    const secs = typeof rec.seconds === "number" ? rec.seconds : rec._seconds;
    if (typeof secs === "number" && Number.isFinite(secs)) return secs * 1000;
  }
  return null;
}

function buildSmoothAreaPaths(values: number[], width: number, height: number, padX: number, padTop: number, padBottom: number) {
  const n = values.length;
  const maxVal = Math.max(4, ...values);
  const innerW = Math.max(10, width - padX * 2);
  const innerH = Math.max(10, height - padTop - padBottom);
  const pts = values.map((v, i) => {
    const x = n <= 1 ? padX + innerW / 2 : padX + (i / (n - 1)) * innerW;
    const y = padTop + innerH - (Math.max(0, v) / maxVal) * innerH;
    return { x, y, v };
  });

  if (pts.length === 0) {
    return { linePath: "", areaPath: "", pts: [], maxVal };
  }

  let linePath = `M ${pts[0].x.toFixed(1)} ${pts[0].y.toFixed(1)}`;
  for (let i = 0; i < pts.length - 1; i += 1) {
    const p0 = pts[i];
    const p1 = pts[i + 1];
    const cx = ((p0.x + p1.x) / 2).toFixed(1);
    linePath += ` C ${cx} ${p0.y.toFixed(1)}, ${cx} ${p1.y.toFixed(1)}, ${p1.x.toFixed(1)} ${p1.y.toFixed(1)}`;
  }
  const baseY = (padTop + innerH).toFixed(1);
  const areaPath = `${linePath} L ${pts[pts.length - 1].x.toFixed(1)} ${baseY} L ${pts[0].x.toFixed(1)} ${baseY} Z`;
  return { linePath, areaPath, pts, maxVal };
}

type Props = {
  analytics: OutreachAnalyticsResult | null;
  alerts?: WorkspaceAlertItem[];
  savedLeads?: OverviewActivityLead[];
  walletHistory?: OverviewWalletTx[];
  onOpenSavedLeads?: () => void;
  readAlertIds?: string[];
  onMarkAlertRead?: (id: string) => void;
  onMarkAllAlertsRead?: () => void;
  isTelecaller?: boolean;
  onAlertAction?: (target?: WorkspaceAlertItem["actionTarget"]) => void;
  onOpenLeadCrm?: (leadId: string) => void;
};

export function OverviewAnalyticsSection({
  analytics,
  savedLeads = [],
  walletHistory = [],
  onOpenSavedLeads,
}: Props) {
  const [chartDays, setChartDays] = useState<7 | 14 | 30>(30);

  const dailySeries = useMemo(() => {
    const dayMs = 86_400_000;
    const todayStart = new Date();
    todayStart.setHours(0, 0, 0, 0);
    const startMs = todayStart.getTime() - (chartDays - 1) * dayMs;

    const buckets = Array.from({ length: chartDays }, (_, idx) => {
      const date = new Date(startMs + idx * dayMs);
      return {
        label: date.toLocaleDateString("en-IN", { day: "numeric", month: "short" }),
        touches: 0,
      };
    });

    for (const lead of savedLeads) {
      const touchFields = [lead.contactedAt, lead.emailedAt, lead.smsSentAt, lead.instagramFollowedAt];
      for (const rawTs of touchFields) {
        const ms = parseTimestampMs(rawTs);
        if (ms === null || ms < startMs) continue;
        const idx = Math.floor((ms - startMs) / dayMs);
        if (idx >= 0 && idx < chartDays) {
          buckets[idx].touches += 1;
        }
      }
    }

    for (const tx of walletHistory) {
      const ms = parseTimestampMs(tx.createdAtIso ?? tx.createdAt);
      if (ms === null || ms < startMs) continue;
      const idx = Math.floor((ms - startMs) / dayMs);
      if (idx >= 0 && idx < chartDays) {
        buckets[idx].touches += 1;
      }
    }

    return buckets;
  }, [chartDays, savedLeads, walletHistory]);

  const maxChartVal = Math.max(4, ...dailySeries.map((d) => d.touches));
  const yMaxNice = maxChartVal <= 6 ? 6 : maxChartVal <= 15 ? 15 : maxChartVal <= 30 ? 30 : Math.ceil(maxChartVal / 10) * 10;
  const yTicks = [yMaxNice, Math.round((yMaxNice * 2) / 3), Math.round(yMaxNice / 3), 0];
  const chartGeom = buildSmoothAreaPaths(
    dailySeries.map((d) => (d.touches / Math.max(1, yMaxNice)) * maxChartVal),
    540,
    196,
    14,
    14,
    18,
  );

  const segmentIcons = [Briefcase, Layers, Sparkles, Smartphone] as const;
  const channelSummary = [
    { id: "wa", label: "WhatsApp Outreach", count: analytics?.channels?.whatsapp?.sent ?? 0, tone: "indigo", Icon: MessageCircle },
    { id: "sms", label: "SMS Bridge", count: analytics?.channels?.sms?.sent ?? 0, tone: "blue", Icon: Smartphone },
    { id: "email", label: "Email Campaigns", count: analytics?.channels?.email?.sent ?? 0, tone: "emerald", Icon: Mail },
    { id: "ig", label: "Instagram Follow", count: analytics?.channels?.instagram?.sent ?? 0, tone: "amber", Icon: AtSign },
  ];
  const topCategories = analytics?.topCategories ?? [];
  const breakdownItems = topCategories.length > 0
    ? topCategories.slice(0, 4).map((item, idx) => ({
        id: `seg-${item.name}`,
        label: item.name,
        count: item.total,
        tone: (["indigo", "blue", "emerald", "amber"] as const)[idx % 4],
        Icon: segmentIcons[idx % 4],
      }))
    : channelSummary;
  const maxBreakdown = Math.max(1, ...breakdownItems.map((b) => b.count));

  return (
    <div className="overview-analytics-stack">
      <div className="overview-hero-split">
        <section className="panel macos-card overview-area-card" aria-label="Lead Discovery Overview Chart">
          <div className="overview-card-head">
            <div>
              <h2>Lead Discovery Overview</h2>
            </div>
            <select
              className="overview-range-select"
              aria-label="Select chart timeframe"
              value={chartDays}
              onChange={(e) => setChartDays(Number(e.target.value) as 7 | 14 | 30)}
            >
              <option value={30}>This month</option>
              <option value={14}>Last 14 days</option>
              <option value={7}>This week</option>
            </select>
          </div>

          <div className="overview-chart-grid">
            <div className="overview-chart-yaxis" aria-hidden="true">
              {yTicks.map((tick) => (
                <span key={tick}>{tick}</span>
              ))}
            </div>
            <div className="overview-chart-wrap">
              <svg
                className="overview-area-svg"
                viewBox="0 0 540 196"
                preserveAspectRatio="none"
                role="img"
                aria-label={`Area chart showing daily discovery and outreach activity over ${chartDays} days`}
              >
                <defs>
                  <linearGradient id="overviewAreaIndigoFill" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stopColor="#6d5dfc" stopOpacity="0.24" />
                    <stop offset="100%" stopColor="#6d5dfc" stopOpacity="0.01" />
                  </linearGradient>
                </defs>
                {[0.08, 0.36, 0.64, 0.9].map((ratio, idx) => {
                  const y = 14 + (196 - 14 - 18) * ratio;
                  return (
                    <line
                      key={idx}
                      x1="14"
                      y1={y.toFixed(1)}
                      x2="526"
                      y2={y.toFixed(1)}
                      className="overview-grid-line"
                    />
                  );
                })}
                {chartGeom.areaPath && (
                  <path d={chartGeom.areaPath} fill="url(#overviewAreaIndigoFill)" />
                )}
                {chartGeom.linePath && (
                  <path d={chartGeom.linePath} fill="none" stroke="#6d5dfc" strokeWidth="2.8" strokeLinecap="round" />
                )}
              </svg>
              <div className="overview-chart-xlabels" aria-hidden="true">
                {dailySeries.map((day, idx) => {
                  const show =
                    chartDays === 7 ||
                    idx === 0 ||
                    (chartDays === 30
                      ? idx === 7 || idx === 14 || idx === 21 || idx === dailySeries.length - 1
                      : idx === 4 || idx === 9 || idx === dailySeries.length - 1);
                  return (
                    <span key={`${idx}-${day.label}`} className={show ? "is-visible" : "is-hidden"}>
                      {day.label}
                    </span>
                  );
                })}
              </div>
            </div>
          </div>
        </section>

        <section className="panel macos-card overview-breakdown-card" aria-label="Top Campaigns">
          <div className="overview-card-head">
            <div>
              <h2>Top Campaigns</h2>
            </div>
            {onOpenSavedLeads && (
              <button
                type="button"
                className="text-button overview-view-all-btn"
                onClick={onOpenSavedLeads}
              >
                View all
              </button>
            )}
          </div>

          <div className="overview-breakdown-list">
            {breakdownItems.map((row) => {
              const IconComp = row.Icon;
              const pct = Math.max(row.count > 0 ? 14 : 6, Math.round((row.count / maxBreakdown) * 100));
              return (
                <div key={row.id} className="overview-breakdown-row">
                  <span className={`overview-row-badge is-solid-${row.tone}`} aria-hidden="true">
                    <IconComp size={16} strokeWidth={2} />
                  </span>
                  <div className="overview-breakdown-body">
                    <div className="overview-breakdown-meta">
                      <strong>{row.label}</strong>
                      <span>{row.count.toLocaleString("en-IN")}</span>
                    </div>
                    <div className="overview-progress-track">
                      <span
                        className={`overview-progress-fill is-${row.tone}`}
                        style={{ width: `${pct}%` }}
                      />
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </section>
      </div>
    </div>
  );
}
