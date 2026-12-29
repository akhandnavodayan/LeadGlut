import type { DecodedIdToken } from "firebase-admin/auth";
import { adminServices } from "./firebase-admin";
import { canonicalEmail } from "./email-identity";
import { isMongoConfigured, tryMongoCollection } from "./mongo-client";
import { invalidateCachePrefix, getOrLoadCached } from "./ttl-cache";

type FirestoreDb = ReturnType<typeof adminServices>["db"];

export type TeamRole = "owner" | "manager" | "telecaller";

export type TeamMemberRecord = {
  id: string;
  ownerUid: string;
  memberEmail: string;
  memberUid?: string | null;
  name: string;
  role: "manager" | "telecaller";
  status: "active" | "revoked";
  invitedAt: string;
  updatedAt: string;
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

const MEMBERSHIP_COLLECTION = "team_memberships";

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

  return getOrLoadCached(`workspace:${user.uid}:${email}`, 20_000, async () => {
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
  });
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
    status: doc.status === "revoked" ? "revoked" : "active",
    invitedAt: doc.createdAt instanceof Date ? doc.createdAt.toISOString() : new Date().toISOString(),
    updatedAt: doc.updatedAt instanceof Date ? doc.updatedAt.toISOString() : new Date().toISOString(),
  }));
}

export async function upsertTeamMember(params: {
  ownerUid: string;
  ownerEmail: string | null;
  email: string;
  name?: string;
  role?: "telecaller" | "manager";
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

  const existingMembersCount = await col.countDocuments({
    ownerUid: params.ownerUid,
    status: "active",
  });
  const id = `${params.ownerUid}:${cleanEmail}`;
  const existingSelf = await col.findOne({ _id: id } as never);
  if (!existingSelf && existingMembersCount >= 15) {
    throw new Error("You can invite up to 15 active team seats per workspace.");
  }

  const now = new Date();
  const cleanName = typeof params.name === "string" && params.name.trim()
    ? params.name.trim().slice(0, 80)
    : cleanEmail.split("@")[0];
  const role = params.role === "manager" ? "manager" : "telecaller";

  // Check if this email already has a wallet/user profile uid
  const profilesCol = await tryMongoCollection<Record<string, unknown>>("wallet_accounts");
  const matchedUser = profilesCol
    ? await profilesCol.findOne({ canonicalEmail: cleanEmail }).catch(() => null)
    : null;
  const memberUid = matchedUser ? String(matchedUser.uid || matchedUser._id || "") : null;

  await col.updateOne(
    { _id: id } as never,
    {
      $set: {
        ownerUid: params.ownerUid,
        memberEmail: cleanEmail,
        memberUid: memberUid || existingSelf?.memberUid || null,
        name: cleanName,
        role,
        status: "active",
        updatedAt: now,
      },
      $setOnInsert: { createdAt: now },
    },
    { upsert: true },
  );

  invalidateCachePrefix("workspace:");
  return {
    id,
    ownerUid: params.ownerUid,
    memberEmail: cleanEmail,
    memberUid: memberUid || (existingSelf?.memberUid ? String(existingSelf.memberUid) : null),
    name: cleanName,
    role,
    status: "active" as const,
  };
}

export async function removeTeamMember(ownerUid: string, memberIdOrEmail: string) {
  if (!isMongoConfigured()) return false;
  const col = await tryMongoCollection<Record<string, unknown>>(MEMBERSHIP_COLLECTION);
  if (!col) return false;
  const cleanTarget = memberIdOrEmail.trim();
  const cleanEmailTarget = canonicalEmail(cleanTarget);
  const result = await col.updateOne(
    {
      ownerUid,
      $or: [
        { _id: cleanTarget as never },
        ...(cleanEmailTarget ? [{ memberEmail: cleanEmailTarget }] : []),
      ],
    },
    { $set: { status: "revoked", updatedAt: new Date() } },
  );
  invalidateCachePrefix("workspace:");
  return result.modifiedCount > 0 || result.matchedCount > 0;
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
    this.name = "ForbiddenRoleError";
  }
}

export function assertWorkspaceRole(
  workspace: WorkspaceContext | null | undefined,
  allowedRoles: readonly TeamRole[],
  action = "perform this action",
) {
  if (!workspace || !allowedRoles.includes(workspace.role)) {
    throw new ForbiddenRoleError(
      `Your role (${workspace?.role || "unknown"}) does not have permission to ${action}.`,
    );
  }
}
