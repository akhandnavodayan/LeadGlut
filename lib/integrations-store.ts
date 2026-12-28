import { adminServices } from "./firebase-admin";
import { mongoCollection } from "./mongodb";
import { ClientIntegrationError } from "./client-email";
import {
  isFirestoreQuotaOpen,
  isQuotaExceededError,
  runFirestoreWithGuard,
} from "./api-errors";
import { getOrLoadCached, invalidateCachePrefix } from "./ttl-cache";

export { isQuotaExceededError };

type FirestoreDb = ReturnType<typeof adminServices>["db"];

function hasMongoConfigured() {
  return Boolean(process.env.MONGODB_URI?.trim());
}

function isQuotaOrDeadline(error: unknown) {
  return (
    isQuotaExceededError(error) ||
    Boolean(error && typeof error === "object" && "code" in error && error.code === "DEADLINE_EXCEEDED")
  );
}

type StoredUserIntegrations = {
  _id: string;
  uid: string;
  email?: Record<string, unknown> | null;
  privateEmail?: Record<string, unknown> | null;
  instagram?: Record<string, unknown> | null;
  privateInstagram?: Record<string, unknown> | null;
  sms?: Record<string, unknown> | null;
  privateSms?: Record<string, unknown> | null;
  updatedAt?: Date;
};

export async function loadUserIntegrations(db: FirestoreDb, uid: string): Promise<{
  email: Record<string, unknown> | null;
  privateEmail: Record<string, unknown> | null;
  instagram: Record<string, unknown> | null;
  privateInstagram: Record<string, unknown> | null;
  sms: Record<string, unknown> | null;
  privateSms: Record<string, unknown> | null;
}> {
  return getOrLoadCached(`integrations:${uid}`, 20_000, async () => {
    if (hasMongoConfigured()) {
      try {
        const collection = await mongoCollection<StoredUserIntegrations>("user_integrations");
        const doc = await collection.findOne({ _id: uid });
        if (doc) {
          return {
            email: doc.email || null,
            privateEmail: doc.privateEmail || null,
            instagram: doc.instagram || null,
            privateInstagram: doc.privateInstagram || null,
            sms: doc.sms || null,
            privateSms: doc.privateSms || null,
          };
        }
      } catch (error) {
        console.warn("MongoDB integration lookup failed, falling back to Firestore:", error);
      }
    }

    if (isFirestoreQuotaOpen()) {
      return { email: null, privateEmail: null, instagram: null, privateInstagram: null, sms: null, privateSms: null };
    }

    try {
      const userRef = db.collection("users").doc(uid);
      const [publicSnapshot, privateEmailSnapshot, privateInstagramSnapshot, privateSmsSnapshot] = await runFirestoreWithGuard(
        () =>
          Promise.all([
            userRef.collection("integrations").doc("default").get(),
            userRef.collection("privateIntegrations").doc("email").get(),
            userRef.collection("privateIntegrations").doc("instagram").get(),
            userRef.collection("privateIntegrations").doc("sms").get(),
          ]),
        3000,
      );
      const publicData = publicSnapshot.data() || {};
      const privateEmailData = privateEmailSnapshot.exists ? (privateEmailSnapshot.data() || null) : null;
      const privateInstagramData = privateInstagramSnapshot.exists ? (privateInstagramSnapshot.data() || null) : null;
      const privateSmsData = privateSmsSnapshot.exists ? (privateSmsSnapshot.data() || null) : null;
      return {
        email: (publicData.email as Record<string, unknown> | undefined) || privateEmailData,
        privateEmail: privateEmailData,
        instagram: (publicData.instagram as Record<string, unknown> | undefined) || null,
        privateInstagram: privateInstagramData,
        sms: (publicData.sms as Record<string, unknown> | undefined) || privateSmsData,
        privateSms: privateSmsData,
      };
    } catch (error) {
      if (isQuotaOrDeadline(error)) {
        return { email: null, privateEmail: null, instagram: null, privateInstagram: null, sms: null, privateSms: null };
      }
      throw error;
    }
  });
}

