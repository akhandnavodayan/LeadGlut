"use client";

import { useMemo, useState } from "react";
import {
  AtSign,
  Bell,
  Briefcase,
  Calendar,
  CheckCheck,
  ChevronDown,
  ChevronUp,
  Layers,
  Mail,
  MessageCircle,
  Phone,
  Smartphone,
  Sparkles,
} from "lucide-react";
import type { OutreachAnalyticsResult } from "../../lib/analytics";
import { buildTelHref } from "../../lib/lead-crm";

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
  alerts: WorkspaceAlertItem[];
  savedLeads?: OverviewActivityLead[];
  walletHistory?: OverviewWalletTx[];
  onOpenSavedLeads?: () => void;
  readAlertIds?: string[];
  onMarkAlertRead?: (id: string) => void;
  onMarkAllAlertsRead?: () => void;
  isTelecaller: boolean;
  onAlertAction: (target?: WorkspaceAlertItem["actionTarget"]) => void;
  onOpenLeadCrm: (leadId: string) => void;
};

export function OverviewAnalyticsSection({
  analytics,
  alerts,
  savedLeads = [],
  walletHistory = [],
  onOpenSavedLeads,
  readAlertIds = [],
  onMarkAlertRead,
  onMarkAllAlertsRead,
  isTelecaller,
  onAlertAction,
  onOpenLeadCrm,
}: Props) {
  const [segmentTab, setSegmentTab] = useState<"categories" | "cities">("categories");
  const [chartDays, setChartDays] = useState<7 | 14>(7);
  const [alertsCollapsed, setAlertsCollapsed] = useState(false);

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

  if (!analytics && alerts.length === 0 && savedLeads.length === 0 && walletHistory.length === 0) {
    return null;
  }

  const readSet = new Set(readAlertIds);
  const unreadCount = alerts.filter((a) => !readSet.has(a.id)).length;

  const funnel = analytics?.funnel;
  const maxFunnel = Math.max(1, funnel?.totalSaved ?? 1);
  const segmentItems = segmentTab === "categories"
    ? (analytics?.topCategories ?? [])
    : (analytics?.topCities ?? []);

  const maxChartVal = Math.max(4, ...dailySeries.map((d) => d.touches));
  const yMaxNice = maxChartVal <= 6 ? 6 : maxChartVal <= 15 ? 15 : maxChartVal <= 30 ? 30 : Math.ceil(maxChartVal / 10) * 10;
  const yTicks = [yMaxNice, Math.round((yMaxNice * 2) / 3), Math.round(yMaxNice / 3), 0];
  const chartGeom = buildSmoothAreaPaths(
    dailySeries.map((d) => (d.touches / Math.max(1, yMaxNice)) * maxChartVal),
    540,
    182,
    14,
    14,
    18,
  );

  const segmentIcons = [Layers, Smartphone, Sparkles, Briefcase] as const;
  const channelSummary = [
    { id: "wa", label: "WhatsApp", count: analytics?.channels?.whatsapp?.sent ?? 0, tone: "indigo", Icon: MessageCircle },
    { id: "sms", label: "SMS Bridge", count: analytics?.channels?.sms?.sent ?? 0, tone: "blue", Icon: Smartphone },
    { id: "email", label: "Email Outreach", count: analytics?.channels?.email?.sent ?? 0, tone: "emerald", Icon: Mail },
    { id: "ig", label: "Instagram DM", count: analytics?.channels?.instagram?.sent ?? 0, tone: "amber", Icon: AtSign },
  ];
  const topSegments = analytics?.topCategories ?? [];
  const breakdownItems = topSegments.length > 0
    ? topSegments.slice(0, 4).map((item, idx) => ({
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
        <section className="panel macos-card overview-area-card" aria-label="Outreach & Wallet Activity Chart">
          <div className="overview-card-head">
            <div>
              <h2>Activity Overview</h2>
            </div>
            <div className="overview-range-switch" role="group" aria-label="Chart range">
              <button
                type="button"
                className={`overview-range-btn${chartDays === 7 ? " active" : ""}`}
                onClick={() => setChartDays(7)}
              >
                This week
              </button>
              <button
                type="button"
                className={`overview-range-btn${chartDays === 14 ? " active" : ""}`}
                onClick={() => setChartDays(14)}
              >
                14 days
              </button>
            </div>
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
                viewBox="0 0 540 182"
                preserveAspectRatio="none"
                role="img"
                aria-label={`Area chart showing daily outreach and ledger events over the past ${chartDays} days`}
              >
                <defs>
                  <linearGradient id="overviewAreaIndigoFill" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stopColor="#6d5dfc" stopOpacity="0.24" />
                    <stop offset="100%" stopColor="#6d5dfc" stopOpacity="0.01" />
                  </linearGradient>
                </defs>
                {[0.08, 0.36, 0.64, 0.9].map((ratio, idx) => {
                  const y = 14 + (182 - 14 - 18) * ratio;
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
                  <path d={chartGeom.linePath} fill="none" stroke="#6246ea" strokeWidth="2.8" strokeLinecap="round" />
                )}
              </svg>
              <div className="overview-chart-xlabels" aria-hidden="true">
                {dailySeries.map((day, idx) => {
                  const show =
                    chartDays === 7 ||
                    idx === 0 ||
                    idx === 4 ||
                    idx === 9 ||
                    idx === dailySeries.length - 1;
                  return (
                    <span key={day.label} className={show ? "is-visible" : "is-hidden"}>
                      {day.label}
                    </span>
                  );
                })}
              </div>
            </div>
          </div>
        </section>

        <section className="panel macos-card overview-breakdown-card" aria-label="Top Niches and Channels">
          <div className="overview-card-head">
            <div>
              <h2>{topSegments.length > 0 ? "Top Segments" : "Top Channels"}</h2>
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
              const pct = Math.max(row.count > 0 ? 12 : 4, Math.round((row.count / maxBreakdown) * 100));
              return (
                <div key={row.id} className="overview-breakdown-row">
                  <span className={`overview-row-badge is-solid-${row.tone}`} aria-hidden="true">
                    <IconComp size={16} strokeWidth={2} />
                  </span>
                  <div className="overview-breakdown-body">
                    <div className="overview-breakdown-meta">
                      <strong>{row.label}</strong>
                      <span>{row.count}</span>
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

      {alerts.length > 0 && (
        <section
          className={`panel macos-card alerts-inbox-panel${unreadCount > 0 ? " has-unread" : ""}${alertsCollapsed ? " is-collapsed" : ""}`}
          aria-label={`Notifications (${unreadCount} unread / ${alerts.length} total)`}
        >
          <div className="alerts-inbox-head">
            <div className="alerts-inbox-title-group">
              <span className="alerts-head-icon" aria-hidden="true">
                <Bell size={15} />
              </span>
              <div className="alerts-head-copy">
                <div className="alerts-head-title-line">
                  <h3>Notifications</h3>
                  <span className={`alerts-count-pill${unreadCount > 0 ? " has-unread" : ""}`}>
                    {unreadCount > 0
                      ? `${unreadCount} unread · ${alerts.length} total`
                      : `All caught up · ${alerts.length}`}
                  </span>
                </div>
              </div>
            </div>
            <div className="alerts-head-actions">
              {unreadCount > 0 && onMarkAllAlertsRead && (
                <button
                  type="button"
                  className="alerts-head-btn macos-control"
                  onClick={onMarkAllAlertsRead}
                >
                  <CheckCheck size={13} aria-hidden="true" />
                  <span>Mark all read</span>
                </button>
              )}
              <button
                type="button"
                className="alerts-collapse-btn macos-control"
                aria-expanded={!alertsCollapsed}
                onClick={() => setAlertsCollapsed((prev) => !prev)}
              >
                {alertsCollapsed ? (
                  <ChevronDown size={14} aria-hidden="true" />
                ) : (
                  <ChevronUp size={14} aria-hidden="true" />
                )}
                <span>{alertsCollapsed ? `Show (${alerts.length})` : "Hide"}</span>
              </button>
            </div>
          </div>

          {!alertsCollapsed && (
            <div className="alerts-list" role="list">
              {alerts.map((alert) => {
                const isRead = readSet.has(alert.id);
                const severityLabel =
                  alert.severity === "warning"
                    ? "Action needed"
                    : alert.severity === "success"
                      ? "Reply"
                      : "Update";
                return (
                  <div
                    role="listitem"
                    className={`workspace-alert-row is-${alert.severity}${isRead ? " is-read" : " is-unread"}`}
                    key={alert.id}
                  >
                    <div className="workspace-alert-main">
                      <span className={`alert-dot ${alert.severity}`} aria-hidden="true" />
                      <div className="workspace-alert-copy">
                        <div className="workspace-alert-title-row">
                          <strong>{alert.title}</strong>
                          {!isRead ? (
                            <span className="unread-pill">Unread</span>
                          ) : (
                            <span className={`alert-severity-tag is-${alert.severity}`}>
                              {severityLabel}
                            </span>
                          )}
                        </div>
                        <p>{alert.description}</p>
                      </div>
                    </div>
                    <div className="workspace-alert-actions">
                      {!isRead && onMarkAlertRead && (
                        <button
                          type="button"
                          className="alert-mark-btn macos-control"
                          onClick={() => onMarkAlertRead(alert.id)}
                        >
                          Mark read
                        </button>
                      )}
                      {alert.actionLabel && alert.actionTarget && (
                        <button
                          type="button"
                          className={`alert-action-btn macos-control is-${alert.severity}`}
                          onClick={() => {
                            onMarkAlertRead?.(alert.id);
                            onAlertAction(alert.actionTarget);
                          }}
                        >
                          <span>{alert.actionLabel}</span>
                          <span aria-hidden="true">→</span>
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </section>
      )}

      {analytics && funnel && (
        <>
          <div className="analytics-two-col">
            <section className="panel macos-card analytics-card">
              <div className="panel-heading compact">
                <div>
                  <span className="panel-kicker">Conversion Funnel</span>
                  <h2>Lead-to-Deal Progress</h2>
                </div>
                <span className="analytics-pill">
                  {funnel.replyRatePct}% reply rate
                </span>
              </div>
              <div className="funnel-bars">
                {[
                  { label: "Saved Leads", value: funnel.totalSaved },
                  { label: "Contacted", value: funnel.contactedAny },
                  { label: "Replied on WhatsApp", value: funnel.repliedCount },
                  { label: "Interested / Follow-up", value: funnel.interestedCount },
                  { label: "Deals Won", value: funnel.wonCount },
                ].map((step, index) => {
                  const widthPct = step.value > 0
                    ? Math.max(8, Math.round((step.value / maxFunnel) * 100))
                    : 0;
                  return (
                    <div className="funnel-row" key={step.label}>
                      <div className="funnel-row-head">
                        <span>{step.label}</span>
                        <strong>{step.value}</strong>
                      </div>
                      <div className="funnel-track">
                        <div
                          className={`funnel-fill step-${index}`}
                          style={{ width: `${widthPct}%` }}
                        />
                      </div>
                    </div>
                  );
                })}
              </div>
              <div className="analytics-sub-badges">
                <span>{funnel.noWebsiteCount} No Website</span>
                <span>{funnel.socialOnlyCount} Social Only</span>
                <span>Win Rate: {funnel.winRatePct}%</span>
              </div>
            </section>

            <section className="panel macos-card analytics-card">
              <div className="panel-heading compact">
                <div>
                  <span className="panel-kicker">Channels & ROI</span>
                  <h2>Outreach Delivery</h2>
                </div>
              </div>
              <div className="channel-perf-grid">
                {[
                  { name: "WhatsApp", data: analytics.channels.whatsapp, extra: `${analytics.channels.whatsapp.replied || 0} replies` },
                  { name: "SMS", data: analytics.channels.sms, extra: `${analytics.channels.sms.deliveryRatePct}% delivered` },
                  { name: "Email", data: analytics.channels.email, extra: `${analytics.channels.email.deliveryRatePct}% delivered` },
                  { name: "Instagram", data: analytics.channels.instagram, extra: `${analytics.channels.instagram.deliveryRatePct}% followed` },
                ].map((ch) => (
                  <div className="channel-perf-box" key={ch.name}>
                    <span>{ch.name}</span>
                    <strong>{ch.data.sent} sent</strong>
                    <small>
                      {ch.data.inProgress > 0 ? `${ch.data.inProgress} queued · ` : ""}
                      {ch.extra}
                    </small>
                  </div>
                ))}
              </div>
              {!isTelecaller && (
                <div className="roi-strip">
                  <div>
                    <small>Total Spend</small>
                    <strong>₹{analytics.roi.totalSpentRupees.toLocaleString("en-IN")}</strong>
                  </div>
                  <div>
                    <small>Avg / Lead</small>
                    <strong>₹{analytics.roi.avgCostPerSavedLead}</strong>
                  </div>
                  <div>
                    <small>Cost / Reply</small>
                    <strong>
                      {analytics.roi.costPerReply !== null ? `₹${analytics.roi.costPerReply}` : "—"}
                    </strong>
                  </div>
                  <div>
                    <small>Cost / Deal</small>
                    <strong>
                      {analytics.roi.costPerWon !== null ? `₹${analytics.roi.costPerWon}` : "—"}
                    </strong>
                  </div>
                </div>
              )}
            </section>
          </div>

          <div className="analytics-two-col">
            <section className="panel macos-card analytics-card">
              <div className="panel-heading compact">
                <div>
                  <span className="panel-kicker">Top Segments</span>
                  <h2>Best Performing Niches</h2>
                </div>
                <div className="segment-toggle" role="tablist">
                  <button
                    type="button"
                    className={segmentTab === "categories" ? "active" : ""}
                    onClick={() => setSegmentTab("categories")}
                  >
                    Categories
                  </button>
                  <button
                    type="button"
                    className={segmentTab === "cities" ? "active" : ""}
                    onClick={() => setSegmentTab("cities")}
                  >
                    Cities
                  </button>
                </div>
              </div>
              <div className="bucket-list">
                {segmentItems.slice(0, 5).map((item) => (
                  <div className="bucket-row" key={item.name}>
                    <span>{item.name}</span>
                    <small>
                      {item.total} leads · {item.replied} replies · {item.won} won
                    </small>
                  </div>
                ))}
                {segmentItems.length === 0 && (
                  <p className="history-empty">No segment data recorded yet.</p>
                )}
              </div>
            </section>

            <section className="panel macos-card analytics-card">
              <div className="panel-heading compact">
                <div>
                  <span className="panel-kicker">CRM Schedule</span>
                  <h2>Follow-ups Due</h2>
                </div>
                <span className="analytics-pill">
                  <Calendar size={12} /> {analytics.dueFollowUps.length} due
                </span>
              </div>
              {analytics.dueFollowUps.length > 0 ? (
                <div className="followup-due-list">
                  {analytics.dueFollowUps.slice(0, 5).map((item) => {
                    const telHref = buildTelHref(item.phone);
                    return (
                      <div className="followup-due-row" key={item.id}>
                        <div className="followup-due-copy">
                          <strong>
                            {item.name}
                            <span className={`due-badge ${item.dueStatus}`}>
                              {item.dueStatus === "overdue" ? "Overdue" : "Today"}
                            </span>
                          </strong>
                          <small>
                            {[item.category, item.location].filter(Boolean).join(" · ")}
                            {item.crmNotes ? ` — ${item.crmNotes.slice(0, 60)}` : ""}
                          </small>
                        </div>
                        <div className="followup-due-actions">
                          {telHref && (
                            <a href={telHref} className="icon-button macos-control" title="Call lead">
                              <Phone size={13} />
                            </a>
                          )}
                          <button
                            type="button"
                            className="text-button macos-control"
                            onClick={() => onOpenLeadCrm(item.id)}
                          >
                            Open
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              ) : (
                <p className="history-empty">
                  No follow-ups due today. Add dates from any lead card&apos;s CRM modal.
                </p>
              )}
            </section>
          </div>
        </>
      )}
    </div>
  );
}
