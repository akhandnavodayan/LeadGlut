"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Check, Copy, Gift, Lightbulb, Receipt, Repeat, Send, ShieldCheck, Sparkles, Trash2, UserPlus, Users, Webhook } from "lucide-react";
import { HoldToConfirmButton } from "../HoldToConfirmButton";
import { MomentumCardDeck } from "../MomentumCardDeck";
import { RollingNumber } from "../RollingNumber";
import { buildGrowthShareUrl } from "../../lib/growth-attribution-core";
import { dedupeRequest, invalidateDedupedRequests } from "../../lib/request-dedupe";

let billingPlansRateLimitedUntilMs = 0;
let webhooksRateLimitedUntilMs = 0;

export type TeamSeatStatus = "pending" | "active" | "declined" | "revoked";

export type TeamMemberView = {
  id: string;
  memberEmail: string;
  memberUid?: string | null;
  name: string;
  role: "manager" | "telecaller";
  status: TeamSeatStatus;
  expiresAt?: string | null;
  invitedAt?: string | null;
};

export type PendingTeamInviteView = {
  id: string;
  ownerUid: string;
  workspaceName: string;
  inviterEmail: string | null;
  inviterName: string | null;
  memberEmail: string;
  name: string;
  role: "manager" | "telecaller";
  status: TeamSeatStatus;
  expiresAt: string;
  createdAt: string;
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
  onResend,
  onRemove,
}: {
  members: TeamMemberView[];
  loading: boolean;
  isSubAccount: boolean;
  workspaceRole: "owner" | "manager" | "telecaller";
  ownerBusinessName?: string | null;
  onInvite: (payload: { email: string; name: string; role: "telecaller" | "manager" }) => Promise<void>;
  onResend?: (id: string) => Promise<void>;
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

  const activeCount = members.filter((m) => m.status === "active").length;
  const pendingCount = members.filter((m) => m.status === "pending").length;

  return (
    <div className="settings-card macos-card settings-wide-card team-management-card">
      <div className="team-card-header-row">
        <div>
          <span className="panel-kicker">Team Seats</span>
          <h3>Telecaller &amp; Manager Access</h3>
          <p>
            Invite your sales reps by email. Seats remain <strong>Pending Consent</strong> until the
            invitee explicitly accepts by email or inside their dashboard. Telecallers only see leads
            explicitly assigned to their seat.
          </p>
        </div>
        <div className="team-seat-summary-pills">
          <span className="saas-soft-pill is-emerald">
            <Users size={12} aria-hidden="true" /> {activeCount} Active
          </span>
          {pendingCount > 0 && (
            <span className="saas-soft-pill is-amber">
              {pendingCount} Pending
            </span>
          )}
        </div>
      </div>

      <form
        className="team-invite-form team-invite-grid"
        onSubmit={(e) => {
          e.preventDefault();
          if (!email.trim()) return;
          void onInvite({ email: email.trim(), name: name.trim(), role }).then(() => {
            setEmail("");
            setName("");
          });
        }}
      >
        <label className="team-invite-field">
          <span>Work Email</span>
          <input
            type="email"
            className="macos-input"
            placeholder="telecaller@youragency.com"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            required
          />
        </label>
        <label className="team-invite-field">
          <span>Full Name</span>
          <input
            type="text"
            className="macos-input"
            placeholder="Name (optional)"
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
        </label>
        <label className="team-invite-field">
          <span>Workspace Role</span>
          <select
            className="macos-input"
            value={role}
            onChange={(e) => setRole(e.target.value as "telecaller" | "manager")}
          >
            <option value="telecaller">Telecaller</option>
            <option value="manager">Manager</option>
          </select>
        </label>
        <button type="submit" className="primary-button macos-control team-invite-submit" disabled={loading}>
          <UserPlus size={14} aria-hidden="true" />
          <span>{loading ? "Sending…" : "Send Invite"}</span>
        </button>
      </form>

      {members.length === 0 ? (
        <div className="team-empty-box">
          <Users size={18} aria-hidden="true" />
          <div>
            <strong>No team seats invited yet</strong>
            <small>Add a telecaller or manager above to delegate lead calling and follow-ups.</small>
          </div>
        </div>
      ) : (
        <div className="team-member-list">
          {members.map((member) => {
            const statusText =
              member.status === "pending"
                ? "Pending acceptance"
                : member.status === "active"
                  ? member.memberUid
                    ? "Active · Linked"
                    : "Active"
                  : member.status === "declined"
                    ? "Declined"
                    : "Revoked";
            const initials = (member.name || member.memberEmail || "T")
              .trim()
              .slice(0, 2)
              .toUpperCase();
            return (
              <div className="team-member-row" key={member.id}>
                <div className="team-member-identity">
                  <span className="team-member-avatar" aria-hidden="true">{initials}</span>
                  <div className="team-member-meta">
                    <div className="team-member-title-line">
                      <strong>{member.name || member.memberEmail}</strong>
                      <span className="team-role-pill">{member.role}</span>
                      <span className={`team-status-badge status-${member.status}`}>
                        {statusText}
                      </span>
                    </div>
                    <small>
                      {member.memberEmail}
                      {member.status === "pending" && member.expiresAt
                        ? ` · Expires ${new Date(member.expiresAt).toLocaleDateString("en-IN")}`
                        : ""}
                    </small>
                  </div>
                </div>
                <div className="team-member-actions">
                  {member.status === "pending" && onResend && (
                    <button
                      type="button"
                      className="text-button macos-control team-action-btn"
                      disabled={loading}
                      onClick={() => void onResend(member.id)}
                    >
                      <Send size={13} aria-hidden="true" />
                      <span>Resend</span>
                    </button>
                  )}
                  {(member.status === "declined" || member.status === "revoked") && (
                    <button
                      type="button"
                      className="text-button macos-control team-action-btn"
                      disabled={loading}
                      onClick={() =>
                        void onInvite({
                          email: member.memberEmail,
                          name: member.name,
                          role: member.role,
                        })
                      }
                    >
                      <UserPlus size={13} aria-hidden="true" />
                      <span>Re-invite</span>
                    </button>
                  )}
                  {(member.status === "active" || member.status === "pending") && (
                    <HoldToConfirmButton
                      className="text-button macos-control profile-remove-button team-action-btn"
                      disabled={loading}
                      idleLabel={
                        <>
                          <Trash2 size={13} aria-hidden="true" />
                          <span>Revoke</span>
                        </>
                      }
                      holdingLabel="Hold to revoke…"
                      armedLabel="Press again to revoke"
                      ariaLabel={`Hold to revoke seat for ${member.memberEmail}`}
                      onConfirm={() => onRemove(member.id)}
                    />
                  )}
                </div>
              </div>
            );
          })}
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
    <div className="settings-card macos-card settings-wide-card billing-gstin-card">
      <div className="billing-card-head">
        <div>
          <span className="panel-kicker">Tax &amp; GST Invoices</span>
          <h3>Billing Details</h3>
          <p>
            Printed automatically on downloadable GST Tax Invoices in your Wallet transaction history.
          </p>
        </div>
        <span className="saas-soft-pill is-neutral">
          <ShieldCheck size={12} aria-hidden="true" /> Auto-applied to Invoices
        </span>
      </div>
      <div className="billing-form-grid">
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
        <label className="billing-address-wide">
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
      </div>
      <div className="billing-save-row">
        <button
          type="button"
          className="primary-button macos-control billing-save-btn"
          disabled={saving}
          onClick={() =>
            void onSave({
              billingCompany: companyInput,
              gstin: gstinInput,
              billingAddress: addressInput,
            })
          }
        >
          <Receipt size={14} aria-hidden="true" />
          <span>{saving ? "Saving…" : "Save Billing Details"}</span>
        </button>
      </div>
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

  const shareOrigin =
    typeof window !== "undefined" && window.location?.origin
      ? window.location.origin
      : (process.env.NEXT_PUBLIC_SITE_URL || "https://leadglut.in").replace(/\/+$/, "");
  const shareUrl = `${shareOrigin}/r/${encodeURIComponent(referral.myCode)}`;
  const inviteQueryUrl = `${shareOrigin}/?ref=${encodeURIComponent(referral.myCode)}`;
  const waShareUrl = buildGrowthShareUrl(shareOrigin, referral.myCode, "whatsapp");
  const xShareUrl = buildGrowthShareUrl(shareOrigin, referral.myCode, "x");

  return (
    <div className="referral-saas-stack">
      <div className="stats-grid stats-grid-3 referral-kpi-grid">
        <article className="stat-card macos-card kpi-saas-card">
          <span className="kpi-circle-badge is-indigo" aria-hidden="true">
            <UserPlus size={16} strokeWidth={1.9} />
          </span>
          <span className="stat-label">Total Invites</span>
          <strong>
            <RollingNumber value={referral.invitedCount} />
          </strong>
          <span className="stat-meta kpi-delta-row">
            <span className="kpi-delta-text is-up">↑ {referral.invitedCount} this month</span>
          </span>
        </article>
        <article className="stat-card macos-card kpi-saas-card">
          <span className="kpi-circle-badge is-violet" aria-hidden="true">
            <Check size={16} strokeWidth={1.9} />
          </span>
          <span className="stat-label">Qualified Referrals</span>
          <strong>
            <RollingNumber value={referral.creditedCount} />
          </strong>
          <span className="stat-meta kpi-delta-row">
            <span className="kpi-delta-text is-up">↑ ₹100+ verified</span>
          </span>
        </article>
        <article className="stat-card macos-card kpi-saas-card">
          <span className="kpi-circle-badge is-emerald" aria-hidden="true">
            <Gift size={16} strokeWidth={1.9} />
          </span>
          <span className="stat-label">Bonus Earned</span>
          <strong>
            <RollingNumber prefix="₹" value={referral.totalEarnedRupees} />
          </strong>
          <span className="stat-meta kpi-delta-row">
            <span className="kpi-delta-text is-up">↑ ₹{referral.rewardRupees} / friend</span>
          </span>
        </article>
      </div>

      <div className="wallet-card macos-card referral-card referral-link-card-v2">
        <div className="referral-link-v2-head">
          <h3>Your Unique Referral Link</h3>
          <p>
            Share this link with your network to earn rewards on their first ₹100+ wallet recharge.
          </p>
        </div>

        <div className="referral-share-bar">
          <div className="referral-link-box">
            <span title={inviteQueryUrl}>{shareUrl}</span>
            <button
              type="button"
              className="referral-inline-copy-btn"
              aria-label="Copy referral link"
              onClick={() => void onCopyCode(inviteQueryUrl, "Referral link")}
            >
              <Copy size={14} />
            </button>
          </div>
          <button
            type="button"
            className="primary-button macos-control referral-copy-main-btn"
            onClick={() => void onCopyCode(inviteQueryUrl, "Referral link")}
          >
            Copy Link
          </button>
          <a
            href={`https://wa.me/?text=${encodeURIComponent(`Find verified Indian local business leads from ₹1/lead + automate WhatsApp & CRM on LeadGlut. Sign up & get ₹${referral.rewardRupees} referral credit: ${waShareUrl}`)}`}
            target="_blank"
            rel="noopener noreferrer"
            className="referral-pill-btn macos-control"
          >
            Share on WhatsApp
          </a>
          <a
            href={`mailto:?subject=${encodeURIComponent("Try LeadGlut for B2B leads")}&body=${encodeURIComponent(`Join LeadGlut using my referral link and earn ₹${referral.rewardRupees} bonus after your first ₹100+ recharge: ${inviteQueryUrl}`)}`}
            className="referral-pill-btn macos-control"
          >
            Share via Email
          </a>
          <a
            href={`https://twitter.com/intent/tweet?text=${encodeURIComponent(`Using LeadGlut to discover Google Maps business leads in India at ₹1/lead + automate WhatsApp outreach. Join via my invite for ₹${referral.rewardRupees} credit:`)}&url=${encodeURIComponent(xShareUrl)}`}
            target="_blank"
            rel="noopener noreferrer"
            className="referral-pill-btn macos-control"
          >
            Twitter / X
          </a>
        </div>

        <div className="referral-steps-row-v2" aria-label="How referrals work">
          <div className="referral-step-pill">
            <UserPlus size={14} /> <span>1. Send Invite</span>
          </div>
          <span className="referral-step-arrow" aria-hidden="true">→</span>
          <div className="referral-step-pill">
            <Receipt size={14} /> <span>2. Friend tops up ₹100+</span>
          </div>
          <span className="referral-step-arrow" aria-hidden="true">→</span>
          <div className="referral-step-pill">
            <UsersIconStep /> <span>3. Both get ₹{referral.rewardRupees}</span>
          </div>
        </div>

        {referral.referredByCode ? (
          <div className="referral-applied-pill">
            Referral linked: <strong>{referral.referredByCode}</strong> · Code: <code>{referral.myCode}</code>
          </div>
        ) : (
          <form
            className="referral-apply-inline"
            onSubmit={(e) => {
              e.preventDefault();
              if (!friendCode.trim()) return;
              void onApplyCode(friendCode.trim()).then(() => setFriendCode(""));
            }}
          >
            <label htmlFor="friend-referral-input">Have a friend&apos;s code?</label>
            <input
              id="friend-referral-input"
              className="macos-input"
              placeholder="Enter code (e.g. LGXXXXXX)"
              value={friendCode}
              onChange={(e) => setFriendCode(e.target.value.toUpperCase())}
            />
            <button
              type="submit"
              className="referral-pill-btn macos-control"
              disabled={applying || !friendCode.trim()}
            >
              {applying ? "Checking…" : "Apply"}
            </button>
          </form>
        )}
      </div>

      <div className="wallet-card macos-card referral-history-card">
        <div className="referral-history-head">
          <div>
            <h3>Referral History</h3>
            <small>Track your invited friends and reward status</small>
          </div>
        </div>
        {referral.referrals.length === 0 ? (
          <p className="history-empty">No referral signups yet — share your invite link above to earn ₹{referral.rewardRupees} per friend.</p>
        ) : (
          <div className="referral-history-table-wrap">
            <table className="referral-history-table">
              <thead>
                <tr>
                  <th>Invited Account</th>
                  <th>Joined Date</th>
                  <th>Status</th>
                </tr>
              </thead>
              <tbody>
                {referral.referrals.map((row) => (
                  <tr key={row.id}>
                    <td><strong>{row.maskedEmail}</strong></td>
                    <td>Joined {new Date(row.createdAt).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" })}</td>
                    <td>
                      <span className={`referral-status-pill ${row.status === "credited" ? "is-credited" : "is-pending"}`}>
                        {row.status === "credited" ? (
                          <span className="inline-icon-text">
                            <Check size={12} aria-hidden="true" /> Credited ₹{row.rewardRupees}
                          </span>
                        ) : (
                          "Pending Top-up"
                        )}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}

function UsersIconStep() {
  return <UserPlus size={14} />;
}

type PlanViewItem = {
  id: string;
  name: string;
  priceInr: number;
  creditsInr: number;
  seatLimit: number;
  webhookLimit: number;
  removeWhatsappBranding?: boolean;
  badge: string;
  features: string[];
};

export function WorkspacePlansCard({
  getToken,
  onCheckoutOrder,
  onNotify,
  onPlanChange,
  manualUpiEnabled = false,
  onJumpToManualUpi,
}: {
  getToken: () => Promise<string | null>;
  onCheckoutOrder: (order: {
    provider?: "razorpay" | "cashfree_test" | "cashfree_prod";
    mode?: "one_time" | "autopay";
    orderId?: string;
    paymentSessionId?: string;
    subscriptionId?: string;
    subsSessionId?: string;
    amount: number;
    currency: string;
    keyId?: string;
    planId?: string;
    planName: string;
  }) => Promise<void>;
  onNotify: (msg: string, options?: { type?: "success" | "error" | "warning" | "info" }) => void;
  onPlanChange?: (plan: {
    planId: string;
    removeWhatsappBranding: boolean;
    expiresAt: string | null;
  }) => void;
  manualUpiEnabled?: boolean;
  onJumpToManualUpi?: () => void;
}) {
  const [plans, setPlans] = useState<PlanViewItem[]>([]);
  const [activePlanId, setActivePlanId] = useState("payg");
  const [removeBranding, setRemoveBranding] = useState(false);
  const [expiresAt, setExpiresAt] = useState<string | null>(null);
  const [billingMode, setBillingMode] = useState<"autopay" | "one_time">("autopay");
  const [billingInterval, setBillingInterval] = useState<"monthly" | "yearly">("monthly");
  const [autopayEnabled, setAutopayEnabled] = useState(false);
  const [autopayStatus, setAutopayStatus] = useState<string | null>(null);
  const [subscriptionId, setSubscriptionId] = useState<string | null>(null);
  const [nextBillingAt, setNextBillingAt] = useState<string | null>(null);
  const [autopayUnavailable, setAutopayUnavailable] = useState(false);
  const [alertRupees, setAlertRupees] = useState("50");
  const [busyId, setBusyId] = useState<string | null>(null);
  const [planError, setPlanError] = useState("");
  const getTokenRef = useRef(getToken);
  getTokenRef.current = getToken;
  const onCheckoutOrderRef = useRef(onCheckoutOrder);
  onCheckoutOrderRef.current = onCheckoutOrder;
  const onNotifyRef = useRef(onNotify);
  onNotifyRef.current = onNotify;
  const onPlanChangeRef = useRef(onPlanChange);
  onPlanChangeRef.current = onPlanChange;
  const lastSyncedPlanSigRef = useRef<string>("");

  const loadPlans = useCallback(async (refreshAfterCheckout = false) => {
    try {
      if (Date.now() < billingPlansRateLimitedUntilMs) return;
      const token = await getTokenRef.current();
      if (!token) return;
      const tokenScope = token.slice(-12);
      const outcome = await dedupeRequest(
        `wallet:billing-plans:${tokenScope}`,
        async () => {
          const res = await fetch("/api/billing/plans", {
            headers: { Authorization: `Bearer ${token}` },
            cache: "no-store",
          });
          if (res.status === 429) {
            const retryAfter = Number(res.headers.get("retry-after"));
            const retrySec = Number.isFinite(retryAfter) && retryAfter > 0
              ? Math.ceil(retryAfter)
              : 30;
            billingPlansRateLimitedUntilMs = Date.now() + retrySec * 1000;
            return { ok: false, status: 429, data: {} as Record<string, unknown> };
          }
          const data = await res.json().catch(() => ({}));
          return { ok: res.ok, status: res.status, data };
        },
        { ttlMs: 30_000, bypass: refreshAfterCheckout },
      );
      const { ok, data } = outcome;
      if (ok && Array.isArray(data.plans)) {
        setPlans(data.plans as PlanViewItem[]);
        const activePlanObj = (data.activePlan && typeof data.activePlan === "object"
          ? data.activePlan
          : {}) as {
            planId?: string;
            removeWhatsappBranding?: boolean;
            expiresAt?: string | null;
            autopayEnabled?: boolean;
            autopayStatus?: string | null;
            subscriptionId?: string | null;
            nextBillingAt?: string | null;
          };
        const nextPlanId = activePlanObj.planId || "payg";
        const nextRemove = Boolean(
          activePlanObj.removeWhatsappBranding ?? (nextPlanId !== "payg"),
        );
        const nextExp = activePlanObj.expiresAt || null;
        setActivePlanId(nextPlanId);
        setRemoveBranding(nextRemove);
        setExpiresAt(nextExp);
        setAutopayEnabled(Boolean(activePlanObj.autopayEnabled));
        setAutopayStatus(typeof activePlanObj.autopayStatus === "string" ? activePlanObj.autopayStatus : null);
        setSubscriptionId(typeof activePlanObj.subscriptionId === "string" ? activePlanObj.subscriptionId : null);
        setNextBillingAt(typeof activePlanObj.nextBillingAt === "string" ? activePlanObj.nextBillingAt : null);
        const sig = `${nextPlanId}|${nextRemove ? "1" : "0"}|${nextExp || ""}|${activePlanObj.autopayEnabled ? "a1" : "a0"}`;
        if (lastSyncedPlanSigRef.current !== sig) {
          lastSyncedPlanSigRef.current = sig;
          onPlanChangeRef.current?.({
            planId: nextPlanId,
            removeWhatsappBranding: nextRemove,
            expiresAt: nextExp,
          });
        }
        if (data.lowBalanceAlertRupees !== undefined) setAlertRupees(String(data.lowBalanceAlertRupees));
      }
    } catch {
      // Optional panel refresh
    }
  }, []);

  useEffect(() => {
    void loadPlans(false);
  }, [loadPlans]);

  const handlePlanSelect = async (plan: PlanViewItem, modeOverride?: "autopay" | "one_time") => {
    if (busyId) return;
    const selectedMode = modeOverride || billingMode;
    setPlanError("");
    setAutopayUnavailable(false);
    setBusyId(plan.id);
    try {
      const token = await getTokenRef.current();
      if (!token) throw new Error("Sign in again.");
      const action = plan.priceInr > 0 && selectedMode === "autopay"
        ? "create_plan_subscription"
        : "create_plan_order";
      const res = await fetch("/api/billing/plans", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({ action, planId: plan.id }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        if (
          data.code === "RAZORPAY_AUTOPAY_UNAVAILABLE" ||
          data.code === "CASHFREE_AUTOPAY_UNAVAILABLE" ||
          data.code === "CASHFREE_SUBSCRIPTIONS_NOT_CONFIGURED" ||
          data.code === "CASHFREE_SUBSCRIPTIONS_NOT_ACTIVATED" ||
          data.code === "CASHFREE_SUBSCRIPTIONS_DISABLED"
        ) {
          setAutopayUnavailable(true);
        }
        throw new Error(data.error || "Could not start plan checkout.");
      }
      if (data.freeSwitch) {
        setActivePlanId(plan.id);
        setRemoveBranding(false);
        setExpiresAt(null);
        setAutopayEnabled(false);
        setAutopayStatus(null);
        setSubscriptionId(null);
        setNextBillingAt(null);
        invalidateDedupedRequests("wallet:billing-plans");
        lastSyncedPlanSigRef.current = `${plan.id}|0||a0`;
        onPlanChangeRef.current?.({
          planId: plan.id,
          removeWhatsappBranding: false,
          expiresAt: null,
        });
        onNotifyRef.current("Switched to Pay-As-You-Go plan.", { type: "success" });
      } else if (
        (data.provider === "cashfree_test" || data.provider === "cashfree_prod") &&
        data.subscriptionId
      ) {
        await onCheckoutOrderRef.current({
          provider: data.provider,
          mode: "autopay",
          subscriptionId: data.subscriptionId,
          subsSessionId: data.subsSessionId || undefined,
          amount: data.amount,
          currency: data.currency || "INR",
          planId: plan.id,
          planName: plan.name,
        });
        invalidateDedupedRequests("wallet:billing-plans");
        await loadPlans(true);
      } else if (
        (data.provider === "cashfree_test" || data.provider === "cashfree_prod") &&
        data.orderId &&
        data.paymentSessionId
      ) {
        await onCheckoutOrderRef.current({
          provider: data.provider,
          mode: "one_time",
          orderId: data.orderId,
          paymentSessionId: data.paymentSessionId,
          amount: data.amount,
          currency: data.currency || "INR",
          planId: plan.id,
          planName: plan.name,
        });
        invalidateDedupedRequests("wallet:billing-plans");
        await loadPlans(true);
      } else if (data.subscriptionId && data.keyId) {
        await onCheckoutOrderRef.current({
          provider: "razorpay",
          mode: "autopay",
          subscriptionId: data.subscriptionId,
          amount: data.amount,
          currency: data.currency || "INR",
          keyId: data.keyId,
          planId: plan.id,
          planName: plan.name,
        });
        invalidateDedupedRequests("wallet:billing-plans");
        await loadPlans(true);
      } else if (data.orderId && data.keyId) {
        await onCheckoutOrderRef.current({
          provider: "razorpay",
          mode: "one_time",
          orderId: data.orderId,
          amount: data.amount,
          currency: data.currency || "INR",
          keyId: data.keyId,
          planId: plan.id,
          planName: plan.name,
        });
        invalidateDedupedRequests("wallet:billing-plans");
        await loadPlans(true);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Plan upgrade failed.";
      setPlanError(msg);
      onNotifyRef.current(msg, { type: "error" });
    } finally {
      setBusyId(null);
    }
  };

  const handleCancelAutopay = async () => {
    if (busyId) return;
    setPlanError("");
    setBusyId("cancel-autopay");
    try {
      const token = await getTokenRef.current();
      if (!token) throw new Error("Sign in again.");
      const res = await fetch("/api/billing/plans", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({ action: "cancel_autopay" }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Could not cancel Autopay.");
      invalidateDedupedRequests("wallet:billing-plans");
      await loadPlans(true);
      onNotifyRef.current(
        data.message || "Autopay cancelled. Current plan remains active until expiry.",
        { type: "success" },
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Could not cancel Autopay.";
      setPlanError(msg);
      onNotifyRef.current(msg, { type: "error" });
    } finally {
      setBusyId(null);
    }
  };

  const saveAlertThreshold = async () => {
    if (busyId) return;
    setPlanError("");
    setBusyId("alert");
    try {
      const token = await getTokenRef.current();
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
      invalidateDedupedRequests("wallet:billing-plans");
      onNotifyRef.current(data.message || "Low-balance threshold updated.", { type: "success" });
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Could not save threshold.";
      setPlanError(msg);
      onNotifyRef.current(msg, { type: "error" });
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="subscription-plans-wrap workspace-plans-card">
      <div className="subscription-page-head">
        <div>
          <h1>Subscription &amp; Plans</h1>
          <p className="eyebrow dashboard-header-subtitle">
            Choose the plan that fits your agency growth.
            {expiresAt ? ` Active until ${new Date(expiresAt).toLocaleDateString("en-IN")}.` : ""}
          </p>
        </div>
        <div className="subscription-interval-bar">
          <div className="subscription-interval-pill" role="tablist" aria-label="Billing interval">
            <button
              type="button"
              role="tab"
              aria-selected={billingInterval === "monthly"}
              className={billingInterval === "monthly" ? "active" : ""}
              onClick={() => setBillingInterval("monthly")}
            >
              Monthly
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={billingInterval === "yearly"}
              className={billingInterval === "yearly" ? "active" : ""}
              onClick={() => setBillingInterval("yearly")}
            >
              Yearly - Save 20%
            </button>
          </div>
        </div>
      </div>

      {!manualUpiEnabled && (
        <div className="plans-mode-bar macos-card">
          <div className="plans-mode-toggle" role="group" aria-label="Subscription billing mode">
            <button
              type="button"
              className={billingMode === "autopay" ? "plans-mode-btn active" : "plans-mode-btn"}
              onClick={() => {
                setBillingMode("autopay");
                setPlanError("");
                setAutopayUnavailable(false);
              }}
            >
              <Repeat size={13} /> Autopay (Auto-Renew Monthly)
            </button>
            <button
              type="button"
              className={billingMode === "one_time" ? "plans-mode-btn active" : "plans-mode-btn"}
              onClick={() => {
                setBillingMode("one_time");
                setPlanError("");
                setAutopayUnavailable(false);
              }}
            >
              One-Time (30 Days)
            </button>
          </div>
          <span className="plans-mode-hint">
            {billingMode === "autopay"
              ? "Auto-renews every month via UPI Autopay / Card mandate · Cancel anytime"
              : "Single 30-day pass · No recurring mandate"}
          </span>
        </div>
      )}

      {(autopayEnabled || autopayStatus === "cancel_scheduled" || autopayStatus === "halted" || autopayStatus === "pending") && (
        <div className="plans-autopay-banner">
          <div>
            <strong>
              {autopayEnabled
                ? "Autopay Mandate Active"
                : autopayStatus === "cancel_scheduled"
                  ? "Autopay Scheduled to End"
                  : `Autopay Status: ${autopayStatus || "Attention needed"}`}
            </strong>
            <small>
              {subscriptionId ? `Subscription ${subscriptionId.slice(0, 18)} · ` : ""}
              {nextBillingAt
                ? `Next renewal on ${new Date(nextBillingAt).toLocaleDateString("en-IN")}`
                : expiresAt
                  ? `Benefits active until ${new Date(expiresAt).toLocaleDateString("en-IN")}`
                  : subscriptionId?.startsWith("cf_sub_")
                    ? "Managed via Cashfree UPI Autopay (Sandbox)"
                    : "Managed via Razorpay Subscriptions"}
            </small>
          </div>
          {autopayEnabled && (
            <HoldToConfirmButton
              className="text-button macos-control plans-autopay-cancel-btn"
              disabled={busyId !== null}
              idleLabel={busyId === "cancel-autopay" ? "Cancelling…" : "Cancel Autopay"}
              holdingLabel="Hold to cancel…"
              armedLabel="Press again to confirm"
              ariaLabel="Hold to cancel Autopay mandate"
              onConfirm={() => handleCancelAutopay()}
            />
          )}
        </div>
      )}

      {planError && (
        <div className="auth-error" role="alert" style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 10 }}>
          <span>{planError}</span>
          {autopayUnavailable && (
            <button
              type="button"
              className="text-button macos-control"
              onClick={() => {
                setBillingMode("one_time");
                setAutopayUnavailable(false);
                setPlanError("");
              }}
            >
              Switch to One-Time (30 Days) →
            </button>
          )}
        </div>
      )}

      {plans.length > 0 && (
        <MomentumCardDeck className="plans-tier-grid" ariaLabel="Monthly growth plans">
          {plans.slice(0, 3).map((plan, idx) => {
            const isCurrent = activePlanId === plan.id;
            const isFeatured = /popular/i.test(plan.badge || "") || plan.id === "starter" || plan.id === "growth" || idx === 1;
            const isTopTier = idx === 2 || plan.id === "scale" || plan.id === "agency";
            const canSwitchToAutopay = isCurrent && billingMode === "autopay" && !autopayEnabled && plan.priceInr > 0;
            return (
              <div
                key={plan.id}
                className={`plan-tier-card macos-card${isCurrent ? " active" : ""}${isFeatured ? " is-featured" : ""}`}
              >
                <div className="plan-tier-head">
                  <div>
                    <strong>{plan.name}</strong>
                    <span className="plan-tier-sub">
                      {isCurrent
                        ? "Current Plan"
                        : isFeatured
                          ? "For active agencies & outreach teams"
                          : isTopTier
                            ? "For high-volume agencies & enterprises"
                            : "Perfect for getting started."}
                    </span>
                  </div>
                  {(isCurrent || isFeatured) && (
                    <span className={isFeatured ? "plan-popular-pill" : "plan-current-pill"}>
                      {isCurrent ? "Current Plan" : "Popular"}
                    </span>
                  )}
                </div>
                <div className="plan-tier-price">
                  {plan.priceInr === 0 ? (
                    <>₹0 <small>/ mo</small></>
                  ) : (
                    <>
                      <RollingNumber prefix="₹" value={plan.priceInr} />
                      <small>/ mo{billingInterval === "yearly" ? " · 20% off billed yearly" : ""}</small>
                    </>
                  )}
                </div>
                <p className="plan-tier-desc">
                  {plan.priceInr === 0
                    ? "Pay per lead unlocked. Perfect for getting started."
                    : isFeatured
                      ? "Scale your outbound pipeline with bonus credits & white-label outreach."
                      : "Maximum pipeline volume and dedicated team features."}
                </p>
                <div className="plan-tier-divider" />
                <ul className="plan-tier-features">
                  {plan.features.map((f, i) => (
                    <li key={i}>
                      <Check size={14} strokeWidth={2.3} className="plan-check-icon" aria-hidden="true" />
                      <span>{f}</span>
                    </li>
                  ))}
                </ul>
                <button
                  type="button"
                  className={
                    isCurrent && !canSwitchToAutopay
                      ? "plan-tier-cta is-muted macos-control"
                      : isFeatured
                        ? "primary-button macos-control plan-tier-cta"
                        : "plan-tier-cta is-outline macos-control"
                  }
                  disabled={
                    busyId !== null ||
                    (isCurrent && (!canSwitchToAutopay || manualUpiEnabled))
                  }
                  onClick={() => void handlePlanSelect(plan)}
                >
                  {isCurrent && (!canSwitchToAutopay || manualUpiEnabled) ? (
                    "Current Plan"
                  ) : busyId === plan.id ? (
                    "Preparing…"
                  ) : plan.priceInr === 0 ? (
                    "Switch to PayG"
                  ) : manualUpiEnabled ? (
                    isFeatured ? `Activate ${plan.name}` : `Get ${plan.name}`
                  ) : canSwitchToAutopay ? (
                    <>
                      <Repeat size={14} /> Enable Autopay
                    </>
                  ) : billingMode === "autopay" ? (
                    <>
                      <Repeat size={14} /> Start Autopay
                    </>
                  ) : (
                    <>
                      <Sparkles size={14} /> Activate {plan.name}
                    </>
                  )}
                </button>
              </div>
            );
          })}
        </MomentumCardDeck>
      )}

      {manualUpiEnabled ? (
        <div className="subscription-manual-upi-strip macos-card" role="status">
          <div className="subscription-strip-copy">
            <span className="subscription-bulb" aria-hidden="true">
              <Lightbulb size={16} strokeWidth={2} />
            </span>
            <span>
              <strong>Manual UPI Recharge Active</strong> • Autopay is temporarily paused — recharge your wallet via PhonePe/UPI to continue.
            </span>
          </div>
          {onJumpToManualUpi && (
            <button
              type="button"
              className="subscription-wallet-link"
              onClick={onJumpToManualUpi}
            >
              Go to Wallet →
            </button>
          )}
        </div>
      ) : (
        <div className="subscription-manual-upi-strip macos-card">
          <div className="subscription-strip-copy">
            <span className={removeBranding ? "plan-whitelabel-pill active" : "plan-whitelabel-pill"}>
              {removeBranding ? (
                <span className="inline-icon-text">
                  <Check size={12} aria-hidden="true" /> {"White-Label WhatsApp · No 'Powered by LeadGlut' footer"}
                </span>
              ) : (
                "Growth plans remove 'Powered by LeadGlut' WhatsApp footer"
              )}
            </span>
          </div>
          <div className="plans-alert-control">
            <label htmlFor="low-balance-threshold-input">
              Low-balance alert ₹
              <input
                id="low-balance-threshold-input"
                className="macos-input"
                type="number"
                min={0}
                max={5000}
                value={alertRupees}
                onChange={(e) => setAlertRupees(e.target.value)}
              />
            </label>
            <button
              type="button"
              className="text-button macos-control plans-alert-save-btn"
              disabled={busyId !== null}
              onClick={() => void saveAlertThreshold()}
            >
              {busyId === "alert" ? "Saving…" : "Save"}
            </button>
          </div>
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
  const getTokenRef = useRef(getToken);
  getTokenRef.current = getToken;
  const onNotifyRef = useRef(onNotify);
  onNotifyRef.current = onNotify;

  const loadHooks = useCallback(async (bypass = false) => {
    try {
      if (!bypass && Date.now() < webhooksRateLimitedUntilMs) return;
      const token = await getTokenRef.current();
      if (!token) return;
      const outcome = await dedupeRequest(
        `settings:outbound-webhooks:${token.slice(-12)}`,
        async () => {
          const res = await fetch("/api/webhooks", {
            headers: { Authorization: `Bearer ${token}` },
            cache: "no-store",
          });
          if (res.status === 429) {
            const retrySec = Math.max(10, Math.min(90, Number(res.headers.get("retry-after") || 30) || 30));
            webhooksRateLimitedUntilMs = Date.now() + retrySec * 1000;
            return { ok: false, data: {} as Record<string, unknown> };
          }
          const data = await res.json().catch(() => ({}));
          return { ok: res.ok, data };
        },
        { ttlMs: 15_000, bypass },
      );
      if (outcome.ok && Array.isArray(outcome.data.webhooks)) {
        setWebhooks(outcome.data.webhooks as WebhookViewItem[]);
      }
    } catch {
      // Optional refresh
    }
  }, []);

  useEffect(() => {
    if (!isSubAccount) void loadHooks(false);
  }, [isSubAccount, loadHooks]);

  if (isSubAccount) return null;

  const createHook = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim() || !url.trim() || busy) return;
    setBusy(true);
    setNewSecret("");
    try {
      const token = await getTokenRef.current();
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
      onNotifyRef.current("Signed webhook created. Copy the signing secret below now.");
      invalidateDedupedRequests("settings:outbound-webhooks");
      await loadHooks(true);
    } catch (err) {
      onNotifyRef.current(err instanceof Error ? err.message : "Could not save webhook.");
    } finally {
      setBusy(false);
    }
  };

  const testOrDeleteHook = async (action: "test" | "delete", webhookId: string) => {
    if (busy) return;
    setBusy(true);
    try {
      const token = await getTokenRef.current();
      if (!token) throw new Error("Sign in again.");
      const res = await fetch("/api/webhooks", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({ action, webhookId }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Webhook action failed.");
      onNotifyRef.current(action === "test" ? (data.ok ? "Test webhook delivered (HTTP 2xx)." : "Webhook endpoint returned an error.") : "Webhook removed.");
      invalidateDedupedRequests("settings:outbound-webhooks");
      await loadHooks(true);
    } catch (err) {
      onNotifyRef.current(err instanceof Error ? err.message : "Webhook action failed.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="settings-card macos-card settings-wide-card webhooks-card">
      <div className="webhooks-header-row">
        <div>
          <span className="panel-kicker">Google Sheets · Pabbly · Zapier Sync</span>
          <h3>
            <Webhook size={16} /> Outbound Signed Webhooks
          </h3>
          <p>
            Push real-time events to your HTTPS automation URL signed with <code>X-LeadGlut-Signature</code>.
          </p>
        </div>
        <span className="integration-badge connected">
          {webhooks.length} active {webhooks.length === 1 ? "endpoint" : "endpoints"}
        </span>
      </div>

      <form className="webhook-form" onSubmit={(e) => void createHook(e)}>
        <div className="webhook-form-grid">
          <label>
            Integration Name
            <input
              className="macos-input"
              placeholder="e.g. Pabbly CRM Sheet"
              value={name}
              onChange={(e) => setName(e.target.value)}
              required
            />
          </label>
          <label>
            HTTPS Webhook URL
            <input
              className="macos-input"
              type="url"
              placeholder="https://connect.pabbly.com/..."
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              required
            />
          </label>
        </div>
        <div className="webhook-events-group">
          <span className="webhook-events-label">Trigger events</span>
          <div className="webhook-events-row">
            {["lead.replied", "lead.stage_changed", "quote.paid", "contact.opted_out"].map((evt) => {
              const checked = events.includes(evt);
              return (
                <label
                  key={evt}
                  className={checked ? "webhook-event-chip selected" : "webhook-event-chip"}
                >
                  <input
                    type="checkbox"
                    checked={checked}
                    onChange={() =>
                      setEvents((cur) => (cur.includes(evt) ? cur.filter((x) => x !== evt) : [...cur, evt]))
                    }
                  />
                  <code>{evt}</code>
                </label>
              );
            })}
          </div>
        </div>
        <div className="webhook-form-footer">
          <button type="submit" className="primary-button macos-control" disabled={busy}>
            {busy ? "Saving…" : "Add HTTPS Webhook →"}
          </button>
        </div>
      </form>

      {newSecret && (
        <div className="webhook-secret-banner" role="status">
          <div className="webhook-secret-copy">
            <strong>Copy One-Time Signing Secret</strong>
            <code>{newSecret}</code>
          </div>
          <button
            type="button"
            className="text-button macos-control"
            onClick={() => {
              void navigator.clipboard?.writeText(newSecret).then(() => {
                onNotify("Signing secret copied.");
              });
            }}
          >
            <Copy size={13} /> Copy Secret
          </button>
        </div>
      )}

      {webhooks.length > 0 && (
        <div className="webhook-item-list">
          {webhooks.map((hook) => (
            <div className="webhook-item-row" key={hook.id}>
              <div className="webhook-item-meta">
                <strong>{hook.name}</strong>
                <small>{hook.url}</small>
                <div className="webhook-item-badges">
                  <span>{hook.events.join(" · ")}</span>
                  <span className={hook.lastStatus && hook.lastStatus >= 200 && hook.lastStatus < 300 ? "audit-pill" : ""}>
                    {hook.lastStatus ? `HTTP ${hook.lastStatus}` : "Idle"}
                  </span>
                </div>
              </div>
              <div className="webhook-item-actions">
                <button
                  type="button"
                  className="text-button macos-control"
                  disabled={busy}
                  onClick={() => void testOrDeleteHook("test", hook.id)}
                >
                  <Send size={13} /> Test
                </button>
                <button
                  type="button"
                  className="text-button macos-control webhook-delete-btn"
                  aria-label={`Delete webhook ${hook.name}`}
                  disabled={busy}
                  onClick={() => void testOrDeleteHook("delete", hook.id)}
                >
                  <Trash2 size={14} />
                </button>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

