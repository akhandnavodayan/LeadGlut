import crypto from "node:crypto";
import type { Auth } from "firebase-admin/auth";
import type { Firestore } from "firebase-admin/firestore";
import {
  MAX_PROFILE_UPLOAD_BYTES,
  validateUploadedImagePayload,
} from "./media-validation";
import {
  getShortLivedObjectUrl,
  putUploadedObject,
} from "./object-storage";
import {
  isFirestoreQuotaOpen,
  isQuotaExceededError,
  QUOTA_EXCEEDED_USER_MESSAGE,
  runFirestoreWithGuard,
} from "./api-errors";
import { validateGstin } from "./invoice";
import { mongoCollection } from "./mongodb";
import { getOrLoadCached, invalidateCachePrefix } from "./ttl-cache";
import { logger } from "./structured-logger";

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
  photoStorageKey?: string | null;
  billingCompany?: string | null;
  gstin?: string | null;
  billingAddress?: string | null;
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
    try {
      validateUploadedImagePayload(trimmed, { maxBytes: MAX_PROFILE_UPLOAD_BYTES });
    } catch (err) {
      throw new ProfileValidationError(
        err instanceof Error
          ? err.message
          : "Profile picture must be a valid PNG, JPEG, WebP, or GIF image under 250 KB.",
      );
    }
    return trimmed;
  }
  if (/^https:\/\//i.test(trimmed) && trimmed.length <= MAX_PHOTO_HTTP_URL_LENGTH) {
    return trimmed;
  }
  if (trimmed.startsWith("/api/media/")) {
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

export function validateBillingCompany(input: unknown): string | null | undefined {
  if (input === undefined) return undefined;
  if (input === null || input === "") return null;
  if (typeof input !== "string") {
    throw new ProfileValidationError("Enter a valid billing company name.");
  }
  const trimmed = input.trim();
  if (!trimmed) return null;
  if (trimmed.length > 120) {
    throw new ProfileValidationError("Billing company name must be 120 characters or fewer.");
  }
  return trimmed;
}

export function validateBillingAddress(input: unknown): string | null | undefined {
  if (input === undefined) return undefined;
  if (input === null || input === "") return null;
  if (typeof input !== "string") {
    throw new ProfileValidationError("Enter a valid billing address.");
  }
  const trimmed = input.trim();
  if (!trimmed) return null;
  if (trimmed.length > 250) {
    throw new ProfileValidationError("Billing address must be 250 characters or fewer.");
  }
  return trimmed;
}

export function validateBillingGstin(input: unknown): string | null | undefined {
  const result = validateGstin(input);
  if (result && typeof result === "object" && "error" in result) {
    throw new ProfileValidationError(result.error, 400, "INVALID_GSTIN");
  }
  return result;
}

export async function loadUserProfile(db: Firestore, uid: string) {
  return getOrLoadCached(`profile:${uid}`, 20_000, async () => {
    let displayName: string | null = null;
    let businessName: string | null = null;
    let photoUrl: string | null = null;
    let billingCompany: string | null = null;
    let gstin: string | null = null;
    let billingAddress: string | null = null;

    if (hasMongoConfigured()) {
      try {
        const collection = await mongoCollection<StoredProfile>("user_profiles");
        const doc = await collection.findOne({ _id: uid });
        if (doc) {
          displayName = typeof doc.displayName === "string" && doc.displayName.trim() ? doc.displayName.trim() : null;
          businessName = typeof doc.businessName === "string" && doc.businessName.trim() ? doc.businessName.trim() : null;
          const storedKey = typeof doc.photoStorageKey === "string" && doc.photoStorageKey.trim()
            ? doc.photoStorageKey.trim()
            : null;
          photoUrl = storedKey
            ? await getShortLivedObjectUrl(storedKey).catch(() => (typeof doc.photoUrl === "string" ? doc.photoUrl : null))
            : (typeof doc.photoUrl === "string" ? doc.photoUrl : null);
          billingCompany = typeof doc.billingCompany === "string" && doc.billingCompany.trim() ? doc.billingCompany.trim() : null;
          gstin = typeof doc.gstin === "string" && doc.gstin.trim() ? doc.gstin.trim() : null;
          billingAddress = typeof doc.billingAddress === "string" && doc.billingAddress.trim() ? doc.billingAddress.trim() : null;
          return { displayName, businessName, photoUrl, billingCompany, gstin, billingAddress };
        }
      } catch (error) {
        logger.warn("profile.mongo_load_failed", { error });
      }
    }

    if (isFirestoreQuotaOpen()) {
      return { displayName: null, businessName: null, photoUrl: null, billingCompany: null, gstin: null, billingAddress: null, quotaDegraded: true };
    }

    try {
      const snapshot = await runFirestoreWithGuard(() => db.collection("users").doc(uid).get(), 3000);
      const data = snapshot.data() || {};
      displayName = typeof data.displayName === "string" && data.displayName.trim() ? data.displayName.trim() : null;
      businessName = typeof data.businessName === "string" && data.businessName.trim() ? data.businessName.trim() : null;
      photoUrl = typeof data.photoUrl === "string" ? data.photoUrl : null;
      billingCompany = typeof data.billingCompany === "string" && data.billingCompany.trim() ? data.billingCompany.trim() : null;
      gstin = typeof data.gstin === "string" && data.gstin.trim() ? data.gstin.trim() : null;
      billingAddress = typeof data.billingAddress === "string" && data.billingAddress.trim() ? data.billingAddress.trim() : null;
      if (hasMongoConfigured() && (displayName || businessName || photoUrl || billingCompany || gstin || billingAddress)) {
        void mongoCollection<StoredProfile>("user_profiles")
          .then((col) =>
            col.updateOne(
              { _id: uid },
              { $set: { uid, displayName, businessName, photoUrl, billingCompany, gstin, billingAddress, updatedAt: new Date() } },
              { upsert: true },
            ),
          )
          .catch(() => undefined);
      }
      return { displayName, businessName, photoUrl, billingCompany, gstin, billingAddress };
    } catch (error) {
      if (isQuotaExceededError(error) || (error && typeof error === "object" && "code" in error && error.code === "DEADLINE_EXCEEDED")) {
        return { displayName: null, businessName: null, photoUrl: null, billingCompany: null, gstin: null, billingAddress: null, quotaDegraded: true };
      }
      throw error;
    }
  });
}

export async function saveUserProfile(
  db: Firestore,
  auth: Auth,
  uid: string,
  updates: {
    displayName?: string;
    businessName?: string | null;
    photoUrl?: string | null;
    billingCompany?: string | null;
    gstin?: string | null;
    billingAddress?: string | null;
  },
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
  let resolvedPhotoUrl = updates.photoUrl;
  let storedPhotoKey: string | null | undefined = undefined;
  if (typeof updates.photoUrl === "string" && updates.photoUrl.startsWith("data:image/")) {
    const validated = validateUploadedImagePayload(updates.photoUrl, { maxBytes: MAX_PROFILE_UPLOAD_BYTES });
    const digest = crypto.createHash("sha256").update(validated.buffer).digest("hex").slice(0, 16);
    const key = `profiles/${uid.replace(/[^a-zA-Z0-9_-]/g, "")}/avatar-${digest}.${validated.ext}`;
    await putUploadedObject({ key, buffer: validated.buffer, mime: validated.mime });
    storedPhotoKey = key;
    resolvedPhotoUrl = await getShortLivedObjectUrl(key);
  } else if (updates.photoUrl === null) {
    storedPhotoKey = null;
  }

  if (resolvedPhotoUrl !== undefined) {
    firestorePayload.photoUrl = resolvedPhotoUrl;
    mongoPayload.photoUrl = resolvedPhotoUrl;
  }
  if (storedPhotoKey !== undefined) {
    firestorePayload.photoStorageKey = storedPhotoKey;
    mongoPayload.photoStorageKey = storedPhotoKey;
  }
  if (updates.billingCompany !== undefined) {
    firestorePayload.billingCompany = updates.billingCompany;
    mongoPayload.billingCompany = updates.billingCompany;
  }
  if (updates.gstin !== undefined) {
    firestorePayload.gstin = updates.gstin;
    mongoPayload.gstin = updates.gstin;
  }
  if (updates.billingAddress !== undefined) {
    firestorePayload.billingAddress = updates.billingAddress;
    mongoPayload.billingAddress = updates.billingAddress;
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
      logger.warn("profile.mongo_save_failed", { error });
    }
  }

  invalidateCachePrefix(`profile:${uid}`);
  invalidateCachePrefix("admin:");

  try {
    await runFirestoreWithGuard(
      () => db.collection("users").doc(uid).set(firestorePayload, { merge: true }),
      3000,
    );
    return { savedInMongo, savedInFirestore: true, ...(resolvedPhotoUrl !== undefined ? { photoUrl: resolvedPhotoUrl } : {}) };
  } catch (error) {
    const isQuotaOrTimeout =
      isQuotaExceededError(error) ||
      (error && typeof error === "object" && "code" in error && error.code === "DEADLINE_EXCEEDED");
    if (savedInMongo && isQuotaOrTimeout) {
      return { savedInMongo: true, savedInFirestore: false, quotaDegraded: true, ...(resolvedPhotoUrl !== undefined ? { photoUrl: resolvedPhotoUrl } : {}) };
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
