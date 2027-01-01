"use strict";

class MongoRlsError extends Error {
  constructor(message = "Access denied by row-level security policy.", status = 403, code = "RLS_DENIED") {
    super(message);
    this.name = "MongoRlsError";
    this.status = status;
    this.code = code;
  }
}

/**
 * Explicit row-level security policy registry for every MongoDB collection.
 * Mirrors PostgreSQL RLS + webglut-site/firestore.rules across the primary datastore.
 */
const MONGO_RLS_POLICIES = Object.freeze({
  leads: Object.freeze({
    mode: "marketplace_or_buyer",
    ownerFields: ["buyerUid", "purchasedBy", "buyerId"],
    description: "Public catalog only exposes unsold non-discovered rows with masked phones; private lead details require buyer ownership.",
  }),
  saved_leads: Object.freeze({
    mode: "owner_and_optional_assignee",
    ownerField: "userId",
    description: "Users can only read/write rows where userId == workspaceOwnerUid; telecallers are further scoped to assignedToUid/assignedToEmail.",
  }),
  saved_leads_trash: Object.freeze({
    mode: "owner",
    ownerField: "userId",
    description: "Users can only read/restore/delete trashed leads belonging to their workspace userId.",
  }),
  wallet_accounts: Object.freeze({
    mode: "owner_id_or_uid",
    ownerFields: ["_id", "uid"],
    description: "Users can only access their own wallet balance, referral code, and daily quota counters.",
  }),
  wallet_transactions: Object.freeze({
    mode: "owner",
    ownerField: "uid",
    description: "Users can only read their own ledger transactions and billing history.",
  }),
  wallet_orders: Object.freeze({
    mode: "owner",
    ownerField: "uid",
    description: "Users can only inspect Razorpay orders created for their own uid.",
  }),
  wallet_payment_claims: Object.freeze({
    mode: "owner",
    ownerField: "uid",
    description: "Payment idempotency claims are scoped to owner uid and verified server-side only.",
  }),
  coupon_redemptions: Object.freeze({
    mode: "owner",
    ownerField: "uid",
    description: "Users can only read their own coupon redemption records.",
  }),
  user_profiles: Object.freeze({
    mode: "owner_id_or_uid",
    ownerFields: ["_id", "uid"],
    description: "Users can only read/update their own profile, GSTIN, and billing address.",
  }),
  user_integrations: Object.freeze({
    mode: "owner_id_or_uid",
    ownerFields: ["_id", "uid"],
    description: "SMTP, SMS, and Instagram settings (plus encrypted credentials) are isolated strictly per owner uid.",
  }),
  outreach_templates: Object.freeze({
    mode: "owner",
    ownerField: "userId",
    description: "Templates are readable/editable only by the workspace userId that owns them.",
  }),
  user_outreach_templates: Object.freeze({
    mode: "owner_id_or_uid",
    ownerFields: ["_id", "uid"],
    description: "Stored per-user custom outreach templates are scoped strictly by uid.",
  }),
  user_outreach_automation: Object.freeze({
    mode: "owner_id_or_uid",
    ownerFields: ["_id", "uid"],
    description: "Multi-day follow-up automation rules are scoped strictly by workspace uid.",
  }),
  outreach_sequences: Object.freeze({
    mode: "owner",
    ownerField: "userId",
    description: "Active follow-up sequences belong strictly to userId.",
  }),
  outreach_followup_jobs: Object.freeze({
    mode: "owner",
    ownerField: "userId",
    description: "Scheduled follow-up jobs are readable/actionable only by owning userId or authenticated worker.",
  }),
  outreach_history: Object.freeze({
    mode: "owner",
    ownerField: "userId",
    description: "Audit log of outgoing messages is isolated per userId.",
  }),
  team_members: Object.freeze({
    mode: "team_participant",
    ownerFields: ["ownerUid", "memberUid"],
    description: "Workspace owners manage their seats; active members may resolve their own membership.",
  }),
  team_memberships: Object.freeze({
    mode: "team_participant",
    ownerFields: ["ownerUid", "memberUid"],
    description: "Team memberships are readable only by owning ownerUid or matching memberUid/memberEmail.",
  }),
  whatsapp_sessions: Object.freeze({
    mode: "owner_id_or_userId",
    ownerFields: ["_id", "userId"],
    description: "WhatsApp Web QR/session blobs are strictly isolated per userId.",
  }),
  google_messages_sessions: Object.freeze({
    mode: "owner_id_or_userId",
    ownerFields: ["_id", "userId"],
    description: "Google Messages QR/session state is strictly isolated per userId.",
  }),
  instagram_sessions: Object.freeze({
    mode: "owner_id_or_uid",
    ownerFields: ["_id", "uid"],
    description: "Instagram browser session cookies and challenge state are strictly isolated per uid.",
  }),
  discovery_jobs: Object.freeze({
    mode: "owner",
    ownerField: "userId",
    description: "Lead discovery jobs can only be read by creating userId.",
  }),
  discovery_job_results: Object.freeze({
    mode: "owner",
    ownerField: "userId",
    description: "Discovered job lead rows can only be read by owning userId.",
  }),
  whatsapp_send_jobs: Object.freeze({
    mode: "owner",
    ownerField: "userId",
    description: "Queued WhatsApp jobs are readable/cancellable only by owning userId.",
  }),
  instagram_follow_jobs: Object.freeze({
    mode: "owner",
    ownerField: "userId",
    description: "Queued Instagram follow jobs are readable/cancellable only by owning userId.",
  }),
  google_messages_jobs: Object.freeze({
    mode: "owner",
    ownerField: "userId",
    description: "Queued SMS jobs are readable/cancellable only by owning userId.",
  }),
  popup_dismissals: Object.freeze({
    mode: "owner",
    ownerField: "userId",
    description: "Popup dismissals are per-user.",
  }),
  user_two_factor: Object.freeze({
    mode: "owner",
    ownerField: "uid",
    description: "Encrypted TOTP secrets and recovery hashes are isolated per uid on server only.",
  }),
  two_factor_challenges: Object.freeze({
    mode: "owner",
    ownerField: "_id",
    description: "Ephemeral 2FA email challenge hashes are bound strictly to uid.",
  }),
  two_factor_sessions: Object.freeze({
    mode: "owner",
    ownerField: "uid",
    description: "Rotating 2FA refresh token families bound strictly to uid.",
  }),
  app_settings: Object.freeze({
    mode: "public_read_admin_write",
    description: "Global platform settings read by app routes; writable only by verified admins.",
  }),
  bonus_claims: Object.freeze({
    mode: "server_only",
    description: "Welcome/referral bonus claim ledger managed strictly by server transactions.",
  }),
  email_bonus_claims: Object.freeze({
    mode: "server_only",
    description: "Hashed canonical email signup bonus guard managed server-side only.",
  }),
  phone_bonus_claims: Object.freeze({
    mode: "server_only",
    description: "Hashed phone signup bonus guard managed server-side only.",
  }),
  phone_verifications: Object.freeze({
    mode: "server_only",
    description: "Short-lived WhatsApp phone verification challenges are managed only by server endpoints.",
  }),
  phone_verification_messages: Object.freeze({
    mode: "server_only",
    description: "Processed WhatsApp verification message IDs preventing webhook replay across accounts.",
  }),
  outreach_replies: Object.freeze({
    mode: "owner",
    ownerField: "userId",
    description: "Incoming WhatsApp/SMS replies scoped strictly to workspace owner userId.",
  }),
  workspace_dnd: Object.freeze({
    mode: "owner",
    ownerField: "userId",
    description: "Global Do-Not-Disturb / opt-out contacts scoped strictly per workspace owner userId.",
  }),
  lead_audits: Object.freeze({
    mode: "owner",
    ownerField: "userId",
    description: "Generated lead website/GMB audit records are isolated per workspace owner userId.",
  }),
  workspace_quotes: Object.freeze({
    mode: "owner",
    ownerField: "userId",
    description: "Client proposals and UPI deal quotes are owned and mutated strictly per workspace owner userId.",
  }),
  workspace_plans: Object.freeze({
    mode: "owner",
    ownerField: "userId",
    description: "Workspace subscription tier and seat entitlements are scoped strictly per owner userId.",
  }),
  workspace_webhooks: Object.freeze({
    mode: "owner",
    ownerField: "userId",
    description: "Signed outbound webhook URLs and signing secrets belong strictly to owning userId.",
  }),
  nightly_reports: Object.freeze({
    mode: "owner",
    ownerField: "workspaceOwnerUid",
    description: "Precomputed nightly funnel and ROI reports are isolated per workspaceOwnerUid.",
  }),
  coupons: Object.freeze({
    mode: "admin_or_lookup_code",
    description: "Admins manage coupons; users can only validate an exact coupon code server-side.",
  }),
  popups: Object.freeze({
    mode: "public_active_admin_write",
    description: "Users read active announcements targeted to everyone or their uid; only admins write.",
  }),
  contact_messages: Object.freeze({
    mode: "admin_only_read",
    description: "Visitors can submit contact messages; only verified admins may read/manage them.",
  }),
  error_events: Object.freeze({
    mode: "admin_only",
    description: "Sanitized error tracking events are readable/resolvable only by verified admins.",
  }),
  dead_letter_jobs: Object.freeze({
    mode: "admin_only",
    description: "Exhausted background jobs captured for admin inspection and replay.",
  }),
  audit_logs: Object.freeze({
    mode: "admin_only",
    description: "Append-only hash-chained security audit log; readable only by verified admins, never modified or deleted.",
  }),
  user_passkeys: Object.freeze({
    mode: "owner",
    ownerField: "uid",
    description: "WebAuthn passkey public keys and sign counts isolated strictly per uid.",
  }),
  webauthn_challenges: Object.freeze({
    mode: "server_only",
    description: "Single-use short-lived WebAuthn ceremonies managed strictly on server.",
  }),
  feature_flags: Object.freeze({
    mode: "public_read_admin_write",
    description: "Runtime kill-switches are public/app readable; only admins may toggle them.",
  }),
  rate_limits: Object.freeze({
    mode: "server_only",
    description: "Internal rate-limit buckets are managed solely by server endpoints.",
  }),
  schema_migrations: Object.freeze({
    mode: "server_only",
    description: "Ordered database migration history managed solely by CLI migrations runner.",
  }),
  outreach_history_archive: Object.freeze({
    mode: "owner",
    ownerField: "userId",
    description: "Archived cold outreach history (>90 days) scoped strictly to owning userId and restorable.",
  }),
  manual_upi_requests: Object.freeze({
    mode: "owner",
    ownerField: "uid",
    description: "Manual PhonePe/UPI recharge requests isolated strictly per owning uid and reviewed by admins.",
  }),
  email_otp_verifications: Object.freeze({
    mode: "owner",
    ownerField: "uid",
    description: "Hashed 6-digit email verification OTP challenges bound strictly to owning uid.",
  }),
  app_config: Object.freeze({
    mode: "admin_only",
    description: "Server-only platform configuration such as active SMS OTP sender UID; writable only by verified admins.",
  }),
  phone_verification_otps: Object.freeze({
    mode: "owner",
    ownerField: "uid",
    description: "Hashed 6-digit SMS phone verification OTP challenges bound strictly to owning uid.",
  }),
});

