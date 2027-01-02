"use client";

import { ChangeEvent, FormEvent, useState } from "react";
import { Check, Copy, ExternalLink, ImagePlus, Lock, RefreshCw, ShieldCheck, X } from "lucide-react";
import { QRCodeSVG } from "qrcode.react";
import Image from "next/image";
import { compressImageToWebp } from "../../lib/image-compression";
import type { ManualUpiRequestDto } from "../../lib/manual-upi-store";
import { fetchWithTimeout, readApiJson, sanitizeUiError } from "../../lib/safe-fetch";
import { useDialogEscapeAndFocus } from "../useDialogEscapeAndFocus";

export type ManualUpiConfigView = {
  provider: "manual_upi" | "razorpay";
  enabled: boolean;
  upiId: string;
  payeeName: string;
  configured: boolean;
};

const UTR_STRICT_RE = /^\d{12}$/;
const MAX_SCREENSHOT_BYTES = 700 * 1024;

export function buildClientUpiPayUri({
  upiId,
  payeeName,
  amountInr,
  note = "LeadGlut Wallet",
}: {
  upiId: string;
  payeeName: string;
  amountInr: number;
  note?: string;
}) {
  const cleanUpi = String(upiId || "").trim();
  const cleanAmount = Number(amountInr);
  if (!cleanUpi || !Number.isFinite(cleanAmount) || cleanAmount <= 0) return "";
  const params = new URLSearchParams({
    pa: cleanUpi,
    pn: String(payeeName || "LeadGlut").trim().slice(0, 64) || "LeadGlut",
    am: cleanAmount.toFixed(2),
    cu: "INR",
    tn: String(note || "LeadGlut Wallet").trim().slice(0, 50),
  });
  return `upi://pay?${params.toString()}`;
}

export function buildManualUpiPresets(minRechargeInr = 1): number[] {
  const floor = Math.max(1, Math.min(5000, Math.round(Number(minRechargeInr) || 1)));
  const candidates = [
    ...(floor < 100 ? [floor] : []),
    100,
    250,
    500,
    1000,
  ].filter((value) => value >= floor && value <= 10_000);
  return Array.from(new Set(candidates)).slice(0, 4);
}

function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(typeof reader.result === "string" ? reader.result : "");
    reader.onerror = () => reject(new Error("Could not read screenshot file."));
    reader.readAsDataURL(file);
  });
}

