"use client";

import { AlertTriangle, Bell, Calendar, CheckCircle2, Phone, TrendingUp } from "lucide-react";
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
  isTelecaller: boolean;
  onAlertAction: (target?: WorkspaceAlertItem["actionTarget"]) => void;
  onOpenLeadCrm: (leadId: string) => void;
};

export function OverviewAnalyticsSection({
  analytics,
  alerts,
  isTelecaller,
  onAlertAction,
  onOpenLeadCrm,
}: Props) {
  if (!analytics && alerts.length === 0) return null;

  const funnel = analytics?.funnel;
  const maxFunnel = Math.max(1, funnel?.totalSaved ?? 1);

  return (
    <div className="overview-analytics-stack">
      {alerts.length > 0 && (
        <div className="alerts-banner-grid">
          {alerts.map((alert) => (
            <div className={`workspace-alert-card macos-card ${alert.severity}`} key={alert.id}>
              <div className="workspace-alert-icon">
                {alert.severity === "warning" ? (
                  <AlertTriangle size={16} />
                ) : alert.severity === "success" ? (
                  <CheckCircle2 size={16} />
                ) : (
                  <Bell size={16} />
                )}
              </div>
              <div className="workspace-alert-copy">
                <strong>{alert.title}</strong>
                <p>{alert.description}</p>
              </div>
              {alert.actionLabel && alert.actionTarget && (
                <button
                  type="button"
                  className="text-button macos-control"
                  onClick={() => onAlertAction(alert.actionTarget)}
                >
                  {alert.actionLabel} →
                </button>
              )}
            </div>
          ))}
        </div>
      )}

      {analytics && funnel && (
        <>
          <div className="analytics-two-col">
            <section className="panel macos-card analytics-card">
              <div className="panel-heading compact">
                <div>
                  <span className="panel-kicker">Conversion Funnel</span>
                  <h2>Lead-to-Deal Pipeline</h2>
                </div>
                <span className="analytics-pill">
                  <TrendingUp size={13} /> {funnel.replyRatePct}% reply rate
                </span>
              </div>
              <div className="funnel-bars">
                {[
                  { label: "Total Saved", value: funnel.totalSaved, tone: "base" },
                  { label: "Contacted (Any Channel)", value: funnel.contactedAny, tone: "info" },
                  { label: "WhatsApp Replied", value: funnel.repliedCount, tone: "success" },
                  { label: "Interested / Follow-up", value: funnel.interestedCount, tone: "accent" },
                  { label: "Deals Won", value: funnel.wonCount, tone: "won" },
                ].map((step) => {
                  const widthPct = Math.max(
                    step.value > 0 ? 8 : 0,
                    Math.round((step.value / maxFunnel) * 100),
                  );
                  return (
                    <div className="funnel-row" key={step.label}>
                      <div className="funnel-row-head">
                        <span>{step.label}</span>
                        <strong>{step.value}</strong>
                      </div>
                      <div className="funnel-track">
                        <div
                          className={`funnel-fill ${step.tone}`}
                          style={{ width: `${widthPct}%` }}
                        />
                      </div>
                    </div>
                  );
                })}
              </div>
              <div className="analytics-sub-badges">
                <span>{funnel.noWebsiteCount} Without Website</span>
                <span>{funnel.socialOnlyCount} Social-Only</span>
                <span>Win Rate: {funnel.winRatePct}%</span>
              </div>
            </section>

            <section className="panel macos-card analytics-card">
              <div className="panel-heading compact">
                <div>
                  <span className="panel-kicker">Channel Performance</span>
                  <h2>Outreach Delivery & ROI</h2>
                </div>
              </div>
              <div className="channel-perf-grid">
                {[
                  { name: "WhatsApp", data: analytics.channels.whatsapp, extra: `${analytics.channels.whatsapp.replied || 0} replies` },
                  { name: "SMS", data: analytics.channels.sms, extra: `${analytics.channels.sms.deliveryRatePct}% rate` },
                  { name: "Email", data: analytics.channels.email, extra: `${analytics.channels.email.deliveryRatePct}% rate` },
                  { name: "Instagram", data: analytics.channels.instagram, extra: `${analytics.channels.instagram.deliveryRatePct}% rate` },
                ].map((ch) => (
                  <div className="channel-perf-box" key={ch.name}>
                    <strong>{ch.name}</strong>
                    <div className="channel-perf-num">{ch.data.sent} sent</div>
                    <small>
                      {ch.data.inProgress > 0 ? `${ch.data.inProgress} queued · ` : ""}
                      {ch.data.failed > 0 ? `${ch.data.failed} failed · ` : ""}
                      {ch.extra}
                    </small>
                  </div>
                ))}
              </div>
              {!isTelecaller && (
                <div className="roi-strip">
                  <div>
                    <small>Lead Spend</small>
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
                  <h2>Best Categories & Cities</h2>
                </div>
              </div>
              <div className="buckets-columns">
                <div>
                  <h4>Categories</h4>
                  {analytics.topCategories.slice(0, 5).map((cat) => (
                    <div className="bucket-row" key={cat.name}>
                      <span>{cat.name}</span>
                      <small>
                        {cat.total} leads · {cat.replied} replies · {cat.won} won
                      </small>
                    </div>
                  ))}
                  {analytics.topCategories.length === 0 && <small className="muted">No data yet.</small>}
                </div>
                <div>
                  <h4>Cities</h4>
                  {analytics.topCities.slice(0, 5).map((city) => (
                    <div className="bucket-row" key={city.name}>
                      <span>{city.name}</span>
                      <small>
                        {city.total} leads · {city.replied} replies · {city.won} won
                      </small>
                    </div>
                  ))}
                  {analytics.topCities.length === 0 && <small className="muted">No data yet.</small>}
                </div>
              </div>
            </section>

            <section className="panel macos-card analytics-card">
              <div className="panel-heading compact">
                <div>
                  <span className="panel-kicker">CRM Action List</span>
                  <h2>Follow-ups Due Today</h2>
                </div>
                <span className="analytics-pill">
                  <Calendar size={13} /> {analytics.dueFollowUps.length} due
                </span>
              </div>
              {analytics.dueFollowUps.length > 0 ? (
                <div className="followup-due-list">
                  {analytics.dueFollowUps.slice(0, 6).map((item) => {
                    const telHref = buildTelHref(item.phone);
                    return (
                      <div className="followup-due-row" key={item.id}>
                        <div className="followup-due-copy">
                          <strong>
                            {item.name}{" "}
                            <span className={`due-badge ${item.dueStatus}`}>
                              {item.dueStatus === "overdue" ? "Overdue" : "Today"}
                            </span>
                          </strong>
                          <small>
                            {[item.category, item.location].filter(Boolean).join(" · ")}
                            {item.crmNotes ? ` — ${item.crmNotes.slice(0, 70)}` : ""}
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
                            Update
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              ) : (
                <p className="history-empty">
                  No follow-ups due right now. Schedule follow-ups from any lead card in Saved leads.
                </p>
              )}
            </section>
          </div>
        </>
      )}
    </div>
  );
}
