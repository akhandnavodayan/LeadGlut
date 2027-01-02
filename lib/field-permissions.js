"use strict";

const FORBIDDEN_PRIVILEGE_KEYS = new Set([
  "role",
  "isadmin",
  "admin",
  "walletbalance",
  "walletbalancepaise",
  "balance",
  "balancepaise",
  "price",
  "leadprice",
  "unitprice",
  "amountpaise",
  "owneruid",
  "workspaceowneruid",
  "userid",
  "uid",
  "buyeruid",
  "buyerid",
  "purchasedby",
  "permanentlyblocked",
  "blockeduntil",
  "twofactorenabled",
  "twofactorverified",
  "encryptedpassword",
  "encryptedsecret",
  "encryptedcookies",
  "_id",
]);

const ALLOWED_TEAM_ASSIGNABLE_ROLES = new Set(["telecaller", "manager"]);

const READABLE_FIELDS = {
  availableLead: [
    "id",
    "name",
    "phone",
    "category",
    "status",
    "work",
    "location",
    "website",
    "email",
    "instagram",
    "contactedAt",
  ],
  savedLeadOwner: [
    "id",
    "name",
    "phone",
    "work",
    "category",
    "location",
    "website",
    "email",
    "instagram",
    "status",
    "contactedAt",
    "contactJobId",
    "contactStatus",
    "contactInProgress",
    "emailedAt",
    "emailStatus",
    "emailSender",
    "smsSentAt",
    "smsStatus",
    "smsProvider",
    "smsJobId",
    "smsInProgress",
    "smsError",
    "instagramFollowedAt",
    "instagramJobId",
    "instagramStatus",
    "instagramInProgress",
    "instagramTargetHandle",
    "instagramError",
    "crmStage",
    "crmNotes",
    "followUpAt",
    "lastCallOutcome",
    "lastCallAt",
    "callCount",
    "whatsappReplied",
    "whatsappRepliedAt",
    "lastReplyText",
    "lastReplyAt",
    "unreadReply",
    "isFavorite",
    "assignedToUid",
    "assignedToEmail",
    "assignedToName",
    "purchasedAt",
    "version",
    "versionHistory",
  ],
  savedLeadTelecaller: [
    "id",
    "name",
    "phone",
    "work",
    "category",
    "location",
    "website",
    "email",
    "instagram",
    "status",
    "contactedAt",
    "contactJobId",
    "contactStatus",
    "contactInProgress",
    "emailedAt",
    "emailStatus",
    "emailSender",
    "smsSentAt",
    "smsStatus",
    "smsJobId",
    "smsInProgress",
    "smsError",
    "instagramFollowedAt",
    "instagramJobId",
    "instagramStatus",
    "instagramInProgress",
    "instagramTargetHandle",
    "instagramError",
    "crmStage",
    "crmNotes",
    "followUpAt",
    "lastCallOutcome",
    "lastCallAt",
    "callCount",
    "whatsappReplied",
    "whatsappRepliedAt",
    "lastReplyText",
    "lastReplyAt",
    "unreadReply",
    "isFavorite",
    "assignedToUid",
    "assignedToEmail",
    "assignedToName",
    "version",
    "versionHistory",
  ],
  profile: [
    "displayName",
    "businessName",
    "photoUrl",
    "billingCompany",
    "gstin",
    "billingAddress",
  ],
};

const WRITABLE_FIELDS = {
  profile: [
    "displayName",
    "businessName",
    "photoUrl",
    "billingCompany",
    "gstin",
    "billingAddress",
  ],
  leadCrm: [
    "leadId",
    "leadIds",
    "crmStage",
    "crmNotes",
    "followUpAt",
    "lastCallOutcome",
    "logCall",
    "markReplyRead",
    "expectedVersion",
  ],
  teamInvite: ["action", "email", "name", "role", "inviteId"],
  teamInviteDecision: ["token", "inviteId", "decision"],
  teamAssign: ["action", "leadIds", "assigneeEmail"],
};

function pickAllowedFields(record, allowedKeys) {
  if (!record || typeof record !== "object") return {};
  const out = {};
  for (const key of allowedKeys) {
    if (Object.prototype.hasOwnProperty.call(record, key) && record[key] !== undefined) {
      out[key] = record[key];
    }
  }
  return out;
}

function projectAvailableLead(lead) {
  return pickAllowedFields(lead, READABLE_FIELDS.availableLead);
}

function projectSavedLeadForRole(lead, role = "owner") {
  const keys = role === "telecaller"
    ? READABLE_FIELDS.savedLeadTelecaller
    : READABLE_FIELDS.savedLeadOwner;
  return pickAllowedFields(lead, keys);
}

function projectProfileFields(profile) {
  return pickAllowedFields(profile, READABLE_FIELDS.profile);
}

function findForbiddenWriteFields(rawBody, allowedWriteFields = null, { allowRoleKey = false } = {}) {
  if (!rawBody || typeof rawBody !== "object" || Array.isArray(rawBody)) {
    return ["_body"];
  }
  const allowedSet = Array.isArray(allowedWriteFields) ? new Set(allowedWriteFields) : null;
  const rejected = [];
  for (const key of Object.keys(rawBody)) {
    const lower = key.toLowerCase();
    if (FORBIDDEN_PRIVILEGE_KEYS.has(lower)) {
      if (allowRoleKey && key === "role" && ALLOWED_TEAM_ASSIGNABLE_ROLES.has(rawBody.role)) {
        continue;
      }
      rejected.push(key);
      continue;
    }
    if (allowedSet && !allowedSet.has(key)) {
      rejected.push(key);
    }
  }
  return rejected;
}

function assertNoPrivilegedFieldTampering(rawBody, allowedWriteFields = null, options = {}) {
  const rejected = findForbiddenWriteFields(rawBody, allowedWriteFields, options);
  if (rejected.length > 0) {
    const error = new Error(
      `Forbidden or unsupported field(s) in request: ${rejected.slice(0, 4).join(", ")}.`,
    );
    error.status = 403;
    error.code = "FORBIDDEN_FIELD_MODIFICATION";
    error.rejectedFields = rejected;
    throw error;
  }
}

module.exports = {
  ALLOWED_TEAM_ASSIGNABLE_ROLES,
  FORBIDDEN_PRIVILEGE_KEYS,
  READABLE_FIELDS,
  WRITABLE_FIELDS,
  assertNoPrivilegedFieldTampering,
  findForbiddenWriteFields,
  pickAllowedFields,
  projectAvailableLead,
  projectProfileFields,
  projectSavedLeadForRole,
};
