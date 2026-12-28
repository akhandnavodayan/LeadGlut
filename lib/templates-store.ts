import { adminServices } from "./firebase-admin";
import {
  isFirestoreQuotaOpen,
  isQuotaExceededError,
  runFirestoreWithGuard,
} from "./api-errors";
import { isMongoConfigured, tryMongoCollection } from "./mongo-client";
import {
  DEFAULT_STARTER_TEMPLATES,
  normalizeTemplatePayload,
  type OutreachTemplate,
} from "./outreach-templates";
import {
  normalizeOutreachAutomationSettings,
  type OutreachAutomationSettings,
} from "./sequence-config";
import { getOrLoadCached, invalidateCachePrefix } from "./ttl-cache";

type FirestoreDb = ReturnType<typeof adminServices>["db"];

const TEMPLATES_COLLECTION = "user_outreach_templates";
const AUTOMATION_COLLECTION = "user_outreach_automation";

export async function listUserTemplates(db: FirestoreDb, uid: string): Promise<OutreachTemplate[]> {
  return getOrLoadCached(`templates:${uid}`, 20_000, async () => {
    if (isMongoConfigured()) {
      const col = await tryMongoCollection<Record<string, unknown>>(TEMPLATES_COLLECTION);
      if (col) {
        const doc = await col.findOne({ _id: uid } as never).catch(() => null);
        if (doc && Array.isArray(doc.templates)) {
          return doc.templates as OutreachTemplate[];
        }
      }
    }

    if (!isFirestoreQuotaOpen()) {
      try {
        const snap = await runFirestoreWithGuard(
          () => db.collection("users").doc(uid).collection("outreachTemplates").doc("default").get(),
          2500,
        );
        const data = snap.data();
        if (data && Array.isArray(data.templates)) {
          return data.templates as OutreachTemplate[];
        }
      } catch (error) {
        if (!isQuotaExceededError(error)) {
          console.warn("Firestore templates load warning:", error);
        }
      }
    }

    return DEFAULT_STARTER_TEMPLATES;
  });
}

async function persistUserTemplates(
  db: FirestoreDb,
  uid: string,
  templates: OutreachTemplate[],
  now = new Date(),
) {
  let savedMongo = false;
  if (isMongoConfigured()) {
    const col = await tryMongoCollection<Record<string, unknown>>(TEMPLATES_COLLECTION);
    if (col) {
      await col.updateOne(
        { _id: uid } as never,
        { $set: { uid, templates, updatedAt: now }, $setOnInsert: { createdAt: now } },
        { upsert: true },
      );
      savedMongo = true;
    }
  }
  invalidateCachePrefix(`templates:${uid}`);

  if (savedMongo && isFirestoreQuotaOpen()) return;
  try {
    await runFirestoreWithGuard(
      () =>
        db.collection("users").doc(uid).collection("outreachTemplates").doc("default").set(
          { templates, updatedAt: now },
          { merge: true },
        ),
      2500,
    );
  } catch (error) {
    if (!savedMongo || !isQuotaExceededError(error)) {
      if (!savedMongo) throw error;
    }
  }
}

export async function upsertUserTemplate(
  db: FirestoreDb,
  uid: string,
  rawTemplate: unknown,
): Promise<{ template: OutreachTemplate; templates: OutreachTemplate[] }> {
  const parsed = normalizeTemplatePayload(rawTemplate);
  if (!parsed.ok) {
    throw new Error(parsed.error);
  }

  const current = await listUserTemplates(db, uid);
  const existingIndex = current.findIndex((item) => item.id === parsed.template.id);
  let updatedList = existingIndex >= 0
    ? current.map((item, idx) => (idx === existingIndex ? parsed.template : item))
    : [parsed.template, ...current];

  if (parsed.template.isDefault) {
    updatedList = updatedList.map((item) =>
      item.channel === parsed.template.channel
        ? { ...item, isDefault: item.id === parsed.template.id }
        : item,
    );
  }

  updatedList = updatedList.slice(0, 60);
  await persistUserTemplates(db, uid, updatedList);
  return { template: parsed.template, templates: updatedList };
}

export async function deleteUserTemplate(
  db: FirestoreDb,
  uid: string,
  templateId: string,
): Promise<OutreachTemplate[]> {
  const cleanId = templateId.trim();
  const current = await listUserTemplates(db, uid);
  const filtered = current.filter((item) => item.id !== cleanId);
  await persistUserTemplates(db, uid, filtered);
  return filtered;
}

export async function loadUserOutreachAutomation(
  db: FirestoreDb,
  uid: string,
): Promise<OutreachAutomationSettings> {
  return getOrLoadCached(`outreach-auto:${uid}`, 20_000, async () => {
    if (isMongoConfigured()) {
      const col = await tryMongoCollection<Record<string, unknown>>(AUTOMATION_COLLECTION);
      if (col) {
        const doc = await col.findOne({ _id: uid } as never).catch(() => null);
        if (doc) {
          return normalizeOutreachAutomationSettings(doc.settings || doc);
        }
      }
    }
    if (!isFirestoreQuotaOpen()) {
      try {
        const snap = await runFirestoreWithGuard(
          () => db.collection("users").doc(uid).collection("integrations").doc("automation").get(),
          2500,
        );
        if (snap.exists) {
          return normalizeOutreachAutomationSettings(snap.data());
        }
      } catch (error) {
        if (!isQuotaExceededError(error)) {
          console.warn("Firestore outreach automation load warning:", error);
        }
      }
    }
    return normalizeOutreachAutomationSettings({});
  });
}

export async function saveUserOutreachAutomation(
  db: FirestoreDb,
  uid: string,
  rawSettings: unknown,
  now = new Date(),
): Promise<OutreachAutomationSettings> {
  const normalized = normalizeOutreachAutomationSettings(rawSettings);
  let savedMongo = false;
  if (isMongoConfigured()) {
    const col = await tryMongoCollection<Record<string, unknown>>(AUTOMATION_COLLECTION);
    if (col) {
      await col.updateOne(
        { _id: uid } as never,
        { $set: { uid, ...normalized, settings: normalized, updatedAt: now }, $setOnInsert: { createdAt: now } },
        { upsert: true },
      );
      savedMongo = true;
    }
  }
  invalidateCachePrefix(`outreach-auto:${uid}`);

  if (!savedMongo || !isFirestoreQuotaOpen()) {
    try {
      await runFirestoreWithGuard(
        () =>
          db.collection("users").doc(uid).collection("integrations").doc("automation").set(
            { ...normalized, updatedAt: now },
            { merge: true },
          ),
        2500,
      );
    } catch (error) {
      if (!savedMongo && !isQuotaExceededError(error)) throw error;
    }
  }
  return normalized;
}
