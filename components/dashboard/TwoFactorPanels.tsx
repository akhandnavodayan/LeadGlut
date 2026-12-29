"use client";

import { FormEvent, useEffect, useState } from "react";
import { Copy, KeyRound, Mail, ShieldCheck, ShieldOff } from "lucide-react";
import { auth } from "../../lib/firebase";
import { fetchWithTimeout, readApiJson, sanitizeUiError } from "../../lib/safe-fetch";
import { pushAppToast } from "../ToastViewport";

export function TwoFactorGateModal({
  open,
  userEmail,
  onVerified,
  onSignOut,
}: {
  open: boolean;
  userEmail?: string | null;
  onVerified: () => void;
  onSignOut: () => void;
}) {
  const [code, setCode] = useState("");
  const [loading, setLoading] = useState(false);
  const [sendingEmail, setSendingEmail] = useState(false);
  const [error, setError] = useState("");
  const [info, setInfo] = useState("");

  if (!open) return null;

  const verifyCode = async (event: FormEvent) => {
    event.preventDefault();
    if (!code.trim()) {
      setError("Enter the 6-digit authenticator code or an 8-character backup code.");
      return;
    }
    const user = auth.currentUser;
    if (!user) return;
    setLoading(true);
    setError("");
    try {
      const token = await user.getIdToken();
      const res = await fetchWithTimeout(
        "/api/auth/two-factor",
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({ action: "verify", code: code.trim() }),
        },
        12_000,
      );
      const parsed = await readApiJson<{ verified?: boolean; error?: string }>(res);
      if (!parsed.ok || !parsed.data.verified) {
        throw new Error(parsed.data.error || "Invalid verification code.");
      }
      pushAppToast({ type: "success", message: "Two-factor verification complete." });
      setCode("");
      onVerified();
    } catch (err) {
      setError(sanitizeUiError(err, "Could not verify your two-factor code."));
    } finally {
      setLoading(false);
    }
  };

  const sendBackupEmailCode = async () => {
    const user = auth.currentUser;
    if (!user) return;
    setSendingEmail(true);
    setError("");
    setInfo("");
    try {
      const token = await user.getIdToken();
      const res = await fetchWithTimeout(
        "/api/auth/two-factor",
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({ action: "send_email_otp" }),
        },
        15_000,
      );
      const parsed = await readApiJson<{ message?: string; error?: string }>(res);
      if (!parsed.ok) {
        throw new Error(parsed.data.error || "Could not email a backup code.");
      }
      setInfo(parsed.data.message || `6-digit backup code sent to ${userEmail || "your email"}.`);
    } catch (err) {
      setError(sanitizeUiError(err, "Email backup code could not be sent."));
    } finally {
      setSendingEmail(false);
    }
  };

  return (
    <div className="modal-backdrop">
      <div className="whatsapp-modal" role="dialog" aria-modal="true" aria-labelledby="twofa-gate-title">
        <span className="modal-brand-badge phone">
          <ShieldCheck size={20} />
        </span>
        <span className="modal-kicker">Two-factor security</span>
        <h2 id="twofa-gate-title">Verify it&apos;s really you</h2>
        <p className="modal-subtitle">
          Enter the 6-digit code from your authenticator app{userEmail ? ` for ${userEmail}` : ""}, or enter a recovery code.
        </p>
        <form className="modal-form" onSubmit={verifyCode}>
          <label>
            Authenticator or backup code
            <input
              className={error ? "macos-input input-invalid" : "macos-input"}
              autoFocus
              value={code}
              onChange={(event) => {
                setCode(event.target.value);
                if (error) setError("");
              }}
              placeholder="123456 or XXXX-XXXX"
              autoComplete="one-time-code"
            />
          </label>
          {error && <p className="field-error-text">{error}</p>}
          {info && <p className="auth-message">{info}</p>}
          <button type="submit" className="primary-button macos-control" disabled={loading}>
            {loading ? "Verifying…" : "Verify & unlock workspace →"}
          </button>
          <div className="modal-secondary-row">
            <button
              type="button"
              className="text-button macos-control"
              disabled={sendingEmail}
              onClick={() => void sendBackupEmailCode()}
            >
              <Mail size={13} /> {sendingEmail ? "Sending email code…" : "Email me a backup code"}
            </button>
            <button type="button" className="text-button modal-danger-link" onClick={onSignOut}>
              Sign out
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

export function TwoFactorSettingsCard() {
  const [enabled, setEnabled] = useState(false);
  const [backupRemaining, setBackupRemaining] = useState(0);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [qrDataUrl, setQrDataUrl] = useState("");
  const [manualSecret, setManualSecret] = useState("");
  const [verifyInput, setVerifyInput] = useState("");
  const [disableInput, setDisableInput] = useState("");
  const [recoveryCodes, setRecoveryCodes] = useState<string[] | null>(null);
  const [fieldError, setFieldError] = useState("");

  useEffect(() => {
    let active = true;
    const loadStatus = async () => {
      try {
        const user = auth.currentUser;
        if (!user) return;
        const token = await user.getIdToken();
        const res = await fetchWithTimeout(
          "/api/auth/two-factor",
          { headers: { Authorization: `Bearer ${token}` }, cache: "no-store" },
          10_000,
        );
        const parsed = await readApiJson<{ enabled?: boolean; backupCodesRemaining?: number }>(res);
        if (active && parsed.ok) {
          setEnabled(Boolean(parsed.data.enabled));
          setBackupRemaining(Number(parsed.data.backupCodesRemaining ?? 0));
        }
      } catch {
        // Ignore silent status read error
      } finally {
        if (active) setLoading(false);
      }
    };
    void loadStatus();
    return () => {
      active = false;
    };
  }, []);

  const startSetup = async () => {
    const user = auth.currentUser;
    if (!user) return;
    setBusy(true);
    setFieldError("");
    try {
      const token = await user.getIdToken();
      const res = await fetchWithTimeout(
        "/api/auth/two-factor",
        {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
          body: JSON.stringify({ action: "setup" }),
        },
        12_000,
      );
      const parsed = await readApiJson<{ secret?: string; qrDataUrl?: string; error?: string }>(res);
      if (!parsed.ok || !parsed.data.qrDataUrl) {
        throw new Error(parsed.data.error || "Could not start 2FA setup.");
      }
      setQrDataUrl(parsed.data.qrDataUrl);
      setManualSecret(parsed.data.secret || "");
      setRecoveryCodes(null);
    } catch (err) {
      setFieldError(sanitizeUiError(err, "Could not start 2FA setup."));
    } finally {
      setBusy(false);
    }
  };

  const confirmSetup = async (event: FormEvent) => {
    event.preventDefault();
    if (!/^\d{6}$/.test(verifyInput.trim())) {
      setFieldError("Enter the exact 6-digit code shown in Google Authenticator / Authy.");
      return;
    }
    const user = auth.currentUser;
    if (!user) return;
    setBusy(true);
    setFieldError("");
    try {
      const token = await user.getIdToken();
      const res = await fetchWithTimeout(
        "/api/auth/two-factor",
        {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
          body: JSON.stringify({ action: "confirm_setup", code: verifyInput.trim() }),
        },
        12_000,
      );
      const parsed = await readApiJson<{
        enabled?: boolean;
        recoveryCodes?: string[];
        error?: string;
      }>(res);
      if (!parsed.ok || !parsed.data.enabled) {
        throw new Error(parsed.data.error || "Invalid authenticator code.");
      }
      setEnabled(true);
      setQrDataUrl("");
      setManualSecret("");
      setVerifyInput("");
      const codes = Array.isArray(parsed.data.recoveryCodes) ? parsed.data.recoveryCodes : [];
      setRecoveryCodes(codes);
      setBackupRemaining(codes.length);
      pushAppToast({ type: "success", message: "Two-factor authentication enabled for your account." });
    } catch (err) {
      setFieldError(sanitizeUiError(err, "2FA confirmation failed."));
    } finally {
      setBusy(false);
    }
  };

  const disableTwoFactor = async (event: FormEvent) => {
    event.preventDefault();
    if (!disableInput.trim()) {
      setFieldError("Enter a current 6-digit authenticator or recovery code to turn off 2FA.");
      return;
    }
    const user = auth.currentUser;
    if (!user) return;
    setBusy(true);
    setFieldError("");
    try {
      const token = await user.getIdToken();
      const res = await fetchWithTimeout(
        "/api/auth/two-factor",
        {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
          body: JSON.stringify({ action: "disable", code: disableInput.trim() }),
        },
        12_000,
      );
      const parsed = await readApiJson<{ enabled?: boolean; error?: string }>(res);
      if (!parsed.ok) {
        throw new Error(parsed.data.error || "Could not disable 2FA.");
      }
      setEnabled(false);
      setDisableInput("");
      setRecoveryCodes(null);
      setBackupRemaining(0);
      pushAppToast({ type: "info", message: "Two-factor authentication turned off." });
    } catch (err) {
      setFieldError(sanitizeUiError(err, "Could not disable 2FA."));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="settings-card macos-card twofa-settings-card">
      <div className="twofa-card-head">
        <div>
          <span className="panel-kicker">Account security</span>
          <h3>Two-Factor Authentication (2FA)</h3>
          <p>
            Require a 6-digit Authenticator App code alongside password / Google login so stolen credentials cannot open your workspace.
          </p>
        </div>
        <span className={`twofa-status-pill${enabled ? " active" : ""}`}>
          {loading ? "Checking…" : enabled ? "Protected · ON" : "Off"}
        </span>
      </div>

      {!enabled && !qrDataUrl && (
        <button
          type="button"
          className="primary-button macos-control"
          disabled={loading || busy}
          onClick={() => void startSetup()}
        >
          <ShieldCheck size={14} /> {busy ? "Preparing QR…" : "Enable Two-Factor Login →"}
        </button>
      )}

      {!enabled && qrDataUrl && (
        <form className="twofa-setup-grid" onSubmit={confirmSetup}>
          <div className="twofa-qr-wrap">
            <img
              src={qrDataUrl}
              alt="Scan QR code in Google Authenticator"
              width={168}
              height={168}
              loading="lazy"
              decoding="async"
            />
            <small>Scan with Google Authenticator, Authy, or Apple Passwords</small>
            {manualSecret && <code className="twofa-secret-code">{manualSecret}</code>}
          </div>
          <div className="twofa-setup-fields">
            <label>
              Verify 6-digit code
              <input
                className={fieldError ? "macos-input input-invalid" : "macos-input"}
                value={verifyInput}
                onChange={(event) => {
                  setVerifyInput(event.target.value);
                  if (fieldError) setFieldError("");
                }}
                placeholder="123456"
                inputMode="numeric"
                maxLength={6}
              />
            </label>
            {fieldError && <p className="field-error-text">{fieldError}</p>}
            <div className="twofa-actions-row">
              <button type="submit" className="primary-button macos-control" disabled={busy}>
                {busy ? "Confirming…" : "Activate 2FA →"}
              </button>
              <button
                type="button"
                className="text-button macos-control"
                onClick={() => {
                  setQrDataUrl("");
                  setManualSecret("");
                  setFieldError("");
                }}
              >
                Cancel
              </button>
            </div>
          </div>
        </form>
      )}

      {recoveryCodes && recoveryCodes.length > 0 && (
        <div className="twofa-recovery-box">
          <div className="twofa-recovery-head">
            <strong>Save your backup recovery codes</strong>
            <button
              type="button"
              className="saved-batch-clear macos-control"
              onClick={() => {
                void navigator.clipboard?.writeText(recoveryCodes.join("\n"));
                pushAppToast({ type: "success", message: "Recovery codes copied to clipboard." });
              }}
            >
              <Copy size={12} /> Copy all
            </button>
          </div>
          <div className="twofa-codes-grid">
            {recoveryCodes.map((item) => (
              <code key={item}>{item}</code>
            ))}
          </div>
        </div>
      )}

      {enabled && (
        <form className="twofa-disable-row" onSubmit={disableTwoFactor}>
          <div className="twofa-enabled-meta">
            <KeyRound size={14} />
            <span>{backupRemaining} backup recovery code{backupRemaining === 1 ? "" : "s"} remaining</span>
          </div>
          <div className="twofa-disable-controls">
            <input
              className={fieldError ? "macos-input input-invalid" : "macos-input"}
              value={disableInput}
              onChange={(event) => {
                setDisableInput(event.target.value);
                if (fieldError) setFieldError("");
              }}
              placeholder="Enter 6-digit code to turn off"
            />
            <button type="submit" className="lead-delete-button macos-control" disabled={busy}>
              <ShieldOff size={13} /> {busy ? "Disabling…" : "Turn off 2FA"}
            </button>
          </div>
          {fieldError && <p className="field-error-text">{fieldError}</p>}
        </form>
      )}
    </div>
  );
}
