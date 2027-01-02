"use client";

import { useState } from "react";
import { AnimatePresence } from "framer-motion";
import { ArrowRight, Check, Copy, ExternalLink, FileText, Globe, IndianRupee, X } from "lucide-react";
import { ButtonToProgress } from "../ButtonToProgress";
import { StackRecedeBackdrop } from "../MotionFeel";
import { RubberBandSheet } from "../RubberBandSheet";

type LeadSummary = {
  id: string;
  name: string;
  website?: string | null;
  lastAuditToken?: string | null;
  lastAuditScore?: number | null;
  activeQuoteToken?: string | null;
  activeQuoteAmount?: number | null;
  activeQuoteStatus?: string | null;
};

type Props = {
  lead: LeadSummary | null;
  defaultUpiId?: string;
  getToken: () => Promise<string | null>;
  onClose: () => void;
  onUpdated: (patch: Partial<LeadSummary> & { crmStage?: string; dealValueInr?: number }) => void;
  onNotify: (msg: string) => void;
};

export function LeadAuditQuoteModal({
  lead,
  defaultUpiId = "",
  getToken,
  onClose,
  onUpdated,
  onNotify,
}: Props) {
  const [tab, setTab] = useState<"audit" | "quote">("audit");
  const [auditUrl, setAuditUrl] = useState(lead?.website || "");
  const [auditLoading, setAuditLoading] = useState(false);
  const [auditResult, setAuditResult] = useState<{
    score: number;
    grade: string;
    issues: string[];
    recommendations: string[];
    shareUrl: string;
  } | null>(null);

  const [quoteTitle, setQuoteTitle] = useState("Mobile Website + Counter QR Setup");
  const [quoteAmount, setQuoteAmount] = useState("2000");
  const [quoteUpi, setQuoteUpi] = useState(defaultUpiId);
  const [quotePayUrl, setQuotePayUrl] = useState("");
  const [quoteDeliverables, setQuoteDeliverables] = useState(
    "Mobile-friendly business website\nGoogle Maps + direct WhatsApp button\nCounter print QR code + SSL security",
  );
  const [quoteNotes, setQuoteNotes] = useState("Delivered in 48 hours after confirmation.");
  const [quoteLoading, setQuoteLoading] = useState(false);
  const [quoteResult, setQuoteResult] = useState<{
    token: string;
    shareUrl: string;
    upiPayUri?: string;
    amountInr: number;
    status: string;
  } | null>(null);
  const [error, setError] = useState("");

  const runAudit = async (): Promise<boolean> => {
    if (!lead) return false;
    setError("");
    setAuditLoading(true);
    try {
      const token = await getToken();
      if (!token) throw new Error("Sign in again to run a website audit.");
      const res = await fetch("/api/leads/audit", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({ leadId: lead.id, ...(auditUrl.trim() ? { url: auditUrl.trim() } : {}) }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Audit could not be generated.");
      setAuditResult({
        score: data.audit.score,
        grade: data.audit.grade,
        issues: data.audit.issues || [],
        recommendations: data.audit.recommendations || [],
        shareUrl: data.shareUrl,
      });
      onUpdated({ lastAuditToken: data.audit.token, lastAuditScore: data.audit.score });
      onNotify(`Audit ready for ${lead.name} (${data.audit.score}/100).`);
      return true;
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not run audit.");
      throw err;
    } finally {
      setAuditLoading(false);
    }
  };

  const createQuote = async (): Promise<boolean> => {
    if (!lead) return false;
    setError("");
    setQuoteLoading(true);
    try {
      const token = await getToken();
      if (!token) throw new Error("Sign in again to create a quote.");
      const res = await fetch("/api/leads/quote", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({
          action: "create",
          leadId: lead.id,
          title: quoteTitle.trim(),
          amountInr: Number(quoteAmount),
          deliverables: quoteDeliverables.split("\n").map((s) => s.trim()).filter(Boolean),
          ...(quoteUpi.trim() ? { upiId: quoteUpi.trim() } : {}),
          ...(quotePayUrl.trim() ? { paymentLinkUrl: quotePayUrl.trim() } : {}),
          notes: quoteNotes.trim(),
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Quote could not be created.");
      setQuoteResult({
        token: data.quote.token,
        shareUrl: data.shareUrl,
        upiPayUri: data.quote.upiPayUri,
        amountInr: data.quote.amountInr,
        status: data.quote.status,
      });
      onUpdated({
        activeQuoteToken: data.quote.token,
        activeQuoteAmount: data.quote.amountInr,
        activeQuoteStatus: "sent",
      });
      onNotify(`Quote ₹${data.quote.amountInr} created for ${lead.name}.`);
      return true;
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not create quote.");
      throw err;
    } finally {
      setQuoteLoading(false);
    }
  };

  const markQuotePaid = async (tokenToMark: string): Promise<boolean> => {
    if (!lead) return false;
    setError("");
    setQuoteLoading(true);
    try {
      const authTok = await getToken();
      if (!authTok) throw new Error("Sign in again.");
      const res = await fetch("/api/leads/quote", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${authTok}` },
        body: JSON.stringify({ action: "mark_paid", token: tokenToMark }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Could not update quote.");
      if (quoteResult) setQuoteResult({ ...quoteResult, status: "paid" });
      onUpdated({
        activeQuoteStatus: "paid",
        crmStage: "won",
        dealValueInr: Number(data.quote?.amountInr || quoteAmount),
      });
      onNotify(`${lead.name} marked Paid & Deal Won.`);
      return true;
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not mark quote paid.");
      throw err;
    } finally {
      setQuoteLoading(false);
    }
  };

  return (
    <AnimatePresence>
      {lead && (
        <StackRecedeBackdrop
          key="audit-quote-backdrop"
          open={Boolean(lead)}
          busy={auditLoading || quoteLoading}
          onClose={onClose}
          sheetKey="lead-audit-quote"
        >
          <RubberBandSheet
            open={Boolean(lead)}
            onClose={onClose}
            closeDisabled={auditLoading || quoteLoading}
            sheetKey="lead-audit-quote-sheet"
            className="whatsapp-modal queue-modal"
            role="dialog"
            aria-modal="true"
            aria-label={`Audit and Proposal for ${lead.name}`}
            onClick={(e) => e.stopPropagation()}
          >
        <button type="button" className="close-button" onClick={onClose} aria-label="Close modal">
          <X size={16} />
        </button>

        <span className="modal-kicker">Conversion Toolkit</span>
        <h2>{lead.name}</h2>

        <div className="saved-segment-track" role="tablist" style={{ marginBottom: 14 }}>
          <button
            type="button"
            role="tab"
            aria-selected={tab === "audit"}
            className={`saved-segment-btn${tab === "audit" ? " active" : ""}`}
            onClick={() => { setTab("audit"); setError(""); }}
          >
            <Globe size={13} /> 1-Click Website Audit
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === "quote"}
            className={`saved-segment-btn${tab === "quote" ? " active" : ""}`}
            onClick={() => { setTab("quote"); setError(""); }}
          >
            <IndianRupee size={13} /> Proposal & UPI Quote
          </button>
        </div>

        {error && <p className="auth-error">{error}</p>}

        {tab === "audit" ? (
          <div style={{ display: "grid", gap: 12 }}>
            <label>
              Website URL (optional — leave blank if lead has no website)
              <input
                className="macos-input"
                placeholder="https://example-business.in"
                value={auditUrl}
                onChange={(e) => setAuditUrl(e.target.value)}
              />
            </label>
            <ButtonToProgress
              type="button"
              className="primary-button macos-control"
              disabled={auditLoading}
              idleLabel={
                <>
                  Run 1-Click Audit Report <ArrowRight size={14} aria-hidden="true" />
                </>
              }
              loadingLabel="Scanning Website & Listing…"
              successLabel="Audit Ready"
              onAction={() => runAudit()}
            />
            {auditResult && (
              <div className="outreach-preview-box">
                <div className="outreach-preview-head">
                  <strong>Audit Score: {auditResult.score}/100 ({auditResult.grade})</strong>
                  <a href={auditResult.shareUrl} target="_blank" rel="noopener noreferrer" className="text-button">
                    Open Report <ExternalLink size={12} />
                  </a>
                </div>
                {auditResult.issues.length > 0 && (
                  <ul style={{ margin: "8px 0", paddingLeft: 18, fontSize: 13 }}>
                    {auditResult.issues.map((issue, idx) => (
                      <li key={idx}>{issue}</li>
                    ))}
                  </ul>
                )}
                <button
                  type="button"
                  className="text-button macos-control"
                  onClick={() => {
                    const msg = `Namaste ${lead.name} ji, humne aapka free Digital Presence Audit (${auditResult.score}/100) ready kiya hai: ${auditResult.shareUrl}`;
                    void navigator.clipboard.writeText(msg);
                    onNotify("Audit message + report link copied.");
                  }}
                >
                  <Copy size={13} /> Copy Pitch + Audit Link
                </button>
              </div>
            )}
          </div>
        ) : (
          <div style={{ display: "grid", gap: 10 }}>
            <label>
              Proposal Title
              <input className="macos-input" value={quoteTitle} onChange={(e) => setQuoteTitle(e.target.value)} />
            </label>
            <div className="template-editor-grid">
              <label>
                Amount (₹ INR)
                <input className="macos-input" type="number" min={100} max={500000} value={quoteAmount} onChange={(e) => setQuoteAmount(e.target.value)} />
              </label>
              <label>
                Your UPI ID (e.g. name@okaxis)
                <input className="macos-input" placeholder="webglut@okicici" value={quoteUpi} onChange={(e) => setQuoteUpi(e.target.value)} />
              </label>
            </div>
            <label>
              Or HTTPS Payment Link URL (optional)
              <input className="macos-input" placeholder="https://rzp.io/l/your-link" value={quotePayUrl} onChange={(e) => setQuotePayUrl(e.target.value)} />
            </label>
            <label>
              Deliverables (one per line)
              <textarea className="macos-input" rows={3} value={quoteDeliverables} onChange={(e) => setQuoteDeliverables(e.target.value)} />
            </label>
            <label>
              Timeline / Notes
              <input className="macos-input" value={quoteNotes} onChange={(e) => setQuoteNotes(e.target.value)} />
            </label>
            <ButtonToProgress
              type="button"
              className="primary-button macos-control"
              disabled={quoteLoading}
              idleLabel={
                <>
                  <FileText size={14} /> Create Shareable Proposal &amp; UPI Quote{" "}
                  <ArrowRight size={14} aria-hidden="true" />
                </>
              }
              loadingLabel="Creating Quote…"
              successLabel="Quote Created"
              onAction={() => createQuote()}
            />
            {(quoteResult || lead.activeQuoteToken) && (
              <div className="outreach-preview-box">
                <div className="outreach-preview-head">
                  <strong>
                    Quote ₹{(quoteResult?.amountInr ?? lead.activeQuoteAmount ?? 0).toLocaleString("en-IN")} · {(quoteResult?.status || lead.activeQuoteStatus || "sent").toUpperCase()}
                  </strong>
                  <a
                    href={quoteResult?.shareUrl || `/quote/${lead.activeQuoteToken}`}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="text-button"
                  >
                    Open Quote <ExternalLink size={12} />
                  </a>
                </div>
                <div className="integration-actions">
                  <button
                    type="button"
                    className="text-button macos-control"
                    onClick={() => {
                      const origin = typeof window !== "undefined" ? window.location.origin : "";
                      const link = quoteResult?.shareUrl || `${origin}/quote/${lead.activeQuoteToken}`;
                      void navigator.clipboard.writeText(
                        `Namaste ${lead.name} ji, aapka project quote (₹${quoteResult?.amountInr ?? lead.activeQuoteAmount}) ready hai — UPI se pay karne ke liye link kholein: ${link}`,
                      );
                      onNotify("Proposal message + quote link copied.");
                    }}
                  >
                    <Copy size={13} /> Copy Quote Link
                  </button>
                  {(quoteResult?.status || lead.activeQuoteStatus) !== "paid" && (
                    <ButtonToProgress
                      type="button"
                      className="primary-button macos-control"
                      disabled={quoteLoading}
                      idleLabel={
                        <>
                          <Check size={13} /> Mark Paid <ArrowRight size={13} aria-hidden="true" /> Deal Won
                        </>
                      }
                      loadingLabel="Updating…"
                      successLabel="Marked Won"
                      onAction={() => markQuotePaid(quoteResult?.token || String(lead.activeQuoteToken || ""))}
                    />
                  )}
                </div>
              </div>
            )}
          </div>
        )}
          </RubberBandSheet>
        </StackRecedeBackdrop>
      )}
    </AnimatePresence>
  );
}
