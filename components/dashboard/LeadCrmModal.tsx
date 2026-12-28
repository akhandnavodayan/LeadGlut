"use client";

import { useState } from "react";
import { Calendar, Check, MessageCircle, Phone, X } from "lucide-react";
import {
  CALL_OUTCOMES,
  CRM_STAGES,
  buildTelHref,
  type CallOutcomeId,
  type CrmStageId,
} from "../../lib/lead-crm";

export type CrmModalLead = {
  id: string;
  name: string;
  phone?: string | null;
  location?: string | null;
  category?: string | null;
  website?: string | null;
  crmStage?: string | null;
  crmNotes?: string | null;
  followUpAt?: string | null;
  lastCallOutcome?: string | null;
  lastCallAt?: string | null;
  callCount?: number;
  whatsappReplied?: boolean;
  lastReplyText?: string | null;
  lastReplyAt?: string | null;
  unreadReply?: boolean;
};

type LeadCrmModalProps = {
  lead: CrmModalLead | null;
  saving: boolean;
  onClose: () => void;
  onSave: (payload: {
    leadId: string;
    crmStage: CrmStageId;
    crmNotes: string;
    followUpAt: string | null;
    lastCallOutcome?: CallOutcomeId | null;
    logCall?: boolean;
    markReplyRead?: boolean;
  }) => Promise<void>;
};

function toLocalInputValue(iso: string | null | undefined) {
  if (!iso) return "";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export function LeadCrmModal({ lead, saving, onClose, onSave }: LeadCrmModalProps) {
  const [stage, setStage] = useState<CrmStageId>(
    (lead?.crmStage as CrmStageId) || "new",
  );
  const [notes, setNotes] = useState(lead?.crmNotes || "");
  const [followUpInput, setFollowUpInput] = useState(toLocalInputValue(lead?.followUpAt));
  const [callOutcome, setCallOutcome] = useState<CallOutcomeId | null>(
    (lead?.lastCallOutcome as CallOutcomeId) || null,
  );
  const [logNewCall, setLogNewCall] = useState(false);

  if (!lead) return null;

  const telHref = buildTelHref(lead.phone);

  const setFollowUpDaysOffset = (days: number) => {
    const target = new Date(Date.now() + days * 24 * 60 * 60 * 1000);
    target.setHours(11, 0, 0, 0);
    setFollowUpInput(toLocalInputValue(target.toISOString()));
    if (stage === "new" || stage === "contacted") {
      setStage("followup");
    }
  };

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    const followUpAt = followUpInput ? new Date(followUpInput).toISOString() : null;
    await onSave({
      leadId: lead.id,
      crmStage: stage,
      crmNotes: notes,
      followUpAt,
      ...(callOutcome ? { lastCallOutcome: callOutcome } : {}),
      logCall: logNewCall,
      markReplyRead: Boolean(lead.unreadReply),
    });
  };

  return (
    <div className="modal-backdrop" onClick={() => !saving && onClose()}>
      <div
        className="whatsapp-modal crm-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="lead-crm-modal-title"
        onClick={(event) => event.stopPropagation()}
      >
        <button
          type="button"
          className="close-button"
          aria-label="Close CRM modal"
          disabled={saving}
          onClick={onClose}
        >
          <X size={16} />
        </button>

        <span className="modal-kicker">Lead CRM & Follow-up</span>
        <h2 id="lead-crm-modal-title">{lead.name}</h2>
        <p className="crm-subtitle">
          {[lead.category, lead.location, lead.phone].filter(Boolean).join(" · ")}
        </p>

        {lead.whatsappReplied && lead.lastReplyText && (
          <div className="crm-reply-box">
            <div className="crm-reply-head">
              <MessageCircle size={14} />
              <strong>Incoming WhatsApp Reply</strong>
              {lead.lastReplyAt && (
                <span>
                  {new Date(lead.lastReplyAt).toLocaleString("en-IN", {
                    day: "numeric",
                    month: "short",
                    hour: "2-digit",
                    minute: "2-digit",
                  })}
                </span>
              )}
            </div>
            <p>&ldquo;{lead.lastReplyText}&rdquo;</p>
          </div>
        )}

        <form className="crm-form" onSubmit={(e) => void handleSubmit(e)}>
          <div className="crm-stage-section">
            <span className="crm-field-label">Pipeline Stage</span>
            <div className="crm-stage-pills">
              {CRM_STAGES.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  className={`saved-filter-pill macos-control${stage === item.id ? " active" : ""}`}
                  onClick={() => setStage(item.id)}
                >
                  {item.label}
                </button>
              ))}
            </div>
          </div>

          <div className="crm-call-section">
            <div className="crm-call-header">
              <span className="crm-field-label">
                Call Logger {lead.callCount ? `(${lead.callCount} logged)` : ""}
              </span>
              {telHref && (
                <a
                  href={telHref}
                  className="text-button macos-control crm-call-link"
                  onClick={() => setLogNewCall(true)}
                >
                  <Phone size={13} /> Call Now
                </a>
              )}
            </div>
            <div className="crm-stage-pills">
              {CALL_OUTCOMES.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  className={`saved-filter-pill macos-control${callOutcome === item.id ? " active" : ""}`}
                  onClick={() => {
                    setCallOutcome(item.id);
                    setLogNewCall(true);
                    if (item.id === "won") setStage("won");
                    else if (item.id === "callback") setStage("followup");
                  }}
                >
                  {item.label}
                </button>
              ))}
            </div>
          </div>

          <label className="crm-label">
            <span className="crm-label-head">
              <span>
                <Calendar size={13} /> Next Follow-Up Date & Time
              </span>
              <span className="crm-quick-dates">
                <button type="button" onClick={() => setFollowUpDaysOffset(1)}>
                  Tomorrow
                </button>
                <button type="button" onClick={() => setFollowUpDaysOffset(3)}>
                  +3 Days
                </button>
                {followUpInput && (
                  <button
                    type="button"
                    onClick={() => setFollowUpInput("")}
                  >
                    Clear
                  </button>
                )}
              </span>
            </span>
            <input
              type="datetime-local"
              className="macos-input"
              value={followUpInput}
              onChange={(event) => setFollowUpInput(event.target.value)}
            />
          </label>

          <label className="crm-label">
            <span>Notes & Requirements</span>
            <textarea
              className="macos-input"
              rows={4}
              maxLength={1500}
              placeholder="e.g. Store owner interested in ₹2000 website + QR code, call back tomorrow 4 PM..."
              value={notes}
              onChange={(event) => setNotes(event.target.value)}
            />
          </label>

          <div className="signout-confirm-actions">
            <button
              type="button"
              className="text-button macos-control"
              disabled={saving}
              onClick={onClose}
            >
              Cancel
            </button>
            <button
              type="submit"
              className="primary-button macos-control"
              disabled={saving}
            >
              <Check size={14} /> {saving ? "Saving…" : "Save CRM Update"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
