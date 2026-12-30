"use client";

import { useState } from "react";
import { Calendar, Phone } from "lucide-react";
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

type Props = {
  analytics: OutreachAnalyticsResult | null;
  alerts: WorkspaceAlertItem[];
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
  readAlertIds = [],
  onMarkAlertRead,
  onMarkAllAlertsRead,
  isTelecaller,
  onAlertAction,
  onOpenLeadCrm,
}: Props) {
  const [segmentTab, setSegmentTab] = useState<"categories" | "cities">("categories");
  if (!analytics && alerts.length === 0) return null;

  const readSet = new Set(readAlertIds);
  const unreadCount = alerts.filter((a) => !readSet.has(a.id)).length;

  const funnel = analytics?.funnel;
  const maxFunnel = Math.max(1, funnel?.totalSaved ?? 1);
  const segmentItems = segmentTab === "categories"
    ? (analytics?.topCategories ?? [])
    : (analytics?.topCities ?? []);

  return (
    <div className="overview-analytics-stack">
      {alerts.length > 0 && (
        <div className="alerts-inbox-wrap">
          <div className="alerts-inbox-head">
            <span style={{ fontSize: 12.5, fontWeight: 700 }}>
              Notifications ({unreadCount} unread / {alerts.length} total)
            </span>
            {unreadCount > 0 && onMarkAllAlertsRead && (
              <button
                type="button"
                className="text-button macos-control"
                onClick={onMarkAllAlertsRead}
              >
                Mark all read
              </button>
            )}
          </div>
          <div className="alerts-banner-grid">
            {alerts.map((alert) => {
              const isRead = readSet.has(alert.id);
              return (
                <div
                  className={`workspace-alert-card macos-card${isRead ? " is-read" : " is-unread"}`}
                  key={alert.id}
                >
                  <span className={`alert-dot ${alert.severity}`} aria-hidden="true" />
                  <div className="workspace-alert-copy">
                    <strong>
                      {alert.title} {!isRead && <small className="unread-pill">Unread</small>}
                    </strong>
                    <p>{alert.description}</p>
                  </div>
                  <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
                    {!isRead && onMarkAlertRead && (
                      <button
                        type="button"
                        className="text-button macos-control"
                        onClick={() => onMarkAlertRead(alert.id)}
                      >
                        Mark read
                      </button>
                    )}
                    {alert.actionLabel && alert.actionTarget && (
                      <button
                        type="button"
                        className="text-button macos-control"
                        onClick={() => {
                          onMarkAlertRead?.(alert.id);
                          onAlertAction(alert.actionTarget);
                        }}
                      >
                        {alert.actionLabel} →
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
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
