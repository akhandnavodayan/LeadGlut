"use client";

import { useCallback, useEffect, useState } from "react";
import { Check, Copy, Gift, Receipt, Send, Sparkles, Trash2, UserPlus, Webhook } from "lucide-react";

export type TeamMemberView = {
  id: string;
  memberEmail: string;
  memberUid?: string | null;
  name: string;
  role: "manager" | "telecaller";
  status: "active" | "revoked";
};

export type ReferralSummaryView = {
  myCode: string;
  referredByCode: string | null;
  rewardRupees: number;
  invitedCount: number;
  creditedCount: number;
  totalEarnedRupees: number;
  referrals: Array<{
    id: string;
    maskedEmail: string;
    status: string;
    rewardRupees: number;
    createdAt: string;
  }>;
};

export function TeamManagementCard({
  members,
  loading,
  isSubAccount,
  workspaceRole,
  ownerBusinessName,
  onInvite,
  onRemove,
}: {
  members: TeamMemberView[];
  loading: boolean;
  isSubAccount: boolean;
  workspaceRole: "owner" | "manager" | "telecaller";
  ownerBusinessName?: string | null;
  onInvite: (payload: { email: string; name: string; role: "telecaller" | "manager" }) => Promise<void>;
  onRemove: (id: string) => Promise<void>;
}) {
  const [email, setEmail] = useState("");
  const [name, setName] = useState("");
  const [role, setRole] = useState<"telecaller" | "manager">("telecaller");

  if (isSubAccount) {
    return (
      <div className="settings-card macos-card">
        <span className="panel-kicker">Team Access</span>
        <h3>Joined Workspace Seat</h3>
        <p>
          You are signed in as a <strong>{workspaceRole}</strong> inside{" "}
          <strong>{ownerBusinessName || "this agency workspace"}</strong>. Leads assigned to you
          appear in Saved leads.
        </p>
      </div>
    );
  }

  return (
    <div className="settings-card macos-card settings-wide-card">
      <span className="panel-kicker">Team Seats</span>
      <h3>Telecaller & Manager Access</h3>
      <p>
        Invite your sales reps by email, then assign leads to them from the Saved leads toolbar.
        Telecallers only see leads assigned to their seat.
      </p>
      <form
        className="team-invite-form"
        onSubmit={(e) => {
          e.preventDefault();
          if (!email.trim()) return;
          void onInvite({ email: email.trim(), name: name.trim(), role }).then(() => {
            setEmail("");
            setName("");
          });
        }}
      >
        <input
          type="email"
          className="macos-input"
          placeholder="telecaller@youragency.com"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          required
        />
        <input
          type="text"
          className="macos-input"
          placeholder="Name (optional)"
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
        <select
          className="macos-input"
          value={role}
          onChange={(e) => setRole(e.target.value as "telecaller" | "manager")}
        >
          <option value="telecaller">Telecaller</option>
          <option value="manager">Manager</option>
        </select>
        <button type="submit" className="primary-button macos-control" disabled={loading}>
          <UserPlus size={14} /> {loading ? "Adding…" : "Add Seat"}
        </button>
      </form>

      {members.length > 0 && (
        <div className="team-member-list">
          {members.map((member) => (
            <div className="team-member-row" key={member.id}>
              <div>
                <strong>{member.name || member.memberEmail}</strong>
                <small>
                  {member.memberEmail} · {member.role.toUpperCase()} ·{" "}
                  {member.status === "active"
                    ? member.memberUid
                      ? "Linked"
                      : "Invited"
                    : "Revoked"}
                </small>
              </div>
              {member.status === "active" && (
                <button
                  type="button"
                  className="text-button macos-control profile-remove-button"
                  disabled={loading}
                  onClick={() => void onRemove(member.id)}
                >
                  <Trash2 size={13} /> Revoke
                </button>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

export function BillingGstinCard({
  billingCompany,
  gstin,
  billingAddress,
  saving,
  onSave,
}: {
  billingCompany: string;
  gstin: string;
  billingAddress: string;
  saving: boolean;
  onSave: (payload: {
    billingCompany: string;
    gstin: string;
    billingAddress: string;
  }) => Promise<void>;
}) {
  const [companyInput, setCompanyInput] = useState(billingCompany);
  const [gstinInput, setGstinInput] = useState(gstin);
  const [addressInput, setAddressInput] = useState(billingAddress);

  return (
    <div className="settings-card macos-card">
      <span className="panel-kicker">Tax & GST Invoices</span>
      <h3>Billing Details</h3>
      <p>
        Printed automatically on downloadable GST Tax Invoices in your Wallet transaction history.
      </p>
      <label>
        Billing Company / Legal Name
        <input
          className="macos-input"
          placeholder="e.g. Webglut Technologies Pvt Ltd"
          value={companyInput}
          maxLength={120}
          onChange={(e) => setCompanyInput(e.target.value)}
        />
      </label>
      <label>
        GSTIN (Optional)
        <input
          className="macos-input"
          placeholder="09AABCU9603R1ZM"
          value={gstinInput}
          maxLength={15}
          onChange={(e) => setGstinInput(e.target.value.toUpperCase())}
        />
      </label>
      <label>
        Billing Address
        <textarea
          className="macos-input"
          rows={2}
          placeholder="City, State, PIN Code"
          value={addressInput}
          maxLength={250}
          onChange={(e) => setAddressInput(e.target.value)}
        />
      </label>
      <button
        type="button"
        className="primary-button macos-control"
        disabled={saving}
        onClick={() =>
          void onSave({
            billingCompany: companyInput,
            gstin: gstinInput,
            billingAddress: addressInput,
          })
        }
      >
        <Receipt size={14} /> {saving ? "Saving…" : "Save Billing Details"}
      </button>
    </div>
  );
}

export function ReferralWalletCard({
  referral,
  applying,
  onApplyCode,
  onCopyCode,
}: {
  referral: ReferralSummaryView | null;
  applying: boolean;
  onApplyCode: (code: string) => Promise<void>;
  onCopyCode: (text: string, label: string) => Promise<void>;
}) {
  const [friendCode, setFriendCode] = useState("");
  if (!referral) return null;

  const shareUrl = `https://www.webglut.me/?ref=${encodeURIComponent(referral.myCode)}`;

  return (
    <div className="wallet-card macos-card referral-card">
      <div className="referral-card-left">
        <div className="referral-title-row">
          <span className="phone-card-icon" aria-hidden="true">
            <Gift size={16} />
          </span>
          <div>
            <div className="referral-heading-line">
              <h3>Refer & Earn ₹{referral.rewardRupees}</h3>
              <span className="referral-earned-chip">
                Earned ₹{referral.totalEarnedRupees} · {referral.creditedCount}/{referral.invitedCount} joined
              </span>
            </div>
            <p>
              Share your code — both you and your friend receive ₹{referral.rewardRupees} bonus
              credit on their first Razorpay recharge.
            </p>
          </div>
        </div>
        <div className="referral-code-row">
          <code>{referral.myCode}</code>
          <button
            type="button"
            className="referral-pill-btn macos-control"
            onClick={() => void onCopyCode(referral.myCode, "Referral code")}
          >
            <Copy size={12} /> Copy code
          </button>
          <button
            type="button"
            className="referral-pill-btn macos-control"
            onClick={() => void onCopyCode(shareUrl, "Referral link")}
          >
            Copy invite link
          </button>
        </div>
      </div>

      <div className="referral-card-right">
        {referral.referredByCode ? (
          <div className="referral-applied-pill">
            Referral linked: <strong>{referral.referredByCode}</strong>
          </div>
        ) : (
          <form
            className="referral-apply-form"
            onSubmit={(e) => {
              e.preventDefault();
              if (!friendCode.trim()) return;
              void onApplyCode(friendCode.trim()).then(() => setFriendCode(""));
            }}
          >
            <label htmlFor="friend-referral-input">Have a friend&apos;s referral code?</label>
            <div className="referral-apply-controls">
              <input
                id="friend-referral-input"
                className="macos-input"
                placeholder="Enter code (e.g. LGXXXXXX)"
                value={friendCode}
                onChange={(e) => setFriendCode(e.target.value.toUpperCase())}
              />
              <button
                type="submit"
                className="referral-apply-btn macos-control"
                disabled={applying || !friendCode.trim()}
              >
                {applying ? "Checking…" : "Apply"}
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}

type PlanViewItem = {
  id: string;
  name: string;
  priceInr: number;
  creditsInr: number;
  seatLimit: number;
  webhookLimit: number;
  badge: string;
  features: string[];
};

export function WorkspacePlansCard({
  getToken,
  onCheckoutOrder,
  onNotify,
}: {
  getToken: () => Promise<string | null>;
  onCheckoutOrder: (order: {
    orderId: string;
    amount: number;
    currency: string;
    keyId: string;
    planName: string;
  }) => Promise<void>;
  onNotify: (msg: string) => void;
}) {
  const [plans, setPlans] = useState<PlanViewItem[]>([]);
  const [activePlanId, setActivePlanId] = useState("payg");
  const [expiresAt, setExpiresAt] = useState<string | null>(null);
  const [alertRupees, setAlertRupees] = useState("50");
  const [busyId, setBusyId] = useState<string | null>(null);

  const loadPlans = useCallback(async () => {
    try {
      const token = await getToken();
      if (!token) return;
      const res = await fetch("/api/billing/plans", {
        headers: { Authorization: `Bearer ${token}` },
        cache: "no-store",
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && Array.isArray(data.plans)) {
        setPlans(data.plans);
        if (data.activePlan?.planId) setActivePlanId(data.activePlan.planId);
        setExpiresAt(data.activePlan?.expiresAt || null);
        if (data.lowBalanceAlertRupees !== undefined) setAlertRupees(String(data.lowBalanceAlertRupees));
      }
    } catch {
      // Optional panel refresh
    }
  }, [getToken]);

  useEffect(() => {
    void loadPlans();
  }, [loadPlans]);

  const handlePlanSelect = async (plan: PlanViewItem) => {
    if (busyId) return;
    setBusyId(plan.id);
    try {
      const token = await getToken();
      if (!token) throw new Error("Sign in again.");
      const res = await fetch("/api/billing/plans", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({ action: "create_plan_order", planId: plan.id }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Could not start plan checkout.");
      if (data.freeSwitch) {
        setActivePlanId(plan.id);
        setExpiresAt(null);
        onNotify("Switched to Pay-As-You-Go plan.");
      } else if (data.orderId && data.keyId) {
        await onCheckoutOrder({
          orderId: data.orderId,
          amount: data.amount,
          currency: data.currency || "INR",
          keyId: data.keyId,
          planName: plan.name,
        });
        await loadPlans();
      }
    } catch (err) {
      onNotify(err instanceof Error ? err.message : "Plan upgrade failed.");
    } finally {
      setBusyId(null);
    }
  };

  const saveAlertThreshold = async () => {
    if (busyId) return;
    setBusyId("alert");
    try {
      const token = await getToken();
      if (!token) throw new Error("Sign in again.");
      const res = await fetch("/api/billing/plans", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({
          action: "set_low_balance_alert",
          lowBalanceAlertRupees: Math.max(0, Math.min(5000, Math.round(Number(alertRupees) || 0))),
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Could not update alert threshold.");
      onNotify(data.message || "Low-balance threshold updated.");
    } catch (err) {
      onNotify(err instanceof Error ? err.message : "Could not save threshold.");
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="wallet-card macos-card" style={{ marginTop: 14 }}>
      <div className="library-header-row">
        <div>
          <span className="panel-kicker">Monthly Growth Plans & Balance Guard</span>
          <h3>Workspace Plans ({activePlanId.toUpperCase()})</h3>
          <p>
            Unlock bonus wallet credits, extra telecaller seats, and more Google Sheets / Pabbly webhooks.
            {expiresAt ? ` Active until ${new Date(expiresAt).toLocaleDateString("en-IN")}.` : ""}
          </p>
        </div>
        <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
          <label style={{ fontSize: 12, display: "flex", alignItems: "center", gap: 6 }}>
            Low-balance alert at ₹
            <input
              className="macos-input"
              style={{ width: 78 }}
              type="number"
              min={0}
              max={5000}
              value={alertRupees}
              onChange={(e) => setAlertRupees(e.target.value)}
            />
          </label>
          <button
            type="button"
            className="text-button macos-control"
            disabled={busyId !== null}
            onClick={() => void saveAlertThreshold()}
          >
            {busyId === "alert" ? "Saving…" : "Save Alert"}
          </button>
        </div>
      </div>
      {plans.length > 0 && (
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(210px, 1fr))", gap: 12, marginTop: 12 }}>
          {plans.map((plan) => {
            const isCurrent = activePlanId === plan.id;
            return (
              <div
                key={plan.id}
                style={{
                  padding: 14,
                  borderRadius: 12,
                  border: isCurrent ? "1.5px solid #166534" : "1px solid rgba(15,23,42,0.1)",
                  background: isCurrent ? "rgba(22,101,52,0.04)" : "transparent",
                  display: "grid",
                  gap: 8,
                }}
              >
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                  <strong>{plan.name}</strong>
                  <span className="audit-pill">{isCurrent ? "Active" : plan.badge}</span>
                </div>
                <div style={{ fontSize: 20, fontWeight: 700 }}>
                  {plan.priceInr === 0 ? "Free" : `₹${plan.priceInr}/mo`}
                </div>
                <ul style={{ margin: 0, paddingLeft: 16, fontSize: 12, opacity: 0.85, display: "grid", gap: 4 }}>
                  {plan.features.map((f, i) => (
                    <li key={i}>{f}</li>
                  ))}
                </ul>
                <button
                  type="button"
                  className={isCurrent ? "text-button macos-control" : "primary-button macos-control"}
                  disabled={busyId !== null || isCurrent}
                  onClick={() => void handlePlanSelect(plan)}
                >
                  {isCurrent ? (
                    <>
                      <Check size={13} /> Current Plan
                    </>
                  ) : busyId === plan.id ? (
                    "Preparing…"
                  ) : plan.priceInr === 0 ? (
                    "Switch to PayG"
                  ) : (
                    <>
                      <Sparkles size={13} /> Activate Plan
                    </>
                  )}
                </button>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

type WebhookViewItem = {
  id: string;
  name: string;
  url: string;
  events: string[];
  secretPreview: string;
  lastStatus: number | null;
  lastError: string | null;
};

export function OutboundWebhooksCard({
  getToken,
  isSubAccount,
  onNotify,
}: {
  getToken: () => Promise<string | null>;
  isSubAccount: boolean;
  onNotify: (msg: string) => void;
}) {
  const [webhooks, setWebhooks] = useState<WebhookViewItem[]>([]);
  const [name, setName] = useState("");
  const [url, setUrl] = useState("");
  const [events, setEvents] = useState<string[]>(["lead.replied", "lead.stage_changed", "quote.paid"]);
  const [newSecret, setNewSecret] = useState("");
  const [busy, setBusy] = useState(false);

  const loadHooks = useCallback(async () => {
    try {
      const token = await getToken();
      if (!token) return;
      const res = await fetch("/api/webhooks", {
        headers: { Authorization: `Bearer ${token}` },
        cache: "no-store",
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && Array.isArray(data.webhooks)) setWebhooks(data.webhooks);
    } catch {
      // Optional refresh
    }
  }, [getToken]);

  useEffect(() => {
    if (!isSubAccount) void loadHooks();
  }, [isSubAccount, loadHooks]);

  if (isSubAccount) return null;

  const createHook = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim() || !url.trim() || busy) return;
    setBusy(true);
    setNewSecret("");
    try {
      const token = await getToken();
      if (!token) throw new Error("Sign in again.");
      const res = await fetch("/api/webhooks", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({ action: "create", name: name.trim(), url: url.trim(), events }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Could not create webhook.");
      if (data.secret) setNewSecret(data.secret);
      setName("");
      setUrl("");
      onNotify("Signed webhook created. Copy the signing secret below now.");
      await loadHooks();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : "Could not save webhook.");
    } finally {
      setBusy(false);
    }
  };

  const testOrDeleteHook = async (action: "test" | "delete", webhookId: string) => {
    if (busy) return;
    setBusy(true);
    try {
      const token = await getToken();
      if (!token) throw new Error("Sign in again.");
      const res = await fetch("/api/webhooks", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({ action, webhookId }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Webhook action failed.");
      onNotify(action === "test" ? (data.ok ? "Test webhook delivered (HTTP 2xx)." : "Webhook endpoint returned an error.") : "Webhook removed.");
      await loadHooks();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : "Webhook action failed.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="settings-card macos-card settings-wide-card" style={{ marginTop: 14 }}>
      <span className="panel-kicker">Google Sheets · Pabbly · Zapier Sync</span>
      <h3><Webhook size={16} style={{ verticalAlign: "text-bottom" }} /> Outbound Signed Webhooks</h3>
      <p>Push real-time events to your HTTPS automation URL signed with <code>X-LeadGlut-Signature</code>.</p>

      <form className="template-editor-box" onSubmit={(e) => void createHook(e)}>
        <div className="template-editor-grid">
          <label>
            Integration Name
            <input className="macos-input" placeholder="e.g. Pabbly CRM Sheet" value={name} onChange={(e) => setName(e.target.value)} required />
          </label>
          <label>
            HTTPS Webhook URL
            <input className="macos-input" type="url" placeholder="https://connect.pabbly.com/..." value={url} onChange={(e) => setUrl(e.target.value)} required />
          </label>
        </div>
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap", fontSize: 12 }}>
          {["lead.replied", "lead.stage_changed", "quote.paid", "contact.opted_out"].map((evt) => (
            <label key={evt} style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
              <input
                type="checkbox"
                checked={events.includes(evt)}
                onChange={() =>
                  setEvents((cur) => (cur.includes(evt) ? cur.filter((x) => x !== evt) : [...cur, evt]))
                }
              />
              <code>{evt}</code>
            </label>
          ))}
        </div>
        <button type="submit" className="primary-button macos-control" disabled={busy}>
          {busy ? "Saving…" : "Add HTTPS Webhook →"}
        </button>
      </form>

      {newSecret && (
        <div className="outreach-preview-box" style={{ marginTop: 10 }}>
          <strong>Copy One-Time Signing Secret:</strong> <code>{newSecret}</code>
        </div>
      )}

      {webhooks.length > 0 && (
        <div className="team-member-list" style={{ marginTop: 12 }}>
          {webhooks.map((hook) => (
            <div className="team-member-row" key={hook.id}>
              <div>
                <strong>{hook.name}</strong>
                <small>{hook.url} · {hook.events.join(", ")} · {hook.lastStatus ? `HTTP ${hook.lastStatus}` : "Idle"}</small>
              </div>
              <div style={{ display: "flex", gap: 6 }}>
                <button type="button" className="text-button macos-control" disabled={busy} onClick={() => void testOrDeleteHook("test", hook.id)}>
                  <Send size={13} /> Test
                </button>
                <button type="button" className="text-button macos-control" disabled={busy} onClick={() => void testOrDeleteHook("delete", hook.id)}>
                  <Trash2 size={13} />
                </button>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

