import type { DecodedIdToken } from "firebase-admin/auth";
import { NextRequest } from "next/server";
import { isAdminEmail, isVerifiedAdmin } from "./admin-access";
import { adminServices } from "./firebase-admin";
import { enforceRateLimit } from "./rate-limit";
import {
  clearSecurityActivity,
  LEGACY_RATE_LIMIT_BLOCK_REASONS,
} from "./security-activity";
import { canonicalEmail, isDisposableEmail } from "./email-identity";
import {
  isFirestoreQuotaOpen,
  isQuotaExceededError,
  QUOTA_EXCEEDED_USER_MESSAGE,
  runFirestoreWithGuard,
} from "./api-errors";
import { loadMongoWalletAccount, syncWalletAccountToMongo } from "./wallet-mongo";
import { runWithTimeout } from "./timeout";
import { withSpan } from "./telemetry";

import {
  isTwoFactorEnabledForUser,
  TWO_FACTOR_COOKIE_NAME,
  verifyTwoFactorCookieValue,
} from "./two-factor";

export { isAdminEmail } from "./admin-access";

const USER_CACHE_TTL_MS = 120_000;
const DEGRADED_CACHE_TTL_MS = 15_000;
const STALE_QUOTA_FALLBACK_MS = 30 * 60_000;
const LAST_ACTIVE_INTERVAL_MS = 15 * 60_000;

export type CachedUserAccess = {
  blocked: boolean;
  permanentlyBlocked: boolean;
  blockedUntilIso: string | null;
  checkedAt: number;
  lastActiveWrittenAt: number;
  profileKey: string;
  quotaDegraded?: boolean;
};

type RequireUserOptions = {
  allowQuotaFallback?: boolean;
  syncProfile?: boolean;
  skipTwoFactorCheck?: boolean;
};

const userAccessCache = new Map<string, CachedUserAccess>();
const userAccessInFlight = new Map<string, Promise<CachedUserAccess>>();

function isEntryBlocked(entry: CachedUserAccess, now = Date.now()) {
  if (entry.permanentlyBlocked) return true;
  if (entry.blockedUntilIso) {
    const untilMs = Date.parse(entry.blockedUntilIso);
    return Number.isFinite(untilMs) && untilMs > now;
  }
  return false;
}

export function invalidateUserAccessCache(uid: string) {
  userAccessCache.delete(uid);
  userAccessInFlight.delete(uid);
}

export function clearUserAccessCacheForTest() {
  userAccessCache.clear();
  userAccessInFlight.clear();
}

export function setUserAccessCacheForTest(uid: string, entry: CachedUserAccess) {
  userAccessCache.set(uid, entry);
}

function buildProfileKey(user: DecodedIdToken) {
  return `${user.email ?? ""}|${canonicalEmail(user.email) ?? ""}|${user.email_verified === true}`;
}