function normalizeUid(value) {
  return typeof value === "string" ? value.trim() : "";
}

function getCollectionRlsPolicy(collectionName) {
  return MONGO_RLS_POLICIES[String(collectionName || "").trim()] || null;
}

function listMongoCollectionPolicies() {
  return { ...MONGO_RLS_POLICIES };
}

function assertMongoRlsCoverage(collectionNames = []) {
  const uncovered = [];
  for (const name of collectionNames) {
    if (!getCollectionRlsPolicy(name)) {
      uncovered.push(name);
    }
  }
  if (uncovered.length > 0) {
    throw new MongoRlsError(
      `Collections missing explicit RLS policies: ${uncovered.join(", ")}`,
      500,
      "RLS_POLICY_MISSING",
    );
  }
  return true;
}

function buildTenantPredicate(collectionName, actorUid, options = {}) {
  const policy = getCollectionRlsPolicy(collectionName);
  if (!policy) {
    throw new MongoRlsError(`No RLS policy defined for collection "${collectionName}".`, 403, "RLS_POLICY_MISSING");
  }

  const uid = normalizeUid(actorUid);
  const isAdmin = Boolean(options.isAdmin);
  const assignedOnly = Boolean(options.assignedOnly);
  const actorEmail = typeof options.actorEmail === "string" ? options.actorEmail.trim().toLowerCase() : "";

  if (isAdmin) {
    return {};
  }

  if (policy.mode === "admin_only" || policy.mode === "admin_only_read" || policy.mode === "server_only") {
    throw new MongoRlsError(`Direct tenant access to "${collectionName}" is denied.`, 403, "RLS_ADMIN_REQUIRED");
  }

  if (!uid) {
    throw new MongoRlsError("Authenticated user identity is required by row-level security.", 401, "RLS_AUTH_REQUIRED");
  }

  switch (policy.mode) {
    case "owner":
      return { [policy.ownerField]: uid };
    case "owner_id_or_uid":
      return { $or: [{ _id: uid }, { uid }] };
    case "owner_id_or_userId":
      return { $or: [{ _id: uid }, { userId: uid }] };
    case "owner_and_optional_assignee": {
      if (!assignedOnly) return { [policy.ownerField]: uid };
      const assigneeMatchers = [{ assignedToUid: uid }];
      if (actorEmail) assigneeMatchers.push({ assignedToEmail: actorEmail });
      return {
        $and: [
          { [policy.ownerField]: uid },
          { $or: assigneeMatchers },
        ],
      };
    }
    case "marketplace_or_buyer": {
      if (options.intent === "marketplace") {
        return {
          isSold: { $ne: true },
          buyerUid: null,
          purchasedBy: null,
          buyerId: null,
        };
      }
      return { $or: [{ buyerUid: uid }, { purchasedBy: uid }, { buyerId: uid }] };
    }
    case "team_participant":
      return { $or: [{ ownerUid: uid }, { memberUid: uid }] };
    case "public_active_admin_write":
      return {
        active: true,
        $or: [{ targetUserId: null }, { targetUserId: { $exists: false } }, { targetUserId: uid }],
      };
    case "admin_or_lookup_code":
      return options.exactCode ? { code: String(options.exactCode) } : { _id: "__rls_blocked__" };
    case "public_read_admin_write":
      return {};
    default:
      throw new MongoRlsError(`Unsupported RLS mode for "${collectionName}".`, 403, "RLS_DENIED");
  }
}