export async function saveUserInstagramIntegration(
  db: FirestoreDb,
  uid: string,
  instagram: Record<string, unknown>,
  now = new Date(),
  privateInstagram?: Record<string, unknown> | null,
) {
  let savedInMongo = false;
  if (hasMongoConfigured()) {
    try {
      const collection = await mongoCollection<StoredUserIntegrations>("user_integrations");
      const updateSet: Record<string, unknown> = { uid, instagram, updatedAt: now };
      if (privateInstagram !== undefined) {
        updateSet.privateInstagram = privateInstagram;
      }
      await collection.updateOne(
        { _id: uid },
        { $set: updateSet },
        { upsert: true },
      );
      savedInMongo = true;
    } catch (error) {
      console.warn("MongoDB Instagram save failed, trying Firestore:", error);
    }
  }
  invalidateCachePrefix(`integrations:${uid}`);

  if (savedInMongo && isFirestoreQuotaOpen()) {
    return;
  }

  try {
    const userRef = db.collection("users").doc(uid);
    const writes: Promise<unknown>[] = [
      userRef.collection("integrations").doc("default").set({ instagram, updatedAt: now }, { merge: true }),
    ];
    if (privateInstagram !== undefined) {
      if (privateInstagram === null) {
        writes.push(userRef.collection("privateIntegrations").doc("instagram").delete());
      } else {
        writes.push(userRef.collection("privateIntegrations").doc("instagram").set(privateInstagram));
      }
    }
    await runFirestoreWithGuard(() => Promise.all(writes), 3500);
  } catch (error) {
    if (savedInMongo && isQuotaOrDeadline(error)) {
      console.warn("Firestore quota exceeded while syncing Instagram integration; saved in MongoDB.");
      return;
    }
    if (isQuotaOrDeadline(error)) {
      throw new ClientIntegrationError(
        "Database quota is temporarily exceeded. Please wait a bit and try again.",
        503,
        "QUOTA_EXCEEDED",
      );
    }
    throw error;
  }
}

export async function saveUserEmailIntegration(
  db: FirestoreDb,
  uid: string,
  privatePayload: Record<string, unknown>,
  publicSummary: Record<string, unknown>,
  now = new Date(),
) {
  let savedInMongo = false;
  if (hasMongoConfigured()) {
    try {
      const collection = await mongoCollection<StoredUserIntegrations>("user_integrations");
      await collection.updateOne(
        { _id: uid },
        { $set: { uid, email: publicSummary, privateEmail: privatePayload, updatedAt: now } },
        { upsert: true },
      );
      savedInMongo = true;
    } catch (error) {
      console.warn("MongoDB email integration save failed, trying Firestore:", error);
    }
  }
  invalidateCachePrefix(`integrations:${uid}`);

  if (savedInMongo && isFirestoreQuotaOpen()) {
    return;
  }

  try {
    const userRef = db.collection("users").doc(uid);
    await runFirestoreWithGuard(
      () =>
        Promise.all([
          userRef.collection("privateIntegrations").doc("email").set(privatePayload),
          userRef.collection("integrations").doc("default").set({ email: publicSummary, updatedAt: now }, { merge: true }),
        ]),
      3500,
    );
  } catch (error) {
    if (savedInMongo && isQuotaOrDeadline(error)) {
      console.warn("Firestore quota exceeded while syncing email integration; saved in MongoDB.");
      return;
    }
    if (isQuotaOrDeadline(error)) {
      throw new ClientIntegrationError(
        "Database quota is temporarily exceeded. Please wait a bit and try again.",
        503,
        "QUOTA_EXCEEDED",
      );
    }
    throw error;
  }
}