async function resolveUserAccess(
  auth: ReturnType<typeof adminServices>["auth"],
  db: ReturnType<typeof adminServices>["db"],
  user: DecodedIdToken,
  options: RequireUserOptions = {},
): Promise<CachedUserAccess> {
  const now = Date.now();
  const profileKey = buildProfileKey(user);
  const cached = userAccessCache.get(user.uid);
  const syncProfile = Boolean(options.syncProfile);

  if (isVerifiedAdmin(user)) {
    const adminEntry: CachedUserAccess = {
      blocked: false,
      permanentlyBlocked: false,
      blockedUntilIso: null,
      checkedAt: now,
      lastActiveWrittenAt: now,
      profileKey,
      quotaDegraded: false,
    };
    userAccessCache.set(user.uid, adminEntry);
    return adminEntry;
  }

  if (cached) {
    const blocked = isEntryBlocked(cached, now);
    const freshTtl = cached.quotaDegraded ? DEGRADED_CACHE_TTL_MS : USER_CACHE_TTL_MS;
    const isFresh = now - cached.checkedAt < freshTtl;
    const profileMatches = !syncProfile || cached.quotaDegraded || cached.profileKey === profileKey;
    if (blocked && now - cached.checkedAt < DEGRADED_CACHE_TTL_MS) {
      return cached;
    }
    if (!blocked && isFresh && profileMatches) {
      return cached;
    }
  }

  const existingInFlight = userAccessInFlight.get(user.uid);
  if (existingInFlight) {
    return existingInFlight;
  }

  const pending = (async (): Promise<CachedUserAccess> => {
    const identity = canonicalEmail(user.email);
    const emailVerified = user.email_verified === true;
    const mongoAccount = await loadMongoWalletAccount(user.uid).catch(() => null);
    if (mongoAccount) {
      const mBlockedUntil = mongoAccount.blockedUntil
        ? new Date(mongoAccount.blockedUntil as string | number | Date)
        : null;
      const mBlockedUntilIso =
        mBlockedUntil && !Number.isNaN(mBlockedUntil.getTime()) ? mBlockedUntil.toISOString() : null;
      const mPermanentlyBlocked = Boolean(mongoAccount.permanentlyBlocked);
      const mBlocked =
        mPermanentlyBlocked || Boolean(mBlockedUntil && mBlockedUntil.getTime() > now);
      if (mBlocked) {
        const entry: CachedUserAccess = {
          blocked: true,
          permanentlyBlocked: mPermanentlyBlocked,
          blockedUntilIso: mBlockedUntilIso,
          checkedAt: now,
          lastActiveWrittenAt: 0,
          profileKey,
          quotaDegraded: false,
        };
        userAccessCache.set(user.uid, entry);
        return entry;
      }
      if (mBlockedUntilIso) {
        void syncWalletAccountToMongo(user.uid, { blockedUntil: null }, new Date(now)).catch(() => undefined);
      }
      const lastActive = mongoAccount.lastActiveAt
        ? new Date(mongoAccount.lastActiveAt as string | number | Date).getTime()
        : 0;
      if (
        (syncProfile &&
          identity &&
          (mongoAccount.email !== (user.email ?? null) ||
            mongoAccount.canonicalEmail !== identity ||
            mongoAccount.emailVerified !== emailVerified)) ||
        now - lastActive >= LAST_ACTIVE_INTERVAL_MS
      ) {
        void syncWalletAccountToMongo(
          user.uid,
          {
            ...(identity
              ? {
                  email: user.email,
                  canonicalEmail: identity,
                  emailVerified,
                }
              : {}),
            lastActiveAt: new Date(now),
          },
          new Date(now),
        ).catch(() => undefined);
      }
      const entry: CachedUserAccess = {
        blocked: false,
        permanentlyBlocked: false,
        blockedUntilIso: null,
        checkedAt: now,
        lastActiveWrittenAt: now,
        profileKey,
        quotaDegraded: false,
      };
      userAccessCache.set(user.uid, entry);
      return entry;
    }

    if (isFirestoreQuotaOpen()) {
      const authUser = await runWithTimeout(
        () => auth.getUser(user.uid),
        4000,
        "Authentication lookup timed out.",
      ).catch(() => null);
      if (authUser?.disabled) {
        const blockedEntry: CachedUserAccess = {
          blocked: true,
          permanentlyBlocked: true,
          blockedUntilIso: null,
          checkedAt: now,
          lastActiveWrittenAt: 0,
          profileKey,
          quotaDegraded: true,
        };
        userAccessCache.set(user.uid, blockedEntry);
        return blockedEntry;
      }
      if (options.allowQuotaFallback) {
        const degradedEntry: CachedUserAccess = {
          blocked: false,
          permanentlyBlocked: false,
          blockedUntilIso: null,
          checkedAt: now,
          lastActiveWrittenAt: 0,
          profileKey,
          quotaDegraded: true,
        };
        userAccessCache.set(user.uid, degradedEntry);
        return degradedEntry;
      }
    }

    try {
      const userRef = db.collection("users").doc(user.uid);
      const snapshot = await runFirestoreWithGuard(() => userRef.get(), 3500);
      const data = snapshot.data() || {};
      const blockedUntil = data.blockedUntil?.toDate
        ? data.blockedUntil.toDate()
        : data.blockedUntil
          ? new Date(data.blockedUntil)
          : null;
      const blockedUntilIso =
        blockedUntil && !Number.isNaN(blockedUntil.getTime()) ? blockedUntil.toISOString() : null;
      const permanentlyBlocked = Boolean(data.permanentlyBlocked);
      const lastSecurityEvent =
        typeof data.lastSecurityEvent === "string" ? data.lastSecurityEvent.trim() : "";
      const isLegacyRateLimitAutoBlock =
        Boolean(lastSecurityEvent && LEGACY_RATE_LIMIT_BLOCK_REASONS.has(lastSecurityEvent));
      const blocked =
        !isLegacyRateLimitAutoBlock &&
        (permanentlyBlocked || Boolean(blockedUntil && blockedUntil.getTime() > now));

      if (isLegacyRateLimitAutoBlock && (permanentlyBlocked || blockedUntilIso)) {
        void clearSecurityActivity(db, user.uid).catch(() => undefined);
      } else if (!blocked && blockedUntilIso && !isFirestoreQuotaOpen()) {
        void userRef.set({ blockedUntil: null, updatedAt: new Date(now) }, { merge: true }).catch(() => undefined);
      }

      if (blocked) {
        const entry: CachedUserAccess = {
          blocked: true,
          permanentlyBlocked,
          blockedUntilIso,
          checkedAt: now,
          lastActiveWrittenAt: 0,
          profileKey,
          quotaDegraded: false,
        };
        userAccessCache.set(user.uid, entry);
        void syncWalletAccountToMongo(
          user.uid,
          { permanentlyBlocked, blockedUntil: blockedUntil || null },
          new Date(now),
        ).catch(() => undefined);
        return entry;
      }

      if (
        syncProfile &&
        identity &&
        (!snapshot.exists ||
          data.email !== (user.email ?? null) ||
          data.canonicalEmail !== identity ||
          data.emailVerified !== emailVerified)
      ) {
        if (!isFirestoreQuotaOpen()) {
          void userRef
            .set(
              {
                uid: user.uid,
                email: user.email,
                canonicalEmail: identity,
                emailVerified,
                updatedAt: new Date(now),
              },
              { merge: true },
            )
            .catch(() => undefined);
        }
        void syncWalletAccountToMongo(
          user.uid,
          { email: user.email, canonicalEmail: identity, emailVerified },
          new Date(now),
        ).catch(() => undefined);
      } else if (snapshot.exists && identity) {
        void syncWalletAccountToMongo(
          user.uid,
          {
            email: user.email,
            canonicalEmail: identity,
            emailVerified,
            permanentlyBlocked: false,
            blockedUntil: null,
          },
          new Date(now),
        ).catch(() => undefined);
      }

      const lastActiveAt = data.lastActiveAt?.toDate
        ? data.lastActiveAt.toDate()
        : data.lastActiveAt
          ? new Date(data.lastActiveAt)
          : null;
      let lastActiveWrittenAt = lastActiveAt ? lastActiveAt.getTime() : 0;
      if (snapshot.exists && now - lastActiveWrittenAt >= LAST_ACTIVE_INTERVAL_MS && !isFirestoreQuotaOpen()) {
        lastActiveWrittenAt = now;
        void userRef
          .set({ lastActiveAt: new Date(now) }, { merge: true })
          .catch(() => undefined);
      }

      const entry: CachedUserAccess = {
        blocked: false,
        permanentlyBlocked: false,
        blockedUntilIso: null,
        checkedAt: now,
        lastActiveWrittenAt,
        profileKey,
        quotaDegraded: false,
      };
      userAccessCache.set(user.uid, entry);
      return entry;
    } catch (error) {
      const isQuotaOrDeadline =
        isQuotaExceededError(error) ||
        (error && typeof error === "object" && "code" in error && error.code === "DEADLINE_EXCEEDED");
      if (isQuotaOrDeadline) {
        if (cached && isEntryBlocked(cached, now)) {
          return cached;
        }
        if (cached && !isEntryBlocked(cached, now) && now - cached.checkedAt < STALE_QUOTA_FALLBACK_MS) {
          return { ...cached, quotaDegraded: true };
        }
        const authUser = await runWithTimeout(
          () => auth.getUser(user.uid),
          6000,
          "Authentication lookup timed out.",
        ).catch(() => null);
        if (authUser?.disabled) {
          const blockedEntry: CachedUserAccess = {
            blocked: true,
            permanentlyBlocked: true,
            blockedUntilIso: null,
            checkedAt: now,
            lastActiveWrittenAt: 0,
            profileKey,
            quotaDegraded: true,
          };
          userAccessCache.set(user.uid, blockedEntry);
          return blockedEntry;
        }
        if (options.allowQuotaFallback) {
          const degradedEntry: CachedUserAccess = {
            blocked: false,
            permanentlyBlocked: false,
            blockedUntilIso: null,
            checkedAt: now,
            lastActiveWrittenAt: 0,
            profileKey,
            quotaDegraded: true,
          };
          userAccessCache.set(user.uid, degradedEntry);
          return degradedEntry;
        }
        const quotaError = new Error(QUOTA_EXCEEDED_USER_MESSAGE) as Error & { code?: string };
        quotaError.code = "RESOURCE_EXHAUSTED";
        throw quotaError;
      }
      throw error;
    } finally {
      userAccessInFlight.delete(user.uid);
    }
  })();

  userAccessInFlight.set(user.uid, pending);
  return pending;
}

