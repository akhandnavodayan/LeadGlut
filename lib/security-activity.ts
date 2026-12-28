import type { Firestore } from "firebase-admin/firestore";
import { isFirestoreQuotaOpen, isQuotaExceededError } from "./api-errors";
import { syncWalletAccountToMongo } from "./wallet-mongo";

const WINDOW_MS = 15 * 60 * 1000;
const TEMP_BLOCK_MS = 60 * 60 * 1000;

export const LEGACY_RATE_LIMIT_BLOCK_REASONS = new Set([
  "Excessive authenticated request rate",
  "Repeated WhatsApp messaging requests",
]);

export async function clearSecurityActivity(db: Firestore, uid: string) {
  const now = new Date();
  const clearFields = {
    permanentlyBlocked: false,
    blockedUntil: null,
    securityScore: 0,
    securityStrikes: 0,
    securityWindowStartedAt: null,
    lastSecurityEvent: null,
    updatedAt: now,
  };
  await Promise.all([
    !isFirestoreQuotaOpen()
      ? db
          .collection("users")
          .doc(uid)
          .set(clearFields, { merge: true })
          .catch((error) => {
            if (!isQuotaExceededError(error)) {
              console.warn("Could not clear user security flags in Firestore:", error);
            }
          })
      : Promise.resolve(),
    syncWalletAccountToMongo(uid, { permanentlyBlocked: false, blockedUntil: null }, now).catch(
      () => undefined,
    ),
  ]);
}

export async function recordSuspiciousActivity(
  db: Firestore,
  uid: string,
  score: number,
  reason: string,
) {
  const ref = db.collection("users").doc(uid);
  const result = await db.runTransaction(async (transaction) => {
    const snapshot = await transaction.get(ref);
    const data = snapshot.data() || {};
    if (data.permanentlyBlocked) return { blocked: true, permanent: true, blockedUntil: null as Date | null };
    const now = Date.now();
    const started = data.securityWindowStartedAt?.toDate
      ? data.securityWindowStartedAt.toDate().getTime()
      : Number(data.securityWindowStartedAt || 0);
    const inWindow = started > 0 && now - started < WINDOW_MS;
    const currentScore = inWindow ? Number(data.securityScore || 0) : 0;
    const currentStrikes = inWindow ? Number(data.securityStrikes || 0) : 0;
    const nextScore = currentScore + score;
    const nextStrikes = currentStrikes + 1;
    const permanentlyBlock = nextScore >= 15 || (score >= 8 && nextStrikes >= 2);
    const blockedUntil = !permanentlyBlock && nextScore >= 6 ? new Date(now + TEMP_BLOCK_MS) : null;
    const update = permanentlyBlock
      ? {
          permanentlyBlocked: true,
          blockedUntil: null,
          securityScore: nextScore,
          securityStrikes: nextStrikes,
          securityWindowStartedAt: new Date(inWindow ? started : now),
          lastSecurityEvent: reason,
          lastSecurityEventAt: new Date(),
        }
      : blockedUntil
        ? {
            blockedUntil,
            securityScore: nextScore,
            securityStrikes: nextStrikes,
            securityWindowStartedAt: new Date(inWindow ? started : now),
            lastSecurityEvent: reason,
            lastSecurityEventAt: new Date(),
          }
        : {
            securityScore: nextScore,
            securityStrikes: nextStrikes,
            securityWindowStartedAt: new Date(inWindow ? started : now),
            lastSecurityEvent: reason,
            lastSecurityEventAt: new Date(),
          };
    transaction.set(ref, update, { merge: true });
    return {
      blocked: permanentlyBlock || Boolean(blockedUntil),
      permanent: permanentlyBlock,
      blockedUntil,
    };
  });

  if (result.blocked) {
    await syncWalletAccountToMongo(
      uid,
      result.permanent
        ? { permanentlyBlocked: true, blockedUntil: null }
        : { permanentlyBlocked: false, blockedUntil: result.blockedUntil },
      new Date(),
    ).catch(() => undefined);
  }
  return { blocked: result.blocked, permanent: result.permanent };
}
