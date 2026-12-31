import { adminServices } from "./firebase-admin";
import { isFirestoreQuotaOpen, isQuotaExceededError, markFirestoreQuotaExceeded, runFirestoreWithGuard } from "./api-errors";
import { isMongoConfigured, tryMongoCollection } from "./mongo-client";
import { invalidateCachePrefix } from "./ttl-cache";

type FirestoreDb = ReturnType<typeof adminServices>["db"];

export type OutreachChannel = "email" | "sms" | "whatsapp" | "instagram" | "call";

function ownsLeadRecord(lead: Record<string, unknown> | null | undefined, uid: string) {
  if (!lead) return false;
  return lead.buyerUid === uid || lead.purchasedBy === uid || lead.buyerId === uid;
}

export async function checkLeadOwnershipWithFallback(
  db: FirestoreDb,
  uid: string,
  leadId: string,
) {
  const userRef = db.collection("users").doc(uid);
  const savedRef = userRef.collection("savedLeads").doc(leadId);
  const leadRef = db.collection("leads").doc(leadId);

  let mongoSaved: Record<string, unknown> | null = null;
  let mongoLead: Record<string, unknown> | null = null;
  if (isMongoConfigured()) {
    const [savedCol, leadsCol] = await Promise.all([
      tryMongoCollection("saved_leads"),
      tryMongoCollection("leads"),
    ]);
    [mongoSaved, mongoLead] = await Promise.all([
      savedCol ? savedCol.findOne({ _id: `${uid}:${leadId}`, userId: uid } as never).catch(() => null) : Promise.resolve(null),
      leadsCol ? leadsCol.findOne({ _id: leadId } as never).catch(() => null) : Promise.resolve(null),
    ]);
  }

  let fsSaved: Record<string, unknown> | null = null;
  let fsLead: Record<string, unknown> | null = null;
  let fsSavedExists = false;
  let quotaDegraded = false;

  if ((!mongoSaved || !mongoLead) && !isFirestoreQuotaOpen()) {
    try {
      const [savedSnapshot, leadSnapshot] = await runFirestoreWithGuard(
        () => Promise.all([
          mongoSaved ? Promise.resolve(null) : savedRef.get(),
          mongoLead ? Promise.resolve(null) : leadRef.get(),
        ]),
        2500,
      );
      fsSavedExists = Boolean(savedSnapshot?.exists);
      fsSaved = savedSnapshot?.exists ? ((savedSnapshot.data() || {}) as Record<string, unknown>) : null;
      fsLead = leadSnapshot?.exists ? ((leadSnapshot.data() || {}) as Record<string, unknown>) : null;
    } catch (error) {
      if (isQuotaExceededError(error) || (error && typeof error === "object" && "code" in error && error.code === "DEADLINE_EXCEEDED")) {
        markFirestoreQuotaExceeded();
        quotaDegraded = true;
      } else {
        throw error;
      }
    }
  }

  const savedData = (fsSaved || mongoSaved)
    ? { ...(mongoSaved || {}), ...(fsSaved || {}) }
    : null;
  const leadData = (fsLead || mongoLead)
    ? { ...(mongoLead || {}), ...(fsLead || {}) }
    : null;
  const owned =
    fsSavedExists ||
    Boolean(mongoSaved) ||
    ownsLeadRecord(fsLead, uid) ||
    ownsLeadRecord(mongoLead, uid);

  return {
    owned,
    savedData,
    leadData,
    ownsMainLeadDoc: ownsLeadRecord(fsLead, uid) || ownsLeadRecord(mongoLead, uid),
    quotaDegraded,
  };
}

export async function recordOutreachEvent(
  db: FirestoreDb,
  params: {
    uid: string;
    leadId: string;
    channel: OutreachChannel;
    status: string;
    recipient?: string | null;
    provider?: string | null;
    messageId?: string | null;
    jobId?: string | null;
    subject?: string | null;
    text?: string | null;
    outcome?: string | null;
    error?: string | null;
    savedFields?: Record<string, unknown>;
    now?: Date;
  },
) {
  const now = params.now || new Date();
  const { uid, leadId } = params;
  const ownership = await checkLeadOwnershipWithFallback(db, uid, leadId).catch(() => null);
  if (!ownership?.owned) {
    return false;
  }
  const savedFields = {
    ...(params.savedFields || {}),
    updatedAt: now,
  };

  if (isMongoConfigured()) {
    const [outreachCol, savedCol, leadsCol] = await Promise.all([
      tryMongoCollection("outreach_history"),
      tryMongoCollection("saved_leads"),
      tryMongoCollection("leads"),
    ]);

    const mongoWrites: Promise<unknown>[] = [];
    if (outreachCol) {
      mongoWrites.push(
        outreachCol.insertOne({
          userId: uid,
          leadId,
          channel: params.channel,
          status: params.status,
          recipient: params.recipient || null,
          provider: params.provider || null,
          messageId: params.messageId || null,
          jobId: params.jobId || null,
          subject: params.subject || null,
          text: params.text ? String(params.text).slice(0, 600) : null,
          outcome: params.outcome || null,
          error: params.error || null,
          sentAt: now,
          createdAt: now,
        }).catch(() => undefined),
      );
    }
    if (savedCol && Object.keys(savedFields).length > 0) {
      mongoWrites.push(
        savedCol.updateOne(
          { _id: `${uid}:${leadId}`, userId: uid } as never,
          { $set: { userId: uid, leadId, id: leadId, ...savedFields }, $setOnInsert: { createdAt: now } },
          { upsert: true },
        ).catch(() => undefined),
      );
    }
    if (leadsCol && Object.keys(savedFields).length > 0) {
      mongoWrites.push(
        leadsCol.updateOne(
          {
            _id: leadId,
            $or: [{ buyerUid: uid }, { purchasedBy: uid }, { buyerId: uid }],
          } as never,
          { $set: savedFields },
        ).catch(() => undefined),
      );
    }
    await Promise.all(mongoWrites);
  }

  const userRef = db.collection("users").doc(uid);
  const savedRef = userRef.collection("savedLeads").doc(leadId);
  const leadRef = db.collection("leads").doc(leadId);

  if (Object.keys(savedFields).length > 0) {
    await Promise.all([
      savedRef.set(savedFields, { merge: true }).catch((error) => {
        if (!isQuotaExceededError(error)) throw error;
      }),
      ...(ownership.ownsMainLeadDoc
        ? [
            leadRef.set(savedFields, { merge: true }).catch((error) => {
              if (!isQuotaExceededError(error)) throw error;
            }),
          ]
        : []),
    ]);
  }

  invalidateCachePrefix(`leads:saved:${uid}`);
  return true;
}
