"use client";

import { useCallback, useEffect, useState } from "react";
import { AnimatePresence } from "framer-motion";
import { Mail, MessageCircle, MessageSquare, Phone, Send, X } from "lucide-react";
import { ButtonToProgress } from "../ButtonToProgress";
import { StackRecedeBackdrop } from "../MotionFeel";
import { RubberBandSheet } from "../RubberBandSheet";
import { CALL_OUTCOMES, buildTelHref, type CallOutcomeId } from "../../lib/lead-crm";

type InboxLead = {
  id: string;
  name: string;
  phone?: string | null;
  email?: string | null;
  lastAuditToken?: string | null;
  activeQuoteToken?: string | null;
  lastCallOutcome?: string | null;
  callCount?: number;
};

type TimelineItem = {
  id: string;
  direction: "outbound" | "inbound" | "call";
  channel: string;
  status: string;
  text: string;
  subject?: string | null;
  outcome?: string | null;
  timestamp: string;
};

type Props = {
  lead: InboxLead | null;
  getToken: () => Promise<string | null>;
  onClose: () => void;
  onUpdated: (patch: Record<string, unknown>) => void;
  onNotify: (msg: string) => void;
};

const QUICK_REPLIES = [
  "Namaste ji, yahan 2 live sample demos dekh sakte hain — WhatsApp par bataiye kaisa laga.",
  "Aapka mobile website + QR counter setup ₹2,000 me 48 hours me ready ho jayega.",
  "Kya main aapko aaj shaam 5 min call par details samjha sakta hoon?",
];

