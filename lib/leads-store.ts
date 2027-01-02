import { adminServices } from "./firebase-admin";
import {
  isFirestoreQuotaOpen,
  isQuotaExceededError,
  runFirestoreWithGuard,
} from "./api-errors";
import { isMongoConfigured, tryMongoCollection } from "./mongo-client";
import { executeMongoBulkWrites } from "./batch-write";
import { getOrLoadCached, invalidateCachePrefix } from "./ttl-cache";
import { loadMongoWalletAccount, syncWalletAccountToMongo } from "./wallet-mongo";
import { isAvailableLead, normalizePhoneToE164 } from "./wallet-ledger";
import { cleanLeadText } from "./lead-text";

type FirestoreDb = ReturnType<typeof adminServices>["db"];
type StoreRecord = Record<string, unknown>;

const ACTIVE_CONTACT_STATUSES = new Set(["queued", "running", "retrying", "sending"]);
const ACTIVE_FOLLOW_STATUSES = new Set(["queued", "running", "retrying"]);
const DAILY_INSTAGRAM_FOLLOW_LIMIT = 30;
const AVAILABLE_LEADS_CACHE_TTL_MS = 45_000;
const SAVED_LEADS_CACHE_TTL_MS = 30_000;

const AVAILABLE_LEAD_MONGO_PROJECTION = {
  _id: 1,
  id: 1,
  businessName: 1,
  name: 1,
  category: 1,
  status: 1,
  work: 1,
  city: 1,
  address: 1,
  phone: 1,
  updatedAt: 1,
  importedAt: 1,
  createdAt: 1,
  discoveredByJob: 1,
  importedBy: 1,
  isSold: 1,
  buyerUid: 1,
  purchasedBy: 1,
  buyerId: 1,
};

const SAVED_LEAD_MONGO_PROJECTION = {
  _id: 1,
  id: 1,
  leadId: 1,
  name: 1,
  businessName: 1,
  work: 1,
  location: 1,
  city: 1,
  address: 1,
  phone: 1,
  website: 1,
  email: 1,
  instagram: 1,
  category: 1,
  status: 1,
  contactedAt: 1,
  contactJobId: 1,
  contactStatus: 1,
  contactInProgress: 1,
  emailedAt: 1,
  emailStatus: 1,
  emailSender: 1,
  smsSentAt: 1,
  smsJobId: 1,
  smsStatus: 1,
  smsInProgress: 1,
  smsProvider: 1,
  smsError: 1,
  instagramFollowedAt: 1,
  instagramJobId: 1,
  instagramStatus: 1,
  instagramInProgress: 1,
  instagramTargetHandle: 1,
  instagramError: 1,
  crmStage: 1,
  crmNotes: 1,
  followUpAt: 1,
  lastCallOutcome: 1,
  lastCallAt: 1,
  callCount: 1,
  whatsappReplied: 1,
  whatsappRepliedAt: 1,
  lastReplyText: 1,
  lastReplyAt: 1,
  unreadReply: 1,
  isFavorite: 1,
  assignedToUid: 1,
  assignedToEmail: 1,
  assignedToName: 1,
  version: 1,
  updatedBy: 1,
  versionHistory: { $slice: -3 },
  purchasedAt: 1,
  soldAt: 1,
  updatedAt: 1,
  createdAt: 1,
  savedDeletedAt: 1,
  archivedFromSavedBy: 1,
};

const OWNED_LEAD_FALLBACK_PROJECTION = {
  _id: 1,
  id: 1,
  businessName: 1,
  name: 1,
  work: 1,
  city: 1,
  address: 1,
  phone: 1,
  website: 1,
  email: 1,
  instagram: 1,
  category: 1,
  status: 1,
  purchasedAt: 1,
  soldAt: 1,
  updatedAt: 1,
  createdAt: 1,
  savedDeletedAt: 1,
  archivedFromSavedBy: 1,
};

function applyMongoProjection<C extends object>(cursor: C, projection: Record<string, unknown>): C {
  const candidate = cursor as C & { project?: (spec: Record<string, unknown>) => C };
  return typeof candidate?.project === "function" ? candidate.project(projection) : cursor;
}

function pickPreferredSavedValue<T>(primary: T, fallback: T): T {
  return primary !== undefined && primary !== null && primary !== "" ? primary : fallback;
}

/**
 * Merges a MongoDB saved-lead record with a Firestore snapshot without letting a stale
 * Firestore `"queued"` status overwrite terminal delivery fields persisted by workers.
 */
function mergeOutreachSavedRecords(
  mongoDoc: StoreRecord | undefined,
  fsDoc: StoreRecord | undefined,
): StoreRecord {
  if (!mongoDoc) return { ...(fsDoc || {}) };
  if (!fsDoc) return { ...mongoDoc };

  const mongoUpdatedMs = toMillis(mongoDoc.updatedAt);
  const fsUpdatedMs = toMillis(fsDoc.updatedAt);
  const base = fsUpdatedMs > mongoUpdatedMs
    ? { ...mongoDoc, ...fsDoc }
    : { ...fsDoc, ...mongoDoc };

  const contactedAt = pickPreferredSavedValue(mongoDoc.contactedAt, fsDoc.contactedAt);
  if (contactedAt || mongoDoc.contactStatus === "sent" || fsDoc.contactStatus === "sent") {
    base.contactedAt = contactedAt || mongoDoc.updatedAt || fsDoc.updatedAt || new Date();
    base.contactStatus = "sent";
    base.contactInProgress = false;
  }

  const emailedAt = pickPreferredSavedValue(mongoDoc.emailedAt, fsDoc.emailedAt);
  if (emailedAt || mongoDoc.emailStatus === "sent" || fsDoc.emailStatus === "sent") {
    base.emailedAt = emailedAt || mongoDoc.updatedAt || fsDoc.updatedAt || new Date();
    base.emailStatus = "sent";
    base.emailSender = pickPreferredSavedValue(mongoDoc.emailSender, fsDoc.emailSender) ?? null;
  }

  const smsSentAt = pickPreferredSavedValue(mongoDoc.smsSentAt, fsDoc.smsSentAt);
  if (smsSentAt || mongoDoc.smsStatus === "sent" || fsDoc.smsStatus === "sent") {
    base.smsSentAt = smsSentAt || mongoDoc.updatedAt || fsDoc.updatedAt || new Date();
    base.smsStatus = "sent";
    base.smsInProgress = false;
    base.smsError = null;
    base.smsProvider = pickPreferredSavedValue(mongoDoc.smsProvider, fsDoc.smsProvider) ?? null;
  }

  const igFollowedAt = pickPreferredSavedValue(mongoDoc.instagramFollowedAt, fsDoc.instagramFollowedAt);
  if (
    igFollowedAt ||
    mongoDoc.instagramStatus === "followed" ||
    mongoDoc.instagramStatus === "requested" ||
    fsDoc.instagramStatus === "followed" ||
    fsDoc.instagramStatus === "requested"
  ) {
    base.instagramFollowedAt = igFollowedAt || mongoDoc.updatedAt || fsDoc.updatedAt || new Date();
    base.instagramStatus =
      mongoDoc.instagramStatus === "requested" || fsDoc.instagramStatus === "requested"
        ? "requested"
        : "followed";
    base.instagramInProgress = false;
    base.instagramError = null;
  }

  if (mongoDoc.whatsappReplied || fsDoc.whatsappReplied) {
    base.whatsappReplied = true;
    base.whatsappRepliedAt = pickPreferredSavedValue(mongoDoc.whatsappRepliedAt, fsDoc.whatsappRepliedAt);
    base.lastReplyText = pickPreferredSavedValue(mongoDoc.lastReplyText, fsDoc.lastReplyText) ?? null;
    base.lastReplyAt = pickPreferredSavedValue(mongoDoc.lastReplyAt, fsDoc.lastReplyAt);
  }

  return base;
}

