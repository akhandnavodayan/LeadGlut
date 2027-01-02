"use client";

import { AnimatePresence } from "framer-motion";
import { Pause, Play, RefreshCw, Square, X } from "lucide-react";
import { StackRecedeBackdrop } from "../MotionFeel";
import { RubberBandSheet } from "../RubberBandSheet";

export type QueueSummaryState = {
  whatsappQueued: number;
  smsQueued: number;
  instagramQueued: number;
  totalQueued: number;
  activeSequences: number;
  paused: boolean;
  respectSendWindow: boolean;
  sendWindowStartHour: number;
  sendWindowEndHour: number;
  withinSendWindow: boolean;
  recentJobs: Array<{
    channel: "whatsapp" | "sms" | "instagram";
    leadId: string;
    status: string;
    error?: string | null;
    updatedAt?: string | null;
  }>;
};

type Props = {
  open: boolean;
  loading: boolean;
  acting: boolean;
  summary: QueueSummaryState | null;
  onClose: () => void;
  onRefresh: () => Promise<void>;
  onAction: (action: "pause" | "resume" | "cancel_queued") => Promise<void>;
};

export function OutreachQueueModal({
  open,
  loading,
  acting,
  summary,
  onClose,
  onRefresh,
  onAction,
}: Props) {
  return (
    <AnimatePresence>
      {open && (
        <StackRecedeBackdrop
          key="queue-modal-backdrop"
          open={open}
          busy={acting}
          onClose={onClose}
          sheetKey="outreach-queue"
        >
          <RubberBandSheet
            open={open}
            onClose={onClose}
            closeDisabled={acting}
            sheetKey="outreach-queue-sheet"
            className="whatsapp-modal queue-modal"
            role="dialog"
            aria-modal="true"
            aria-labelledby="outreach-queue-title"
            onClick={(event) => event.stopPropagation()}
          >
        <button
          type="button"
          className="close-button"
          aria-label="Close outreach queue drawer"
          disabled={acting}
          onClick={onClose}
        >
          <X size={16} />
        </button>

        <span className="modal-kicker">Outreach Queue Control</span>
        <h2 id="outreach-queue-title">Live Sending & Follow-up Queue</h2>
        <p>
          Monitor active WhatsApp, Google Messages SMS, Instagram follow, and multi-day sequence tasks in real time.
        </p>

        <div className="queue-metrics-grid">
          <div className="queue-stat-box">
            <strong>{summary?.whatsappQueued ?? 0}</strong>
            <span>WhatsApp Queued</span>
          </div>
          <div className="queue-stat-box">
            <strong>{summary?.smsQueued ?? 0}</strong>
            <span>SMS Queued</span>
          </div>
          <div className="queue-stat-box">
            <strong>{summary?.instagramQueued ?? 0}</strong>
            <span>IG Follows Queued</span>
          </div>
          <div className="queue-stat-box">
            <strong>{summary?.activeSequences ?? 0}</strong>
            <span>Active Sequences</span>
          </div>
        </div>

        <div className="queue-status-strip">
          <span className={`auto-status-badge ${summary?.paused ? "off" : "on"}`}>
            <i></i>
            {summary?.paused ? "QUEUE PAUSED" : "QUEUE ACTIVE"}
          </span>
          {summary?.respectSendWindow && (
            <small>
              IST Window: {summary.sendWindowStartHour}:00 – {summary.sendWindowEndHour}:00{" "}
              ({summary.withinSendWindow ? "Active now" : "Waiting for window"})
            </small>
          )}
        </div>

        <div className="queue-actions-bar">
          <button
            type="button"
            className="text-button macos-control"
            disabled={loading || acting}
            onClick={() => void onRefresh()}
          >
            <RefreshCw size={14} /> {loading ? "Refreshing…" : "Refresh"}
          </button>

          {summary?.paused ? (
            <button
              type="button"
              className="primary-button macos-control"
              disabled={acting}
              onClick={() => void onAction("resume")}
            >
              <Play size={14} /> Resume Queue
            </button>
          ) : (
            <button
              type="button"
              className="text-button macos-control"
              disabled={acting}
              onClick={() => void onAction("pause")}
            >
              <Pause size={14} /> Pause Queue
            </button>
          )}

          <button
            type="button"
            className="danger-button macos-control"
            disabled={acting || !summary || summary.totalQueued === 0}
            onClick={() => void onAction("cancel_queued")}
          >
            <Square size={13} /> Cancel Waiting ({summary?.totalQueued ?? 0})
          </button>
        </div>

        {summary && summary.recentJobs.length > 0 ? (
          <div className="queue-job-list">
            {summary.recentJobs.map((job, idx) => (
              <div className="queue-job-row" key={`${job.channel}-${job.leadId}-${idx}`}>
                <span className={`queue-channel-pill ${job.channel}`}>{job.channel.toUpperCase()}</span>
                <span className="queue-job-lead">{job.leadId}</span>
                <span className="queue-job-state">{job.status}</span>
              </div>
            ))}
          </div>
        ) : (
          <p className="queue-empty-note">No active queued jobs right now.</p>
        )}
          </RubberBandSheet>
        </StackRecedeBackdrop>
      )}
    </AnimatePresence>
  );
}