export function LeadInboxModal({ lead, getToken, onClose, onUpdated, onNotify }: Props) {
  const [messages, setMessages] = useState<TimelineItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [channel, setChannel] = useState<"whatsapp" | "sms" | "email">("whatsapp");
  const [replyText, setReplyText] = useState("");
  const [callNote, setCallNote] = useState("");
  const [sending, setSending] = useState(false);
  const [loggingCall, setLoggingCall] = useState<CallOutcomeId | null>(null);
  const [error, setError] = useState("");

  const loadThread = useCallback(async () => {
    if (!lead?.id) return;
    setLoading(true);
    setError("");
    try {
      const token = await getToken();
      if (!token) return;
      const res = await fetch(`/api/outreach/inbox?leadId=${encodeURIComponent(lead.id)}`, {
        headers: { Authorization: `Bearer ${token}` },
        cache: "no-store",
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Could not load conversation.");
      setMessages(Array.isArray(data.messages) ? data.messages : []);
      if (data.unreadReply) {
        void fetch("/api/outreach/inbox", {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
          body: JSON.stringify({ action: "mark_read", leadId: lead.id }),
        }).then(() => onUpdated({ unreadReply: false })).catch(() => undefined);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not load inbox.");
    } finally {
      setLoading(false);
    }
  }, [getToken, lead?.id, onUpdated]);

  useEffect(() => {
    void loadThread();
  }, [loadThread]);

  const telHref = buildTelHref(lead?.phone);

  const sendReply = async (): Promise<boolean> => {
    const clean = replyText.trim();
    if (!lead || !clean || sending) return false;
    setSending(true);
    setError("");
    try {
      const token = await getToken();
      if (!token) throw new Error("Sign in again.");
      const idempKey = `reply_${lead.id.slice(0, 12)}_${Date.now()}`;
      let endpoint = "/api/whatsapp/send";
      let payload: Record<string, unknown> = {
        leadId: lead.id,
        message: clean,
        idempotencyKey: idempKey,
        reply: true,
      };
      if (channel === "sms") {
        endpoint = "/api/sms/send";
        payload = { leadId: lead.id, text: clean, idempotencyKey: idempKey };
      } else if (channel === "email") {
        endpoint = "/api/email/send";
        payload = { leadId: lead.id, subject: `Follow-up for ${lead.name}`, text: clean };
      }
      const res = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify(payload),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || `Could not send ${channel} reply.`);
      setReplyText("");
      onNotify(`Reply ${channel === "email" ? "sent" : "queued"} to ${lead.name}.`);
      await loadThread();
      return true;
    } catch (err) {
      setError(err instanceof Error ? err.message : "Reply could not be sent.");
      throw err;
    } finally {
      setSending(false);
    }
  };

  const handleLogCall = async (outcome: CallOutcomeId) => {
    if (!lead || loggingCall) return;
    setLoggingCall(outcome);
    setError("");
    try {
      const token = await getToken();
      if (!token) throw new Error("Sign in again.");
      const res = await fetch("/api/outreach/inbox", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({
          action: "log_call",
          leadId: lead.id,
          outcome,
          ...(callNote.trim() ? { notes: callNote.trim() } : {}),
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Could not log call outcome.");
      setCallNote("");
      onUpdated({
        lastCallOutcome: data.lastCallOutcome,
        callCount: data.callCount,
        lastCallAt: data.lastCallAt,
        unreadReply: false,
        ...(data.crmStage ? { crmStage: data.crmStage } : {}),
        ...(data.crmNotes ? { crmNotes: data.crmNotes } : {}),
      });
      onNotify(`Call logged: ${outcome} (${lead.name}).`);
      await loadThread();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not log call.");
    } finally {
      setLoggingCall(null);
    }
  };

  return (
    <AnimatePresence>
      {lead && (
        <StackRecedeBackdrop
          key="inbox-modal-backdrop"
          open={Boolean(lead)}
          busy={sending}
          onClose={onClose}
          sheetKey="lead-inbox"
        >
          <RubberBandSheet
            open={Boolean(lead)}
            onClose={onClose}
            closeDisabled={sending}
            sheetKey="lead-inbox-sheet"
            className="whatsapp-modal queue-modal"
            role="dialog"
            aria-modal="true"
            aria-label={`Inbox and Call Log for ${lead.name}`}
            onClick={(e) => e.stopPropagation()}
          >
        <button type="button" className="close-button" onClick={onClose} aria-label="Close inbox">
          <X size={16} />
        </button>

        <span className="modal-kicker">2-Way Inbox & Call Logger</span>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12, flexWrap: "wrap", paddingRight: 40 }}>
          <h2 style={{ margin: 0 }}>{lead.name}</h2>
          {telHref && (
            <a href={telHref} className="saved-header-btn macos-control">
              <Phone size={13} /> Dial {lead.phone}
            </a>
          )}
        </div>

        {error && <p className="auth-error">{error}</p>}

        <div className="inbox-thread-box">
          {loading ? (
            <p className="inbox-thread-empty">Loading conversation…</p>
          ) : messages.length === 0 ? (
            <p className="inbox-thread-empty">No outreach or replies logged yet for {lead.name}.</p>
          ) : (
            messages.map((item) => (
              <div
                key={item.id}
                className={`inbox-msg-bubble ${item.direction === "inbound" ? "is-inbound" : item.direction === "call" ? "is-call" : "is-outbound"}`}
              >
                <div className="inbox-msg-meta">
                  <strong>{item.direction === "inbound" ? "Client Reply" : item.direction === "call" ? "Call Log" : `Sent · ${item.channel.toUpperCase()}`}</strong>
                  <span>{new Date(item.timestamp).toLocaleString("en-IN", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}</span>
                </div>
                <div style={{ whiteSpace: "pre-wrap" }}>{item.text}</div>
              </div>
            ))
          )}
        </div>

        <div style={{ marginTop: 12, display: "grid", gap: 8 }}>
          <div style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center" }}>
            <button type="button" className={`saved-segment-btn${channel === "whatsapp" ? " active" : ""}`} onClick={() => setChannel("whatsapp")}>
              <MessageCircle size={12} /> WhatsApp
            </button>
            <button type="button" className={`saved-segment-btn${channel === "sms" ? " active" : ""}`} onClick={() => setChannel("sms")} disabled={!lead.phone}>
              <MessageSquare size={12} /> SMS
            </button>
            <button type="button" className={`saved-segment-btn${channel === "email" ? " active" : ""}`} onClick={() => setChannel("email")} disabled={!lead.email}>
              <Mail size={12} /> Email
            </button>
            {lead.lastAuditToken && (
              <button
                type="button"
                className="variable-chip-btn"
                onClick={() => setReplyText((prev) => `${prev ? `${prev} ` : ""}Audit: ${window.location.origin}/audit/${lead.lastAuditToken}`)}
              >
                + Audit Link
              </button>
            )}
            {lead.activeQuoteToken && (
              <button
                type="button"
                className="variable-chip-btn"
                onClick={() => setReplyText((prev) => `${prev ? `${prev} ` : ""}Quote: ${window.location.origin}/quote/${lead.activeQuoteToken}`)}
              >
                + Quote Link
              </button>
            )}
          </div>
          <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
            {QUICK_REPLIES.map((snippet, idx) => (
              <button key={idx} type="button" className="variable-chip-btn" onClick={() => setReplyText(snippet)}>
                Quick #{idx + 1}
              </button>
            ))}
          </div>
          <div className="inbox-reply-composer" style={{ display: "flex", gap: 10, alignItems: "stretch" }}>
            <textarea
              className="macos-input"
              rows={2}
              style={{ flex: 1, minWidth: 0 }}
              placeholder={`Write ${channel} reply…`}
              value={replyText}
              onChange={(e) => setReplyText(e.target.value)}
            />
            <ButtonToProgress
              type="button"
              className="primary-button macos-control"
              disabled={sending || !replyText.trim()}
              idleLabel={
                <>
                  <Send size={14} /> Reply
                </>
              }
              loadingLabel="Sending…"
              successLabel="Sent"
              onAction={() => sendReply()}
            />
          </div>
        </div>

        <div className="inbox-divider-top">
          <strong style={{ fontSize: 12.5 }}>Quick Call Outcome Logger ({lead.callCount || 0} logged)</strong>
          <input
            className="macos-input"
            placeholder="Optional call note (e.g. asked to share demo after 6pm)"
            value={callNote}
            onChange={(e) => setCallNote(e.target.value)}
          />
          <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
            {CALL_OUTCOMES.map((item) => (
              <button
                key={item.id}
                type="button"
                className="variable-chip-btn"
                disabled={loggingCall !== null}
                onClick={() => void handleLogCall(item.id)}
              >
                {loggingCall === item.id ? "Saving…" : item.label}
              </button>
            ))}
          </div>
        </div>
          </RubberBandSheet>
        </StackRecedeBackdrop>
      )}
    </AnimatePresence>
  );
}