function toMillis(value: unknown): number {
  if (!value) return 0;
  if (typeof value === "object") {
    const obj = value as { toMillis?: () => number; toDate?: () => Date; seconds?: number; _seconds?: number };
    if (typeof obj.toMillis === "function") return obj.toMillis();
    if (typeof obj.toDate === "function") return obj.toDate().getTime();
    if (typeof obj.seconds === "number") return obj.seconds * 1000;
    if (typeof obj._seconds === "number") return obj._seconds * 1000;
  }
  if (value instanceof Date) return value.getTime();
  if (typeof value === "string" || typeof value === "number") {
    const ms = new Date(value).getTime();
    return Number.isNaN(ms) ? 0 : ms;
  }
  return 0;
}

function toIsoOrNull(value: unknown): string | null {
  const ms = toMillis(value);
  return ms > 0 ? new Date(ms).toISOString() : null;
}

function cleanStoredPhone(primary: unknown, fallback?: unknown): string | null {
  for (const candidate of [primary, fallback]) {
    const direct = normalizePhoneToE164(candidate);
    if (direct) return direct;
    if (typeof candidate === "string") {
      const stripped = candidate.trim().replace(/^tel:/i, "").replace(/^phone\s*:/i, "").trim();
      const normalized = normalizePhoneToE164(stripped);
      if (normalized) return normalized;
    }
  }
  return null;
}

function normalizeAvailableLeadView(lead: StoreRecord) {
  return {
    id: String(lead.id || lead._id || ""),
    name: cleanLeadText(lead.businessName || lead.name || "Unnamed business") || "Unnamed business",
    phone: null,
    category: lead.category || null,
    status: lead.status || null,
    work: [lead.category, lead.status].filter(Boolean).join(" · ") || "Business lead",
    location: cleanLeadText(lead.city || lead.address || "India") || "India",
    website: null,
    email: null,
    instagram: null,
    contactedAt: null,
  };
}

function isAdminProvidedLead(lead: StoreRecord) {
  return !lead.discoveredByJob || Boolean(lead.importedBy);
}

export async function countAvailableLeadsCached(db: FirestoreDb, options: { fresh?: boolean } = {}) {
  if (options.fresh) {
    invalidateCachePrefix("leads:available:count");
  }
  return getOrLoadCached("leads:available:count", 20_000, async () => {
    if (isMongoConfigured()) {
      const leadsCol = await tryMongoCollection("leads");
      if (leadsCol) {
        const total = await leadsCol
          .countDocuments({
            isSold: { $ne: true },
            buyerUid: null,
            purchasedBy: null,
            buyerId: null,
            status: { $in: ["available", "imported", "scraped"] },
            $or: [
              { discoveredByJob: { $exists: false } },
              { discoveredByJob: null },
              { importedBy: { $exists: true, $ne: null } },
            ],
          })
          .catch(() => null);
        if (typeof total === "number") {
          return { total, source: "mongodb" as const };
        }
      }
    }
    const fallback = await listAvailableLeadsWithFallback(db, options);
    return { total: fallback.leads.length, source: fallback.source };
  }, { staleWhileErrorMs: 120_000 });
}

export async function listAvailableLeadsWithFallback(db: FirestoreDb, options: { fresh?: boolean } = {}) {
  if (options.fresh) {
    invalidateCachePrefix("leads:available");
  }
  return getOrLoadCached("leads:available", AVAILABLE_LEADS_CACHE_TTL_MS, async () => {
    let mongoDocs: Array<StoreRecord> = [];
    if (isMongoConfigured()) {
      const leadsCol = await tryMongoCollection("leads");
      if (leadsCol) {
        const cursor = applyMongoProjection(
          leadsCol.find({
            isSold: { $ne: true },
            buyerUid: null,
            purchasedBy: null,
            buyerId: null,
            status: { $in: ["available", "imported", "scraped"] },
            $or: [
              { discoveredByJob: { $exists: false } },
              { discoveredByJob: null },
              { importedBy: { $exists: true, $ne: null } },
            ],
          }),
          AVAILABLE_LEAD_MONGO_PROJECTION,
        );
        mongoDocs = await cursor
          .sort({ updatedAt: -1, importedAt: -1, createdAt: -1 })
          .limit(400)
          .toArray()
          .catch(() => []);
      }
    }

    if (mongoDocs.length > 0) {
      const leads = mongoDocs
        .map((doc) => ({ id: String(doc.id || doc._id), ...doc } as StoreRecord))
        .filter((lead) => isAvailableLead(lead) && isAdminProvidedLead(lead) && normalizePhoneToE164(lead.phone))
        .map(normalizeAvailableLeadView);
      return { leads, source: "mongodb", quotaDegraded: false };
    }

    if (isFirestoreQuotaOpen()) {
      return { leads: [], source: "degraded", quotaDegraded: true };
    }

    let quotaDegraded = false;
    try {
      const leadsCollection = db.collection("leads");
      const activeSnapshot = await runFirestoreWithGuard(
        () =>
          leadsCollection
            .where("status", "in", ["available", "imported", "scraped"])
            .limit(400)
            .get(),
        3500,
      );
      const legacySnapshot = activeSnapshot.size < 400
        ? await runFirestoreWithGuard(() => leadsCollection.limit(100).get(), 3500)
        : null;
      const candidateDocuments = new Map([
        ...activeSnapshot.docs.map((document) => [document.id, document] as const),
        ...(legacySnapshot?.docs.map((document) => [document.id, document] as const) || []),
      ]);
      const rawLeads = [...candidateDocuments.values()]
        .map((document) => ({ id: document.id, ...document.data() } as StoreRecord))
        .filter((lead) => isAvailableLead(lead) && isAdminProvidedLead(lead) && normalizePhoneToE164(lead.phone))
        .sort((a, b) => {
          const msA = Math.max(toMillis(a.updatedAt), toMillis(a.importedAt), toMillis(a.createdAt));
          const msB = Math.max(toMillis(b.updatedAt), toMillis(b.importedAt), toMillis(b.createdAt));
          return msB - msA;
        });

      if (rawLeads.length > 0 && isMongoConfigured()) {
        const leadsCol = await tryMongoCollection("leads");
        if (leadsCol) {
          void executeMongoBulkWrites(
            leadsCol as never,
            rawLeads.slice(0, 400).map((lead) => ({
              updateOne: {
                filter: { _id: lead.id },
                update: {
                  $set: {
                    ...lead,
                    updatedAt: new Date(toMillis(lead.updatedAt) || Date.now()),
                    createdAt: new Date(toMillis(lead.createdAt) || Date.now()),
                  },
                },
                upsert: true,
              },
            })),
            { batchSize: 100 },
          );
        }
      }

      return {
        leads: rawLeads.map(normalizeAvailableLeadView),
        source: "firestore",
        quotaDegraded: false,
      };
    } catch (error) {
      if (isQuotaExceededError(error) || (error && typeof error === "object" && "code" in error && error.code === "DEADLINE_EXCEEDED")) {
        quotaDegraded = true;
        return { leads: [], source: "degraded", quotaDegraded };
      }
      throw error;
    }
  }, { staleWhileErrorMs: 120_000 });
}