/**
 * Wraps any caller query with a mandatory `$and` RLS predicate so another
 * tenant's `userId` or `buyerUid` can never be injected or leaked.
 */
function scopeMongoFilter(collectionName, actorUid, baseFilter = {}, options = {}) {
  const predicate = buildTenantPredicate(collectionName, actorUid, options);
  const cleanBase = baseFilter && typeof baseFilter === "object" ? baseFilter : {};
  const predicateKeys = Object.keys(predicate);
  if (predicateKeys.length === 0) {
    return cleanBase;
  }
  const baseKeys = Object.keys(cleanBase);
  if (baseKeys.length === 0) {
    return predicate;
  }
  return { $and: [cleanBase, predicate] };
}

function canReadOwnedRecord(doc, actorUid, ownerFields = ["userId", "uid", "buyerUid", "purchasedBy", "buyerId", "_id"]) {
  const uid = normalizeUid(actorUid);
  if (!doc || typeof doc !== "object" || !uid) return false;
  return ownerFields.some((field) => String(doc[field] || "").trim() === uid);
}

module.exports = {
  MONGO_RLS_POLICIES,
  MongoRlsError,
  assertMongoRlsCoverage,
  buildTenantPredicate,
  canReadOwnedRecord,
  getCollectionRlsPolicy,
  listMongoCollectionPolicies,
  scopeMongoFilter,
};