export async function verifyAndResolveUserAccess(
  request: NextRequest,
  options: RequireUserOptions = {},
) {
  const authorization = request.headers.get("authorization");
  if (!authorization?.startsWith("Bearer ")) {
    throw new Error("Missing Firebase authorization token.");
  }
  const token = authorization.slice("Bearer ".length);
  const { auth, db } = adminServices();
  const user = await withSpan(
    "external.firebase.verify_id_token",
    { kind: "CLIENT" },
    () =>
      runWithTimeout(
        () => auth.verifyIdToken(token),
        8000,
        "Authentication service timed out. Please try again.",
      ),
  );
  const identity = canonicalEmail(user.email);
  if (!identity || isDisposableEmail(user.email)) {
    if (isDisposableEmail(user.email)) {
      throw new Error("Disposable email addresses are not supported.");
    }
    throw new Error("A supported email address is required.");
  }

  if (!isVerifiedAdmin(user)) {
    const requestRate = enforceRateLimit(`user-request:${user.uid}`, 1500, 10 * 60 * 1000);
    if (!requestRate.allowed) {
      throw new Error("Too many requests right now. Please wait a few seconds and try again.");
    }
  }

  const access = await resolveUserAccess(auth, db, user, options);
  return { user, access };
}

export function hasValidTwoFactorSession(
  request: NextRequest,
  user: Pick<DecodedIdToken, "uid" | "auth_time">,
) {
  const cookieVal = request.cookies?.get?.(TWO_FACTOR_COOKIE_NAME)?.value;
  return verifyTwoFactorCookieValue(cookieVal, user.uid, Number(user.auth_time || 0));
}

export async function requireUser(request: NextRequest, options: RequireUserOptions = {}) {
  const { user, access } = await verifyAndResolveUserAccess(request, options);
  if (isEntryBlocked(access)) {
    throw new Error("This account is currently blocked.");
  }
  if (!options.skipTwoFactorCheck) {
    const enabled = await isTwoFactorEnabledForUser(user.uid).catch(() => false);
    if (enabled && !hasValidTwoFactorSession(request, user)) {
      const err = new Error("Two-factor authentication verification is required.") as Error & {
        status?: number;
        code?: string;
      };
      err.status = 403;
      err.code = "TWO_FACTOR_REQUIRED";
      throw err;
    }
  }
  return user;
}

export async function requireAdmin(request: NextRequest) {
  const user = await requireUser(request, { allowQuotaFallback: true });
  if (!isVerifiedAdmin(user)) {
    throw new Error("Admin access is required.");
  }
  return user;
}
