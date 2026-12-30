"use strict";

const crypto = require("node:crypto");
const { isMongoConfigured, tryMongoCollection } = require("./mongo-client");
const { isFirestoreQuotaOpen } = require("./api-errors");

function normalizeDndPhoneKey(raw) {
  const digits = String(raw || "").replace(/\D/g, "");
  if (digits.length < 7) return null;
  const canonical = digits.length >= 10 ? digits.slice(-10) : digits;
  return `phone:${canonical}`;
}

function normalizeDndEmailKey(raw) {
  const clean = typeof raw === "string" ? raw.trim().toLowerCase() : "";
  if (!clean || !clean.includes("@") || clean.length > 254) return null;
  return `email:${clean}`;
}

function normalizeDndInstagramKey(raw) {
  if (typeof raw !== "string") return null;
  const stripped = raw
    .trim()
    .replace(/^https?:\/\/(www\.|m\.)?instagram\.com\//i, "")
    .split(/[/?#]/)[0]
    .replace(/^@+/, "")
    .toLowerCase();
  if (!stripped || !/^[a-z0-9._]{2,40}$/.test(stripped)) return null;
  return `ig:${stripped}`;
}

function buildDndContactKeys({ phone, email, instagram } = {}) {
  const keys = [];
  const p = normalizeDndPhoneKey(phone);
  const e = normalizeDndEmailKey(email);
  const i = normalizeDndInstagramKey(instagram);
  if (p) keys.push({ contactKey: p, channel: "phone", value: p.slice("phone:".length) });
  if (e) keys.push({ contactKey: e, channel: "email", value: e.slice("email:".length) });
  if (i) keys.push({ contactKey: i, channel: "instagram", value: i.slice("ig:".length) });
  return keys;
}

const OPT_OUT_TEXT_RE =
  /\b(stop|unsubscribe|opt[\s-]?out|do not message|don't message|dont message|not interested|remove me|block me|mat bhejo|band karo|band kro|no more messages)\b/i;

function isOptOutMessageText(text) {
  if (typeof text !== "string") return false;
  const clean = text.replace(/\s+/g, " ").trim();
  if (!clean) return false;
  if (/^(stop|unsubscribe|no|remove)$/i.test(clean)) return true;
  if (clean.length > 220) return false;
  return OPT_OUT_TEXT_RE.test(clean);
}

function deriveDndSigningKey(env = process.env) {
  const secret =
    env.MEDIA_SIGNING_SECRET ||
    env.SESSION_SECRET ||
    env.INTEGRATION_ENCRYPTION_KEY ||
    env.FIREBASE_PRIVATE_KEY ||
    (env.NODE_ENV !== "production" ? "leadglut-dev-dnd-signing-key" : "");
  if (!secret) {
    throw new Error("DND unsubscribe signing secret is not configured.");
  }
  return crypto.createHash("sha256").update(`dnd-unsub:${secret}`).digest();
}

function createUnsubscribeToken({ userId, email, leadId = "" }, env = process.env) {
  const cleanUid = typeof userId === "string" ? userId.trim() : "";
  const cleanEmail = typeof email === "string" ? email.trim().toLowerCase() : "";
  if (!cleanUid || !cleanEmail.includes("@")) return null;
  const payload = Buffer.from(
    JSON.stringify({
      u: cleanUid,
      e: cleanEmail,
      l: typeof leadId === "string" ? leadId.trim() : "",
      v: 1,
    }),
    "utf8",
  ).toString("base64url");
  const sig = crypto
    .createHmac("sha256", deriveDndSigningKey(env))
    .update(payload)
    .digest("base64url");
  return `${payload}.${sig}`;
}

function verifyUnsubscribeToken(token, env = process.env) {
  if (typeof token !== "string" || !token.includes(".")) return null;
  const [payload, sig] = token.split(".", 2);
  if (!payload || !sig) return null;
  try {
    const expected = crypto
      .createHmac("sha256", deriveDndSigningKey(env))
      .update(payload)
      .digest("base64url");
    const a = Buffer.from(sig, "utf8");
    const b = Buffer.from(expected, "utf8");
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
    const decoded = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
    if (!decoded || typeof decoded.u !== "string" || typeof decoded.e !== "string") return null;
    return {
      userId: decoded.u.trim(),
      email: decoded.e.trim().toLowerCase(),
      leadId: typeof decoded.l === "string" ? decoded.l.trim() : "",
    };
  } catch {
    return null;
  }
}

async function resolveDndCollection(mongoDb) {
  if (mongoDb && typeof mongoDb.collection === "function") {
    return mongoDb.collection("workspace_dnd");
  }
  if (isMongoConfigured()) {
    return tryMongoCollection("workspace_dnd");
  }
  return null;
}

async function recordWorkspaceDnd({
  db = null,
  mongoDb = null,
  userId,
  phone,
  email,
  instagram,
  leadId = null,
  reason = "manual_dnd",
  source = "user",
  now = new Date(),
} = {}) {
  const cleanUid = typeof userId === "string" ? userId.trim() : "";
  if (!cleanUid) return { recorded: 0, contactKeys: [] };

  const entries = buildDndContactKeys({ phone, email, instagram });
  if (entries.length === 0) return { recorded: 0, contactKeys: [] };

  const dndCol = await resolveDndCollection(mongoDb);
  const cleanLeadId = typeof leadId === "string" && leadId.trim() ? leadId.trim() : null;

  if (dndCol) {
    await Promise.all(
      entries.map((entry) =>
        dndCol
          .updateOne(
            { _id: `${cleanUid}:${entry.contactKey}` },
            {
              $setOnInsert: { createdAt: now },
              $set: {
                userId: cleanUid,
                contactKey: entry.contactKey,
                channel: entry.channel,
                value: entry.value,
                reason: String(reason || "manual_dnd").slice(0, 64),
                source: String(source || "user").slice(0, 64),
                ...(cleanLeadId ? { leadId: cleanLeadId } : {}),
                optedOutAt: now,
                updatedAt: now,
              },
            },
            { upsert: true },
          )
          .catch(() => undefined),
      ),
    );
  }

  const savedCol = mongoDb
    ? mongoDb.collection("saved_leads")
    : isMongoConfigured()
      ? await tryMongoCollection("saved_leads")
      : null;

  if (cleanLeadId && savedCol) {
    await savedCol
      .updateOne(
        { _id: `${cleanUid}:${cleanLeadId}`, userId: cleanUid },
        {
          $set: {
            dndBlocked: true,
            dndReason: String(reason || "opted_out").slice(0, 64),
            dndOptedOutAt: now,
            crmStage: "not_interested",
            updatedAt: now,
          },
        },
      )
      .catch(() => undefined);
  }

  const seqCol = mongoDb
    ? mongoDb.collection("outreach_sequences")
    : isMongoConfigured()
      ? await tryMongoCollection("outreach_sequences")
      : null;
  if (cleanLeadId && seqCol) {
    await seqCol
      .updateMany(
        { userId: cleanUid, leadId: cleanLeadId, status: "active" },
        { $set: { status: "opted_out_stopped", stoppedReason: reason || "dnd", updatedAt: now } },
      )
      .catch(() => undefined);
  }

  if (db && !isFirestoreQuotaOpen()) {
    await Promise.all(
      entries.map((entry) =>
        db
          .collection("users")
          .doc(cleanUid)
          .collection("dndContacts")
          .doc(entry.contactKey)
          .set(
            {
              userId: cleanUid,
              contactKey: entry.contactKey,
              channel: entry.channel,
              value: entry.value,
              reason: String(reason || "manual_dnd").slice(0, 64),
              source: String(source || "user").slice(0, 64),
              leadId: cleanLeadId ? cleanLeadId : null,
              deletedAt: null,
              optedOutAt: now,
              updatedAt: now,
            },
            { merge: true },
          )
          .catch(() => undefined),
      ),
    );
    if (cleanLeadId) {
      await db
        .collection("users")
        .doc(cleanUid)
        .collection("savedLeads")
        .doc(cleanLeadId)
        .set(
          {
            dndBlocked: true,
            dndReason: String(reason || "opted_out").slice(0, 64),
            dndOptedOutAt: now,
            crmStage: "not_interested",
            updatedAt: now,
          },
          { merge: true },
        )
        .catch(() => undefined);
    }
  }

  return {
    recorded: entries.length,
    contactKeys: entries.map((e) => e.contactKey),
  };
}

async function isContactDndBlocked({
  db = null,
  mongoDb = null,
  userId,
  savedData = null,
  leadData = null,
  phone,
  email,
  instagram,
} = {}) {
  const cleanUid = typeof userId === "string" ? userId.trim() : "";
  if (savedData?.dndBlocked === true || leadData?.dndBlocked === true) {
    return {
      blocked: true,
      reason: String(savedData?.dndReason || leadData?.dndReason || "opted_out"),
      contactKey: null,
    };
  }
  if (!cleanUid) return { blocked: false, reason: null, contactKey: null };

  const entries = buildDndContactKeys({
    phone: phone || savedData?.phone || leadData?.phone,
    email: email || savedData?.email || leadData?.email,
    instagram: instagram || savedData?.instagram || leadData?.instagram,
  });
  if (entries.length === 0) return { blocked: false, reason: null, contactKey: null };
  const keys = entries.map((e) => e.contactKey);

  const dndCol = await resolveDndCollection(mongoDb);
  if (dndCol) {
    const match = await dndCol
      .findOne({ userId: cleanUid, contactKey: { $in: keys } })
      .catch(() => null);
    if (match) {
      return {
        blocked: true,
        reason: String(match.reason || "opted_out"),
        contactKey: String(match.contactKey || ""),
      };
    }
  }

  if (db && !isFirestoreQuotaOpen()) {
    for (const key of keys) {
      const snap = await db
        .collection("users")
        .doc(cleanUid)
        .collection("dndContacts")
        .doc(key)
        .get()
        .catch(() => null);
      if (snap?.exists && !snap.get("deletedAt")) {
        return {
          blocked: true,
          reason: String(snap.get("reason") || "opted_out"),
          contactKey: key,
        };
      }
    }
  }

  return { blocked: false, reason: null, contactKey: null };
}

async function listWorkspaceDnd({ db = null, mongoDb = null, userId, limit = 100 } = {}) {
  const cleanUid = typeof userId === "string" ? userId.trim() : "";
  if (!cleanUid) return [];
  const cap = Math.max(1, Math.min(200, Number(limit) || 100));

  const dndCol = await resolveDndCollection(mongoDb);
  if (dndCol) {
    const docs = await dndCol
      .find({ userId: cleanUid })
      .sort({ optedOutAt: -1 })
      .limit(cap)
      .toArray()
      .catch(() => []);
    return docs.map((doc) => ({
      contactKey: String(doc.contactKey || ""),
      channel: String(doc.channel || ""),
      value: String(doc.value || ""),
      reason: String(doc.reason || "opted_out"),
      source: String(doc.source || "user"),
      leadId: doc.leadId ? String(doc.leadId) : null,
      optedOutAt: doc.optedOutAt ? new Date(doc.optedOutAt).toISOString() : null,
    }));
  }

  if (db && !isFirestoreQuotaOpen()) {
    const snap = await db
      .collection("users")
      .doc(cleanUid)
      .collection("dndContacts")
      .limit(cap)
      .get()
      .catch(() => null);
    if (!snap) return [];
    return snap.docs
      .map((d) => ({ id: d.id, data: d.data() || {} }))
      .filter((item) => !item.data.deletedAt)
      .map((item) => ({
        contactKey: String(item.data.contactKey || item.id),
        channel: String(item.data.channel || ""),
        value: String(item.data.value || ""),
        reason: String(item.data.reason || "opted_out"),
        source: String(item.data.source || "user"),
        leadId: item.data.leadId ? String(item.data.leadId) : null,
        optedOutAt: item.data.optedOutAt?.toDate?.()?.toISOString?.() || null,
      }));
  }
  return [];
}

async function removeWorkspaceDnd({ db = null, mongoDb = null, userId, contactKey, leadId = null } = {}) {
  const cleanUid = typeof userId === "string" ? userId.trim() : "";
  const cleanKey = typeof contactKey === "string" ? contactKey.trim() : "";
  if (!cleanUid || !cleanKey) return false;

  const dndCol = await resolveDndCollection(mongoDb);
  let removed = false;
  if (dndCol) {
    const res = await dndCol.deleteOne({ _id: `${cleanUid}:${cleanKey}`, userId: cleanUid }).catch(() => ({ deletedCount: 0 }));
    if ((res?.deletedCount || 0) > 0) removed = true;
  }

  const savedCol = mongoDb
    ? mongoDb.collection("saved_leads")
    : isMongoConfigured()
      ? await tryMongoCollection("saved_leads")
      : null;
  if (leadId && savedCol) {
    await savedCol
      .updateOne(
        { _id: `${cleanUid}:${leadId}`, userId: cleanUid },
        { $set: { dndBlocked: false, dndReason: null, updatedAt: new Date() } },
      )
      .catch(() => undefined);
  }

  if (db && !isFirestoreQuotaOpen()) {
    const docRef = db
      .collection("users")
      .doc(cleanUid)
      .collection("dndContacts")
      .doc(cleanKey);
    if (typeof docRef.delete === "function") {
      await docRef.delete().catch(() => undefined);
    } else {
      await docRef.set({ deletedAt: new Date() }, { merge: true }).catch(() => undefined);
    }
    if (leadId) {
      await db
        .collection("users")
        .doc(cleanUid)
        .collection("savedLeads")
        .doc(leadId)
        .set({ dndBlocked: false, dndReason: null, updatedAt: new Date() }, { merge: true })
        .catch(() => undefined);
    }
    removed = true;
  }
  return removed;
}

module.exports = {
  buildDndContactKeys,
  createUnsubscribeToken,
  isContactDndBlocked,
  isOptOutMessageText,
  listWorkspaceDnd,
  normalizeDndEmailKey,
  normalizeDndInstagramKey,
  normalizeDndPhoneKey,
  recordWorkspaceDnd,
  removeWorkspaceDnd,
  verifyUnsubscribeToken,
};
