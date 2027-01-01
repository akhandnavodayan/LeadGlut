"use client";

import { ChangeEvent, FormEvent, useState } from "react";
import { Check, Copy, ExternalLink, ImagePlus, RefreshCw, ShieldCheck, X } from "lucide-react";
import { QRCodeSVG } from "qrcode.react";
import { compressImageToWebp } from "../../lib/image-compression";
import type { ManualUpiRequestDto } from "../../lib/manual-upi-store";
import { fetchWithTimeout, readApiJson, sanitizeUiError } from "../../lib/safe-fetch";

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
  return Array.from(new Set(candidates));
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
  phoneVerified,
  minRechargeInr,
  topUpAmount,
  onAmountChange,
  paymentConfig,
  getToken,
  onNotify,
  onRequestSubmitted,
}: {
  phoneVerified: boolean;
  minRechargeInr: number;
  topUpAmount: number;
  onAmountChange: (amount: number) => void;
  paymentConfig: ManualUpiConfigView;
  getToken: () => Promise<string | null>;
  onNotify: (message: string, options?: { type?: "success" | "error" | "warning" | "info" }) => void;
  onRequestSubmitted: (request: ManualUpiRequestDto) => void;
}) {
  const [utrInput, setUtrInput] = useState("");
  const [screenshotDataUrl, setScreenshotDataUrl] = useState("");
  const [screenshotName, setScreenshotName] = useState("");
  const [copiedUpi, setCopiedUpi] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState("");
  const [formSuccess, setFormSuccess] = useState("");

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

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setFormError("");
    setFormSuccess("");

    if (!paymentConfig.configured) {
      setFormError("Manual UPI ID is not configured yet. Please contact support.");
      return;
    }
    if (!phoneVerified) {
      setFormError("Verify your +91 mobile number above before submitting a UPI recharge request.");
      return;
    }
    if (!isValidAmount) {
      setFormError(`Enter a whole rupee amount between ₹${minRechargeInr.toLocaleString("en-IN")} and ₹10,000.`);
      return;
    }

    const trimmedUtr = utrInput.trim();
    if (!UTR_STRICT_RE.test(trimmedUtr)) {
      setFormError("Enter the exact 12-digit numeric UTR / Reference Number (no spaces or letters).");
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
      setFormSuccess(`UTR ${parsed.data.request.utr} submitted for ₹${parsed.data.request.amountInr}. Admin approval credits your wallet shortly.`);
      onRequestSubmitted(parsed.data.request);
      onNotify("UPI recharge request submitted for verification.", { type: "success" });
    } catch (error) {
      setFormError(sanitizeUiError(error, "Could not submit UPI recharge request."));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="wallet-card macos-card recharge-card recharge-studio-card manual-upi-card">
      <div className="recharge-card-head">
        <div>
          <span className="panel-kicker">PhonePe / UPI Recharge</span>
          <h3>Pay via UPI &amp; submit 12-digit UTR</h3>
        </div>
        <span className="recharge-live-pill">
          {phoneVerified
            ? `Min ₹${minRechargeInr.toLocaleString("en-IN")} · Manual Verify`
            : `Verify Phone · Min ₹${minRechargeInr.toLocaleString("en-IN")}`}
        </span>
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
              if (formError) setFormError("");
            }}
          >
            ₹{preset.toLocaleString("en-IN")}
          </button>
        ))}
      </div>

      <div className="recharge-currency-field">
        <span className="recharge-currency-prefix" aria-hidden="true">₹</span>
        <input
          aria-label="Exact recharge amount in rupees"
          className="macos-input"
          min={minRechargeInr}
          max={10000}
          step={1}
          type="number"
          value={Number.isFinite(topUpAmount) ? topUpAmount : ""}
          onChange={(event) => {
            onAmountChange(Number(event.target.value));
            if (formError) setFormError("");
          }}
        />
      </div>

      {!paymentConfig.configured ? (
        <div className="auth-error" role="alert">
          Manual UPI ID is not configured yet. Please contact support before sending payment.
        </div>
      ) : (
        <div className="manual-upi-pay-box">
          {upiPayUri && (
            <div className="manual-upi-qr-wrap" aria-label="UPI payment QR code">
              <QRCodeSVG
                value={upiPayUri}
                size={148}
                level="M"
                includeMargin
                bgColor="#ffffff"
                fgColor="#111815"
              />
            </div>
          )}
          <div className="manual-upi-pay-details">
            <span className="manual-upi-step-label">Step 1 · Pay {isValidAmount ? `₹${topUpAmount.toLocaleString("en-IN")}` : "via UPI"}</span>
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
                {copiedUpi ? <><Check size={13} /> Copied</> : <><Copy size={13} /> Copy UPI ID</>}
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
            <small className="recharge-summary-meta">
              Scan with PhonePe, GPay, Paytm, or BHIM, then enter your 12-digit UTR below.
            </small>
          </div>
        </div>
      )}

      <form className="manual-upi-form" onSubmit={handleSubmit} noValidate>
        <span className="manual-upi-step-label">Step 2 · Submit 12-digit UTR / Reference Number</span>
        <div className="manual-upi-form-grid">
          <label>
            12-digit UTR / Ref No.
            <input
              className="macos-input"
              type="text"
              inputMode="numeric"
              maxLength={12}
              autoComplete="off"
              placeholder="e.g. 412345678901"
              value={utrInput}
              onChange={(event) => {
                setUtrInput(event.target.value);
                if (formError) setFormError("");
                if (formSuccess) setFormSuccess("");
              }}
            />
          </label>
          <label className="manual-upi-upload-field">
            Payment screenshot (optional)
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
        </div>

        {screenshotDataUrl && (
          <div className="manual-upi-screenshot-preview">
            <img src={screenshotDataUrl} alt="Uploaded UPI payment receipt preview" width={64} height={64} />
            <div>
              <strong>{screenshotName || "Payment receipt attached"}</strong>
              <small>Will be scanned &amp; stored privately for admin review.</small>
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
        {formSuccess && (
          <p className="phone-otp-success" role="status">
            <ShieldCheck size={14} /> {formSuccess}
          </p>
        )}

        <button
          type="submit"
          className="primary-button macos-control recharge-submit-btn"
          disabled={submitting || !paymentConfig.configured}
        >
          {submitting ? "Submitting UTR…" : "Submit UTR for Verification"} <span aria-hidden="true">→</span>
        </button>
      </form>
    </div>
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
