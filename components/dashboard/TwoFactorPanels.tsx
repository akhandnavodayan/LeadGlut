"use client";

import { FormEvent, useEffect, useState } from "react";
import {
  EmailAuthProvider,
  reauthenticateWithCredential,
  signInWithEmailAndPassword,
} from "firebase/auth";
import { CheckCircle2, Copy, Eye, EyeOff, Fingerprint, KeyRound, Laptop, Lock, LogOut, Mail, RefreshCw, ShieldCheck, ShieldOff } from "lucide-react";

type ActiveDeviceSession = {
  sessionId: string;
  deviceLabel: string;
  createdAt: string | null;
  lastActiveAt: string | null;
  expiresAt: string | null;
  isCurrent: boolean;
};

type SavedPasskeySummary = {
  credentialId: string;
  label: string;
  createdAt: string | null;
  lastUsedAt: string | null;
};

import {
  auth,
  createGoogleAuthProvider,
  reauthenticateWithSocialPopup,
} from "../../lib/firebase";
import { isPopupDismissedCode, mapSocialAuthError } from "../../lib/auth-error-copy";
import { fetchWithTimeout, readApiJson, sanitizeUiError } from "../../lib/safe-fetch";
import { createBrowserPasskeyCredential, isPasskeySupported } from "../../lib/webauthn-client";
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
  const [sessions, setSessions] = useState<ActiveDeviceSession[]>([]);
  const [sessionsLoading, setSessionsLoading] = useState(true);
  const [revokingId, setRevokingId] = useState<string | null>(null);
  const [sessionsError, setSessionsError] = useState("");
  const [passkeys, setPasskeys] = useState<SavedPasskeySummary[]>([]);
  const [passkeysLoading, setPasskeysLoading] = useState(true);
  const [passkeyLabel, setPasskeyLabel] = useState("");
  const [passkeyBusy, setPasskeyBusy] = useState(false);
  const [passkeyError, setPasskeyError] = useState("");

  const fetchPasskeys = async (activeCheck?: () => boolean) => {
    try {
      const user = auth.currentUser;
      if (!user) return;
      const token = await user.getIdToken();
      const res = await fetchWithTimeout(
        "/api/auth/passkey",
        { headers: { Authorization: `Bearer ${token}` }, cache: "no-store" },
        10_000,
      );
      const parsed = await readApiJson<{ passkeys?: SavedPasskeySummary[]; error?: string }>(res);
      if (activeCheck && !activeCheck()) return;
      if (parsed.ok) {
        setPasskeys(Array.isArray(parsed.data.passkeys) ? parsed.data.passkeys : []);
        setPasskeyError("");
      }
    } catch {
      if (!activeCheck || activeCheck()) {
        setPasskeyError("Could not load saved passkeys.");
      }
    } finally {
      if (!activeCheck || activeCheck()) setPasskeysLoading(false);
    }
  };

  const fetchSessions = async (activeCheck?: () => boolean) => {
    try {
      const user = auth.currentUser;
      if (!user) return;
      const token = await user.getIdToken();
      const res = await fetchWithTimeout(
        "/api/auth/sessions",
        { headers: { Authorization: `Bearer ${token}` }, cache: "no-store" },
        10_000,
      );
      const parsed = await readApiJson<{ sessions?: ActiveDeviceSession[]; error?: string }>(res);
      if (activeCheck && !activeCheck()) return;
      if (parsed.ok) {
        setSessions(Array.isArray(parsed.data.sessions) ? parsed.data.sessions : []);
        setSessionsError("");
      }
    } catch {
      if (!activeCheck || activeCheck()) {
        setSessionsError("Could not load active devices.");
      }
    } finally {
      if (!activeCheck || activeCheck()) setSessionsLoading(false);
    }
  };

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
    void fetchSessions(() => active);
    void fetchPasskeys(() => active);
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
      if (typeof window !== "undefined") {
        window.dispatchEvent(new CustomEvent("leadglut-2fa-changed", { detail: { enabled: true } }));
      }
      void fetchSessions();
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
      if (typeof window !== "undefined") {
        window.dispatchEvent(new CustomEvent("leadglut-2fa-changed", { detail: { enabled: false } }));
      }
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

      <div style={{ marginTop: 18, paddingTop: 16, borderTop: "1px solid var(--border-subtle, #e2e8f0)" }}>
        <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: 8, marginBottom: 10 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <Laptop size={15} />
            <span style={{ fontWeight: 700, fontSize: 13.5 }}>Logged-in devices</span>
          </div>
          <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
            <button
              type="button"
              className="btn-secondary"
              disabled={sessionsLoading || revokingId !== null}
              onClick={() => {
                setSessionsLoading(true);
                void fetchSessions();
              }}
              style={{ minHeight: 44 }}
            >
              <RefreshCw size={13} /> Refresh
            </button>
            <button
              type="button"
              className="btn-secondary"
              disabled={revokingId !== null}
              onClick={async () => {
                const user = auth.currentUser;
                if (!user) return;
                setRevokingId("all");
                setSessionsError("");
                try {
                  const token = await user.getIdToken();
                  const res = await fetchWithTimeout(
                    "/api/auth/sessions",
                    {
                      method: "POST",
                      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
                      body: JSON.stringify({ action: "revoke_all" }),
                    },
                    12_000,
                  );
                  const parsed = await readApiJson<{ revokedAll?: boolean; error?: string }>(res);
                  if (!parsed.ok || !parsed.data.revokedAll) {
                    throw new Error(parsed.data.error || "Could not sign out all devices.");
                  }
                  setSessions([]);
                  pushAppToast({ type: "success", message: "Signed out of all devices." });
                  await auth.signOut().catch(() => undefined);
                } catch (err) {
                  setSessionsError(sanitizeUiError(err, "Could not sign out all devices."));
                } finally {
                  setRevokingId(null);
                }
              }}
              style={{ minHeight: 44 }}
            >
              <LogOut size={13} /> {revokingId === "all" ? "Signing out…" : "Sign out all devices"}
            </button>
          </div>
        </div>

        {sessionsError && <p className="field-error-text">{sessionsError}</p>}

        {sessionsLoading ? (
          <p style={{ fontSize: 12.5, opacity: 0.72 }}>Checking active sessions…</p>
        ) : sessions.length === 0 ? (
          <p style={{ fontSize: 12.5, opacity: 0.72 }}>
            No active secondary 2FA device sessions found. Your current browser authentication remains managed by Firebase.
          </p>
        ) : (
          <div style={{ display: "grid", gap: 8 }}>
            {sessions.map((item) => (
              <div
                key={item.sessionId}
                style={{
                  display: "flex",
                  flexWrap: "wrap",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: 8,
                  padding: "10px 12px",
                  borderRadius: 10,
                  border: "1px solid var(--border-subtle, #e2e8f0)",
                }}
              >
                <div>
                  <div style={{ fontSize: 13, fontWeight: 600 }}>
                    {item.deviceLabel}
                    {item.isCurrent ? " (Current device)" : ""}
                  </div>
                  <div style={{ fontSize: 11.5, opacity: 0.7 }}>
                    Last active:{" "}
                    {item.lastActiveAt ? new Date(item.lastActiveAt).toLocaleString() : "Recently"}
                  </div>
                </div>
                <button
                  type="button"
                  className="btn-secondary"
                  disabled={revokingId !== null}
                  onClick={async () => {
                    const user = auth.currentUser;
                    if (!user) return;
                    setRevokingId(item.sessionId);
                    setSessionsError("");
                    try {
                      const token = await user.getIdToken();
                      const res = await fetchWithTimeout(
                        "/api/auth/sessions",
                        {
                          method: "POST",
                          headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
                          body: JSON.stringify({ action: "revoke_one", sessionId: item.sessionId }),
                        },
                        12_000,
                      );
                      const parsed = await readApiJson<{
                        revoked?: boolean;
                        revokedCurrent?: boolean;
                        error?: string;
                      }>(res);
                      if (!parsed.ok || !parsed.data.revoked) {
                        throw new Error(parsed.data.error || "Could not sign out that device.");
                      }
                      setSessions((prev) => prev.filter((s) => s.sessionId !== item.sessionId));
                      pushAppToast({
                        type: "success",
                        message: parsed.data.revokedCurrent
                          ? "Current device 2FA session signed out."
                          : `${item.deviceLabel} signed out.`,
                      });
                    } catch (err) {
                      setSessionsError(sanitizeUiError(err, "Could not sign out that device."));
                    } finally {
                      setRevokingId(null);
                    }
                  }}
                  style={{ minHeight: 44 }}
                >
                  {revokingId === item.sessionId ? "Signing out…" : "Sign out"}
                </button>
              </div>
            ))}
          </div>
        )}
      </div>

      <div style={{ marginTop: 18, paddingTop: 16, borderTop: "1px solid var(--border-subtle, #e2e8f0)" }}>
        <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: 8, marginBottom: 8 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <Fingerprint size={15} />
            <span style={{ fontWeight: 700, fontSize: 13.5 }}>Passkeys (Touch ID / Face ID / Windows Hello)</span>
          </div>
        </div>
        <p style={{ fontSize: 12.5, opacity: 0.78, marginBottom: 10 }}>
          Sign in faster without typing your password. Lost your device? You can still sign in with your password, Google account, or 2FA recovery codes.
        </p>
        <div style={{ display: "flex", flexWrap: "wrap", gap: 8, marginBottom: 10 }}>
          <input
            type="text"
            value={passkeyLabel}
            onChange={(e) => setPasskeyLabel(e.target.value)}
            placeholder="Device name (e.g. MacBook Touch ID)"
            maxLength={60}
            className="text-input"
            style={{ minWidth: 210, minHeight: 44 }}
          />
          <button
            type="button"
            className="btn-secondary"
            disabled={passkeyBusy || !isPasskeySupported()}
            onClick={async () => {
              const user = auth.currentUser;
              if (!user) return;
              setPasskeyBusy(true);
              setPasskeyError("");
              try {
                const token = await user.getIdToken();
                const optRes = await fetchWithTimeout(
                  "/api/auth/passkey",
                  {
                    method: "POST",
                    headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
                    body: JSON.stringify({ action: "register_options" }),
                  },
                  12_000,
                );
                const optJson = await readApiJson<{ options?: Parameters<typeof createBrowserPasskeyCredential>[0]; error?: string }>(optRes);
                if (!optJson.ok || !optJson.data.options) {
                  throw new Error(optJson.data.error || "Could not start passkey setup.");
                }
                const attested = await createBrowserPasskeyCredential(optJson.data.options);
                const verifyRes = await fetchWithTimeout(
                  "/api/auth/passkey",
                  {
                    method: "POST",
                    headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
                    body: JSON.stringify({
                      action: "register_verify",
                      challenge: optJson.data.options.challenge,
                      label: passkeyLabel.trim() || "Device passkey",
                      ...attested,
                    }),
                  },
                  12_000,
                );
                const verifyJson = await readApiJson<{ registered?: boolean; passkey?: SavedPasskeySummary; error?: string }>(verifyRes);
                if (!verifyJson.ok || !verifyJson.data.registered || !verifyJson.data.passkey) {
                  throw new Error(verifyJson.data.error || "Could not register passkey.");
                }
                setPasskeys((prev) => [verifyJson.data.passkey!, ...prev]);
                setPasskeyLabel("");
                pushAppToast({ type: "success", message: "Passkey saved to your account." });
              } catch (err) {
                setPasskeyError(sanitizeUiError(err, "Could not add passkey."));
              } finally {
                setPasskeyBusy(false);
              }
            }}
            style={{ minHeight: 44 }}
          >
            <Fingerprint size={14} /> {passkeyBusy ? "Adding passkey…" : "Add passkey"}
          </button>
        </div>
        {!isPasskeySupported() && (
          <p style={{ fontSize: 12, opacity: 0.72, marginBottom: 8 }}>
            Your current browser does not expose WebAuthn passkeys.
          </p>
        )}
        {passkeyError && <p className="field-error-text">{passkeyError}</p>}
        {passkeysLoading ? (
          <p style={{ fontSize: 12.5, opacity: 0.72 }}>Loading passkeys…</p>
        ) : passkeys.length === 0 ? (
          <p style={{ fontSize: 12.5, opacity: 0.72 }}>No passkeys added yet.</p>
        ) : (
          <div style={{ display: "grid", gap: 8 }}>
            {passkeys.map((pk) => (
              <div
                key={pk.credentialId}
                style={{
                  display: "flex",
                  flexWrap: "wrap",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: 8,
                  padding: "10px 12px",
                  borderRadius: 10,
                  border: "1px solid var(--border-subtle, #e2e8f0)",
                }}
              >
                <div>
                  <div style={{ fontSize: 13, fontWeight: 600 }}>{pk.label}</div>
                  <div style={{ fontSize: 11.5, opacity: 0.7 }}>
                    Added {pk.createdAt ? new Date(pk.createdAt).toLocaleDateString() : "recently"}
                    {pk.lastUsedAt ? ` · Last used ${new Date(pk.lastUsedAt).toLocaleString()}` : ""}
                  </div>
                </div>
                <button
                  type="button"
                  className="btn-secondary"
                  disabled={passkeyBusy}
                  onClick={async () => {
                    const user = auth.currentUser;
                    if (!user) return;
                    setPasskeyBusy(true);
                    setPasskeyError("");
                    try {
                      const token = await user.getIdToken();
                      const res = await fetchWithTimeout(
                        "/api/auth/passkey",
                        {
                          method: "DELETE",
                          headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
                          body: JSON.stringify({ credentialId: pk.credentialId }),
                        },
                        10_000,
                      );
                      const parsed = await readApiJson<{ deleted?: boolean; error?: string }>(res);
                      if (!parsed.ok || !parsed.data.deleted) {
                        throw new Error(parsed.data.error || "Could not remove passkey.");
                      }
                      setPasskeys((prev) => prev.filter((item) => item.credentialId !== pk.credentialId));
                      pushAppToast({ type: "success", message: `${pk.label} removed.` });
                    } catch (err) {
                      setPasskeyError(sanitizeUiError(err, "Could not remove passkey."));
                    } finally {
                      setPasskeyBusy(false);
                    }
                  }}
                  style={{ minHeight: 44 }}
                >
                  Remove
                </button>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

export function AccountCredentialsCard({
  onEmailUpdated,
}: {
  onEmailUpdated?: (newEmail: string) => void;
}) {
  const [mode, setMode] = useState<"closed" | "password" | "email">("closed");
  const [twoFactorEnabled, setTwoFactorEnabled] = useState(false);
  const [currentEmail, setCurrentEmail] = useState(() => auth.currentUser?.email || "");
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [newEmail, setNewEmail] = useState("");
  const [twoFactorCode, setTwoFactorCode] = useState("");
  const [showCurrentPw, setShowCurrentPw] = useState(false);
  const [showNewPw, setShowNewPw] = useState(false);
  const [showConfirmPw, setShowConfirmPw] = useState(false);
  const [googleVerifiedAt, setGoogleVerifiedAt] = useState<number | null>(null);
  const [sendingOtp, setSendingOtp] = useState(false);
  const [busy, setBusy] = useState(false);
  const [errors, setErrors] = useState<{
    reauth?: string;
    newPassword?: string;
    confirmPassword?: string;
    newEmail?: string;
    twoFactorCode?: string;
    general?: string;
  }>({});

  const user = auth.currentUser;
  const providerIds = new Set((user?.providerData || []).map((item) => item?.providerId).filter(Boolean));
  const hasPasswordProvider = providerIds.has("password");
  const hasGoogleProvider = providerIds.has("google.com");

  useEffect(() => {
    setCurrentEmail(auth.currentUser?.email || "");
    let active = true;
    const syncStatus = async () => {
      try {
        const currentUser = auth.currentUser;
        if (!currentUser) return;
        const token = await currentUser.getIdToken();
        const res = await fetchWithTimeout(
          "/api/auth/two-factor",
          { headers: { Authorization: `Bearer ${token}` }, cache: "no-store" },
          10_000,
        );
        const parsed = await readApiJson<{ enabled?: boolean }>(res);
        if (active && parsed.ok) {
          setTwoFactorEnabled(Boolean(parsed.data.enabled));
        }
      } catch {
        // Non-fatal check
      }
    };
    void syncStatus();
    const onChanged = (event: Event) => {
      const detail = (event as CustomEvent<{ enabled?: boolean }>).detail;
      if (typeof detail?.enabled === "boolean") {
        setTwoFactorEnabled(detail.enabled);
      } else {
        void syncStatus();
      }
    };
    window.addEventListener("leadglut-2fa-changed", onChanged);
    return () => {
      active = false;
      window.removeEventListener("leadglut-2fa-changed", onChanged);
    };
  }, []);

  const resetForm = (nextMode: "closed" | "password" | "email") => {
    setMode(nextMode);
    setCurrentPassword("");
    setNewPassword("");
    setConfirmPassword("");
    setNewEmail("");
    setTwoFactorCode("");
    setErrors({});
  };

  const reverifyGoogle = async () => {
    const activeUser = auth.currentUser;
    if (!activeUser) return;
    setBusy(true);
    setErrors((prev) => ({ ...prev, reauth: undefined, general: undefined }));
    try {
      await reauthenticateWithSocialPopup(activeUser, createGoogleAuthProvider());
      await activeUser.getIdToken(true);
      setGoogleVerifiedAt(Date.now());
      pushAppToast({ type: "success", message: "Google identity re-verified for 5 minutes." });
    } catch (err) {
      const code = err && typeof err === "object" && "code" in err ? String(err.code) : "";
      if (isPopupDismissedCode(code)) {
        pushAppToast({ type: "info", message: mapSocialAuthError(code, "Google") });
      } else {
        setErrors((prev) => ({
          ...prev,
          reauth: code
            ? mapSocialAuthError(
                code,
                "Google",
                sanitizeUiError(err, "Google re-verification did not complete. Please try again."),
              )
            : sanitizeUiError(err, "Google re-verification did not complete. Please try again."),
        }));
      }
    } finally {
      setBusy(false);
    }
  };

  const sendBackupEmailCode = async () => {
    const activeUser = auth.currentUser;
    if (!activeUser) return;
    setSendingOtp(true);
    setErrors((prev) => ({ ...prev, twoFactorCode: undefined }));
    try {
      const token = await activeUser.getIdToken();
      const res = await fetchWithTimeout(
        "/api/auth/two-factor",
        {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
          body: JSON.stringify({ action: "send_email_otp" }),
        },
        15_000,
      );
      const parsed = await readApiJson<{ message?: string; error?: string }>(res);
      if (!parsed.ok) {
        throw new Error(parsed.data.error || "Could not email backup verification code.");
      }
      pushAppToast({
        type: "info",
        message: parsed.data.message || "6-digit backup verification code sent to your inbox.",
      });
    } catch (err) {
      setErrors((prev) => ({
        ...prev,
        twoFactorCode: sanitizeUiError(err, "Failed to email 2FA verification code."),
      }));
    } finally {
      setSendingOtp(false);
    }
  };

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    const activeUser = auth.currentUser;
    if (!activeUser) return;

    const nextErrors: typeof errors = {};
    const recentlyGoogleAuthed =
      googleVerifiedAt !== null && Date.now() - googleVerifiedAt < 4 * 60 * 1000;

    if (hasPasswordProvider && !currentPassword) {
      nextErrors.reauth = "Enter your current password to confirm your identity.";
    } else if (!hasPasswordProvider && !recentlyGoogleAuthed) {
      nextErrors.reauth = hasGoogleProvider
        ? "Click \"Re-verify with Google\" below before saving."
        : "Sign in again recently before updating security credentials.";
    }

    if (mode === "password") {
      if (newPassword.length < 8 || newPassword.length > 128) {
        nextErrors.newPassword = "New password must be between 8 and 128 characters.";
      } else if (!/[A-Za-z]/.test(newPassword) || !/[\d\W_]/.test(newPassword)) {
        nextErrors.newPassword = "Include at least one letter and one number or symbol.";
      }
      if (confirmPassword !== newPassword) {
        nextErrors.confirmPassword = "Both password fields must match.";
      }
    } else if (mode === "email") {
      const cleanEmail = newEmail.trim().toLowerCase();
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
        nextErrors.newEmail = "Enter a valid email address (e.g., you@company.com).";
      } else if (cleanEmail === (activeUser.email || "").trim().toLowerCase()) {
        nextErrors.newEmail = "Enter a new email different from your current one.";
      }
    }

    if (twoFactorEnabled && !twoFactorCode.trim()) {
      nextErrors.twoFactorCode = "Enter a fresh 6-digit authenticator code or 8-character backup code.";
    }

    if (Object.keys(nextErrors).length > 0) {
      setErrors(nextErrors);
      return;
    }

    setBusy(true);
    setErrors({});
    try {
      if (hasPasswordProvider && activeUser.email && currentPassword) {
        try {
          const cred = EmailAuthProvider.credential(activeUser.email, currentPassword);
          await reauthenticateWithCredential(activeUser, cred);
        } catch {
          setErrors({ reauth: "Current password is incorrect. Double-check and try again." });
          setBusy(false);
          return;
        }
      }

      const freshToken = await activeUser.getIdToken(true);
      const res = await fetchWithTimeout(
        "/api/auth/credentials",
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${freshToken}`,
          },
          body: JSON.stringify(
            mode === "password"
              ? { action: "change_password", newPassword, twoFactorCode: twoFactorCode.trim() }
              : {
                  action: "change_email",
                  newEmail: newEmail.trim().toLowerCase(),
                  twoFactorCode: twoFactorCode.trim(),
                },
          ),
        },
        15_000,
      );
      const parsed = await readApiJson<{
        updated?: boolean;
        email?: string;
        message?: string;
        error?: string;
        code?: string;
        field?: string;
      }>(res);

      if (!parsed.ok || !parsed.data.updated) {
        if (parsed.data.code === "REAUTH_REQUIRED") {
          setErrors({ reauth: parsed.data.error });
          return;
        }
        if (
          parsed.data.code === "TWO_FACTOR_CODE_REQUIRED" ||
          parsed.data.code === "INVALID_TWO_FACTOR_CODE"
        ) {
          setTwoFactorEnabled(true);
          setErrors({ twoFactorCode: parsed.data.error });
          return;
        }
        if (parsed.data.field === "newPassword") {
          setErrors({ newPassword: parsed.data.error });
          return;
        }
        if (parsed.data.field === "newEmail") {
          setErrors({ newEmail: parsed.data.error });
          return;
        }
        throw new Error(parsed.data.error || "Could not update login credentials.");
      }

      if (mode === "password" && activeUser.email) {
        await signInWithEmailAndPassword(auth, activeUser.email, newPassword).catch(() =>
          activeUser.reload().catch(() => undefined),
        );
      } else if (mode === "email") {
        const updatedAddress = parsed.data.email || newEmail.trim().toLowerCase();
        setCurrentEmail(updatedAddress);
        onEmailUpdated?.(updatedAddress);
        await activeUser.reload().catch(() => undefined);
      }

      pushAppToast({
        type: "success",
        message:
          parsed.data.message ||
          (mode === "password" ? "Password updated successfully." : "Login email updated."),
      });
      resetForm("closed");
    } catch (err) {
      setErrors({ general: sanitizeUiError(err, "Security update failed. Please try again.") });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="settings-card macos-card twofa-settings-card">
      <div className="twofa-card-head">
        <div>
          <span className="panel-kicker">Login credentials</span>
          <h3>Change Email or Password</h3>
          <p>
            Protected actions require re-entering your current password (or Google sign-in)
            {twoFactorEnabled ? " plus a fresh 2FA code." : "."}
          </p>
        </div>
        <span className="twofa-status-pill">{currentEmail || "Signed-in account"}</span>
      </div>

      {mode === "closed" ? (
        <div className="twofa-actions-row">
          <button
            type="button"
            className="primary-button macos-control"
            onClick={() => resetForm("password")}
          >
            <Lock size={14} /> {hasPasswordProvider ? "Change password →" : "Set account password →"}
          </button>
          <button
            type="button"
            className="text-button macos-control cred-secondary-btn"
            onClick={() => resetForm("email")}
          >
            <Mail size={14} /> Change login email
          </button>
        </div>
      ) : (
        <form className="cred-form-panel" onSubmit={handleSubmit} noValidate>
          <div className="cred-form-head">
            <strong>{mode === "password" ? "Update login password" : "Update login email address"}</strong>
            <button
              type="button"
              className="text-button macos-control"
              onClick={() => resetForm("closed")}
              disabled={busy}
            >
              Cancel
            </button>
          </div>

          {hasPasswordProvider ? (
            <label className="cred-field-label">
              Current password (required)
              <div className="cred-password-wrap">
                <input
                  type={showCurrentPw ? "text" : "password"}
                  className={errors.reauth ? "macos-input input-invalid" : "macos-input"}
                  aria-invalid={Boolean(errors.reauth)}
                  autoComplete="current-password"
                  value={currentPassword}
                  onChange={(e) => {
                    setCurrentPassword(e.target.value);
                    if (errors.reauth) setErrors((p) => ({ ...p, reauth: undefined }));
                  }}
                  placeholder="Enter your current password"
                />
                <button
                  type="button"
                  className="cred-eye-btn"
                  aria-label={showCurrentPw ? "Hide current password" : "Show current password"}
                  onClick={() => setShowCurrentPw((v) => !v)}
                >
                  {showCurrentPw ? <EyeOff size={15} /> : <Eye size={15} />}
                </button>
              </div>
              {errors.reauth && <span className="field-error-text">{errors.reauth}</span>}
            </label>
          ) : (
            <div className="cred-reauth-google">
              <button
                type="button"
                className="text-button macos-control cred-secondary-btn"
                disabled={busy}
                onClick={() => void reverifyGoogle()}
              >
                {googleVerifiedAt && Date.now() - googleVerifiedAt < 4 * 60 * 1000
                  ? (
                    <span className="inline-icon-text">
                      <CheckCircle2 size={13} aria-hidden="true" /> Google identity verified
                    </span>
                  )
                  : "Re-verify with Google first →"}
              </button>
              {errors.reauth && <span className="field-error-text">{errors.reauth}</span>}
            </div>
          )}

          {mode === "password" ? (
            <>
              <label className="cred-field-label">
                New password
                <div className="cred-password-wrap">
                  <input
                    type={showNewPw ? "text" : "password"}
                    className={errors.newPassword ? "macos-input input-invalid" : "macos-input"}
                    aria-invalid={Boolean(errors.newPassword)}
                    autoComplete="new-password"
                    value={newPassword}
                    onChange={(e) => {
                      setNewPassword(e.target.value);
                      if (errors.newPassword) setErrors((p) => ({ ...p, newPassword: undefined }));
                    }}
                    placeholder="At least 8 chars, letter + number/symbol"
                  />
                  <button
                    type="button"
                    className="cred-eye-btn"
                    aria-label={showNewPw ? "Hide new password" : "Show new password"}
                    onClick={() => setShowNewPw((v) => !v)}
                  >
                    {showNewPw ? <EyeOff size={15} /> : <Eye size={15} />}
                  </button>
                </div>
                {errors.newPassword && <span className="field-error-text">{errors.newPassword}</span>}
              </label>

              <label className="cred-field-label">
                Confirm new password
                <div className="cred-password-wrap">
                  <input
                    type={showConfirmPw ? "text" : "password"}
                    className={errors.confirmPassword ? "macos-input input-invalid" : "macos-input"}
                    aria-invalid={Boolean(errors.confirmPassword)}
                    autoComplete="new-password"
                    value={confirmPassword}
                    onChange={(e) => {
                      setConfirmPassword(e.target.value);
                      if (errors.confirmPassword) setErrors((p) => ({ ...p, confirmPassword: undefined }));
                    }}
                    placeholder="Re-enter new password"
                  />
                  <button
                    type="button"
                    className="cred-eye-btn"
                    aria-label={showConfirmPw ? "Hide confirm password" : "Show confirm password"}
                    onClick={() => setShowConfirmPw((v) => !v)}
                  >
                    {showConfirmPw ? <EyeOff size={15} /> : <Eye size={15} />}
                  </button>
                </div>
                {errors.confirmPassword && <span className="field-error-text">{errors.confirmPassword}</span>}
              </label>
            </>
          ) : (
            <label className="cred-field-label">
              New email address
              <input
                type="email"
                className={errors.newEmail ? "macos-input input-invalid" : "macos-input"}
                aria-invalid={Boolean(errors.newEmail)}
                autoComplete="email"
                value={newEmail}
                onChange={(e) => {
                  setNewEmail(e.target.value);
                  if (errors.newEmail) setErrors((p) => ({ ...p, newEmail: undefined }));
                }}
                placeholder="new-address@company.com"
              />
              {errors.newEmail && <span className="field-error-text">{errors.newEmail}</span>}
            </label>
          )}

          {twoFactorEnabled && (
            <label className="cred-field-label">
              Fresh 2FA code (ask again for security)
              <div className="cred-2fa-row">
                <input
                  className={errors.twoFactorCode ? "macos-input input-invalid" : "macos-input"}
                  aria-invalid={Boolean(errors.twoFactorCode)}
                  value={twoFactorCode}
                  onChange={(e) => {
                    setTwoFactorCode(e.target.value);
                    if (errors.twoFactorCode) setErrors((p) => ({ ...p, twoFactorCode: undefined }));
                  }}
                  placeholder="6-digit authenticator code or XXXX-XXXX backup code"
                  maxLength={12}
                />
                <button
                  type="button"
                  className="text-button macos-control"
                  disabled={sendingOtp || busy}
                  onClick={() => void sendBackupEmailCode()}
                >
                  {sendingOtp ? "Sending…" : "Email code"}
                </button>
              </div>
              {errors.twoFactorCode && <span className="field-error-text">{errors.twoFactorCode}</span>}
            </label>
          )}

          {errors.general && <p className="field-error-text">{errors.general}</p>}

          <div className="twofa-actions-row">
            <button type="submit" className="primary-button macos-control" disabled={busy}>
              {busy
                ? "Verifying & updating…"
                : mode === "password"
                  ? "Confirm & Update Password →"
                  : "Confirm & Update Email →"}
            </button>
          </div>
        </form>
      )}
    </div>
  );
}