export function ManualUpiRechargeCard({
  minRechargeInr,
  topUpAmount,
  onAmountChange,
  paymentConfig,
  getToken,
  onNotify,
  onRequestSubmitted,
}: {
  minRechargeInr: number;
  topUpAmount: number;
  onAmountChange: (amount: number) => void;
  paymentConfig: ManualUpiConfigView;
  getToken: () => Promise<string | null>;
  onNotify: (message: string, options?: { type?: "success" | "error" | "warning" | "info" }) => void;
  onRequestSubmitted: (request: ManualUpiRequestDto) => void;
}) {
  const [checkoutOpen, setCheckoutOpen] = useState(false);
  const [utrInput, setUtrInput] = useState("");
  const [screenshotDataUrl, setScreenshotDataUrl] = useState("");
  const [screenshotName, setScreenshotName] = useState("");
  const [copiedUpi, setCopiedUpi] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [cardError, setCardError] = useState("");
  const [formError, setFormError] = useState("");
  const [formSuccess, setFormSuccess] = useState("");

  useDialogEscapeAndFocus(checkoutOpen, () => {
    if (!submitting) setCheckoutOpen(false);
  });

  const presets = buildManualUpiPresets(minRechargeInr);
  const isValidAmount = Number.isInteger(topUpAmount) && topUpAmount >= minRechargeInr && topUpAmount <= 10_000;
  const upiPayUri = paymentConfig.configured && isValidAmount
    ? buildClientUpiPayUri({
        upiId: paymentConfig.upiId,
        payeeName: paymentConfig.payeeName,
        amountInr: topUpAmount,
      })
    : "";

  const copyUpiId = async () => {
    if (!paymentConfig.upiId) return;
    try {
      await navigator.clipboard.writeText(paymentConfig.upiId);
      setCopiedUpi(true);
      onNotify("UPI ID copied.", { type: "success" });
      window.setTimeout(() => setCopiedUpi(false), 1800);
    } catch {
      onNotify("Copy failed. Select and copy the UPI ID manually.", { type: "error" });
    }
  };

  const handleScreenshotPick = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) return;
    setFormError("");
    if (!/^image\/(png|jpeg|jpg|webp|gif)$/i.test(file.type)) {
      setFormError("Screenshot must be PNG, JPEG, WebP, or GIF.");
      event.target.value = "";
      return;
    }
    try {
      let dataUrl = "";
      if (file.type === "image/gif") {
        if (file.size > MAX_SCREENSHOT_BYTES) {
          throw new Error("GIF screenshot must be under 700 KB.");
        }
        dataUrl = await readFileAsDataUrl(file);
      } else {
        dataUrl = await compressImageToWebp(file, {
          mode: "fit",
          maxWidth: 1280,
          maxHeight: 1280,
          quality: 0.84,
          maxDataUrlLength: 850_000,
        });
      }
      if (!dataUrl.startsWith("data:image/")) {
        throw new Error("Could not process screenshot image.");
      }
      setScreenshotDataUrl(dataUrl);
      setScreenshotName(file.name);
    } catch (error) {
      setFormError(sanitizeUiError(error, "Could not attach payment screenshot."));
      event.target.value = "";
    }
  };

  const submitUtrRequest = async (inlineCardMode: boolean) => {
    setCardError("");
    setFormError("");
    setFormSuccess("");

    if (!paymentConfig.configured) {
      const msg = "Manual UPI ID is not configured yet. Please contact support.";
      if (inlineCardMode) setCardError(msg);
      else setFormError(msg);
      return;
    }
    if (!isValidAmount) {
      const msg = `Enter a whole rupee amount between ₹${minRechargeInr.toLocaleString("en-IN")} and ₹10,000.`;
      if (inlineCardMode) setCardError(msg);
      else setFormError(msg);
      return;
    }

    const trimmedUtr = utrInput.trim();
    if (!UTR_STRICT_RE.test(trimmedUtr)) {
      const msg = "Enter the exact 12-digit numeric UTR / Reference Number (no spaces or letters).";
      if (inlineCardMode) setCardError(msg);
      else setFormError(msg);
      return;
    }

    setSubmitting(true);
    try {
      const token = await getToken();
      if (!token) throw new Error("Please sign in again before submitting.");

      const response = await fetchWithTimeout(
        "/api/wallet/manual-upi/submit",
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({
            amountInr: topUpAmount,
            utr: trimmedUtr,
            ...(screenshotDataUrl ? { screenshotDataUrl } : {}),
          }),
        },
        15_000,
      );
      const parsed = await readApiJson<{ ok?: boolean; request?: ManualUpiRequestDto }>(response);
      if (!parsed.ok || !parsed.data.request) {
        throw new Error(parsed.data.error || "Could not submit UPI recharge request.");
      }

      setUtrInput("");
      setScreenshotDataUrl("");
      setScreenshotName("");
      setCheckoutOpen(false);
      setFormSuccess(`UTR ${parsed.data.request.utr} submitted for ₹${parsed.data.request.amountInr}. Admin approval credits your wallet shortly.`);
      onRequestSubmitted(parsed.data.request);
      onNotify("UPI recharge request submitted for verification.", { type: "success" });
    } catch (error) {
      const msg = sanitizeUiError(error, "Could not submit UPI recharge request.");
      if (inlineCardMode) setCardError(msg);
      else setFormError(msg);
    } finally {
      setSubmitting(false);
    }
  };

  const handleCardSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setCardError("");
    setFormError("");
    if (!paymentConfig.configured) {
      setCardError("Manual UPI ID is not configured yet. Please contact support.");
      return;
    }
    if (!isValidAmount) {
      setCardError(`Enter a whole rupee amount between ₹${minRechargeInr.toLocaleString("en-IN")} and ₹10,000.`);
      return;
    }
    if (utrInput.trim().length > 0) {
      void submitUtrRequest(true);
      return;
    }
    setCheckoutOpen(true);
  };

  const handleModalSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    void submitUtrRequest(false);
  };

  return (
    <>
      <form
        className="wallet-card macos-card recharge-card recharge-studio-card"
        onSubmit={handleCardSubmit}
        noValidate
      >
        <div className="recharge-card-head">
          <div>
            <h3>Recharge Wallet</h3>
            <small className="recharge-subtitle">Top up balance instantly</small>
          </div>
          {paymentConfig.configured && (
            <button
              type="button"
              className="text-button macos-control recharge-modal-link"
              onClick={() => setCheckoutOpen(true)}
            >
              Receipt / UPI app
            </button>
          )}
        </div>

        <div className="recharge-presets-row" role="group" aria-label="Quick recharge amounts">
          {presets.map((preset) => (
            <button
              key={preset}
              type="button"
              className={
                topUpAmount === preset
                  ? "recharge-preset-btn macos-control active"
                  : "recharge-preset-btn macos-control"
              }
              onClick={() => {
                onAmountChange(preset);
                if (cardError) setCardError("");
                if (formSuccess) setFormSuccess("");
              }}
            >
              ₹{preset.toLocaleString("en-IN")}
            </button>
          ))}
        </div>

        <div className="recharge-inline-split">
          <div className="recharge-inline-fields">
            <label className="recharge-currency-field" aria-label="Recharge amount in rupees">
              <span className="recharge-currency-prefix" aria-hidden="true">₹</span>
              <input
                className={cardError ? "macos-input input-invalid" : "macos-input"}
                min={minRechargeInr}
                max={10000}
                step={1}
                type="number"
                value={Number.isFinite(topUpAmount) ? topUpAmount : ""}
                onChange={(event) => {
                  onAmountChange(Number(event.target.value));
                  if (cardError) setCardError("");
                  if (formSuccess) setFormSuccess("");
                }}
              />
            </label>
            <label className="recharge-utr-label">
              <span>12-digit UTR / Reference No.</span>
              <input
                className="macos-input"
                type="text"
                inputMode="numeric"
                maxLength={12}
                autoComplete="off"
                placeholder="e.g. 412345678901"
                value={utrInput}
                onChange={(event) => {
                  setUtrInput(event.target.value.replace(/\D+/g, "").slice(0, 12));
                  if (cardError) setCardError("");
                }}
              />
            </label>
          </div>

          <div className="recharge-inline-qr-col">
            {paymentConfig.configured && (
              <div className="recharge-inline-qr-row">
                {upiPayUri && (
                  <button
                    type="button"
                    className="recharge-inline-qr-box"
                    title="Click to enlarge QR & attach payment screenshot"
                    onClick={() => setCheckoutOpen(true)}
                  >
                    <QRCodeSVG
                      value={upiPayUri}
                      size={66}
                      level="M"
                      includeMargin={false}
                      bgColor="#ffffff"
                      fgColor="#14142b"
                    />
                  </button>
                )}
                <div className="recharge-inline-upi-meta">
                  <strong>Payee: {paymentConfig.payeeName}</strong>
                  <span>UPI ID: {paymentConfig.upiId}</span>
                  <button
                    type="button"
                    className="recharge-copy-link"
                    onClick={() => void copyUpiId()}
                  >
                    {copiedUpi ? "Copied ✓" : "Copy"}
                  </button>
                </div>
              </div>
            )}
            <button
              className="primary-button macos-control recharge-submit-btn"
              disabled={!paymentConfig.configured || submitting}
              type="submit"
            >
              {submitting ? "Submitting…" : "Add Money"} <span aria-hidden="true">→</span>
            </button>
          </div>
        </div>

        {cardError && <p className="field-error-text" role="alert">{cardError}</p>}
        {formSuccess && (
          <p className="phone-otp-success" role="status">
            <ShieldCheck size={14} /> {formSuccess}
          </p>
        )}
      </form>

      {checkoutOpen && (
        <div
          className="modal-backdrop rzp-upi-backdrop"
          onClick={() => {
            if (!submitting) setCheckoutOpen(false);
          }}
        >
          <div
            className="rzp-upi-modal"
            role="dialog"
            aria-modal="true"
            aria-labelledby="rzp-upi-modal-title"
            onClick={(event) => event.stopPropagation()}
          >
            <div className="rzp-upi-header">
              <div className="rzp-upi-brand">
                <Image src="/logo.png" alt="LeadGlut" width={38} height={38} />
                <div>
                  <strong id="rzp-upi-modal-title">LeadGlut</strong>
                  <span>Trusted Business · UPI Checkout</span>
                </div>
              </div>
              <div className="rzp-upi-header-right">
                <div className="rzp-upi-amount-badge">
                  <small>Total payable</small>
                  <strong>₹{isValidAmount ? topUpAmount.toLocaleString("en-IN") : "0"}</strong>
                </div>
                <button
                  type="button"
                  className="rzp-upi-close"
                  aria-label="Close UPI checkout"
                  disabled={submitting}
                  onClick={() => setCheckoutOpen(false)}
                >
                  ×
                </button>
              </div>
            </div>

            <form className="rzp-upi-body" onSubmit={handleModalSubmit} noValidate>
              {!paymentConfig.configured ? (
                <div className="auth-error" role="alert">
                  Manual UPI ID is not configured yet. Please contact support before sending payment.
                </div>
              ) : (
                <div className="rzp-upi-split">
                  <div className="rzp-upi-qr-panel">
                    <span className="manual-upi-step-label">Step 1 · Scan QR or open UPI app</span>
                    {upiPayUri && (
                      <div className="manual-upi-qr-wrap" aria-label="UPI payment QR code">
                        <QRCodeSVG
                          value={upiPayUri}
                          size={152}
                          level="M"
                          includeMargin
                          bgColor="#ffffff"
                          fgColor="#14142b"
                        />
                      </div>
                    )}
                    <p className="manual-upi-payee-name">
                      Payee: <strong>{paymentConfig.payeeName}</strong>
                    </p>
                    <div className="manual-upi-id-row">
                      <code>{paymentConfig.upiId}</code>
                      <button
                        type="button"
                        className="text-button macos-control"
                        onClick={() => void copyUpiId()}
                      >
                        {copiedUpi ? <><Check size={13} /> Copied</> : <><Copy size={13} /> Copy</>}
                      </button>
                    </div>
                    {upiPayUri && (
                      <a
                        href={upiPayUri}
                        className="primary-button macos-control manual-upi-deeplink-btn"
                      >
                        Pay ₹{topUpAmount.toLocaleString("en-IN")} in UPI App <ExternalLink size={14} />
                      </a>
                    )}
                  </div>

                  <div className="rzp-upi-form-panel">
                    <span className="manual-upi-step-label">Step 2 · Verify 12-digit UTR</span>
                    <p className="rzp-upi-helper">
                      After paying via PhonePe, GPay, Paytm, or BHIM, enter the 12-digit UTR number below. Duplicate UTRs are blocked automatically.
                    </p>
                    <label>
                      12-digit UTR / Reference Number
                      <input
                        className="macos-input"
                        type="text"
                        inputMode="numeric"
                        maxLength={12}
                        autoComplete="off"
                        placeholder="e.g. 412345678901"
                        value={utrInput}
                        onChange={(event) => {
                          setUtrInput(event.target.value.replace(/\D+/g, "").slice(0, 12));
                          if (formError) setFormError("");
                        }}
                      />
                    </label>
                    <label className="manual-upi-upload-field">
                      Payment receipt screenshot (optional)
                      <span className="manual-upi-upload-trigger macos-control">
                        <ImagePlus size={14} />
                        <span>{screenshotName || "Attach PNG / JPG / WebP (max 700 KB)"}</span>
                        <input
                          type="file"
                          accept="image/png,image/jpeg,image/webp,image/gif"
                          onChange={(event) => void handleScreenshotPick(event)}
                        />
                      </span>
                    </label>

                    {screenshotDataUrl && (
                      <div className="manual-upi-screenshot-preview">
                        <img src={screenshotDataUrl} alt="Uploaded UPI payment receipt preview" width={56} height={56} />
                        <div>
                          <strong>{screenshotName || "Payment receipt attached"}</strong>
                          <small>Scanned &amp; stored privately for admin review.</small>
                        </div>
                        <button
                          type="button"
                          className="text-button macos-control"
                          onClick={() => {
                            setScreenshotDataUrl("");
                            setScreenshotName("");
                          }}
                        >
                          <X size={13} /> Remove
                        </button>
                      </div>
                    )}

                    {formError && <p className="field-error-text" role="alert">{formError}</p>}
                  </div>
                </div>
              )}

              <div className="rzp-upi-footer">
                <span className="rzp-upi-secure-note">
                  <Lock size={12} aria-hidden="true" /> Secured by LeadGlut · 12-digit UTR &amp; duplicate guard
                </span>
                <div className="rzp-upi-footer-actions">
                  <button
                    type="button"
                    className="text-button macos-control"
                    disabled={submitting}
                    onClick={() => setCheckoutOpen(false)}
                  >
                    Change amount
                  </button>
                  <button
                    type="submit"
                    className="primary-button macos-control recharge-submit-btn"
                    disabled={submitting || !paymentConfig.configured}
                  >
                    {submitting
                      ? "Submitting UTR…"
                      : `Verify & Add ₹${isValidAmount ? topUpAmount.toLocaleString("en-IN") : ""}`}
                    {!submitting && <span aria-hidden="true"> →</span>}
                  </button>
                </div>
              </div>
            </form>
          </div>
        </div>
      )}
    </>
  );
}

