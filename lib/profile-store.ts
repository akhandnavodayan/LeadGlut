import type { Auth } from "firebase-admin/auth";
import type { Firestore } from "firebase-admin/firestore";
import {
  isFirestoreQuotaOpen,
  isQuotaExceededError,
  QUOTA_EXCEEDED_USER_MESSAGE,
  runFirestoreWithGuard,
} from "./api-errors";
import { mongoCollection } from "./mongodb";
import { getOrLoadCached, invalidateCachePrefix } from "./ttl-cache";

const DATA_IMAGE_REGEX = /^data:image\/(png|jpe?g|webp|gif);base64,[A-Za-z0-9+/=]+$/i;
const MAX_PHOTO_DATA_URL_LENGTH = 350_000;
const MAX_PHOTO_HTTP_URL_LENGTH = 2048;

export class ProfileValidationError extends Error {
  status: number;
  code: string;

  constructor(message: string, status = 400, code = "INVALID_PROFILE") {
    super(message);
    this.status = status;
    this.code = code;
  }
}

type StoredProfile = {
  _id: string;
  uid: string;
  displayName?: string | null;
  businessName?: string | null;
  photoUrl?: string | null;
  updatedAt?: Date;
};

function hasMongoConfigured() {
  return Boolean(process.env.MONGODB_URI?.trim());
}

export function validateProfilePhotoUrl(input: unknown): string | null | undefined {
  if (input === undefined) return undefined;
  if (input === null || input === "") return null;
  if (typeof input !== "string") {
    throw new ProfileValidationError("Invalid profile picture format.");
  }
  const trimmed = input.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith("data:image/")) {
    if (trimmed.length > MAX_PHOTO_DATA_URL_LENGTH || !DATA_IMAGE_REGEX.test(trimmed)) {
      throw new ProfileValidationError("Profile picture must be a compressed PNG, JPEG, or WebP image under 250 KB.");
    }
    return trimmed;
  }
  if (/^https:\/\//i.test(trimmed) && trimmed.length <= MAX_PHOTO_HTTP_URL_LENGTH) {
    return trimmed;
  }
  throw new ProfileValidationError("Profile picture must be an uploaded image or HTTPS image URL.");
}

export function validateProfileDisplayName(input: unknown): string | undefined {
  if (input === undefined) return undefined;
  if (typeof input !== "string") {
    throw new ProfileValidationError("Enter a valid display name.");
  }
  const trimmed = input.trim();
  if (!trimmed || trimmed.length > 80) {
    throw new ProfileValidationError("Display name must be between 1 and 80 characters.");
  }
  return trimmed;
}

export function validateBusinessName(input: unknown): string | null | undefined {
  if (input === undefined) return undefined;
  if (input === null || input === "") return null;
  if (typeof input !== "string") {
    throw new ProfileValidationError("Enter a valid business name.");
  }
  const trimmed = input.trim();
  if (!trimmed) return null;
  if (trimmed.length > 80) {
    throw new ProfileValidationError("Business name must be 80 characters or fewer.");
  }
  return trimmed;
}

export async function loadUserProfile(db: Firestore, uid: string) {
  return getOrLoadCached(`profile:${uid}`, 20_000, async () => {
    let displayName: string | null = null;
    let businessName: string | null = null;
    let photoUrl: string | null = null;

    if (hasMongoConfigured()) {
      try {
        const collection = await mongoCollection<StoredProfile>("user_profiles");
        const doc = await collection.findOne({ _id: uid });
        if (doc) {
          displayName = typeof doc.displayName === "string" && doc.displayName.trim() ? doc.displayName.trim() : null;
          businessName = typeof doc.businessName === "string" && doc.businessName.trim() ? doc.businessName.trim() : null;
          photoUrl = typeof doc.photoUrl === "string" ? doc.photoUrl : null;
          return { displayName, businessName, photoUrl };
        }
      } catch (error) {
        console.warn("MongoDB profile load failed, trying Firestore:", error);
      }
    }

    if (isFirestoreQuotaOpen()) {
      return { displayName: null, businessName: null, photoUrl: null, quotaDegraded: true };
    }

    try {
      const snapshot = await runFirestoreWithGuard(() => db.collection("users").doc(uid).get(), 3000);
      const data = snapshot.data() || {};
      displayName = typeof data.displayName === "string" && data.displayName.trim() ? data.displayName.trim() : null;
      businessName = typeof data.businessName === "string" && data.businessName.trim() ? data.businessName.trim() : null;
      photoUrl = typeof data.photoUrl === "string" ? data.photoUrl : null;
      if (hasMongoConfigured() && (displayName || businessName || photoUrl)) {
        void mongoCollection<StoredProfile>("user_profiles")
          .then((col) =>
            col.updateOne(
              { _id: uid },
              { $set: { uid, displayName, businessName, photoUrl, updatedAt: new Date() } },
              { upsert: true },
            ),
          )
          .catch(() => undefined);
      }
      return { displayName, businessName, photoUrl };
    } catch (error) {
      if (isQuotaExceededError(error) || (error && typeof error === "object" && "code" in error && error.code === "DEADLINE_EXCEEDED")) {
        return { displayName: null, businessName: null, photoUrl: null, quotaDegraded: true };
      }
      throw error;
    }
  });
}

export async function saveUserProfile(
  db: Firestore,
  auth: Auth,
  uid: string,
  updates: { displayName?: string; businessName?: string | null; photoUrl?: string | null },
  now = new Date(),
) {
  const firestorePayload: Record<string, unknown> = { updatedAt: now };
  const mongoPayload: Record<string, unknown> = { uid, updatedAt: now };

  if (updates.displayName !== undefined) {
    firestorePayload.displayName = updates.displayName;
    mongoPayload.displayName = updates.displayName;
    await auth.updateUser(uid, { displayName: updates.displayName }).catch(() => undefined);
  }
  if (updates.businessName !== undefined) {
    firestorePayload.businessName = updates.businessName;
    mongoPayload.businessName = updates.businessName;
  }
  if (updates.photoUrl !== undefined) {
    firestorePayload.photoUrl = updates.photoUrl;
    mongoPayload.photoUrl = updates.photoUrl;
  }

  let savedInMongo = false;
  if (hasMongoConfigured()) {
    try {
      const collection = await mongoCollection<StoredProfile>("user_profiles");
      await collection.updateOne(
        { _id: uid },
        { $set: mongoPayload },
        { upsert: true },
      );
      savedInMongo = true;
    } catch (error) {
      console.warn("MongoDB profile save failed, trying Firestore:", error);
    }
  }

  invalidateCachePrefix(`profile:${uid}`);
  invalidateCachePrefix("admin:");

  try {
    await runFirestoreWithGuard(
      () => db.collection("users").doc(uid).set(firestorePayload, { merge: true }),
      3000,
    );
    return { savedInMongo, savedInFirestore: true };
  } catch (error) {
    const isQuotaOrTimeout =
      isQuotaExceededError(error) ||
      (error && typeof error === "object" && "code" in error && error.code === "DEADLINE_EXCEEDED");
    if (savedInMongo && isQuotaOrTimeout) {
      return { savedInMongo: true, savedInFirestore: false, quotaDegraded: true };
    }
    if (isQuotaOrTimeout) {
      if (updates.displayName !== undefined && updates.photoUrl === undefined) {
        return { savedInMongo: false, savedInFirestore: false, quotaDegraded: true };
      }
      throw new ProfileValidationError(QUOTA_EXCEEDED_USER_MESSAGE, 503, "QUOTA_EXCEEDED");
    }
    throw error;
  }
}