export async function reconcileSavedLeadPageJobs(
  db: FirestoreDb,
  uid: string,
  records: StoreRecord[],
  quotaDegraded = false,
) {
  if (!records.length) return records;

  // Reconcile pending/unfinalized Google Messages SMS jobs from MongoDB so UI status never stays stuck on queued
  const smsJobIdsToCheck = [...new Set(
    records
      .filter((record) => record.smsJobId && !record.smsSentAt && record.smsStatus !== "sent")
      .map((record) => String(record.smsJobId)),
  )];
  if (smsJobIdsToCheck.length > 0 && isMongoConfigured()) {
    const gmJobsCol = await tryMongoCollection<StoreRecord>("google_messages_jobs");
    if (gmJobsCol) {
      const gmJobs = await gmJobsCol
        .find({ _id: { $in: smsJobIdsToCheck.slice(0, 100) } as never, userId: uid })
        .toArray()
        .catch(() => []);
      const gmById = new Map<string, StoreRecord>();
      for (const job of gmJobs) {
        gmById.set(String(job._id || job.id || ""), job);
      }
      const repairedSmsWrites: Array<{ id: string; set: StoreRecord }> = [];
      for (const record of records) {
        if (!record.smsJobId) continue;
        const gmJob = gmById.get(String(record.smsJobId));
        if (!gmJob) continue;
        if (gmJob.status === "complete") {
          const resolvedSmsSentAt =
            toIsoOrNull(gmJob.sentAt || gmJob.finishedAt) || new Date().toISOString();
          record.smsStatus = "sent";
          record.smsInProgress = false;
          record.smsError = null;
          record.smsSentAt = resolvedSmsSentAt;
          record.smsProvider = "google_messages";
          repairedSmsWrites.push({
            id: String(record.id),
            set: {
              smsStatus: "sent",
              smsInProgress: false,
              smsError: null,
              smsSentAt: new Date(resolvedSmsSentAt),
              smsProvider: "google_messages",
              updatedAt: new Date(),
            },
          });
        } else if (gmJob.status === "failed") {
          record.smsStatus = "failed";
          record.smsInProgress = false;
          record.smsError = typeof gmJob.error === "string" ? gmJob.error : null;
        } else if (gmJob.status === "uncertain") {
          record.smsStatus = "uncertain";
          record.smsInProgress = false;
          record.smsError = typeof gmJob.error === "string" ? gmJob.error : null;
        } else if (ACTIVE_CONTACT_STATUSES.has(String(gmJob.status || ""))) {
          record.smsStatus = gmJob.status;
          record.smsInProgress = true;
        }
      }
      if (repairedSmsWrites.length > 0) {
        const savedCol = await tryMongoCollection("saved_leads");
        if (savedCol) {
          void savedCol.bulkWrite(
            repairedSmsWrites.map((item) => ({
              updateOne: {
                filter: { _id: `${uid}:${item.id}` } as never,
                update: { $set: item.set },
              },
            })),
            { ordered: false },
          ).catch(() => undefined);
        }
      }
    }
  }

  // Reconcile pending/unfinalized Instagram follow jobs from MongoDB so followed leads never stay stuck on retry/queued
  const mongoIgJobIdsToCheck = [...new Set(
    records
      .filter(
        (record) =>
          record.instagramJobId &&
          !record.instagramFollowedAt &&
          !["followed", "requested"].includes(String(record.instagramStatus || "")),
      )
      .map((record) => String(record.instagramJobId)),
  )];
  if (mongoIgJobIdsToCheck.length > 0 && isMongoConfigured()) {
    const igJobsCol = await tryMongoCollection<StoreRecord>("instagram_follow_jobs");
    if (igJobsCol) {
      const igJobs = await igJobsCol
        .find({ _id: { $in: mongoIgJobIdsToCheck.slice(0, 100) } as never, userId: uid })
        .toArray()
        .catch(() => []);
      const igById = new Map<string, StoreRecord>();
      for (const job of igJobs) {
        igById.set(String(job._id || job.id || ""), job);
      }
      const repairedIgWrites: Array<{ id: string; set: StoreRecord }> = [];
      for (const record of records) {
        if (!record.instagramJobId) continue;
        const igJob = igById.get(String(record.instagramJobId));
        if (!igJob) continue;
        if (igJob.status === "complete") {
          const resolvedFollowStatus = igJob.followState === "requested" ? "requested" : "followed";
          const resolvedFollowedAt =
            toIsoOrNull(igJob.followedAt || igJob.finishedAt) || new Date().toISOString();
          record.instagramStatus = resolvedFollowStatus;
          record.instagramInProgress = false;
          record.instagramFollowedAt = resolvedFollowedAt;
          record.instagramError = null;
          repairedIgWrites.push({
            id: String(record.id),
            set: {
              instagramStatus: resolvedFollowStatus,
              instagramInProgress: false,
              instagramFollowedAt: new Date(resolvedFollowedAt),
              instagramError: null,
              updatedAt: new Date(),
            },
          });
        } else if (igJob.status === "failed") {
          record.instagramStatus = "failed";
          record.instagramInProgress = false;
          record.instagramError = typeof igJob.error === "string" ? igJob.error : null;
        } else if (ACTIVE_FOLLOW_STATUSES.has(String(igJob.status || ""))) {
          record.instagramStatus = igJob.status;
          record.instagramInProgress = true;
        }
      }
      if (repairedIgWrites.length > 0) {
        const savedCol = await tryMongoCollection("saved_leads");
        if (savedCol) {
          void savedCol.bulkWrite(
            repairedIgWrites.map((item) => ({
              updateOne: {
                filter: { _id: `${uid}:${item.id}` } as never,
                update: { $set: item.set },
              },
            })),
            { ordered: false },
          ).catch(() => undefined);
        }
      }
    }
  }

  // Check MongoDB whatsapp_send_jobs first before touching Firestore for unresolved jobs
  const jobIdsToCheck = [...new Set(
    records
      .filter((record) => record.contactJobId && !record.contactedAt && record.contactStatus !== "sent")
      .map((record) => String(record.contactJobId)),
  )];
  const staleContactCutoffMs = Date.now() - 24 * 60 * 60 * 1000;
  const unresolvedWaJobIds: string[] = [];
  if (jobIdsToCheck.length > 0 && isMongoConfigured()) {
    const waJobsCol = await tryMongoCollection<StoreRecord>("whatsapp_send_jobs");
    if (waJobsCol) {
      const waJobs = await waJobsCol
        .find({ _id: { $in: jobIdsToCheck.slice(0, 100) } as never, userId: uid })
        .toArray()
        .catch(() => []);
      const waById = new Map<string, StoreRecord>();
      for (const job of waJobs) {
        waById.set(String(job._id || job.id || ""), job);
      }
      for (const record of records) {
        if (!record.contactJobId) continue;
        const job = waById.get(String(record.contactJobId));
        if (!job) {
          if (Number(record._sortMs || 0) < staleContactCutoffMs && record.contactInProgress) {
            record.contactInProgress = false;
          } else {
            unresolvedWaJobIds.push(String(record.contactJobId));
          }
          continue;
        }
        if (job.status === "sent") {
          record.contactStatus = "sent";
          record.contactInProgress = false;
          record.contactedAt = toIsoOrNull(job.sentAt || job.finishedAt) || new Date().toISOString();
        } else if (job.status === "failed") {
          record.contactStatus = "failed";
          record.contactInProgress = false;
          record.contactJobId = null;
        } else if (job.status === "uncertain") {
          record.contactStatus = "uncertain";
          record.contactInProgress = false;
        } else if (ACTIVE_CONTACT_STATUSES.has(String(job.status || ""))) {
          record.contactStatus = job.status;
          record.contactInProgress = true;
        }
      }
    }
  } else if (jobIdsToCheck.length > 0) {
    unresolvedWaJobIds.push(...jobIdsToCheck);
  }

  if (unresolvedWaJobIds.length > 0 && !isMongoConfigured() && !quotaDegraded && !isFirestoreQuotaOpen()) {
    const jobRefs = unresolvedWaJobIds.slice(0, 100).map((jobId) => db.collection("whatsapp_send_jobs").doc(jobId));
    const jobSnapshots = await runFirestoreWithGuard(() => db.getAll(...jobRefs), 2500).catch(() => []);
    const jobsById = new Map<string, StoreRecord>();
    for (const snap of jobSnapshots) {
      if (snap.exists && snap.get("userId") === uid) {
        jobsById.set(snap.id, snap.data() || {});
      }
    }
    for (const record of records) {
      if (!record.contactJobId) continue;
      const job = jobsById.get(String(record.contactJobId));
      if (!job) continue;
      if (job.status === "sent") {
        record.contactStatus = "sent";
        record.contactInProgress = false;
        record.contactedAt = toIsoOrNull(job.sentAt || job.finishedAt) || new Date().toISOString();
      } else if (job.status === "failed") {
        record.contactStatus = "failed";
        record.contactInProgress = false;
        record.contactJobId = null;
      } else if (job.status === "uncertain") {
        record.contactStatus = "uncertain";
        record.contactInProgress = false;
      } else if (ACTIVE_CONTACT_STATUSES.has(String(job.status || ""))) {
        record.contactStatus = job.status;
        record.contactInProgress = true;
      }
    }
  }

  const unresolvedFollowIds = [...new Set(
    records
      .filter((record) => record.instagramJobId && !record.instagramFollowedAt && record.instagramStatus !== "followed" && record.instagramStatus !== "requested")
      .map((record) => String(record.instagramJobId)),
  )];
  if (unresolvedFollowIds.length > 0 && !isMongoConfigured() && !quotaDegraded && !isFirestoreQuotaOpen()) {
    const igJobRefs = unresolvedFollowIds.slice(0, 100).map((jobId) => db.collection("instagram_follow_jobs").doc(jobId));
    const igJobSnapshots = await runFirestoreWithGuard(() => db.getAll(...igJobRefs), 2500).catch(() => []);
    const igJobsById = new Map<string, StoreRecord>();
    for (const snap of igJobSnapshots) {
      if (snap.exists && snap.get("userId") === uid) {
        igJobsById.set(snap.id, snap.data() || {});
      }
    }
    for (const record of records) {
      if (!record.instagramJobId) continue;
      const igJob = igJobsById.get(String(record.instagramJobId));
      if (!igJob) continue;
      if (igJob.status === "complete") {
        record.instagramStatus = igJob.followState === "requested" ? "requested" : "followed";
        record.instagramInProgress = false;
        record.instagramFollowedAt = toIsoOrNull(igJob.followedAt || igJob.finishedAt) || new Date().toISOString();
        record.instagramError = null;
      } else if (igJob.status === "failed") {
        record.instagramStatus = "failed";
        record.instagramInProgress = false;
        record.instagramError = igJob.error || null;
      } else if (ACTIVE_FOLLOW_STATUSES.has(String(igJob.status || ""))) {
        record.instagramStatus = igJob.status;
        record.instagramInProgress = true;
      }
    }
  }

  return records;
}

