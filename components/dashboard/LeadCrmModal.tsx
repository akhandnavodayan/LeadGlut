"use client";

import { useEffect, useState } from "react";
import { AnimatePresence } from "framer-motion";
import { AlertTriangle, Calendar, Check, History, MessageCircle, Phone, X } from "lucide-react";
import { ButtonToProgress, type ProgressButtonStatus } from "../ButtonToProgress";
import { StackRecedeBackdrop } from "../MotionFeel";
import { RubberBandSheet } from "../RubberBandSheet";
import {
  CALL_OUTCOMES,
  CRM_STAGES,
  buildTelHref,
  type CallOutcomeId,
  type CrmStageId,
} from "../../lib/lead-crm";

export type LeadVersionSnapshot = {
  version: number;
  editedAt: string;
  editedBy?: string | null;
  crmStage?: string | null;
  crmNotes?: string | null;
  followUpAt?: string | null;
};

export type CrmConflictState = {
  error: string;
  currentRecord: {
    id: string;
    version: number;
    crmStage?: string | null;
    crmNotes?: string | null;
    followUpAt?: string | null;
    updatedBy?: string | null;
    versionHistory?: LeadVersionSnapshot[];
  };
};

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
  version?: number;
  versionHistory?: LeadVersionSnapshot[];
};

type LeadCrmModalProps = {
  lead: CrmModalLead | null;
  saving: boolean;
  conflict?: CrmConflictState | null;
  onDismissConflict?: () => void;
  onClose: () => void;
  onSave: (payload: {
    leadId: string;
    crmStage: CrmStageId;
    crmNotes: string;
    followUpAt: string | null;
    lastCallOutcome?: CallOutcomeId | null;
    logCall?: boolean;
    markReplyRead?: boolean;
    expectedVersion?: number;
  }) => Promise<boolean | void>;
};

