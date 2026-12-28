"use client";

import { useState } from "react";
import { Copy, Gift, Receipt, Trash2, UserPlus } from "lucide-react";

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