export async function listSavedLeadsWithFallback(
  db: FirestoreDb,
  uid: string,
  options: { fresh?: boolean; assignedToUid?: string | null; assignedToEmail?: string | null; reconcileJobs?: boolean } = {},
) {
  if (options.fresh) {
    invalidateCachePrefix(`leads:saved:${uid}`);
  }
  const baseResult = await getOrLoadCached(`leads:saved:${uid}`, SAVED_LEADS_CACHE_TTL_MS, async () => {
    const savedById = new Map<string, StoreRecord>();
    const ownedById = new Map<string, StoreRecord>();
    let mongoHasSaved = false;
    let mongoAccount: Record<string, unknown> | null = null;

    if (isMongoConfigured()) {
      const [savedCol, leadsCol, loadedAccount] = await Promise.all([
        tryMongoCollection("saved_leads"),
        tryMongoCollection("leads"),
        loadMongoWalletAccount(uid).catch(() => null),
      ]);
      mongoAccount = loadedAccount as Record<string, unknown> | null;
      if (savedCol) {
        const savedCursor = applyMongoProjection(
          savedCol.find({ userId: uid }),
          SAVED_LEAD_MONGO_PROJECTION,
        );
        const docs = await savedCursor.sort({ purchasedAt: -1 }).limit(2500).toArray().catch(() => []);
        if (docs.length > 0) mongoHasSaved = true;
        for (const doc of docs) {
          const leadId = String(doc.leadId || doc.id || "").trim();
          if (leadId) savedById.set(leadId, { ...doc, id: leadId });
        }
      }
      // Once saved_leads is populated and backfilled (savedLeadsSyncedAt), skip dual-scanning the legacy leads pool on every read.
      if (leadsCol && (!mongoHasSaved || !mongoAccount?.savedLeadsSyncedAt)) {
        const ownedCursor = applyMongoProjection(
          leadsCol.find({ $or: [{ buyerUid: uid }, { purchasedBy: uid }, { buyerId: uid }] }),
          OWNED_LEAD_FALLBACK_PROJECTION,
        );
        const docs = await ownedCursor
          .limit(500)
          .toArray()
          .catch(() => []);
        for (const doc of docs) {
          const leadId = String(doc.id || doc._id || "").trim();
          if (leadId) ownedById.set(leadId, { ...doc, id: leadId });
        }
        if (mongoHasSaved && ownedById.size === 0 && !mongoAccount?.savedLeadsSyncedAt) {
          void syncWalletAccountToMongo(uid, { savedLeadsSyncedAt: new Date() }).catch(() => false);
        }
      }
    }

    let quotaDegraded = isFirestoreQuotaOpen();
    let shouldQueryFirestore = false;
    if (!quotaDegraded) {
      if (!isMongoConfigured()) {
        shouldQueryFirestore = true;
      } else if (!mongoHasSaved && !mongoAccount?.savedLeadsSyncedAt && ownedById.size === 0) {
        // First-time cold load before Mongo sync stamp exists
        shouldQueryFirestore = true;
      }
    }
    let _userRef: ReturnType<FirestoreDb["collection"]> extends { doc: (id: string) => infer R } ? R : never;
    const getUserRef = () => (_userRef ??= db.collection("users").doc(uid));

    if (shouldQueryFirestore) {
      const leadsCollection = db.collection("leads");
      const savedCollection = getUserRef().collection("savedLeads");
      try {
        const [savedSnapshot, buyerUidSnapshot, purchasedBySnapshot, buyerIdSnapshot] = await runFirestoreWithGuard(
          () =>
            Promise.all([
              savedCollection.limit(500).get(),
              leadsCollection.where("buyerUid", "==", uid).limit(500).get(),
              leadsCollection.where("purchasedBy", "==", uid).limit(500).get(),
              leadsCollection.where("buyerId", "==", uid).limit(500).get(),
            ]),
          3500,
        );

        for (const snap of [buyerUidSnapshot, purchasedBySnapshot, buyerIdSnapshot]) {
          for (const doc of snap.docs) {
            ownedById.set(doc.id, { id: doc.id, ...doc.data(), ...(ownedById.get(doc.id) || {}) });
          }
        }
        for (const doc of savedSnapshot.docs) {
          savedById.set(
            doc.id,
            mergeOutreachSavedRecords(savedById.get(doc.id), { id: doc.id, ...doc.data() }),
          );
        }
        if (isMongoConfigured()) {
          void syncWalletAccountToMongo(uid, { savedLeadsSyncedAt: new Date() }).catch(() => false);
        }
      } catch (error) {
        if (isQuotaExceededError(error) || (error && typeof error === "object" && "code" in error && error.code === "DEADLINE_EXCEEDED")) {
          quotaDegraded = true;
        } else {
          throw error;
        }
      }
    }

    const allIds = new Set([...savedById.keys(), ...ownedById.keys()]);
    const records: Array<StoreRecord & { _sortMs: number }> = [];
    const mongoSavedBackfill: Array<{ id: string; data: StoreRecord & { _sortMs?: number } }> = [];
    let backfillBatch: ReturnType<FirestoreDb["batch"]> | null = null;
    let backfillCount = 0;

    for (const id of allIds) {
      const saved = savedById.get(id);
      const owned = ownedById.get(id);
      if (!saved && (owned?.savedDeletedAt || owned?.archivedFromSavedBy === uid)) continue;
      if (saved?.savedDeletedAt) continue;
      const purchasedAt = saved?.purchasedAt || saved?.soldAt || owned?.purchasedAt || owned?.soldAt || null;
      const isPurchasedRecord = Boolean(purchasedAt || owned || saved?.status === "purchased");
      if (!isPurchasedRecord) continue;

      const phone = cleanStoredPhone(saved?.phone, owned?.phone);
      const name = cleanLeadText(saved?.name || saved?.businessName || owned?.businessName || owned?.name || "Unnamed business") || "Unnamed business";
      const work = saved?.work || [saved?.category || owned?.category, owned?.work].filter(Boolean).join(" · ") || "Business lead";
      const location = cleanLeadText(saved?.location || saved?.city || owned?.city || owned?.address || "India") || "India";
      const website = saved?.website || owned?.website || null;
      const email = saved?.email || owned?.email || null;
      const instagram = saved?.instagram || owned?.instagram || null;
      const category = saved?.category || owned?.category || null;
      const status = saved?.status || owned?.status || "purchased";

      if (owned && (!saved || !saved.purchasedAt || (phone && saved.phone !== phone)) && !quotaDegraded) {
        if (backfillCount < 450 && typeof db?.batch === "function") {
          if (!backfillBatch) backfillBatch = db.batch();
          backfillBatch.set(getUserRef().collection("savedLeads").doc(id), {
            id,
            name,
            phone,
            work,
            location,
            website,
            email,
            instagram,
            category,
            status: "purchased",
            purchasedAt: purchasedAt || owned.updatedAt || owned.createdAt || new Date(),
          }, { merge: true });
          backfillCount += 1;
        }
      }

      const sortMs = Math.max(
        toMillis(purchasedAt),
        toMillis(saved?.updatedAt),
        toMillis(saved?.createdAt),
        toMillis(owned?.updatedAt),
        toMillis(owned?.createdAt),
      );

      const contactedAt = toIsoOrNull(saved?.contactedAt);
      const contactStatus = contactedAt ? "sent" : (saved?.contactStatus || null);
      const emailedAt = toIsoOrNull(saved?.emailedAt);
      const emailStatus = emailedAt ? "sent" : (saved?.emailStatus || null);
      const smsSentAt = toIsoOrNull(saved?.smsSentAt);
      const smsStatus = smsSentAt ? "sent" : (saved?.smsStatus || null);
      const instagramFollowedAt = toIsoOrNull(saved?.instagramFollowedAt);
      const instagramStatus = instagramFollowedAt && saved?.instagramStatus !== "requested"
        ? "followed"
        : (saved?.instagramStatus || null);

      const record = {
        id,
        name,
        phone,
        work,
        location,
        website,
        email,
        instagram,
        category,
        status,
        contactedAt,
        contactJobId: saved?.contactJobId || null,
        contactStatus,
        contactInProgress: Boolean(!contactedAt && contactStatus !== "sent" && saved?.contactInProgress === true),
        emailedAt,
        emailStatus,
        emailSender: saved?.emailSender || null,
        smsSentAt,
        smsJobId: saved?.smsJobId || null,
        smsStatus,
        smsInProgress: Boolean(!smsSentAt && smsStatus !== "sent" && saved?.smsInProgress === true),
        smsProvider: saved?.smsProvider || null,
        smsError: smsSentAt || smsStatus === "sent" ? null : (saved?.smsError || null),
        instagramFollowedAt,
        instagramJobId: saved?.instagramJobId || null,
        instagramStatus,
        instagramInProgress: Boolean(!instagramFollowedAt && !["followed", "requested"].includes(String(instagramStatus || "")) && saved?.instagramInProgress === true),
        instagramTargetHandle: saved?.instagramTargetHandle || null,
        instagramError: saved?.instagramError || null,
        crmStage: typeof saved?.crmStage === "string" && saved.crmStage ? saved.crmStage : (saved?.whatsappReplied ? "replied" : (contactedAt || smsSentAt || emailedAt ? "contacted" : "new")),
        crmNotes: typeof saved?.crmNotes === "string" ? saved.crmNotes : "",
        followUpAt: toIsoOrNull(saved?.followUpAt),
        lastCallOutcome: typeof saved?.lastCallOutcome === "string" ? saved.lastCallOutcome : null,
        lastCallAt: toIsoOrNull(saved?.lastCallAt),
        callCount: Number(saved?.callCount ?? 0) || 0,
        whatsappReplied: Boolean(saved?.whatsappReplied),
        whatsappRepliedAt: toIsoOrNull(saved?.whatsappRepliedAt),
        lastReplyText: typeof saved?.lastReplyText === "string" ? saved.lastReplyText : null,
        lastReplyAt: toIsoOrNull(saved?.lastReplyAt),
        unreadReply: Boolean(saved?.unreadReply),
        isFavorite: Boolean(saved?.isFavorite),
        assignedToUid: typeof saved?.assignedToUid === "string" ? saved.assignedToUid : null,
        assignedToEmail: typeof saved?.assignedToEmail === "string" ? saved.assignedToEmail : null,
        assignedToName: typeof saved?.assignedToName === "string" ? saved.assignedToName : null,
        version: typeof saved?.version === "number" ? saved.version : 0,
        updatedBy: typeof saved?.updatedBy === "string" ? saved.updatedBy : null,
        versionHistory: Array.isArray(saved?.versionHistory) ? saved.versionHistory : [],
        purchasedAt: toIsoOrNull(purchasedAt),
        _sortMs: sortMs,
      };
      records.push(record);
      if (shouldQueryFirestore || !savedById.has(id)) {
        mongoSavedBackfill.push({
          id,
          data: {
            ...record,
            userId: uid,
            leadId: id,
            purchasedAt: purchasedAt ? new Date(toMillis(purchasedAt) || Date.now()) : new Date(sortMs || Date.now()),
            updatedAt: new Date(),
          },
        });
      }
    }

    if (backfillBatch && backfillCount > 0 && !quotaDegraded && !isFirestoreQuotaOpen()) {
      void runFirestoreWithGuard(() => backfillBatch!.commit(), 3000).catch(() => undefined);
    }

    if (mongoSavedBackfill.length > 0 && isMongoConfigured()) {
      const savedCol = await tryMongoCollection("saved_leads");
      if (savedCol) {
        const byId = new Map(records.map((r) => [String(r.id), r]));
        void executeMongoBulkWrites(
          savedCol as never,
          mongoSavedBackfill.map(({ id, data }) => {
            const latest = byId.get(id) || data;
            const cleanData = { ...data, ...latest };
            delete cleanData._sortMs;
            return {
              updateOne: {
                filter: { _id: `${uid}:${id}` },
                update: { $set: cleanData, $setOnInsert: { createdAt: new Date() } },
                upsert: true,
              },
            };
          }),
          { batchSize: 100 },
        );
      }
    }

    if (options.reconcileJobs !== false) {
      await reconcileSavedLeadPageJobs(db, uid, records, quotaDegraded);
    }

    const day = new Date().toISOString().slice(0, 10);
    if (!mongoAccount && isMongoConfigured()) {
      mongoAccount = await loadMongoWalletAccount(uid).catch(() => null) as Record<string, unknown> | null;
    }
    const userSnap =
      (isMongoConfigured() && mongoAccount) || quotaDegraded || isFirestoreQuotaOpen()
        ? null
        : await runFirestoreWithGuard(() => getUserRef().get(), 2500).catch(() => null);
    const userData = (userSnap?.data() || mongoAccount || {}) as Record<string, unknown>;
    const usedToday = userData.instagramFollowDay === day ? Number(userData.instagramFollowCount ?? 0) : 0;
    const queuedFollowCount = records.filter(
      (record) => ACTIVE_FOLLOW_STATUSES.has(String(record.instagramStatus || "")) || record.instagramInProgress,
    ).length;

    records.sort((a, b) => b._sortMs - a._sortMs);
    return {
      leads: records.map((record) => {
        const cleanLead: StoreRecord & { _sortMs?: number } = { ...record };
        delete cleanLead._sortMs;
        return cleanLead;
      }),
      quotaDegraded,
      instagramQuota: {
        usedToday,
        dailyLimit: DAILY_INSTAGRAM_FOLLOW_LIMIT,
        remainingToday: Math.max(0, DAILY_INSTAGRAM_FOLLOW_LIMIT - usedToday),
        queuedCount: queuedFollowCount,
        nextFollowAt: toIsoOrNull(userData.nextInstagramFollowAt),
      },
    };
  }, { staleWhileErrorMs: 120_000 });

  if (!options.assignedToUid && !options.assignedToEmail) {
    return baseResult;
  }

  const targetEmail = options.assignedToEmail?.trim().toLowerCase() || "";
  return {
    ...baseResult,
    leads: baseResult.leads.filter((lead) => {
      const matchUid = options.assignedToUid && lead.assignedToUid === options.assignedToUid;
      const matchEmail =
        targetEmail &&
        typeof lead.assignedToEmail === "string" &&
        lead.assignedToEmail.trim().toLowerCase() === targetEmail;
      return Boolean(matchUid || matchEmail);
    }),
  };
}