export async function disconnectUserEmailIntegration(db: FirestoreDb, uid: string, now = new Date()) {
  let savedInMongo = false;
  const emptySummary = { configured: false, hasPassword: false, updatedAt: now };
  if (hasMongoConfigured()) {
    try {
      const collection = await mongoCollection<StoredUserIntegrations>("user_integrations");
      await collection.updateOne(
        { _id: uid },
        { $set: { uid, email: emptySummary, privateEmail: null, updatedAt: now } },
        { upsert: true },
      );
      savedInMongo = true;
    } catch (error) {
      console.warn("MongoDB email disconnect failed, trying Firestore:", error);
    }
  }
  invalidateCachePrefix(`integrations:${uid}`);

  if (savedInMongo && isFirestoreQuotaOpen()) {
    return;
  }

  try {
    const userRef = db.collection("users").doc(uid);
    await runFirestoreWithGuard(
      () =>
        Promise.all([
          userRef.collection("privateIntegrations").doc("email").delete(),
          userRef.collection("integrations").doc("default").set({ email: emptySummary, updatedAt: now }, { merge: true }),
        ]),
      3500,
    );
  } catch (error) {
    if (savedInMongo && isQuotaOrDeadline(error)) {
      return;
    }
    if (isQuotaOrDeadline(error)) {
      throw new ClientIntegrationError(
        "Database quota is temporarily exceeded. Please wait a bit and try again.",
        503,
        "QUOTA_EXCEEDED",
      );
    }
    throw error;
  }
}

export async function saveUserSmsIntegration(
  db: FirestoreDb,
  uid: string,
  privatePayload: Record<string, unknown>,
  publicSummary: Record<string, unknown>,
  now = new Date(),
) {
  let savedInMongo = false;
  if (hasMongoConfigured()) {
    try {
      const collection = await mongoCollection<StoredUserIntegrations>("user_integrations");
      await collection.updateOne(
        { _id: uid },
        { $set: { uid, sms: publicSummary, privateSms: privatePayload, updatedAt: now } },
        { upsert: true },
      );
      savedInMongo = true;
    } catch (error) {
      console.warn("MongoDB SMS integration save failed, trying Firestore:", error);
    }
  }
  invalidateCachePrefix(`integrations:${uid}`);

  if (savedInMongo && isFirestoreQuotaOpen()) {
    return;
  }

  try {
    const userRef = db.collection("users").doc(uid);
    await runFirestoreWithGuard(
      () =>
        Promise.all([
          userRef.collection("privateIntegrations").doc("sms").set(privatePayload),
          userRef.collection("integrations").doc("default").set({ sms: publicSummary, updatedAt: now }, { merge: true }),
        ]),
      3500,
    );
  } catch (error) {
    if (savedInMongo && isQuotaOrDeadline(error)) {
      console.warn("Firestore quota exceeded while syncing SMS integration; saved in MongoDB.");
      return;
    }
    if (isQuotaOrDeadline(error)) {
      throw new ClientIntegrationError(
        "Database quota is temporarily exceeded. Please wait a bit and try again.",
        503,
        "QUOTA_EXCEEDED",
      );
    }
    throw error;
  }
}

export async function disconnectUserSmsIntegration(db: FirestoreDb, uid: string, now = new Date()) {
  let savedInMongo = false;
  const emptySummary = { configured: false, enabled: false, hasSecret: false, updatedAt: now };
  if (hasMongoConfigured()) {
    try {
      const collection = await mongoCollection<StoredUserIntegrations>("user_integrations");
      await collection.updateOne(
        { _id: uid },
        { $set: { uid, sms: emptySummary, privateSms: null, updatedAt: now } },
        { upsert: true },
      );
      savedInMongo = true;
    } catch (error) {
      console.warn("MongoDB SMS disconnect failed, trying Firestore:", error);
    }
  }
  invalidateCachePrefix(`integrations:${uid}`);

  if (savedInMongo && isFirestoreQuotaOpen()) {
    return;
  }

  try {
    const userRef = db.collection("users").doc(uid);
    await runFirestoreWithGuard(
      () =>
        Promise.all([
          userRef.collection("privateIntegrations").doc("sms").delete(),
          userRef.collection("integrations").doc("default").set({ sms: emptySummary, updatedAt: now }, { merge: true }),
        ]),
      3500,
    );
  } catch (error) {
    if (savedInMongo && isQuotaOrDeadline(error)) {
      return;
    }
    if (isQuotaOrDeadline(error)) {
      throw new ClientIntegrationError(
        "Database quota is temporarily exceeded. Please wait a bit and try again.",
        503,
        "QUOTA_EXCEEDED",
      );
    }
    throw error;
  }
}