function toLocalInputValue(iso: string | null | undefined) {
  if (!iso) return "";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export function LeadCrmModal({
  lead,
  saving,
  conflict = null,
  onDismissConflict,
  onClose,
  onSave,
}: LeadCrmModalProps) {
  const [stage, setStage] = useState<CrmStageId>(
    (lead?.crmStage as CrmStageId) || "new",
  );
  const [notes, setNotes] = useState(lead?.crmNotes || "");
  const [followUpInput, setFollowUpInput] = useState(toLocalInputValue(lead?.followUpAt));
  const [callOutcome, setCallOutcome] = useState<CallOutcomeId | null>(
    (lead?.lastCallOutcome as CallOutcomeId) || null,
  );
  const [logNewCall, setLogNewCall] = useState(false);
  const [expectedVersion, setExpectedVersion] = useState<number>(Number(lead?.version ?? 0));
  const [showHistory, setShowHistory] = useState(false);
  const [saveButtonStatus, setSaveButtonStatus] = useState<ProgressButtonStatus>("idle");

  useEffect(() => {
    setExpectedVersion(Number(lead?.version ?? 0));
    setSaveButtonStatus("idle");
  }, [lead?.id, lead?.version]);

  const historyList = conflict?.currentRecord.versionHistory || lead?.versionHistory || [];
  const telHref = buildTelHref(lead?.phone);

  const setFollowUpDaysOffset = (days: number) => {
    const target = new Date(Date.now() + days * 24 * 60 * 60 * 1000);
    target.setHours(11, 0, 0, 0);
    setFollowUpInput(toLocalInputValue(target.toISOString()));
    if (stage === "new" || stage === "contacted") {
      setStage("followup");
    }
  };

  const submitCrm = async (overrideExpectedVersion?: number) => {
    if (!lead) return;
    setSaveButtonStatus("loading");
    const followUpAt = followUpInput ? new Date(followUpInput).toISOString() : null;
    try {
      const result = await onSave({
        leadId: lead.id,
        crmStage: stage,
        crmNotes: notes,
        followUpAt,
        expectedVersion:
          typeof overrideExpectedVersion === "number" ? overrideExpectedVersion : expectedVersion,
        ...(callOutcome ? { lastCallOutcome: callOutcome } : {}),
        logCall: logNewCall,
        markReplyRead: Boolean(lead.unreadReply),
      });
      if (result === false) {
        setSaveButtonStatus("error");
        window.setTimeout(() => setSaveButtonStatus("idle"), 900);
      } else {
        setSaveButtonStatus("success");
      }
    } catch {
      setSaveButtonStatus("error");
      window.setTimeout(() => setSaveButtonStatus("idle"), 900);
    }
  };

  const handleSubmit = async (event: React.FormEvent, overrideExpectedVersion?: number) => {
    event.preventDefault();
    await submitCrm(overrideExpectedVersion);
  };

  return (
    <AnimatePresence>
      {lead && (
        <StackRecedeBackdrop
          key="crm-modal-backdrop"
          open={Boolean(lead)}
          busy={saving}
          onClose={onClose}
          sheetKey="lead-crm"
        >
          <RubberBandSheet
            open={Boolean(lead)}
            onClose={onClose}
            closeDisabled={saving}
            sheetKey="lead-crm-sheet"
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

        <span className="modal-kicker">
          Lead CRM &amp; Follow-up · v{expectedVersion}
        </span>
        <h2 id="lead-crm-modal-title">{lead.name}</h2>
        <p className="crm-subtitle">
          {[lead.category, lead.location, lead.phone].filter(Boolean).join(" · ")}
        </p>

        {conflict && (
          <div className="crm-conflict-box" role="alert">
            <div style={{ display: "flex", alignItems: "center", gap: 6, marginBottom: 6 }}>
              <AlertTriangle size={15} />
              <strong>Edit conflict detected (Server v{conflict.currentRecord.version})</strong>
            </div>
            <p style={{ fontSize: 12.5, margin: "0 0 8px" }}>
              {conflict.currentRecord.updatedBy || "A teammate"} saved newer changes while you were editing. Your typed notes below are preserved.
            </p>
            <div className="crm-conflict-compare">
              <div>
                <small>Teammate&apos;s saved version (v{conflict.currentRecord.version})</small>
                <p style={{ margin: "4px 0 0", fontSize: 12 }}>
                  Stage: <b>{conflict.currentRecord.crmStage || "new"}</b> · Notes:{" "}
                  {conflict.currentRecord.crmNotes || "(empty)"}
                </p>
              </div>
              <div>
                <small>Your unsaved draft</small>
                <p style={{ margin: "4px 0 0", fontSize: 12 }}>
                  Stage: <b>{stage}</b> · Notes: {notes || "(empty)"}
                </p>
              </div>
            </div>
            <div style={{ display: "flex", flexWrap: "wrap", gap: 8, marginTop: 10 }}>
              <button
                type="button"
                className="text-button macos-control"
                onClick={() => {
                  const latest = conflict.currentRecord;
                  setStage((latest.crmStage as CrmStageId) || "new");
                  setNotes(latest.crmNotes || "");
                  setFollowUpInput(toLocalInputValue(latest.followUpAt));
                  setExpectedVersion(latest.version);
                  onDismissConflict?.();
                }}
              >
                Load teammate&apos;s v{conflict.currentRecord.version}
              </button>
              <button
                type="button"
                className="primary-button macos-control"
                disabled={saving}
                onClick={(event) => void handleSubmit(event, conflict.currentRecord.version)}
              >
                Keep my changes (save over v{conflict.currentRecord.version})
              </button>
            </div>
          </div>
        )}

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

          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 8 }}>
            <button
              type="button"
              className="text-button macos-control"
              onClick={() => setShowHistory((prev) => !prev)}
            >
              <History size={13} /> Version history ({historyList.length})
            </button>
          </div>

          {showHistory && (
            <div className="crm-history-panel">
              {historyList.length === 0 ? (
                <p style={{ margin: 0, fontSize: 12, opacity: 0.72 }}>
                  No earlier CRM edits recorded yet.
                </p>
              ) : (
                [...historyList].reverse().map((snap) => (
                  <div key={snap.version} className="crm-history-item">
                    <div>
                      <div style={{ fontSize: 12, fontWeight: 600 }}>
                        v{snap.version} · {snap.editedBy || "User"} ·{" "}
                        {new Date(snap.editedAt).toLocaleString("en-IN", {
                          dateStyle: "short",
                          timeStyle: "short",
                        })}
                      </div>
                      <div style={{ fontSize: 11.5, opacity: 0.78 }}>
                        Stage: {snap.crmStage || "new"} — {snap.crmNotes || "(no notes)"}
                      </div>
                    </div>
                    <button
                      type="button"
                      className="text-button macos-control"
                      onClick={() => {
                        setStage((snap.crmStage as CrmStageId) || "new");
                        setNotes(snap.crmNotes || "");
                        setFollowUpInput(toLocalInputValue(snap.followUpAt));
                      }}
                    >
                      Restore
                    </button>
                  </div>
                ))
              )}
            </div>
          )}

          <div className="signout-confirm-actions">
            <button
              type="button"
              className="text-button macos-control"
              disabled={saving}
              onClick={onClose}
            >
              Cancel
            </button>
            <ButtonToProgress
              type="submit"
              className="primary-button macos-control"
              disabled={saving}
              status={saveButtonStatus}
              idleLabel={
                <>
                  <Check size={14} /> Save CRM Update
                </>
              }
              loadingLabel="Saving…"
              successLabel="CRM Saved"
            />
          </div>
        </form>
          </RubberBandSheet>
        </StackRecedeBackdrop>
      )}
    </AnimatePresence>
  );
}
