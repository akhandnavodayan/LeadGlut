export function enforceFirestoreRateLimit(
  db: FirebaseFirestore.Firestore,
  key: string,
  limit: number,
  windowMs: number,
  now?: Date,
): Promise<{ allowed: boolean; retryAfter: number }>;