export async function importAdminLeadsToStores(
  db: FirestoreDb,
  rawLeads: Array<Record<string, unknown>>,
  adminEmail: string | null | undefined,
  now = new Date(),
) {
  const candidates = rawLeads
    .filter((lead) => lead && typeof lead === "object")
    .slice(0, 500);
  if (!candidates.length) {
    throw new Error("Add at least one lead to import.");
  }

  const batch = db.batch();
  const normalizedDocs: Array<{ id: string; payload: Record<string, unknown> }> = [];
  let skippedCount = 0;

  for (const source of candidates) {
    const businessName = String(source.businessName || source.name || "").trim().slice(0, 500);
    const normalizedPhone = normalizePhoneToE164(source.phone);
    if (!businessName || !normalizedPhone) {
      skippedCount += 1;
      continue;
    }

    const ref = db.collection("leads").doc();
    const rawStatus = String(source.status || "").trim().slice(0, 100).toLowerCase();
    const status = rawStatus === "imported" || rawStatus === "available" ? rawStatus : "available";
    const imported = Object.fromEntries(
      ["address", "city", "category", "website", "email", "instagram"]
        .filter((key) => source[key] !== undefined && String(source[key] || "").trim() !== "")
        .map((key) => [key, String(source[key] || "").trim().slice(0, 500)]),
    );
    const payload: Record<string, unknown> = {
      ...imported,
      id: ref.id,
      businessName,
      name: businessName,
      phone: normalizedPhone,
      status,
      buyerUid: null,
      purchasedBy: null,
      buyerId: null,
      isSold: false,
      price: 1,
      pricePaise: 100,
      source: String(source.source || "").trim().slice(0, 100) || "admin",
      createdAt: now,
      updatedAt: now,
      importedAt: now,
      importedBy: adminEmail || "admin",
    };

    batch.set(ref, payload);
    normalizedDocs.push({ id: ref.id, payload });
  }

  if (!normalizedDocs.length) {
    throw new Error("No valid leads with business name and valid Indian mobile (+91) phone number were found.");
  }

  let savedInMongo = false;
  if (isMongoConfigured()) {
    const leadsCol = await tryMongoCollection("leads");
    if (leadsCol) {
      const bulkSummary = await executeMongoBulkWrites(
        leadsCol as never,
        normalizedDocs.map(({ id, payload }) => ({
          updateOne: {
            filter: { _id: id },
            update: { $set: payload },
            upsert: true,
          },
        })),
        { batchSize: 100 },
      );
      savedInMongo = bulkSummary.succeededCount > 0;
    }
  }

  let savedInFirestore = false;
  let quotaDegraded = false;
  try {
    await batch.commit();
    savedInFirestore = true;
  } catch (error) {
    if (savedInMongo && isQuotaExceededError(error)) {
      quotaDegraded = true;
    } else {
      throw error;
    }
  }

  invalidateCachePrefix("leads:");
  invalidateCachePrefix("admin:");

  return {
    imported: normalizedDocs.length,
    skipped: skippedCount,
    savedInMongo,
    savedInFirestore,
    quotaDegraded,
  };
}