export function ManualUpiRequestsHistoryCard({
  requests,
  loading,
  onRefresh,
}: {
  requests: ManualUpiRequestDto[];
  loading: boolean;
  onRefresh: () => void;
}) {
  return (
    <div className="wallet-card macos-card manual-upi-history-card">
      <div className="recharge-card-head">
        <div>
          <span className="panel-kicker">Manual UPI Verification</span>
          <h3>Your UPI recharge requests</h3>
        </div>
        <button
          type="button"
          className="text-button macos-control"
          disabled={loading}
          onClick={onRefresh}
        >
          <RefreshCw size={13} /> {loading ? "Refreshing…" : "Refresh"}
        </button>
      </div>
      {requests.length === 0 ? (
        <p className="history-empty">No manual UPI recharge requests submitted yet.</p>
      ) : (
        <div className="manual-upi-requests-list">
          {requests.map((req) => (
            <div className={`manual-upi-request-row status-${req.status}`} key={req.id}>
              <div className="manual-upi-request-main">
                <div className="manual-upi-request-top">
                  <strong>₹{req.amountInr.toLocaleString("en-IN")}</strong>
                  <code>UTR {req.utr}</code>
                  <span className={`manual-upi-status-pill ${req.status}`}>
                    {req.status === "approved"
                      ? "Approved · Credited ✓"
                      : req.status === "rejected"
                        ? "Rejected"
                        : "Pending Review"}
                  </span>
                  {req.firstRechargeBonusGranted && (
                    <span className="manual-upi-bonus-pill">+₹10 Bonus ✓</span>
                  )}
                </div>
                <small>
                  {req.createdAt
                    ? new Date(req.createdAt).toLocaleString("en-IN")
                    : "Just now"}
                  {req.upiIdSnapshot ? ` · Paid to ${req.upiIdSnapshot}` : ""}
                </small>
                {req.status === "rejected" && req.rejectionReason && (
                  <p className="manual-upi-reject-reason" role="status">
                    Reason: {req.rejectionReason}
                  </p>
                )}
              </div>
              {req.screenshotUrl && (
                <a
                  href={req.screenshotUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="text-button macos-control"
                >
                  Receipt <ExternalLink size={12} />
                </a>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
