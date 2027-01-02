"use client";

import { useMemo, useRef, useState } from "react";
import {
  AlertCircle,
  ArrowUpRight,
  AtSign,
  Briefcase,
  CalendarClock,
  CheckCircle2,
  Layers,
  Mail,
  MessageCircle,
  Smartphone,
  Sparkles,
  TrendingUp,
  Wallet,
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
  name?: string;
  category?: string;
  location?: string;
  purchasedAt?: string | null;
  contactedAt?: unknown;
  emailedAt?: unknown;
  smsSentAt?: unknown;
  instagramFollowedAt?: unknown;
  whatsappRepliedAt?: string | null;
  lastReplyAt?: string | null;
  crmStage?: string | null;
};

export type OverviewWalletTx = {
  id?: string;
  type: string;
  amount: number;
  description?: string;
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

function buildSmoothAreaPaths(
  values: number[],
  width: number,
  height: number,
  padX: number,
  padTop: number,
  padBottom: number,
  maxOverride?: number,
) {
  const n = values.length;
  const maxVal = Math.max(1, maxOverride ?? Math.max(4, ...values));
  const innerW = Math.max(10, width - padX * 2);
  const innerH = Math.max(10, height - padTop - padBottom);
  const pts = values.map((v, i) => {
    const x = n <= 1 ? padX + innerW / 2 : padX + (i / (n - 1)) * innerW;
    const clamped = Math.min(maxVal, Math.max(0, v));
    const y = padTop + innerH - (clamped / maxVal) * innerH;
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
  alerts = [],
  savedLeads = [],
  walletHistory = [],
  onOpenSavedLeads,
  isTelecaller = false,
  onAlertAction,
  onOpenLeadCrm,
}: Props) {
  const [chartDays, setChartDays] = useState<7 | 14 | 30>(30);
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);
  const chartBoxRef = useRef<HTMLDivElement | null>(null);

  const dailySeries = useMemo(() => {
    const dayMs = 86_400_000;
    const todayStart = new Date();
    todayStart.setHours(0, 0, 0, 0);
    const startMs = todayStart.getTime() - (chartDays - 1) * dayMs;

    const buckets = Array.from({ length: chartDays }, (_, idx) => {
      const date = new Date(startMs + idx * dayMs);
      return {
        label: date.toLocaleDateString("en-IN", { day: "numeric", month: "short" }),
        fullDate: date.toLocaleDateString("en-IN", {
          day: "numeric",
          month: "short",
          year: "numeric",
        }),
        unlocked: 0,
        outreach: 0,
        replies: 0,
        spendInr: 0,
        touches: 0,
      };
    });

    for (const lead of savedLeads) {
      const unlockedMs = parseTimestampMs(lead.purchasedAt);
      if (unlockedMs !== null && unlockedMs >= startMs) {
        const idx = Math.floor((unlockedMs - startMs) / dayMs);
        if (idx >= 0 && idx < chartDays) {
          buckets[idx].unlocked += 1;
          buckets[idx].touches += 1;
        }
      }

      const touchFields = [
        lead.contactedAt,
        lead.emailedAt,
        lead.smsSentAt,
        lead.instagramFollowedAt,
      ];
      for (const rawTs of touchFields) {
        const ms = parseTimestampMs(rawTs);
        if (ms === null || ms < startMs) continue;
        const idx = Math.floor((ms - startMs) / dayMs);
        if (idx >= 0 && idx < chartDays) {
          buckets[idx].outreach += 1;
          buckets[idx].touches += 1;
        }
      }

      const replyMs = parseTimestampMs(lead.whatsappRepliedAt ?? lead.lastReplyAt);
      if (replyMs !== null && replyMs >= startMs) {
        const idx = Math.floor((replyMs - startMs) / dayMs);
        if (idx >= 0 && idx < chartDays) {
          buckets[idx].replies += 1;
          buckets[idx].touches += 1;
        }
      }
    }

    for (const tx of walletHistory) {
      const ms = parseTimestampMs(tx.createdAtIso ?? tx.createdAt);
      if (ms === null || ms < startMs) continue;
      const idx = Math.floor((ms - startMs) / dayMs);
      if (idx >= 0 && idx < chartDays) {
        const amt = Number(tx.amount ?? 0);
        const typeStr = String(tx.type || "");
        if (typeStr === "lead_purchase" || typeStr === "discovery_search") {
          buckets[idx].spendInr += Math.abs(amt);
          if (buckets[idx].unlocked === 0) {
            buckets[idx].touches += 1;
          }
        } else {
          buckets[idx].touches += 1;
        }
      }
    }

    return buckets;
  }, [chartDays, savedLeads, walletHistory]);

  const periodTotals = useMemo(() => {
    return dailySeries.reduce(
      (acc, d) => ({
        touches: acc.touches + d.touches,
        unlocked: acc.unlocked + d.unlocked,
        outreach: acc.outreach + d.outreach,
        replies: acc.replies + d.replies,
        spendInr: acc.spendInr + d.spendInr,
      }),
      { touches: 0, unlocked: 0, outreach: 0, replies: 0, spendInr: 0 },
    );
  }, [dailySeries]);

  const maxChartVal = Math.max(4, ...dailySeries.map((d) => d.touches));
  const yMaxNice =
    maxChartVal <= 6
      ? 6
      : maxChartVal <= 15
        ? 15
        : maxChartVal <= 30
          ? 30
          : Math.ceil(maxChartVal / 10) * 10;
  const yTicks = [yMaxNice, Math.round((yMaxNice * 2) / 3), Math.round(yMaxNice / 3), 0];
  const chartGeom = buildSmoothAreaPaths(
    dailySeries.map((d) => d.touches),
    540,
    196,
    14,
    14,
    18,
    yMaxNice,
  );

  const activeIndex =
    hoveredIdx !== null && hoveredIdx >= 0 && hoveredIdx < dailySeries.length
      ? hoveredIdx
      : null;
  const activeDay = activeIndex !== null ? dailySeries[activeIndex] : null;
  const activePoint = activeIndex !== null ? chartGeom.pts[activeIndex] : null;
  const prevDay =
    activeIndex !== null && activeIndex > 0 ? dailySeries[activeIndex - 1] : null;
  const deltaDiff =
    activeDay && prevDay ? activeDay.touches - prevDay.touches : null;

  const updateHoverFromClientX = (clientX: number) => {
    const el = chartBoxRef.current;
    if (!el || dailySeries.length === 0) return;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0) return;
    const padRatio = 14 / 540;
    const usableLeft = rect.left + rect.width * padRatio;
    const usableWidth = Math.max(1, rect.width * (1 - padRatio * 2));
    const ratio = Math.min(1, Math.max(0, (clientX - usableLeft) / usableWidth));
    const idx = Math.round(ratio * (dailySeries.length - 1));
    setHoveredIdx(Math.min(dailySeries.length - 1, Math.max(0, idx)));
  };

  const segmentIcons = [Briefcase, Layers, Sparkles, Smartphone] as const;
  const channelSummary = [
    {
      id: "wa",
      label: "WhatsApp Outreach",
      count: analytics?.channels?.whatsapp?.sent ?? 0,
      replied: analytics?.channels?.whatsapp?.replied ?? 0,
      rate: analytics?.channels?.whatsapp?.deliveryRatePct ?? 0,
      tone: "indigo",
      Icon: MessageCircle,
    },
    {
      id: "sms",
      label: "SMS Bridge",
      count: analytics?.channels?.sms?.sent ?? 0,
      replied: 0,
      rate: analytics?.channels?.sms?.deliveryRatePct ?? 0,
      tone: "blue",
      Icon: Smartphone,
    },
    {
      id: "email",
      label: "Email Campaigns",
      count: analytics?.channels?.email?.sent ?? 0,
      replied: 0,
      rate: analytics?.channels?.email?.deliveryRatePct ?? 0,
      tone: "emerald",
      Icon: Mail,
    },
    {
      id: "ig",
      label: "Instagram Follow",
      count: analytics?.channels?.instagram?.sent ?? 0,
      replied: 0,
      rate: analytics?.channels?.instagram?.deliveryRatePct ?? 0,
      tone: "amber",
      Icon: AtSign,
    },
  ];
  const topCategories = analytics?.topCategories ?? [];
  const breakdownItems =
    topCategories.length > 0
      ? topCategories.slice(0, 4).map((item, idx) => ({
          id: `seg-${item.name}`,
          label: item.name,
          count: item.total,
          tone: (["indigo", "blue", "emerald", "amber"] as const)[idx % 4],
          Icon: segmentIcons[idx % 4],
        }))
      : channelSummary;
  const maxBreakdown = Math.max(1, ...breakdownItems.map((b) => b.count));
  const maxChannelCount = Math.max(1, ...channelSummary.map((c) => c.count));
  const dueFollowUps = analytics?.dueFollowUps ?? [];
  const recentLedger = walletHistory.slice(0, 4);

  return (
    <div className="overview-analytics-stack">
      <div className="overview-hero-split">
        <section className="panel macos-card overview-area-card" aria-label="Lead Discovery Overview Chart">
          <div className="overview-card-head">
            <div>
              <h2>Lead Discovery Overview</h2>
              <div className="overview-live-ticker" aria-live="polite">
                <strong className="overview-live-value">
                  {activeDay
                    ? `${activeDay.touches.toLocaleString("en-IN")} activities`
                    : `${periodTotals.touches.toLocaleString("en-IN")} total (${chartDays}d)`}
                </strong>
                {activeDay ? (
                  <span className="overview-live-sub">
                    {activeDay.fullDate}
                    {deltaDiff !== null && (
                      <span
                        className={`overview-live-delta ${deltaDiff >= 0 ? "is-up" : "is-down"}`}
                      >
                        {deltaDiff >= 0 ? `+${deltaDiff}` : deltaDiff} vs prev day
                      </span>
                    )}
                  </span>
                ) : (
                  <span className="overview-live-sub">
                    {periodTotals.unlocked} unlocked · {periodTotals.outreach} outreach ·{" "}
                    {periodTotals.replies} replies
                    {!isTelecaller && periodTotals.spendInr > 0
                      ? ` · ₹${Math.round(periodTotals.spendInr).toLocaleString("en-IN")} spent`
                      : ""}
                  </span>
                )}
              </div>
            </div>
            <select
              className="overview-range-select"
              aria-label="Select chart timeframe"
              value={chartDays}
              onChange={(e) => {
                setChartDays(Number(e.target.value) as 7 | 14 | 30);
                setHoveredIdx(null);
              }}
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
            <div
              className="overview-chart-wrap"
              ref={chartBoxRef}
              onMouseMove={(e) => updateHoverFromClientX(e.clientX)}
              onPointerMove={(e) => updateHoverFromClientX(e.clientX)}
              onTouchMove={(e) => {
                if (e.touches[0]) updateHoverFromClientX(e.touches[0].clientX);
              }}
              onMouseLeave={() => setHoveredIdx(null)}
              onPointerLeave={() => setHoveredIdx(null)}
            >
              <div className="overview-svg-stage">
                <svg
                  className="overview-area-svg"
                  viewBox="0 0 540 196"
                  preserveAspectRatio="none"
                  role="img"
                  aria-label={`Area chart showing daily discovery and outreach activity over ${chartDays} days`}
                >
                  <defs>
                    <linearGradient id="overviewAreaIndigoFill" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="0%" stopColor="#6d5dfc" stopOpacity="0.28" />
                      <stop offset="100%" stopColor="#6d5dfc" stopOpacity="0.01" />
                    </linearGradient>
                  </defs>
                  {[0, 0.333, 0.666, 1].map((ratio, idx) => {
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
                    <path
                      d={chartGeom.linePath}
                      fill="none"
                      stroke="#6d5dfc"
                      strokeWidth="2.8"
                      strokeLinecap="round"
                    />
                  )}
                  {activePoint && (
                    <g className="overview-chart-crosshair" aria-hidden="true">
                      <line
                        x1={activePoint.x.toFixed(1)}
                        y1="14"
                        x2={activePoint.x.toFixed(1)}
                        y2="178"
                        className="overview-crosshair-line"
                      />
                      <line
                        x1="14"
                        y1={activePoint.y.toFixed(1)}
                        x2="526"
                        y2={activePoint.y.toFixed(1)}
                        className="overview-crosshair-line is-horizontal"
                      />
                      <circle
                        cx={activePoint.x.toFixed(1)}
                        cy={activePoint.y.toFixed(1)}
                        r="8"
                        className="overview-crosshair-halo"
                      />
                      <circle
                        cx={activePoint.x.toFixed(1)}
                        cy={activePoint.y.toFixed(1)}
                        r="4.5"
                        className="overview-crosshair-dot"
                      />
                    </g>
                  )}
                </svg>

                {activeDay && activePoint && (
                  <div
                    className="overview-chart-tooltip"
                    role="status"
                    style={{
                      left: `${Math.min(82, Math.max(18, (activePoint.x / 540) * 100))}%`,
                    }}
                  >
                    <div className="overview-tooltip-date">{activeDay.fullDate}</div>
                    <div className="overview-tooltip-row">
                      <span>Total Activity</span>
                      <strong>{activeDay.touches.toLocaleString("en-IN")}</strong>
                    </div>
                    <div className="overview-tooltip-row">
                      <span>Unlocked</span>
                      <strong>{activeDay.unlocked.toLocaleString("en-IN")}</strong>
                    </div>
                    <div className="overview-tooltip-row">
                      <span>Outreach</span>
                      <strong>{activeDay.outreach.toLocaleString("en-IN")}</strong>
                    </div>
                    <div className="overview-tooltip-row">
                      <span>Replies</span>
                      <strong>{activeDay.replies.toLocaleString("en-IN")}</strong>
                    </div>
                    {!isTelecaller && activeDay.spendInr > 0 && (
                      <div className="overview-tooltip-row">
                        <span>Spend</span>
                        <strong>₹{Math.round(activeDay.spendInr).toLocaleString("en-IN")}</strong>
                      </div>
                    )}
                  </div>
                )}
              </div>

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
              const pct = Math.max(
                row.count > 0 ? 14 : 6,
                Math.round((row.count / maxBreakdown) * 100),
              );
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

      <div className="overview-details-grid">
        <section className="panel macos-card overview-detail-card" aria-label="Channel Performance and Funnel">
          <div className="overview-card-head">
            <div>
              <h2>Channel Performance &amp; Funnel</h2>
              <small className="overview-card-sub">Real outreach delivery &amp; conversion breakdown</small>
            </div>
            <span className="saas-soft-pill is-neutral">
              <TrendingUp size={12} aria-hidden="true" /> {analytics?.funnel?.contactRatePct ?? 0}% contacted
            </span>
          </div>

          <div className="overview-funnel-chips">
            <div className="overview-mini-metric">
              <span>Contacted</span>
              <strong>{(analytics?.funnel?.contactedAny ?? 0).toLocaleString("en-IN")}</strong>
            </div>
            <div className="overview-mini-metric">
              <span>Replies</span>
              <strong>{(analytics?.funnel?.repliedCount ?? 0).toLocaleString("en-IN")}</strong>
            </div>
            <div className="overview-mini-metric">
              <span>Follow-ups</span>
              <strong>{(analytics?.funnel?.interestedCount ?? 0).toLocaleString("en-IN")}</strong>
            </div>
            <div className="overview-mini-metric">
              <span>No Website</span>
              <strong>{(analytics?.funnel?.noWebsiteCount ?? 0).toLocaleString("en-IN")}</strong>
            </div>
          </div>

          <div className="overview-channel-bars">
            {channelSummary.map((ch) => {
              const IconComp = ch.Icon;
              const widthPct = Math.max(
                ch.count > 0 ? 12 : 4,
                Math.round((ch.count / maxChannelCount) * 100),
              );
              return (
                <div key={ch.id} className="overview-channel-row">
                  <div className="overview-channel-label">
                    <IconComp size={14} aria-hidden="true" />
                    <span>{ch.label}</span>
                  </div>
                  <div className="overview-progress-track">
                    <span
                      className={`overview-progress-fill is-${ch.tone}`}
                      style={{ width: `${widthPct}%` }}
                    />
                  </div>
                  <span className="overview-channel-stat">
                    {ch.count.toLocaleString("en-IN")}
                    {ch.rate > 0 ? ` · ${ch.rate}%` : ""}
                  </span>
                </div>
              );
            })}
          </div>
        </section>

        <section className="panel macos-card overview-detail-card" aria-label="Workspace Activity and Follow-ups">
          <div className="overview-card-head">
            <div>
              <h2>Follow-ups &amp; Recent Activity</h2>
              <small className="overview-card-sub">Upcoming CRM tasks, alerts &amp; ledger highlights</small>
            </div>
            {onOpenSavedLeads && (
              <button
                type="button"
                className="text-button overview-view-all-btn"
                onClick={onOpenSavedLeads}
              >
                Open CRM
              </button>
            )}
          </div>

          <div className="overview-activity-feed">
            {alerts.slice(0, 2).map((alert) => (
              <button
                key={alert.id}
                type="button"
                className="overview-activity-row is-clickable"
                onClick={() => onAlertAction?.(alert.actionTarget)}
              >
                <span className={`overview-activity-icon is-${alert.severity}`}>
                  {alert.severity === "warning" ? (
                    <AlertCircle size={15} />
                  ) : (
                    <CheckCircle2 size={15} />
                  )}
                </span>
                <div className="overview-activity-text">
                  <strong>{alert.title}</strong>
                  <small>{alert.description}</small>
                </div>
                <ArrowUpRight size={14} className="overview-activity-arrow" aria-hidden="true" />
              </button>
            ))}

            {dueFollowUps.slice(0, 2).map((lead) => (
              <button
                key={lead.id}
                type="button"
                className="overview-activity-row is-clickable"
                onClick={() => onOpenLeadCrm?.(lead.id)}
              >
                <span className="overview-activity-icon is-indigo">
                  <CalendarClock size={15} />
                </span>
                <div className="overview-activity-text">
                  <strong>{lead.name}</strong>
                  <small>
                    {lead.dueStatus === "overdue" ? "Overdue follow-up" : "Follow-up due today"}
                    {lead.location ? ` · ${lead.location}` : ""}
                  </small>
                </div>
                <ArrowUpRight size={14} className="overview-activity-arrow" aria-hidden="true" />
              </button>
            ))}

            {!isTelecaller &&
              recentLedger.slice(0, 2).map((tx, idx) => {
                const amt = Number(tx.amount ?? 0);
                const isDebit = amt < 0 || tx.type === "lead_purchase" || tx.type === "discovery_search";
                return (
                  <div key={tx.id || `tx-${idx}`} className="overview-activity-row">
                    <span className="overview-activity-icon is-neutral">
                      <Wallet size={15} />
                    </span>
                    <div className="overview-activity-text">
                      <strong>{tx.description || tx.type.replace(/_/g, " ")}</strong>
                      <small>
                        {tx.createdAtIso
                          ? new Date(tx.createdAtIso).toLocaleDateString("en-IN", {
                              day: "numeric",
                              month: "short",
                            })
                          : "Recent ledger"}
                      </small>
                    </div>
                    <span className={`overview-activity-amount ${isDebit ? "is-debit" : "is-credit"}`}>
                      {isDebit ? "−" : "+"}₹{Math.abs(Math.round(amt)).toLocaleString("en-IN")}
                    </span>
                  </div>
                );
              })}

            {alerts.length === 0 && dueFollowUps.length === 0 && recentLedger.length === 0 && (
              <p className="overview-activity-empty">
                Start a search in Find Leads or send your first WhatsApp/SMS outreach to see live activity here.
              </p>
            )}
          </div>
        </section>
      </div>
    </div>
  );
}