/**
 * Removes purchased leads from the buyer's Saved leads view across MongoDB and Firestore
 * while preserving underlying marketplace sold flags (`isSold`) and audit integrity.
 */
export async function deleteSavedLeadsWithFallback(
  db: FirestoreDb,
  uid: string,
  leadIds: string[],
  now = new Date(),
) {
  const uniqueIds = [...new Set(leadIds.map((id) => id.trim()).filter(Boolean))];
  if (!uniqueIds.length) {
    return { deletedIds: [] as string[], deletedCount: 0, quotaDegraded: false };
  }

  const ownedIdSet = new Set<string>();
  const savedKeys = uniqueIds.map((id) => `${uid}:${id}`);

  if (isMongoConfigured()) {
    const [savedCol, leadsCol] = await Promise.all([
      tryMongoCollection<StoreRecord>("saved_leads"),
      tryMongoCollection<StoreRecord>("leads"),
    ]);
    const [savedMatches, leadMatches] = await Promise.all([
      savedCol ? savedCol.find({ _id: { $in: savedKeys } as never, userId: uid }).toArray().catch(() => []) : Promise.resolve([]),
      leadsCol
        ? leadsCol
            .find({
              _id: { $in: uniqueIds } as never,
              $or: [{ buyerUid: uid }, { purchasedBy: uid }, { buyerId: uid }],
            })
            .toArray()
            .catch(() => [])
        : Promise.resolve([]),
    ]);
    for (const doc of savedMatches) {
      const id = String(doc.leadId || doc.id || "").trim();
      if (id) ownedIdSet.add(id);
    }
    for (const doc of leadMatches) {
      const id = String(doc.id || doc._id || "").trim();
      if (id && !doc.savedDeletedAt && doc.archivedFromSavedBy !== uid) {
        ownedIdSet.add(id);
      }
    }
  }

  // Fallback ownership check against Firestore when MongoDB did not find some IDs
  const missingIds = uniqueIds.filter((id) => !ownedIdSet.has(id));
  if (missingIds.length > 0 && !isFirestoreQuotaOpen()) {
    try {
      const userRef = db.collection("users").doc(uid);
      const leadsColRef = db.collection("leads");
      for (let i = 0; i < missingIds.length; i += 100) {
        const chunk = missingIds.slice(i, i + 100);
        const refs = chunk.map((id) => userRef.collection("savedLeads").doc(id));
        const leadRefs = chunk.map((id) => leadsColRef.doc(id));
        const [savedSnaps, leadSnaps] = await runFirestoreWithGuard(
          () => Promise.all([db.getAll(...refs), db.getAll(...leadRefs)]),
          3000,
        );
        for (const snap of savedSnaps) {
          if (snap.exists && !snap.get("savedDeletedAt")) ownedIdSet.add(snap.id);
        }
        for (const snap of leadSnaps) {
          if (!snap.exists) continue;
          const data = snap.data() || {};
          const isBuyer = data.buyerUid === uid || data.purchasedBy === uid || data.buyerId === uid;
          if (isBuyer && !data.savedDeletedAt && data.archivedFromSavedBy !== uid) {
            ownedIdSet.add(snap.id);
          }
        }
      }
    } catch (error) {
      if (!isQuotaExceededError(error)) throw error;
    }
  }

  const deletedIds = uniqueIds.filter((id) => ownedIdSet.has(id));
  if (!deletedIds.length) {
    return { deletedIds: [] as string[], deletedCount: 0, quotaDegraded: false };
  }

  if (isMongoConfigured()) {
    const [savedCol, trashCol, leadsCol, waJobsCol, gmJobsCol, igJobsCol, seqCol] = await Promise.all([
      tryMongoCollection("saved_leads"),
      tryMongoCollection("saved_leads_trash"),
      tryMongoCollection("leads"),
      tryMongoCollection("whatsapp_send_jobs"),
      tryMongoCollection("google_messages_jobs"),
      tryMongoCollection("instagram_follow_jobs"),
      tryMongoCollection("outreach_sequences"),
    ]);
    if (savedCol && trashCol) {
      const existingDocs = await savedCol
        .find({ _id: { $in: deletedIds.map((id) => `${uid}:${id}`) } as never, userId: uid })
        .toArray()
        .catch(() => []);
      if (existingDocs.length > 0) {
        const expiresAt = new Date(now.getTime() + 24 * 60 * 60 * 1000);
        await trashCol.bulkWrite(
          existingDocs.map((doc) => ({
            updateOne: {
              filter: { _id: doc._id } as never,
              update: {
                $set: {
                  ...doc,
                  userId: uid,
                  leadId: String(doc.leadId || doc.id || ""),
                  deletedAt: now,
                  expiresAt,
                },
              },
              upsert: true,
            },
          })),
          { ordered: false },
        ).catch(() => undefined);
      }
    }
    await Promise.all([
      savedCol
        ? savedCol.deleteMany({ _id: { $in: deletedIds.map((id) => `${uid}:${id}`) } as never, userId: uid }).catch(() => undefined)
        : Promise.resolve(),
      leadsCol
        ? leadsCol
            .updateMany(
              {
                _id: { $in: deletedIds } as never,
                $or: [{ buyerUid: uid }, { purchasedBy: uid }, { buyerId: uid }],
              },
              { $set: { savedDeletedAt: now, archivedFromSavedBy: uid, updatedAt: now } },
            )
            .catch(() => undefined)
        : Promise.resolve(),
      waJobsCol
        ? waJobsCol
            .updateMany(
              { userId: uid, leadId: { $in: deletedIds }, status: "queued" },
              { $set: { status: "cancelled", error: "Lead deleted by user.", finishedAt: now, updatedAt: now } },
            )
            .catch(() => undefined)
        : Promise.resolve(),
      gmJobsCol
        ? gmJobsCol
            .updateMany(
              { userId: uid, leadId: { $in: deletedIds }, status: "queued" },
              { $set: { status: "cancelled", error: "Lead deleted by user.", finishedAt: now, updatedAt: now } },
            )
            .catch(() => undefined)
        : Promise.resolve(),
      igJobsCol
        ? igJobsCol
            .updateMany(
              { userId: uid, leadId: { $in: deletedIds }, status: "queued" },
              { $set: { status: "cancelled", error: "Lead deleted by user.", finishedAt: now, updatedAt: now } },
            )
            .catch(() => undefined)
        : Promise.resolve(),
      seqCol
        ? seqCol
            .updateMany(
              { userId: uid, leadId: { $in: deletedIds }, status: "active" },
              { $set: { status: "cancelled", stoppedReason: "lead_deleted", updatedAt: now } },
            )
            .catch(() => undefined)
        : Promise.resolve(),
    ]);
  }

  let quotaDegraded = false;
  if (!isFirestoreQuotaOpen()) {
    try {
      const userRef = db.collection("users").doc(uid);
      const leadsColRef = db.collection("leads");
      for (let i = 0; i < deletedIds.length; i += 200) {
        const chunk = deletedIds.slice(i, i + 200);
        const batch = db.batch();
        for (const id of chunk) {
          batch.delete(userRef.collection("savedLeads").doc(id));
          batch.set(
            leadsColRef.doc(id),
            { savedDeletedAt: now, archivedFromSavedBy: uid, updatedAt: now },
            { merge: true },
          );
        }
        await runFirestoreWithGuard(() => batch.commit(), 3000);
      }
    } catch (error) {
      if (isQuotaExceededError(error)) {
        quotaDegraded = true;
      } else {
        throw error;
      }
    }
  }

  invalidateCachePrefix(`leads:saved:${uid}`);
  void import("./realtime-bus")
    .then(({ publishWorkspaceEvent }) =>
      publishWorkspaceEvent(uid, "leads_updated", {
        action: "leads_deleted",
        leadIds: deletedIds,
      }),
    )
    .catch(() => undefined);
  return { deletedIds, deletedCount: deletedIds.length, quotaDegraded };
}

