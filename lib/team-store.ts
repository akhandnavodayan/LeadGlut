import crypto from "node:crypto";
import type { DecodedIdToken } from "firebase-admin/auth";
import { recordAuditEvent } from "./audit-log";
import { adminServices } from "./firebase-admin";
import { canonicalEmail } from "./email-identity";
import { isMongoConfigured, tryMongoCollection } from "./mongo-client";
import { invalidateCachePrefix } from "./ttl-cache";

type FirestoreDb = ReturnType<typeof adminServices>["db"];

const MEMBERSHIP_COLLECTION = "team_memberships";
const INVITE_TTL_MS = 7 * 24 * 60 * 60 * 1000;

export type TeamRole = "owner" | "manager" | "telecaller";
export type TeamSeatStatus = "pending" | "active" | "declined" | "revoked";

export type TeamMemberRecord = {
  id: string;
  ownerUid: string;
  memberEmail: string;
  memberUid?: string | null;
  name: string;
  role: "manager" | "telecaller";
  status: TeamSeatStatus;
  invitedByUid?: string | null;
  invitedByEmail?: string | null;
  expiresAt?: string | null;
  respondedAt?: string | null;
  invitedAt: string;
  updatedAt: string;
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

export type WorkspaceContext = {
  actorUid: string;
  actorEmail: string | null;
  actorName: string | null;
  workspaceOwnerUid: string;
  role: TeamRole;
  isSubAccount: boolean;
  ownerBusinessName?: string | null;
};

export class TeamInviteActionError extends Error {
  status: number;
  code: string;
  constructor(message: string, status = 400, code = "TEAM_INVITE_ERROR") {
    super(message);
    this.status = status;
    this.code = code;
  }
}

function hashInviteToken(rawToken: string): string {
  return crypto.createHash("sha256").update(rawToken.trim()).digest("hex");
}

function normalizeTeamSeatStatus(raw: unknown): TeamSeatStatus {
  if (raw === "pending" || raw === "active" || raw === "declined" || raw === "revoked") {
    return raw;
  }
  return "revoked";
}

function toIsoOrNull(value: unknown): string | null {
  if (!value) return null;
  const parsed = value instanceof Date ? value : new Date(String(value));
  return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString();
}

async function resolveOwnerWorkspaceLabel(ownerUid: string): Promise<{
  workspaceName: string;
  ownerEmail: string | null;
  ownerName: string | null;
}> {
  if (!isMongoConfigured()) {
    return { workspaceName: "Team Workspace", ownerEmail: null, ownerName: null };
  }
  const profileCol = await tryMongoCollection<Record<string, unknown>>("user_profiles");
  const ownerProfile = profileCol
    ? await profileCol.findOne({ _id: ownerUid } as never).catch(() => null)
    : null;
  const businessName =
    ownerProfile && typeof ownerProfile.businessName === "string"
      ? ownerProfile.businessName.trim()
      : "";
  const displayName =
    ownerProfile && typeof ownerProfile.displayName === "string"
      ? ownerProfile.displayName.trim()
      : "";
  const ownerEmail =
    ownerProfile && typeof ownerProfile.email === "string"
      ? ownerProfile.email.trim()
      : null;
  return {
    workspaceName: businessName || (displayName ? `${displayName}'s Workspace` : "LeadGlut Workspace"),
    ownerEmail,
    ownerName: displayName || null,
  };
}

export async function resolveWorkspaceForUser(
  db: FirestoreDb,
  user: DecodedIdToken,
): Promise<WorkspaceContext> {
  const email = canonicalEmail(user.email);
  const base: WorkspaceContext = {
    actorUid: user.uid,
    actorEmail: email,
    actorName: user.name || null,
    workspaceOwnerUid: user.uid,
    role: "owner",
    isSubAccount: false,
  };

  if (!email || user.email_verified !== true) {
    return base;
  }

  const key = `workspace:${user.uid}:${email}`;
  const inFlightMap =
    (globalThis as { __leadglutWorkspaceInFlight?: Map<string, Promise<WorkspaceContext>> })
      .__leadglutWorkspaceInFlight ||
    ((globalThis as { __leadglutWorkspaceInFlight?: Map<string, Promise<WorkspaceContext>> })
      .__leadglutWorkspaceInFlight = new Map<string, Promise<WorkspaceContext>>());
  const active = inFlightMap.get(key);
  if (active) return active;

  const pending = (async (): Promise<WorkspaceContext> => {
    let membership: Record<string, unknown> | null = null;
    if (isMongoConfigured()) {
      const col = await tryMongoCollection<Record<string, unknown>>(MEMBERSHIP_COLLECTION);
      if (col) {
        membership = await col
          .findOne({ memberEmail: email, status: "active" })
          .catch(() => null);
      }
    }

    if (!membership || typeof membership.ownerUid !== "string" || membership.ownerUid === user.uid) {
      return base;
    }

    // Bind memberUid on first active login so owner sees linked account status cleanly
    if (isMongoConfigured() && membership.memberUid !== user.uid) {
      const col = await tryMongoCollection<Record<string, unknown>>(MEMBERSHIP_COLLECTION);
      if (col) {
        void col
          .updateOne(
            { _id: membership._id as never },
            { $set: { memberUid: user.uid, updatedAt: new Date() } },
          )
          .catch(() => undefined);
      }
    }

    let ownerBusinessName: string | null = null;
    if (isMongoConfigured()) {
      const profileCol = await tryMongoCollection<Record<string, unknown>>("user_profiles");
      const ownerProfile = profileCol
        ? await profileCol.findOne({ _id: membership.ownerUid } as never).catch(() => null)
        : null;
      if (ownerProfile && typeof ownerProfile.businessName === "string") {
        ownerBusinessName = ownerProfile.businessName;
      }
    }
    void db;

    const role: TeamRole = membership.role === "manager" ? "manager" : "telecaller";
    return {
      actorUid: user.uid,
      actorEmail: email,
      actorName: typeof membership.name === "string" && membership.name ? membership.name : (user.name || null),
      workspaceOwnerUid: membership.ownerUid,
      role,
      isSubAccount: true,
      ownerBusinessName,
    };
  })().finally(() => {
    inFlightMap.delete(key);
  });

  inFlightMap.set(key, pending);
  return pending;
}

export async function listTeamMembers(ownerUid: string): Promise<TeamMemberRecord[]> {
  if (!isMongoConfigured()) return [];
  const col = await tryMongoCollection<Record<string, unknown>>(MEMBERSHIP_COLLECTION);
  if (!col) return [];
  const docs = await col
    .find({ ownerUid, status: { $ne: "deleted" } })
    .sort({ createdAt: -1 })
    .limit(50)
    .toArray()
    .catch(() => []);
  return docs.map((doc) => ({
    id: String(doc._id || ""),
    ownerUid: String(doc.ownerUid || ownerUid),
    memberEmail: String(doc.memberEmail || ""),
    memberUid: typeof doc.memberUid === "string" ? doc.memberUid : null,
    name: typeof doc.name === "string" ? doc.name : "",
    role: doc.role === "manager" ? "manager" : "telecaller",
    status: normalizeTeamSeatStatus(doc.status),
    invitedByUid: typeof doc.invitedByUid === "string" ? doc.invitedByUid : null,
    invitedByEmail: typeof doc.invitedByEmail === "string" ? doc.invitedByEmail : null,
    expiresAt: toIsoOrNull(doc.expiresAt),
    respondedAt: toIsoOrNull(doc.respondedAt),
    invitedAt: toIsoOrNull(doc.createdAt) || new Date().toISOString(),
    updatedAt: toIsoOrNull(doc.updatedAt) || new Date().toISOString(),
  }));
}

export async function listPendingInvitesForEmail(
  rawEmail: string | null | undefined,
): Promise<PendingTeamInviteView[]> {
  const email = canonicalEmail(rawEmail);
  if (!email || !isMongoConfigured()) return [];
  const col = await tryMongoCollection<Record<string, unknown>>(MEMBERSHIP_COLLECTION);
  if (!col) return [];

  const now = new Date();
  const docs = await col
    .find({
      memberEmail: email,
      status: "pending",
    } as never)
    .sort({ updatedAt: -1, createdAt: -1 })
    .limit(20)
    .toArray()
    .catch(() => []);

  const validDocs = docs.filter((doc) => {
    const exp = doc.expiresAt ? new Date(String(doc.expiresAt)) : null;
    return !exp || Number.isNaN(exp.getTime()) || exp.getTime() > now.getTime();
  });

  const missingLabelOwnerUids = [
    ...new Set(
      validDocs
        .filter((doc) => !(typeof doc.workspaceName === "string" && doc.workspaceName.trim()))
        .map((doc) => String(doc.ownerUid || ""))
        .filter(Boolean),
    ),
  ];
  const ownerWorkspaceNames = new Map<string, string>();
  if (missingLabelOwnerUids.length > 0) {
    const profileCol = await tryMongoCollection<Record<string, unknown>>("user_profiles");
    if (profileCol) {
      const profiles = await profileCol
        .find({ _id: { $in: missingLabelOwnerUids } as never })
        .toArray()
        .catch(() => []);
      for (const p of profiles) {
        const label =
          (typeof p.businessName === "string" && p.businessName.trim()) ||
          (typeof p.displayName === "string" && p.displayName.trim()) ||
          "";
        if (label) ownerWorkspaceNames.set(String(p._id), label);
      }
    }
  }

  const out: PendingTeamInviteView[] = [];
  for (const doc of validDocs) {
    const ownerUid = String(doc.ownerUid || "");
    const workspaceName =
      (typeof doc.workspaceName === "string" && doc.workspaceName.trim()) ||
      ownerWorkspaceNames.get(ownerUid) ||
      "LeadGlut Workspace";
    out.push({
      id: String(doc._id || ""),
      ownerUid,
      workspaceName,
      inviterEmail: typeof doc.invitedByEmail === "string" ? doc.invitedByEmail : null,
      inviterName: typeof doc.invitedByName === "string" ? doc.invitedByName : null,
      memberEmail: String(doc.memberEmail || email),
      name: typeof doc.name === "string" ? doc.name : "",
      role: doc.role === "manager" ? "manager" : "telecaller",
      status: "pending",
      expiresAt: toIsoOrNull(doc.expiresAt) || new Date(now.getTime() + INVITE_TTL_MS).toISOString(),
      createdAt: toIsoOrNull(doc.createdAt) || now.toISOString(),
    });
  }
  return out;
}

export async function upsertTeamMember(params: {
  ownerUid: string;
  ownerEmail: string | null;
  inviterName?: string | null;
  email: string;
  name?: string;
  role?: "telecaller" | "manager";
  ip?: string | null;
}) {
  if (!isMongoConfigured()) {
    throw new Error("Team management requires MongoDB to be configured.");
  }
  const cleanEmail = canonicalEmail(params.email);
  if (!cleanEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
    throw new Error("Enter a valid team member email address.");
  }
  if (params.ownerEmail && canonicalEmail(params.ownerEmail) === cleanEmail) {
    throw new Error("You are already the workspace owner.");
  }

  const col = await tryMongoCollection<Record<string, unknown>>(MEMBERSHIP_COLLECTION);
  if (!col) {
    throw new Error("Database is temporarily unavailable.");
  }

  // Prevent stealing an email that already actively belongs to another owner's workspace
  const existingElsewhere = await col.findOne({
    memberEmail: cleanEmail,
    status: "active",
    ownerUid: { $ne: params.ownerUid },
  });
  if (existingElsewhere) {
    throw new Error("This email is already active in another workspace.");
  }

  const id = `${params.ownerUid}:${cleanEmail}`;
  const existingSelf = await col.findOne({ _id: id } as never);
  const occupiedCount = await col.countDocuments({
    ownerUid: params.ownerUid,
    status: { $in: ["active", "pending"] },
  });
  const selfOccupiesSlot =
    existingSelf && (existingSelf.status === "active" || existingSelf.status === "pending");
  if (!selfOccupiesSlot && occupiedCount >= 15) {
    throw new Error("You can have up to 15 active or pending team seats per workspace.");
  }

  const now = new Date();
  const expiresAt = new Date(now.getTime() + INVITE_TTL_MS);
  const cleanName = typeof params.name === "string" && params.name.trim()
    ? params.name.trim().slice(0, 80)
    : cleanEmail.split("@")[0];
  const role = params.role === "manager" ? "manager" : "telecaller";
  const rawToken = crypto.randomBytes(24).toString("hex");
  const inviteTokenHash = hashInviteToken(rawToken);
  const ownerMeta = await resolveOwnerWorkspaceLabel(params.ownerUid);
  const inviterEmail = canonicalEmail(params.ownerEmail) || ownerMeta.ownerEmail || null;
  const inviterName =
    (typeof params.inviterName === "string" && params.inviterName.trim()) ||
    ownerMeta.ownerName ||
    inviterEmail ||
    "Workspace owner";

  await col.updateOne(
    { _id: id } as never,
    {
      $set: {
        ownerUid: params.ownerUid,
        memberEmail: cleanEmail,
        memberUid: null,
        name: cleanName,
        role,
        status: "pending",
        invitedByUid: params.ownerUid,
        invitedByEmail: inviterEmail,
        invitedByName: inviterName,
        workspaceName: ownerMeta.workspaceName,
        inviteTokenHash,
        expiresAt,
        updatedAt: now,
      },
      $unset: { respondedAt: "" },
      $setOnInsert: { createdAt: now },
    },
    { upsert: true },
  );

  invalidateCachePrefix("workspace:");
  void recordAuditEvent({
    actorUid: params.ownerUid,
    actorRole: "owner",
    action: existingSelf ? "team.invite.reinvited" : "team.invite.created",
    targetType: "team_membership",
    targetId: id,
    ip: params.ip || "",
    status: "success",
    details: { memberEmail: cleanEmail, role, expiresAt: expiresAt.toISOString() },
  }).catch(() => undefined);

  const member: TeamMemberRecord = {
    id,
    ownerUid: params.ownerUid,
    memberEmail: cleanEmail,
    memberUid: null,
    name: cleanName,
    role,
    status: "pending",
    invitedByUid: params.ownerUid,
    invitedByEmail: inviterEmail,
    expiresAt: expiresAt.toISOString(),
    respondedAt: null,
    invitedAt: toIsoOrNull(existingSelf?.createdAt) || now.toISOString(),
    updatedAt: now.toISOString(),
  };

  return {
    ...member,
    rawToken,
    workspaceName: ownerMeta.workspaceName,
    inviterName,
    inviterEmail,
  };
}

export async function getInvitePreviewForUser(params: {
  token: string;
  actorEmail: string | null;
  emailVerified: boolean;
}): Promise<{
  invite: PendingTeamInviteView;
  emailMatches: boolean;
}> {
  if (!isMongoConfigured()) {
    throw new TeamInviteActionError("Team invitations require MongoDB.", 503, "SERVICE_UNAVAILABLE");
  }
  const cleanToken = typeof params.token === "string" ? params.token.trim() : "";
  if (cleanToken.length < 16) {
    throw new TeamInviteActionError("Invite link is invalid or malformed.", 400, "INVALID_INVITE_TOKEN");
  }
  const col = await tryMongoCollection<Record<string, unknown>>(MEMBERSHIP_COLLECTION);
  if (!col) {
    throw new TeamInviteActionError("Database is temporarily unavailable.", 503, "SERVICE_UNAVAILABLE");
  }

  const tokenHash = hashInviteToken(cleanToken);
  const doc = await col.findOne({ inviteTokenHash: tokenHash } as never);
  if (!doc) {
    throw new TeamInviteActionError(
      "This invitation link is invalid, revoked, or has already been used.",
      404,
      "INVITE_NOT_FOUND",
    );
  }
  if (doc.status !== "pending") {
    throw new TeamInviteActionError(
      `This invitation has already been ${String(doc.status || "handled")}.`,
      409,
      "INVITE_ALREADY_HANDLED",
    );
  }
  const expiresAtIso = toIsoOrNull(doc.expiresAt);
  if (expiresAtIso && new Date(expiresAtIso).getTime() <= Date.now()) {
    throw new TeamInviteActionError(
      "This invitation has expired. Ask the workspace owner to send a new invite.",
      410,
      "INVITE_EXPIRED",
    );
  }

  const memberEmail = canonicalEmail(String(doc.memberEmail || "")) || "";
  const actorCleanEmail = canonicalEmail(params.actorEmail);
  const emailMatches = Boolean(params.emailVerified && actorCleanEmail && actorCleanEmail === memberEmail);
  let workspaceName = typeof doc.workspaceName === "string" ? doc.workspaceName.trim() : "";
  if (!workspaceName && typeof doc.ownerUid === "string") {
    workspaceName = (await resolveOwnerWorkspaceLabel(doc.ownerUid)).workspaceName;
  }

  return {
    invite: {
      id: String(doc._id || ""),
      ownerUid: String(doc.ownerUid || ""),
      workspaceName: workspaceName || "LeadGlut Workspace",
      inviterEmail: typeof doc.invitedByEmail === "string" ? doc.invitedByEmail : null,
      inviterName: typeof doc.invitedByName === "string" ? doc.invitedByName : null,
      memberEmail,
      name: typeof doc.name === "string" ? doc.name : "",
      role: doc.role === "manager" ? "manager" : "telecaller",
      status: "pending",
      expiresAt: expiresAtIso || new Date(Date.now() + INVITE_TTL_MS).toISOString(),
      createdAt: toIsoOrNull(doc.createdAt) || new Date().toISOString(),
    },
    emailMatches,
  };
}

export async function respondToTeamInvite(params: {
  db: FirestoreDb;
  user: DecodedIdToken;
  token?: string;
  inviteId?: string;
  decision: "accept" | "decline";
  ip?: string | null;
}): Promise<{
  decision: "accept" | "decline";
  inviteId: string;
  workspace: WorkspaceContext;
}> {
  if (!isMongoConfigured()) {
    throw new TeamInviteActionError("Team invitations require MongoDB.", 503, "SERVICE_UNAVAILABLE");
  }
  const actorEmail = canonicalEmail(params.user.email);
  if (!actorEmail || params.user.email_verified !== true) {
    throw new TeamInviteActionError(
      "Verify your email address before accepting or declining a team invite.",
      403,
      "EMAIL_NOT_VERIFIED",
    );
  }

  const col = await tryMongoCollection<Record<string, unknown>>(MEMBERSHIP_COLLECTION);
  if (!col) {
    throw new TeamInviteActionError("Database is temporarily unavailable.", 503, "SERVICE_UNAVAILABLE");
  }

  const cleanToken = typeof params.token === "string" ? params.token.trim() : "";
  const cleanInviteId = typeof params.inviteId === "string" ? params.inviteId.trim() : "";
  let doc: Record<string, unknown> | null = null;

  if (cleanToken) {
    doc = await col.findOne({ inviteTokenHash: hashInviteToken(cleanToken) } as never);
  } else if (cleanInviteId) {
    doc = await col.findOne({ _id: cleanInviteId } as never);
  } else {
    throw new TeamInviteActionError("Invite token or inviteId is required.", 400, "MISSING_INVITE_REF");
  }

  if (!doc) {
    throw new TeamInviteActionError(
      "This invitation is invalid, revoked, or has already been used.",
      404,
      "INVITE_NOT_FOUND",
    );
  }

  const invitedEmail = canonicalEmail(String(doc.memberEmail || ""));
  if (!invitedEmail || invitedEmail !== actorEmail) {
    void recordAuditEvent({
      actorUid: params.user.uid,
      actorRole: "user",
      action: "team.invite.mismatch_denied",
      targetType: "team_membership",
      targetId: String(doc._id || ""),
      ip: params.ip || "",
      status: "denied",
      details: { decision: params.decision, actorEmail, invitedEmail },
    }).catch(() => undefined);
    throw new TeamInviteActionError(
      `Sign in with ${invitedEmail || "the invited email address"} to respond to this invitation.`,
      403,
      "INVITE_EMAIL_MISMATCH",
    );
  }

  if (doc.status !== "pending") {
    throw new TeamInviteActionError(
      `This invitation has already been ${String(doc.status || "handled")}.`,
      409,
      "INVITE_ALREADY_HANDLED",
    );
  }

  const expIso = toIsoOrNull(doc.expiresAt);
  if (expIso && new Date(expIso).getTime() <= Date.now()) {
    throw new TeamInviteActionError(
      "This invitation has expired. Ask the workspace owner to send a fresh invite.",
      410,
      "INVITE_EXPIRED",
    );
  }

  const now = new Date();
  if (params.decision === "accept") {
    const activeElsewhere = await col.findOne({
      memberEmail: actorEmail,
      status: "active",
      ownerUid: { $ne: doc.ownerUid },
    });
    if (activeElsewhere) {
      throw new TeamInviteActionError(
        "Your email is already active in another team workspace. Ask that owner to revoke your existing seat first.",
        409,
        "ALREADY_IN_WORKSPACE",
      );
    }

    const updateRes = await col.updateOne(
      { _id: doc._id as never, status: "pending" },
      {
        $set: {
          status: "active",
          memberUid: params.user.uid,
          respondedAt: now,
          updatedAt: now,
        },
        $unset: { inviteTokenHash: "" },
      },
    );
    if (!updateRes.modifiedCount && !updateRes.matchedCount) {
      throw new TeamInviteActionError("Invitation was already handled.", 409, "INVITE_ALREADY_HANDLED");
    }

    invalidateCachePrefix("workspace:");
    void recordAuditEvent({
      actorUid: params.user.uid,
      actorRole: String(doc.role || "telecaller"),
      action: "team.invite.accepted",
      targetType: "team_membership",
      targetId: String(doc._id || ""),
      ip: params.ip || "",
      status: "success",
      details: { ownerUid: String(doc.ownerUid || ""), memberEmail: actorEmail, role: String(doc.role || "telecaller") },
    }).catch(() => undefined);

    const workspace = await resolveWorkspaceForUser(params.db, params.user);
    return {
      decision: "accept",
      inviteId: String(doc._id || ""),
      workspace,
    };
  }

  const declineRes = await col.updateOne(
    { _id: doc._id as never, status: "pending" },
    {
      $set: {
        status: "declined",
        memberUid: null,
        respondedAt: now,
        updatedAt: now,
      },
      $unset: { inviteTokenHash: "" },
    },
  );
  if (!declineRes.modifiedCount && !declineRes.matchedCount) {
    throw new TeamInviteActionError("Invitation was already handled.", 409, "INVITE_ALREADY_HANDLED");
  }

  invalidateCachePrefix("workspace:");
  void recordAuditEvent({
    actorUid: params.user.uid,
    actorRole: "user",
    action: "team.invite.declined",
    targetType: "team_membership",
    targetId: String(doc._id || ""),
    ip: params.ip || "",
    status: "success",
    details: { ownerUid: String(doc.ownerUid || ""), memberEmail: actorEmail, role: String(doc.role || "telecaller") },
  }).catch(() => undefined);

  const workspace = await resolveWorkspaceForUser(params.db, params.user);
  return {
    decision: "decline",
    inviteId: String(doc._id || ""),
    workspace,
  };
}

export async function removeTeamMember(
  ownerUid: string,
  memberIdOrEmail: string,
  options?: { actorUid?: string; ip?: string | null },
) {
  if (!isMongoConfigured()) return false;
  const col = await tryMongoCollection<Record<string, unknown>>(MEMBERSHIP_COLLECTION);
  if (!col) return false;
  const cleanTarget = memberIdOrEmail.trim();
  const cleanEmailTarget = canonicalEmail(cleanTarget);
  const now = new Date();
  const result = await col.updateOne(
    {
      ownerUid,
      $or: [
        { _id: cleanTarget as never },
        ...(cleanEmailTarget ? [{ memberEmail: cleanEmailTarget }] : []),
      ],
    },
    {
      $set: { status: "revoked", respondedAt: now, updatedAt: now },
      $unset: { inviteTokenHash: "" },
    },
  );
  invalidateCachePrefix("workspace:");
  const ok = result.modifiedCount > 0 || result.matchedCount > 0;
  if (ok) {
    void recordAuditEvent({
      actorUid: options?.actorUid || ownerUid,
      actorRole: "owner",
      action: "team.seat.revoked",
      targetType: "team_membership",
      targetId: cleanTarget,
      ip: options?.ip || "",
      status: "success",
      details: { ownerUid, target: cleanEmailTarget || cleanTarget },
    }).catch(() => undefined);
  }
  return ok;
}

export function isLeadAssignedToMember(
  lead: Record<string, unknown> | null | undefined,
  actorUid: string,
  actorEmail: string | null,
) {
  if (!lead) return false;
  if (lead.assignedToUid && lead.assignedToUid === actorUid) return true;
  if (actorEmail && lead.assignedToEmail && canonicalEmail(String(lead.assignedToEmail)) === actorEmail) {
    return true;
  }
  return false;
}

export class ForbiddenRoleError extends Error {
  status = 403;
  code = "FORBIDDEN_ROLE";
  constructor(message = "You do not have permission to perform this action.") {
    super(message);
  }
}

export function assertWorkspaceRole(
  workspace: WorkspaceContext | null | undefined,
  allowedRoles: TeamRole[],
  actionDescription = "perform this action",
) {
  if (!workspace || !allowedRoles.includes(workspace.role)) {
    throw new ForbiddenRoleError(
      `You do not have permission to ${actionDescription}.`,
    );
  }
}