export async function updateSavedLeadsCrmWithFallback(
  db: FirestoreDb,
  uid: string,
  params: {
    leadIds: string[];
    crmStage?: string;
    crmNotes?: string;
    followUpAt?: string | null;
    lastCallOutcome?: string | null;
    logCall?: boolean;
    markReplyRead?: boolean;
    isFavorite?: boolean;
    expectedVersion?: number;
    actorLabel?: string | null;
    assignedToUid?: string | null;
    assignedToEmail?: string | null;
    assignedToName?: string | null;
    restrictToActor?: { actorUid: string; actorEmail: string | null } | null;
  },
  now = new Date(),
) {
  const uniqueIds = [...new Set(params.leadIds.map((id) => id.trim()).filter(Boolean))].slice(0, 200);
  if (!uniqueIds.length) {
    return {
      updatedIds: [] as string[],
      updatedCount: 0,
      quotaDegraded: false,
      conflict: false as const,
    };
  }

  const savedResult = await listSavedLeadsWithFallback(db, uid, {
    fresh: true,
    ...(params.restrictToActor
      ? {
          assignedToUid: params.restrictToActor.actorUid,
          assignedToEmail: params.restrictToActor.actorEmail,
        }
      : {}),
  });
  const ownedMap = new Map(savedResult.leads.map((lead) => [String(lead.id), lead]));
  const targetIds = uniqueIds.filter((id) => ownedMap.has(id));
  if (!targetIds.length) {
    return {
      updatedIds: [] as string[],
      updatedCount: 0,
      quotaDegraded: false,
      conflict: false as const,
    };
  }

  const updateFields: Record<string, unknown> = {
    updatedAt: now,
    ...(params.actorLabel ? { updatedBy: String(params.actorLabel).slice(0, 120) } : {}),
  };
  if (params.crmStage !== undefined) {
    updateFields.crmStage = params.crmStage;
  }
  if (params.crmNotes !== undefined) {
    updateFields.crmNotes = params.crmNotes;
  }
  if (params.followUpAt !== undefined) {
    updateFields.followUpAt = params.followUpAt ? new Date(params.followUpAt) : null;
  }
  if (params.lastCallOutcome !== undefined) {
    updateFields.lastCallOutcome = params.lastCallOutcome;
    updateFields.lastCallAt = now;
  }
  if (params.markReplyRead) {
    updateFields.unreadReply = false;
  }
  if (typeof params.isFavorite === "boolean") {
    updateFields.isFavorite = params.isFavorite;
  }
  if (params.assignedToUid !== undefined) {
    updateFields.assignedToUid = params.assignedToUid;
  }
  if (params.assignedToEmail !== undefined) {
    updateFields.assignedToEmail = params.assignedToEmail;
  }
  if (params.assignedToName !== undefined) {
    updateFields.assignedToName = params.assignedToName;
  }

  // Single-lead optimistic concurrency version check (`expectedVersion`) + version history entry
  if (typeof params.expectedVersion === "number" && targetIds.length === 1) {
    const existing = ownedMap.get(targetIds[0]);
    const currentVersion = Number(existing?.version ?? 0);
    if (currentVersion !== params.expectedVersion) {
      return {
        updatedIds: [] as string[],
        updatedCount: 0,
        quotaDegraded: false,
        conflict: true as const,
        currentRecord: {
          id: targetIds[0],
          version: currentVersion,
          crmStage: existing?.crmStage ?? "new",
          crmNotes: existing?.crmNotes ?? "",
          followUpAt: existing?.followUpAt ?? null,
          updatedBy: existing?.updatedBy ?? null,
          versionHistory: Array.isArray(existing?.versionHistory) ? existing.versionHistory : [],
        },
      };
    }
  }

  let newVersion: number | undefined;
  let updatedHistory: Array<Record<string, unknown>> | undefined;

  if (targetIds.length === 1) {
    const existing = ownedMap.get(targetIds[0]);
    const currentVersion = Number(existing?.version ?? 0);
    newVersion = currentVersion + 1;
    const prevHistory = Array.isArray(existing?.versionHistory)
      ? (existing.versionHistory as Array<Record<string, unknown>>)
      : [];
    const snapshot = {
      version: newVersion,
      editedAt: now.toISOString(),
      editedBy: String(params.actorLabel || "Workspace user").slice(0, 120),
      crmStage: params.crmStage !== undefined ? params.crmStage : existing?.crmStage ?? "new",
      crmNotes: params.crmNotes !== undefined ? params.crmNotes : existing?.crmNotes ?? "",
      followUpAt: params.followUpAt !== undefined ? params.followUpAt : existing?.followUpAt ?? null,
    };
    updatedHistory = [...prevHistory, snapshot].slice(-10);
  }

  if (isMongoConfigured()) {
    const [savedCol, seqCol] = await Promise.all([
      tryMongoCollection("saved_leads"),
      tryMongoCollection("outreach_sequences"),
    ]);
    if (savedCol) {
      if (typeof params.expectedVersion === "number" && targetIds.length === 1 && newVersion !== undefined) {
        const id = targetIds[0];
        const expected = params.expectedVersion;
        const casFilter = {
          _id: `${uid}:${id}`,
          $or: [
            { version: expected },
            ...(expected === 0 ? [{ version: { $exists: false } }] : []),
          ],
        };
        const casRes = await savedCol
          .updateOne(
            casFilter as never,
            {
              $set: {
                userId: uid,
                leadId: id,
                id,
                ...updateFields,
                version: newVersion,
                ...(updatedHistory ? { versionHistory: updatedHistory } : {}),
              },
              ...(params.logCall ? { $inc: { callCount: 1 } } : {}),
              $setOnInsert: { createdAt: now },
            },
            { upsert: false },
          )
          .catch(() => ({ matchedCount: 1 }));
        if (Number(casRes?.matchedCount ?? 0) === 0) {
          const latestDoc = await savedCol.findOne({ _id: `${uid}:${id}` } as never).catch(() => null);
          if (latestDoc) {
            return {
              updatedIds: [] as string[],
              updatedCount: 0,
              quotaDegraded: false,
              conflict: true as const,
              currentRecord: {
                id,
                version: Number(latestDoc.version ?? 0),
                crmStage: latestDoc.crmStage ?? "new",
                crmNotes: latestDoc.crmNotes ?? "",
                followUpAt: latestDoc.followUpAt ?? null,
                updatedBy: latestDoc.updatedBy ?? null,
                versionHistory: Array.isArray(latestDoc.versionHistory) ? latestDoc.versionHistory : [],
              },
            };
          }
        }
      } else {
        await savedCol.bulkWrite(
          targetIds.map((id) => {
            const currentVer = Number(ownedMap.get(id)?.version ?? 0);
            return {
              updateOne: {
                filter: { _id: `${uid}:${id}` } as never,
                update: {
                  $set: {
                    userId: uid,
                    leadId: id,
                    id,
                    ...updateFields,
                    version: currentVer + 1,
                    ...(targetIds.length === 1 && updatedHistory ? { versionHistory: updatedHistory } : {}),
                  },
                  ...(params.logCall ? { $inc: { callCount: 1 } } : {}),
                  $setOnInsert: { createdAt: now },
                },
                upsert: true,
              },
            };
          }),
          { ordered: false },
        ).catch(() => undefined);
      }
    }
    if (seqCol && (params.crmStage === "won" || params.crmStage === "not_interested")) {
      await seqCol
        .updateMany(
          { userId: uid, leadId: { $in: targetIds }, status: "active" },
          { $set: { status: "stopped", stoppedReason: `stage_${params.crmStage}`, updatedAt: now } },
        )
        .catch(() => undefined);
    }
  }

  let quotaDegraded = false;
  if (!isFirestoreQuotaOpen()) {
    try {
      const userRef = db.collection("users").doc(uid);
      for (let i = 0; i < targetIds.length; i += 200) {
        const chunk = targetIds.slice(i, i + 200);
        const batch = db.batch();
        for (const id of chunk) {
          const existing = ownedMap.get(id);
          const currentCallCount = Number(existing?.callCount ?? 0);
          const nextVersion = Number(existing?.version ?? 0) + 1;
          batch.set(
            userRef.collection("savedLeads").doc(id),
            {
              ...updateFields,
              version: nextVersion,
              ...(targetIds.length === 1 && updatedHistory ? { versionHistory: updatedHistory } : {}),
              ...(params.logCall ? { callCount: currentCallCount + 1 } : {}),
            },
            { merge: true },
          );
        }
        await runFirestoreWithGuard(() => batch.commit(), 3000);
      }
    } catch (error) {
      if (isQuotaExceededError(error)) {
        quotaDegraded = true;
      } else {
        throw error;
      }
    }
  }

  invalidateCachePrefix(`leads:saved:${uid}`);
  void import("./realtime-bus")
    .then(({ publishWorkspaceEvent }) =>
      publishWorkspaceEvent(uid, "leads_updated", {
        action: "crm_updated",
        leadIds: targetIds,
        version: newVersion ?? null,
      }),
    )
    .catch(() => undefined);
  return {
    updatedIds: targetIds,
    updatedCount: targetIds.length,
    quotaDegraded,
    conflict: false as const,
    ...(newVersion !== undefined ? { newVersion } : {}),
    ...(updatedHistory ? { versionHistory: updatedHistory } : {}),
  };
}

export async function restoreSavedLeadsWithFallback(
  db: FirestoreDb,
  uid: string,
  leadIds: string[],
  now = new Date(),
) {
  const uniqueIds = [...new Set(leadIds.map((id) => id.trim()).filter(Boolean))].slice(0, 200);
  if (!uniqueIds.length) {
    return { restoredIds: [] as string[], restoredCount: 0, leads: [] as Array<Record<string, unknown>> };
  }

  let restoredIds: string[] = [];
  if (isMongoConfigured()) {
    const [trashCol, savedCol, leadsCol] = await Promise.all([
      tryMongoCollection("saved_leads_trash"),
      tryMongoCollection("saved_leads"),
      tryMongoCollection("leads"),
    ]);
    if (trashCol && savedCol) {
      const trashed = await trashCol
        .find({ _id: { $in: uniqueIds.map((id) => `${uid}:${id}`) } as never, userId: uid })
        .toArray()
        .catch(() => []);
      if (trashed.length > 0) {
        const docsToRestore: Array<Record<string, unknown>> = trashed.map((doc) => {
          const rest = { ...(doc as Record<string, unknown>) };
          delete rest.deletedAt;
          delete rest.expiresAt;
          return {
            ...rest,
            updatedAt: now,
          };
        });
        await savedCol.bulkWrite(
          docsToRestore.map((doc) => ({
            updateOne: {
              filter: { _id: doc._id } as never,
              update: { $set: doc },
              upsert: true,
            },
          })),
          { ordered: false },
        );
        restoredIds = docsToRestore.map((doc) => String(doc.leadId || doc.id || "")).filter(Boolean);
        await trashCol.deleteMany({ _id: { $in: trashed.map((d) => d._id) } as never }).catch(() => undefined);
      }
    }
    if (leadsCol && restoredIds.length > 0) {
      await leadsCol
        .updateMany(
          {
            _id: { $in: restoredIds } as never,
            $or: [{ buyerUid: uid }, { purchasedBy: uid }, { buyerId: uid }],
          },
          { $unset: { savedDeletedAt: "", archivedFromSavedBy: "" }, $set: { updatedAt: now } },
        )
        .catch(() => undefined);
    }
  }

  if (restoredIds.length > 0 && !isFirestoreQuotaOpen()) {
    try {
      const leadsColRef = db.collection("leads");
      for (let i = 0; i < restoredIds.length; i += 200) {
        const chunk = restoredIds.slice(i, i + 200);
        const batch = db.batch();
        for (const id of chunk) {
          batch.set(
            leadsColRef.doc(id),
            { savedDeletedAt: null, archivedFromSavedBy: null, updatedAt: now },
            { merge: true },
          );
        }
        await runFirestoreWithGuard(() => batch.commit(), 3000);
      }
    } catch {
      // MongoDB remains authoritative if Firestore quota is tight.
    }
  }

  invalidateCachePrefix(`leads:saved:${uid}`);
  const refreshed = await listSavedLeadsWithFallback(db, uid, { fresh: true });
  const restoredSet = new Set(restoredIds);
  const restoredLeads = refreshed.leads.filter((item) => restoredSet.has(String(item.id)));
  return {
    restoredIds,
    restoredCount: restoredIds.length,
    leads: restoredLeads,
  };
}
