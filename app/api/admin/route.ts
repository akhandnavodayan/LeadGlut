import crypto from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { invalidateUserAccessCache, requireAdmin } from "../../../lib/api-auth";
import { getTelemetrySnapshot } from "../../../lib/telemetry";
import { getLatencySummary } from "../../../lib/latency-monitor";
import { getSloSnapshot } from "../../../lib/slo-monitor";
import { runWithTimeout } from "../../../lib/timeout";
import {
  isFirestoreQuotaOpen,
  isQuotaExceededError,
  resolveApiError,
  runFirestoreWithGuard,
} from "../../../lib/api-errors";
import { adminServices } from "../../../lib/firebase-admin";
import { listErrorEvents, resolveBulkErrorEvents, resolveErrorEvent } from "../../../lib/error-tracker";
import { listDeadLetterJobs, replayDeadLetterJob } from "../../../lib/dead-letter-queue";
import { getFeatureFlags, updateFeatureFlags, type FeatureFlagsMap } from "../../../lib/feature-flags";
import { importAdminLeadsToStores } from "../../../lib/leads-store";
import { isMongoConfigured, tryMongoCollection } from "../../../lib/mongo-client";
import { normalizeAppPricingSettings, validatePricingSettingsUpdate, type AppPricingSettings } from "../../../lib/pricing-config";
import { enforceRateLimit, extractClientIp, resetUserRateLimits } from "../../../lib/rate-limit";
import { listAuditLogs, recordAuditEvent } from "../../../lib/audit-log";
import { clearSecurityActivity } from "../../../lib/security-activity";
import { getOrLoadCached, invalidateCachePrefix } from "../../../lib/ttl-cache";
import {
  recordWalletTransactionToMongo,
  syncWalletAccountToMongo,
} from "../../../lib/wallet-mongo";
import {
  getWalletBalancePaise,
  rupeesToPaise,
  walletBalanceFields,
} from "../../../lib/wallet-ledger";
import { paginateItems, parsePaginationParams } from "../../../lib/pagination";
import { validateUploadedImagePayload, MAX_POPUP_UPLOAD_BYTES } from "../../../lib/media-validation";
import { getShortLivedObjectUrl, putUploadedObject } from "../../../lib/object-storage";
import { withApiRoute } from "../../../lib/api-route";
import { AdminActionSchema, parseJsonWithSchema } from "../../../lib/validation-schemas";

type AdminAction =
  | {
      action: "updateSettings";
      welcomeBonus?: number;
      leadPrice?: number;
      minRechargeInr?: number;
      planPricing?: AppPricingSettings["planPricing"];
    }
  | {
      action: "createCoupon";
      code?: string;
      discountPercent?: number;
      creditAmount?: number;
      maxUses?: number;
      expiresAt?: string;
    }
  | { action: "toggleCoupon"; id?: string; active?: boolean }
  | {
      action: "createPopup";
      title?: string;
      header?: string;
      body?: string;
      footer?: string;
      imageUrl?: string;
      buttonText?: string;
      buttonUrl?: string;
      type?: string;
      duration?: number;
      backgroundColor?: string;
      accentColor?: string;
    }
  | {
      action: "updatePopup";
      id?: string;
      title?: string;
      header?: string;
      body?: string;
      footer?: string;
      imageUrl?: string;
      buttonText?: string;
      buttonUrl?: string;
      type?: string;
      duration?: number;
      backgroundColor?: string;
      accentColor?: string;
    }
  | { action: "togglePopup"; id?: string; active?: boolean }
  | { action: "deletePopup"; id?: string }
  | {
      action: "blockUser";
      uid?: string;
      mode?: "temporary" | "permanent" | "unblock";
      until?: string;
    }
  | { action: "deleteUser"; uid?: string }
  | { action: "promoCredit"; uid?: string; amount?: number; note?: string }
  | {
      action: "createUserPopup";
      uid?: string;
      title?: string;
      header?: string;
      body?: string;
      footer?: string;
      imageUrl?: string;
      buttonText?: string;
      buttonUrl?: string;
      type?: string;
      duration?: number;
      backgroundColor?: string;
      accentColor?: string;
    }
  | {
      action: "sendPushNotification";
      uid?: string;
      title?: string;
      body?: string;
      imageUrl?: string;
      buttonUrl?: string;
    }
  | { action: "importLeads"; leads?: Array<Record<string, unknown>> }
  | { action: "updateFlags"; flags?: Partial<FeatureFlagsMap> }
  | { action: "resolveError"; fingerprint?: string; resolved?: boolean }
  | { action: "resolveBulkErrors"; mode?: "all" | "old_versions" }
  | { action: "nudgeReadyUsers"; couponCode?: string; title?: string; body?: string; maxUsers?: number }
  | { action: "replayDeadLetterJob"; id?: string };

function numberValue(value: unknown, fallback = 0) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function popupImage(value: unknown) {
  const image = String(value || "").trim();
  if (!image) return "";
  if (image.startsWith("data:image/")) {
    try {
      validateUploadedImagePayload(image, { maxBytes: MAX_POPUP_UPLOAD_BYTES });
    } catch (err) {
      throw new Error(
        err instanceof Error
          ? err.message
          : "Popup image file contents must be PNG, JPEG, WebP, or GIF under 700 KB.",
      );
    }
    return image;
  }
  try {
    const url = new URL(image);
    if (url.protocol !== "https:" && url.protocol !== "http:") throw new Error("invalid");
    return url.href;
  } catch {
    throw new Error("Image URL must use http or https.");
  }
}

async function resolvePopupImageUpload(
  popupId: string,
  value: unknown,
): Promise<{
  imageUrl: string;
  imageStorageKey?: string | null;
  keepExistingStorageKey?: boolean;
}> {
  const trimmed = String(value || "").trim();
  if (!trimmed) {
    return { imageUrl: "", imageStorageKey: null };
  }
  if (trimmed.startsWith("/api/media/")) {
    return { imageUrl: trimmed, keepExistingStorageKey: true };
  }
  const validatedUrl = popupImage(trimmed);
  if (validatedUrl.startsWith("data:image/")) {
    const validated = validateUploadedImagePayload(validatedUrl, {
      maxBytes: MAX_POPUP_UPLOAD_BYTES,
    });
    const key = `popups/${popupId}/${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}.${validated.ext}`;
    const stored = await putUploadedObject({
      key,
      buffer: validated.buffer,
      mime: validated.mime,
    });
    const signedUrl = await getShortLivedObjectUrl(stored.storageKey, { expiresInSec: 900 });
    return {
      imageUrl: signedUrl,
      imageStorageKey: stored.storageKey,
    };
  }
  return { imageUrl: validatedUrl, imageStorageKey: null };
}

function popupUrl(value: unknown) {
  const url = String(value || "").trim();
  if (!url) return "";
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") throw new Error("invalid");
    return parsed.href;
  } catch {
    throw new Error("Popup button URL must use http or https.");
  }
}

function popupColor(value: unknown, fallback: string) {
  const color = String(value || "").trim();
  return /^#[0-9a-f]{6}$/i.test(color) ? color : fallback;
}

function popupDuration(value: unknown) {
  const duration = Number(value);
  return Number.isInteger(duration) && duration >= 0 && duration <= 60 ? duration : 0;
}

function text(value: unknown, maxLength: number) {
  return String(value || "").trim().slice(0, maxLength);
}

function protectAdminTarget(uid: string, adminUid: string) {
  if (uid === adminUid) throw new Error("You cannot modify your own admin account.");
}

function dateValue(value: unknown) {
  if (value && typeof value === "object" && "toDate" in value && typeof value.toDate === "function") {
    return value.toDate() as Date;
  }
  const date = value ? new Date(value as string | number | Date) : null;
  return date && !Number.isNaN(date.getTime()) ? date : null;
}

function applyProjection<C extends object>(cursor: C, projection: Record<string, unknown>): C {
  const candidate = cursor as C & { project?: (spec: Record<string, unknown>) => C };
  return typeof candidate?.project === "function" ? candidate.project(projection) : cursor;
}

const ADMIN_LEAD_PROJECTION = {
  _id: 1,
  id: 1,
  businessName: 1,
  name: 1,
  phone: 1,
  category: 1,
  city: 1,
  location: 1,
  status: 1,
  work: 1,
  buyerUid: 1,
  updatedAt: 1,
  createdAt: 1,
};

const ADMIN_USER_PROJECTION = {
  _id: 1,
  uid: 1,
  email: 1,
  displayName: 1,
  name: 1,
  walletBalance: 1,
  walletBalancePaise: 1,
  phoneVerified: 1,
  phoneE164: 1,
  lastActiveAt: 1,
  updatedAt: 1,
  createdAt: 1,
  blockedUntil: 1,
  permanentlyBlocked: 1,
  acquisitionSource: 1,
  acquisitionLandingPath: 1,
};

const ADMIN_TX_PROJECTION = {
  _id: 1,
  id: 1,
  uid: 1,
  type: 1,
  amount: 1,
  amountPaise: 1,
  balanceAfter: 1,
  leadName: 1,
  note: 1,
  coupon: 1,
  orderId: 1,
  paymentId: 1,
  createdAtIso: 1,
  createdAtMs: 1,
  createdAt: 1,
};

async function handleGet(request: NextRequest) {
  try {
    const admin = await requireAdmin(request);
    const rate = enforceRateLimit(`admin:${admin.uid}`, 120, 60 * 60 * 1000);
    if (!rate.allowed) {
      return NextResponse.json(
        { error: "Admin request rate limit reached." },
        { status: 429, headers: { "Retry-After": String(rate.retryAfter), "Cache-Control": "no-store" } },
      );
    }
    const { auth, db } = adminServices();
    const paging = parsePaginationParams(request.nextUrl.searchParams, {
      defaultLimit: 100,
      maxLimit: 100,
    });
    const fresh = request.nextUrl.searchParams.get("fresh") === "1";
    const syncFirestore = request.nextUrl.searchParams.get("syncFirestore") === "1";
    const searchLower = paging.q.toLowerCase();
    if (fresh) {
      invalidateCachePrefix("admin:dashboard");
    }

    const payload = await getOrLoadCached("admin:dashboard", 30_000, async () => {
      let quotaDegraded = isFirestoreQuotaOpen();
      const safeRead = async <T>(fn: () => Promise<T>, fallback: T): Promise<T> => {
        if (isFirestoreQuotaOpen()) {
          quotaDegraded = true;
          return fallback;
        }
        try {
          return await runFirestoreWithGuard(fn, 3000);
        } catch (error) {
          if (
            isQuotaExceededError(error) ||
            (error && typeof error === "object" && "code" in error && error.code === "DEADLINE_EXCEEDED")
          ) {
            quotaDegraded = true;
            return fallback;
          }
          throw error;
        }
      };

      const now = Date.now();
      const todayStart = new Date();
      todayStart.setHours(0, 0, 0, 0);
      const weekStart = now - 7 * 24 * 60 * 60 * 1000;
      const monthStart = now - 30 * 24 * 60 * 60 * 1000;
      const reportStart = new Date(new Date().getFullYear(), new Date().getMonth() - 11, 1);

      let totalLeadsCount = 0;
      let leadList: Array<Record<string, unknown> & { id: string }> = [];
      let mongoUsers: Array<Record<string, unknown>> = [];
      let mongoTransactions: Array<Record<string, unknown>> = [];
      let mongoProfilesById = new Map<string, Record<string, unknown>>();
      let mongoSettingsDoc: Record<string, unknown> | null = null;
      let mongoCoupons: Array<Record<string, unknown>> = [];
      let mongoPopups: Array<Record<string, unknown>> = [];
      let mongoMessages: Array<Record<string, unknown>> = [];

      if (isMongoConfigured()) {
        const [leadsCol, walletCol, profileCol, txCol, settingsCol, couponsCol, popupsCol, messagesCol] = await Promise.all([
          tryMongoCollection("leads"),
          tryMongoCollection("wallet_accounts"),
          tryMongoCollection("user_profiles"),
          tryMongoCollection("wallet_transactions"),
          tryMongoCollection("app_settings"),
          tryMongoCollection("coupons"),
          tryMongoCollection("popups"),
          tryMongoCollection("contact_messages"),
        ]);

        const [
          leadsSummary,
          usersArr,
          profilesArr,
          txArr,
          settingsDoc,
          couponsArr,
          popupsArr,
          messagesArr,
        ] = await Promise.all([
          leadsCol
            ? Promise.all([
                (typeof leadsCol.estimatedDocumentCount === "function"
                  ? leadsCol.estimatedDocumentCount()
                  : leadsCol.countDocuments()
                ).catch(() => 0),
                applyProjection(leadsCol.find({}), ADMIN_LEAD_PROJECTION)
                  .sort({ updatedAt: -1, createdAt: -1 })
                  .limit(20)
                  .toArray()
                  .catch(() => []),
              ])
            : Promise.resolve([0, []] as const),
          walletCol
            ? applyProjection(walletCol.find({}), ADMIN_USER_PROJECTION)
                .limit(500)
                .toArray()
                .catch(() => [])
            : Promise.resolve([]),
          profileCol
            ? applyProjection(profileCol.find({}), { _id: 1, uid: 1, displayName: 1, businessName: 1 })
                .limit(500)
                .toArray()
                .catch(() => [])
            : Promise.resolve([]),
          txCol
            ? applyProjection(
                txCol.find({ createdAtMs: { $gte: reportStart.getTime() } }),
                ADMIN_TX_PROJECTION,
              )
                .sort({ createdAtMs: -1 })
                .limit(2500)
                .toArray()
                .catch(() => [])
            : Promise.resolve([]),
          settingsCol ? settingsCol.findOne({ _id: "app" } as never).catch(() => null) : Promise.resolve(null),
          couponsCol ? couponsCol.find({}).sort({ createdAt: -1 }).limit(100).toArray().catch(() => []) : Promise.resolve([]),
          popupsCol ? popupsCol.find({}).sort({ createdAt: -1 }).limit(100).toArray().catch(() => []) : Promise.resolve([]),
          messagesCol ? messagesCol.find({}).sort({ createdAt: -1 }).limit(200).toArray().catch(() => []) : Promise.resolve([]),
        ]);

        totalLeadsCount = leadsSummary[0];
        leadList = leadsSummary[1].map((doc) => ({ ...doc, id: String(doc.id || doc._id) }));
        mongoUsers = usersArr;
        mongoProfilesById = new Map(profilesArr.map((p) => [String(p.uid || p._id), p]));
        mongoTransactions = txArr;
        mongoSettingsDoc = settingsDoc as Record<string, unknown> | null;
        mongoCoupons = couponsArr as Array<Record<string, unknown>>;
        mongoPopups = popupsArr as Array<Record<string, unknown>>;
        mongoMessages = messagesArr as Array<Record<string, unknown>>;
      }

      // Short-circuit legacy Firestore scans whenever MongoDB is configured & already seeded with users, unless ?syncFirestore=1 is requested.
      const mongoPrimaryReady = Boolean(isMongoConfigured() && mongoUsers.length > 0 && !syncFirestore);

      const [settingsSnapshot, couponsSnapshot, popupsSnapshot, contactMessagesSnapshot] = await Promise.all([
        mongoSettingsDoc || mongoPrimaryReady ? Promise.resolve(null) : safeRead(() => db.collection("settings").doc("app").get(), null),
        mongoCoupons.length || mongoPrimaryReady ? Promise.resolve(null) : safeRead(() => db.collection("coupons").orderBy("createdAt", "desc").limit(100).get(), null),
        mongoPopups.length || mongoPrimaryReady ? Promise.resolve(null) : safeRead(() => db.collection("popups").orderBy("createdAt", "desc").limit(100).get(), null),
        mongoMessages.length || mongoPrimaryReady ? Promise.resolve(null) : safeRead(() => db.collection("contactMessages").orderBy("createdAt", "desc").limit(200).get(), null),
      ]);

      if (!leadList.length && !mongoPrimaryReady) {
        const leadsSnap = await safeRead(() => db.collection("leads").limit(200).get(), null);
        if (leadsSnap) {
          totalLeadsCount = leadsSnap.size;
          leadList = leadsSnap.docs.map((item) => ({ id: item.id, ...item.data() })).slice(0, 20);
        }
      }

      let rawUsers: Array<{ id: string; data: Record<string, unknown> }> = [];
      const firestoreUsersSnap = mongoPrimaryReady
        ? null
        : await safeRead(() => db.collection("users").limit(200).get(), null);
      const firestoreUsersById = new Map<string, Record<string, unknown>>(
        firestoreUsersSnap ? firestoreUsersSnap.docs.map((doc) => [doc.id, (doc.data() || {}) as Record<string, unknown>]) : [],
      );
      if (mongoUsers.length > 0) {
        rawUsers = mongoUsers.map((doc) => {
          const uid = String(doc.uid || doc._id);
          const fsUser = firestoreUsersById.get(uid);
          return {
            id: uid,
            data: fsUser ? { ...fsUser, ...doc } : doc,
          };
        });
      } else if (firestoreUsersSnap) {
        rawUsers = firestoreUsersSnap.docs.map((doc) => ({ id: doc.id, data: doc.data() || {} }));
      }

      let transactions: Array<Record<string, unknown>> = [];
      const txByUid = new Map<string, Array<Record<string, unknown>>>();
      if (mongoTransactions.length > 0 || mongoPrimaryReady) {
        transactions = mongoTransactions;
        for (const tx of mongoTransactions) {
          const uidKey = String(tx.uid || "");
          if (!uidKey) continue;
          const list = txByUid.get(uidKey) || [];
          if (list.length < 50) {
            list.push({
              id: String(tx.id || tx._id || ""),
              type: String(tx.type || "topup"),
              amount: Number(tx.amount ?? 0),
              amountPaise: Number(tx.amountPaise ?? 0),
              balanceAfter: tx.balanceAfter ?? null,
              leadName: tx.leadName || null,
              note: tx.note || null,
              coupon: tx.coupon || null,
              orderId: tx.orderId || null,
              paymentId: tx.paymentId || null,
              createdAtIso: tx.createdAtIso || null,
              createdAt:
                typeof tx.createdAtMs === "number" && Number.isFinite(tx.createdAtMs)
                  ? { seconds: Math.floor(tx.createdAtMs / 1000), _seconds: Math.floor(tx.createdAtMs / 1000) }
                  : null,
            });
            txByUid.set(uidKey, list);
          }
        }
      } else {
        // Batched collectionGroup queries eliminate N+1 per-user wallet history reads (400+ -> 2).
        const [txSnap, ledgerSnap] = await Promise.all([
          safeRead(() => db.collectionGroup("transactions").limit(500).get(), null),
          safeRead(() => db.collectionGroup("ledger").limit(500).get(), null),
        ]);
        const mergeGroupedTx = (snap: FirebaseFirestore.QuerySnapshot | null) => {
          if (!snap) return;
          for (const doc of snap.docs) {
            const data = (doc.data() || {}) as Record<string, unknown>;
            const uidKey = String(data.uid || doc.ref?.path?.split("/")?.[1] || "");
            if (!uidKey) continue;
            const list = txByUid.get(uidKey) || [];
            if (list.length < 50 && !list.some((item) => item.id === doc.id)) {
              list.push({ id: doc.id, ...data });
              txByUid.set(uidKey, list);
            }
          }
        };
        if (txSnap) {
          transactions = txSnap.docs
            .map((item) => item.data())
            .filter((transaction) => {
              const createdAt = dateValue(transaction.createdAt);
              return createdAt && createdAt >= reportStart;
            });
          mergeGroupedTx(txSnap);
        }
        mergeGroupedTx(ledgerSnap);
      }

      const topupAmount = (transaction: Record<string, unknown>) =>
        transaction.type === "topup" ? Math.max(0, Number(transaction.amount ?? 0)) : 0;
      const todayTopup = transactions
        .filter((transaction) => (dateValue(transaction.createdAt)?.getTime() ?? 0) >= todayStart.getTime())
        .reduce((total, transaction) => total + topupAmount(transaction), 0);

      const monthlyReport = Array.from({ length: 12 }, (_, index) => {
        const date = new Date(new Date().getFullYear(), new Date().getMonth() - 11 + index, 1);
        const next = new Date(date.getFullYear(), date.getMonth() + 1, 1);
        const monthTransactions = transactions.filter((transaction) => {
          const createdAt = dateValue(transaction.createdAt);
          return createdAt && createdAt >= date && createdAt < next;
        });
        return {
          month: date.toISOString().slice(0, 7),
          topup: monthTransactions.reduce((total, transaction) => total + topupAmount(transaction), 0),
          leadPurchases: monthTransactions.filter((transaction) => transaction.type === "lead_purchase").length,
          promoCredits: monthTransactions
            .filter((transaction) => transaction.type === "admin_promo")
            .reduce((total, transaction) => total + Math.max(0, Number(transaction.amount ?? 0)), 0),
          newUsers: rawUsers.filter((user) => {
            const createdAt = dateValue(user.data.createdAt);
            return createdAt && createdAt >= date && createdAt < next;
          }).length,
        };
      });

      const needsAuthLookup = rawUsers
        .slice(0, 200)
        .some((item) => !item.data.email || (!mongoProfilesById.get(item.id)?.displayName && !item.data.displayName && !item.data.name));
      const authUsersList = needsAuthLookup
        ? await getOrLoadCached("admin:auth-users", 60_000, async () => {
            const res = await auth.listUsers(200).catch(() => ({ users: [] }));
            return res.users.map((record) => ({
              uid: record.uid,
              email: record.email || "",
              displayName: record.displayName || "",
            }));
          }).catch(() => [])
        : [];
      const authById = new Map(authUsersList.map((record) => [record.uid, record]));

      const users = rawUsers.slice(0, 200).map((item) => {
        const profileOverride = mongoProfilesById.get(item.id);
        const user = item.data;
        const authUser = authById.get(item.id) || null;
          const history = txByUid.get(item.id) || [];
          const userEmail = typeof user.email === "string" ? user.email : "";
          const walletPaise = Number(user.walletBalancePaise);
          const phoneVerified = Boolean(user.phoneVerified || user.phoneE164);
          const topupCount = history.filter((tx) => tx?.type === "topup").length;
          const acquisitionSource =
            typeof user.acquisitionSource === "string" && user.acquisitionSource.trim()
              ? user.acquisitionSource.trim()
              : "direct";
          const acquisitionLandingPath =
            typeof user.acquisitionLandingPath === "string" && user.acquisitionLandingPath.trim()
              ? user.acquisitionLandingPath.trim()
              : "/";
          const displayName =
            profileOverride?.displayName ||
            authUser?.displayName ||
            user.displayName ||
            user.name ||
            authUser?.email?.split("@")[0] ||
            userEmail.split("@")[0] ||
            `User ${item.id.slice(0, 6)}`;
          const resolvedBlockedUntil = dateValue(user.blockedUntil);
          const activeBlockedUntil =
            resolvedBlockedUntil && resolvedBlockedUntil.getTime() > Date.now()
              ? resolvedBlockedUntil.toISOString()
              : null;
          return {
            uid: item.id,
            email: authUser?.email || userEmail || "",
            displayName,
            walletBalance: Number(user.walletBalance ?? (Number.isFinite(walletPaise) ? walletPaise / 100 : 0)),
            lastActiveAt: user.lastActiveAt || user.updatedAt || user.createdAt || null,
            createdAt: user.createdAt || null,
            blockedUntil: activeBlockedUntil,
            permanentlyBlocked: Boolean(user.permanentlyBlocked),
            phoneVerified,
            topupCount,
            acquisitionSource,
            acquisitionLandingPath,
            history,
          };
      });

      const resolvedCoupons = mongoCoupons.length
        ? mongoCoupons.map((item) => ({
            ...item,
            id: String(item.id || item._id || item.code || ""),
            expiresAt: dateValue(item.expiresAt)?.toISOString() || null,
          }))
        : couponsSnapshot
          ? couponsSnapshot.docs.map((item) => ({
              id: item.id,
              ...item.data(),
              expiresAt: dateValue(item.get("expiresAt"))?.toISOString() || null,
            }))
          : [];
      const rawPopups: Array<Record<string, unknown> & { id: string }> = mongoPopups.length
        ? mongoPopups.map((item) => ({
            ...item,
            id: String(item.id || item._id || ""),
          }))
        : popupsSnapshot
          ? popupsSnapshot.docs.map((item) => ({
              id: item.id,
              ...item.data(),
            }))
          : [];
      const resolvedPopups = await Promise.all(
        rawPopups.map(async (item) => {
          const storageKey =
            typeof item.imageStorageKey === "string" && item.imageStorageKey
              ? item.imageStorageKey
              : "";
          if (!storageKey) return item;
          const signedUrl = await getShortLivedObjectUrl(storageKey, { expiresInSec: 900 }).catch(
            () => String(item.imageUrl || ""),
          );
          return { ...item, imageUrl: signedUrl };
        }),
      );
      const resolvedMessages = mongoMessages.length
        ? mongoMessages.map((item) => ({
            ...item,
            id: String(item.id || item._id || ""),
          }))
        : contactMessagesSnapshot
          ? contactMessagesSnapshot.docs.map((item) => ({
              id: item.id,
              ...item.data(),
            }))
          : [];

      const sourceCounts = new Map<string, number>();
      for (const u of users) {
        sourceCounts.set(u.acquisitionSource, (sourceCounts.get(u.acquisitionSource) || 0) + 1);
      }
      const topSources = Array.from(sourceCounts.entries())
        .map(([source, count]) => ({ source, count }))
        .sort((a, b) => b.count - a.count)
        .slice(0, 6);

      const rawSettings = mongoSettingsDoc || settingsSnapshot?.data() || {};
      const normalizedSettings = normalizeAppPricingSettings(rawSettings);
      return {
        settings: {
          ...rawSettings,
          ...normalizedSettings,
        },
        coupons: resolvedCoupons,
        leads: leadList.slice(0, 20),
        popups: resolvedPopups,
        contactMessages: resolvedMessages,
        stats: {
          leads: totalLeadsCount,
          users: rawUsers.length,
          coupons: resolvedCoupons.length,
          walletBalance: users.reduce((total, item) => total + Math.max(0, Number(item.walletBalance ?? 0)), 0),
          todayTopup,
          activeUsers: rawUsers.filter((item) => (dateValue(item.data.lastActiveAt || item.data.updatedAt)?.getTime() ?? 0) >= weekStart).length,
          inactiveWeek: rawUsers.filter((item) => {
            const active = dateValue(item.data.lastActiveAt || item.data.updatedAt || item.data.createdAt)?.getTime() ?? 0;
            return active < weekStart;
          }).length,
          inactiveMonth: rawUsers.filter((item) => {
            const active = dateValue(item.data.lastActiveAt || item.data.updatedAt || item.data.createdAt)?.getTime() ?? 0;
            return active < monthStart;
          }).length,
          phoneVerifiedUsers: users.filter((item) => item.phoneVerified).length,
          paidUsers: users.filter((item) => item.topupCount > 0).length,
          readyToNudgeUsers: users.filter((item) => item.phoneVerified && item.topupCount === 0).length,
          topSources,
        },
        monthlyReport,
        users,
        quotaDegraded,
      };
    });

    const filteredUsers = searchLower
      ? payload.users.filter((u) => {
          const hay = `${u.uid} ${u.email} ${u.displayName}`.toLowerCase();
          return hay.includes(searchLower);
        })
      : payload.users;
    const pagedUsers = paginateItems(filteredUsers, paging);
    const pagedLeads = paginateItems(payload.leads, paging);

    const [featureFlags, trackedErrors, deadLetterJobs, auditFeed] = await Promise.all([
      getFeatureFlags({ fresh: true }).catch(() => null),
      listErrorEvents(50).catch(() => []),
      listDeadLetterJobs({ status: "all", limit: 50 }).catch(() => []),
      listAuditLogs({ limit: 50 }).catch(() => ({
        entries: [],
        integrity: { valid: true, count: 0, brokenIndex: null, reason: null },
      })),
    ]);

    return NextResponse.json({
      ...payload,
      users: pagedUsers.items,
      leads: pagedLeads.items,
      coupons: payload.coupons.slice(0, 100),
      popups: payload.popups.slice(0, 100),
      contactMessages: payload.contactMessages.slice(0, 100),
      pagination: {
        users: pagedUsers.pagination,
        leads: pagedLeads.pagination,
      },
      ...(featureFlags ? { featureFlags } : {}),
      trackedErrors: trackedErrors.slice(0, 100),
      deadLetterJobs,
      auditLogs: auditFeed.entries,
      auditIntegrity: auditFeed.integrity,
      telemetry: getTelemetrySnapshot(15),
      latency: getLatencySummary(),
      slo: getSloSnapshot(),
    });
  } catch (error) {
    const resolved = resolveApiError(error, "Admin data could not be loaded.");
    return NextResponse.json(
      { error: resolved.error, ...(resolved.code ? { code: resolved.code } : {}) },
      { status: resolved.status },
    );
  }
}

export const GET = withApiRoute("/api/admin", handleGet);

async function handlePost(request: NextRequest) {
  try {
    const admin = await requireAdmin(request);
    const rate = enforceRateLimit(`admin:${admin.uid}`, 120, 60 * 60 * 1000);
    if (!rate.allowed) {
      return NextResponse.json(
        { error: "Admin request rate limit reached." },
        { status: 429, headers: { "Retry-After": String(rate.retryAfter), "Cache-Control": "no-store" } },
      );
    }
    const parsedBody = await parseJsonWithSchema(request, AdminActionSchema, {
      fallbackMessage: "Invalid admin request payload.",
    });
    if (!parsedBody.ok) return parsedBody.response;
    const body = parsedBody.data as AdminAction;
    const { db, messaging } = adminServices();
    const now = new Date();

    if (body.action === "updateSettings") {
      const normalizedSettings = validatePricingSettingsUpdate({
        minRechargeInr: body.minRechargeInr ?? 1,
        planPricing: body.planPricing,
      });
      const settingsPayload = {
        ...normalizedSettings,
        updatedAt: now,
        updatedBy: admin.email,
      };
      let savedMongo = false;
      const settingsCol = await tryMongoCollection<{ _id: string }>("app_settings");
      if (settingsCol) {
        await settingsCol
          .updateOne(
            { _id: "app" },
            { $set: settingsPayload },
            { upsert: true },
          )
          .then(() => {
            savedMongo = true;
          })
          .catch(() => undefined);
      }
      if (!isFirestoreQuotaOpen()) {
        await runFirestoreWithGuard(
          () =>
            db
              .collection("settings")
              .doc("app")
              .set(settingsPayload, { merge: true }),
          3000,
        ).catch((error) => {
          if (!savedMongo || !isQuotaExceededError(error)) throw error;
        });
      }
      const clientIp = extractClientIp(request.headers);
      await recordAuditEvent({
        actorUid: admin.uid,
        actorRole: "admin",
        action: "admin.settings_updated",
        targetType: "settings",
        targetId: "app",
        ip: clientIp,
        details: {
          minRechargeInr: normalizedSettings.minRechargeInr,
          starterPriceInr: normalizedSettings.planPricing.starter.priceInr,
          proPriceInr: normalizedSettings.planPricing.pro.priceInr,
          agencyPriceInr: normalizedSettings.planPricing.agency.priceInr,
        },
        now,
      });
      invalidateCachePrefix("admin:");
      return NextResponse.json({
        message: "Settings saved.",
        settings: normalizedSettings,
      });
    }

    if (body.action === "createCoupon") {
      const code = body.code?.trim().toUpperCase();
      const discountPercent = numberValue(body.discountPercent);
      const creditAmount = numberValue(body.creditAmount);
      const maxUses = numberValue(body.maxUses, 0);
      const expiryInput = body.expiresAt?.trim();
      const expiresAt = expiryInput && /^\d{4}-\d{2}-\d{2}$/.test(expiryInput)
        ? new Date(`${expiryInput}T23:59:59.999Z`)
        : null;
      if (code === "LEAD100") {
        throw new Error("LEAD100 is reserved for its built-in wallet credit.");
      }
      if (
        !code ||
        !/^[A-Z0-9_-]{3,32}$/.test(code) ||
        (discountPercent <= 0 && creditAmount <= 0) ||
        !Number.isInteger(discountPercent) ||
        !Number.isInteger(creditAmount) ||
        discountPercent > 100 ||
        discountPercent < 0 ||
        creditAmount < 0 ||
        !Number.isInteger(maxUses) ||
        maxUses < 0 ||
        !expiresAt ||
        Number.isNaN(expiresAt.getTime()) ||
        expiresAt.getTime() <= now.getTime()
      ) {
        throw new Error("Enter a code, valid offer details, and a future expiry date.");
      }
      const couponDoc = {
        id: code,
        code,
        discountPercent,
        creditAmount,
        maxUses,
        expiresAt,
        uses: 0,
        reservedUses: 0,
        active: true,
        createdAt: now,
        createdBy: admin.email,
      };
      const couponsCol = await tryMongoCollection("coupons");
      if (couponsCol) {
        const existingMongo = await couponsCol.findOne({ code }).catch(() => null);
        if (existingMongo) throw new Error("A coupon with that code already exists.");
        await couponsCol.updateOne({ _id: code } as never, { $set: couponDoc }, { upsert: true }).catch(() => undefined);
      }
      if (!isFirestoreQuotaOpen()) {
        const existingCoupon = await runFirestoreWithGuard(
          () => db.collection("coupons").where("code", "==", code).limit(1).get(),
          3000,
        ).catch((err) => {
          if (couponsCol && isQuotaExceededError(err)) return null;
          throw err;
        });
        if (existingCoupon && !existingCoupon.empty) {
          throw new Error("A coupon with that code already exists.");
        }
        const ref = db.collection("coupons").doc(code);
        await runFirestoreWithGuard(() => ref.set(couponDoc), 3000).catch((err) => {
          if (!couponsCol || !isQuotaExceededError(err)) throw err;
        });
      }
      await recordAuditEvent({
        actorUid: admin.uid,
        actorRole: "admin",
        action: "admin.coupon_created",
        targetType: "coupon",
        targetId: code,
        ip: extractClientIp(request.headers),
        now,
      });
      invalidateCachePrefix("admin:");
      return NextResponse.json({ message: "Coupon created.", id: code });
    }

    if (body.action === "toggleCoupon") {
      if (!body.id) throw new Error("Coupon id is required.");
      const couponsCol = await tryMongoCollection("coupons");
      if (couponsCol) {
        await couponsCol
          .updateOne({ $or: [{ _id: body.id }, { id: body.id }] } as never, {
            $set: { active: Boolean(body.active), updatedAt: now },
          })
          .catch(() => undefined);
      }
      if (!isFirestoreQuotaOpen()) {
        await runFirestoreWithGuard(
          () => db.collection("coupons").doc(body.id!).update({ active: Boolean(body.active), updatedAt: now }),
          3000,
        ).catch((err) => {
          if (!couponsCol || !isQuotaExceededError(err)) throw err;
        });
      }
      await recordAuditEvent({
        actorUid: admin.uid,
        actorRole: "admin",
        action: "admin.coupon_toggled",
        targetType: "coupon",
        targetId: body.id,
        ip: extractClientIp(request.headers),
        details: { active: Boolean(body.active) },
        now,
      });
      invalidateCachePrefix("admin:");
      return NextResponse.json({ message: "Coupon updated." });
    }

    if (body.action === "createPopup") {
      const title = body.title?.trim();
      const header = body.header?.trim();
      const popupBody = body.body?.trim();
      const type = body.type?.trim();
      if (
        !title ||
        !popupBody ||
        !type ||
        !/^(style-[1-9]|style-10)$/.test(type)
      ) {
        throw new Error(
          "Popup title, message and one of the 10 popup styles are required.",
        );
      }
      const popupId = crypto.randomUUID().replace(/-/g, "").slice(0, 20);
      const popupMedia = await resolvePopupImageUpload(popupId, body.imageUrl);
      const popupDoc = {
        id: popupId,
        title,
        header: header || "",
        body: popupBody,
        footer: body.footer?.trim() || "",
        imageUrl: popupMedia.imageUrl,
        ...(popupMedia.imageStorageKey ? { imageStorageKey: popupMedia.imageStorageKey } : {}),
        buttonText: text(body.buttonText, 100),
        buttonUrl: popupUrl(body.buttonUrl),
        duration: popupDuration(body.duration),
        backgroundColor: popupColor(body.backgroundColor, "#ffffff"),
        accentColor: popupColor(body.accentColor, "#bbef75"),
        type,
        active: true,
        createdAt: now,
        createdBy: admin.email,
      };
      const popupsCol = await tryMongoCollection("popups");
      if (popupsCol) {
        await popupsCol.updateOne({ _id: popupId } as never, { $set: popupDoc }, { upsert: true }).catch(() => undefined);
      }
      if (!isFirestoreQuotaOpen()) {
        await runFirestoreWithGuard(() => db.collection("popups").doc(popupId).set(popupDoc), 3000).catch((err) => {
          if (!popupsCol || !isQuotaExceededError(err)) throw err;
        });
      }
      invalidateCachePrefix("admin:");
      return NextResponse.json({ message: "Popup sent to users.", id: popupId });
    }

    if (body.action === "togglePopup") {
      if (!body.id) throw new Error("Popup id is required.");
      const popupsCol = await tryMongoCollection("popups");
      if (popupsCol) {
        await popupsCol
          .updateOne({ $or: [{ _id: body.id }, { id: body.id }] } as never, {
            $set: { active: Boolean(body.active), updatedAt: now },
          })
          .catch(() => undefined);
      }
      if (!isFirestoreQuotaOpen()) {
        await runFirestoreWithGuard(
          () => db.collection("popups").doc(body.id!).update({ active: Boolean(body.active), updatedAt: now }),
          3000,
        ).catch((err) => {
          if (!popupsCol || !isQuotaExceededError(err)) throw err;
        });
      }
      invalidateCachePrefix("admin:");
      return NextResponse.json({ message: "Popup updated." });
    }

    if (body.action === "updatePopup") {
      const title = body.title?.trim();
      const popupBody = body.body?.trim();
      const type = body.type?.trim();
      if (
        !body.id ||
        !title ||
        !popupBody ||
        !type ||
        !/^(style-[1-9]|style-10)$/.test(type)
      ) {
        throw new Error(
          "Popup id, title, message and a valid style are required.",
        );
      }
      const popupMedia = await resolvePopupImageUpload(body.id, body.imageUrl);
      const updateDoc = {
        title,
        header: body.header?.trim() || "",
        body: popupBody,
        footer: body.footer?.trim() || "",
        ...(!popupMedia.keepExistingStorageKey
          ? {
              imageUrl: popupMedia.imageUrl,
              imageStorageKey: popupMedia.imageStorageKey ?? null,
            }
          : {}),
        buttonText: text(body.buttonText, 100),
        buttonUrl: popupUrl(body.buttonUrl),
        duration: popupDuration(body.duration),
        backgroundColor: popupColor(body.backgroundColor, "#ffffff"),
        accentColor: popupColor(body.accentColor, "#bbef75"),
        type,
        updatedAt: now,
        updatedBy: admin.email,
      };
      const popupsCol = await tryMongoCollection("popups");
      if (popupsCol) {
        await popupsCol
          .updateOne({ $or: [{ _id: body.id }, { id: body.id }] } as never, { $set: updateDoc })
          .catch(() => undefined);
      }
      if (!isFirestoreQuotaOpen()) {
        await runFirestoreWithGuard(() => db.collection("popups").doc(body.id!).update(updateDoc), 3000).catch((err) => {
          if (!popupsCol || !isQuotaExceededError(err)) throw err;
        });
      }
      invalidateCachePrefix("admin:");
      return NextResponse.json({ message: "Popup updated." });
    }

    if (body.action === "deletePopup") {
      if (!body.id) throw new Error("Popup id is required.");
      const popupsCol = await tryMongoCollection("popups");
      if (popupsCol) {
        await popupsCol.deleteOne({ $or: [{ _id: body.id }, { id: body.id }] } as never).catch(() => undefined);
      }
      if (!isFirestoreQuotaOpen()) {
        await runFirestoreWithGuard(() => db.collection("popups").doc(body.id!).delete(), 3000).catch((err) => {
          if (!popupsCol || !isQuotaExceededError(err)) throw err;
        });
      }
      invalidateCachePrefix("admin:");
      return NextResponse.json({ message: "Popup deleted." });
    }

    if (body.action === "blockUser") {
      if (!body.uid) throw new Error("User id is required.");
      const targetUid = body.uid;
      protectAdminTarget(targetUid, admin.uid);
      const target = await runWithTimeout(
        () => adminServices().auth.getUser(targetUid),
        8000,
        "Authentication lookup timed out. Please try again.",
      );
      const allowedEmails = (process.env.ADMIN_EMAILS || "").split(",").map((email) => email.trim().toLowerCase()).filter(Boolean);
      if (target.email && allowedEmails.includes(target.email.toLowerCase())) throw new Error("Admin accounts cannot be blocked here.");
      const update =
        body.mode === "permanent"
          ? { permanentlyBlocked: true, blockedUntil: null }
          : body.mode === "temporary"
            ? {
                permanentlyBlocked: false,
                blockedUntil: (() => {
                  const until = body.until ? new Date(body.until) : new Date(Date.now() + 24 * 60 * 60 * 1000);
                  if (Number.isNaN(until.getTime()) || until.getTime() <= Date.now()) throw new Error("Temporary block must end in the future.");
                  return until;
                })(),
              }
            : { permanentlyBlocked: false, blockedUntil: null };
      if (body.mode === "unblock") {
        await clearSecurityActivity(db, body.uid);
        resetUserRateLimits(body.uid);
        await recordAuditEvent({
          actorUid: admin.uid,
          actorRole: "admin",
          action: "admin.user_unblocked",
          targetType: "user",
          targetId: body.uid,
          ip: extractClientIp(request.headers),
          now,
        });
        invalidateUserAccessCache(body.uid);
        invalidateCachePrefix("admin:");
        return NextResponse.json({ message: "User unblocked." });
      }
      await db
        .collection("users")
        .doc(body.uid)
        .set({ ...update, updatedAt: now }, { merge: true })
        .catch((error) => {
          if (!isQuotaExceededError(error)) throw error;
        });
      await syncWalletAccountToMongo(body.uid, update, now);
      resetUserRateLimits(body.uid);
      await recordAuditEvent({
        actorUid: admin.uid,
        actorRole: "admin",
        action: "admin.user_blocked",
        targetType: "user",
        targetId: body.uid,
        ip: extractClientIp(request.headers),
        details: { mode: body.mode || "permanent", until: body.until || null },
        now,
      });
      invalidateUserAccessCache(body.uid);
      invalidateCachePrefix("admin:");
      return NextResponse.json({
        message: "User access updated.",
      });
    }

    if (body.action === "deleteUser") {
      if (!body.uid) throw new Error("User id is required.");
      const targetUid = body.uid;
      protectAdminTarget(targetUid, admin.uid);
      const target = await runWithTimeout(
        () => adminServices().auth.getUser(targetUid),
        8000,
        "Authentication lookup timed out. Please try again.",
      );
      const allowedEmails = (process.env.ADMIN_EMAILS || "").split(",").map((email) => email.trim().toLowerCase()).filter(Boolean);
      if (target.email && allowedEmails.includes(target.email.toLowerCase())) throw new Error("Admin accounts cannot be deleted here.");
      await db.recursiveDelete(db.collection("users").doc(body.uid)).catch((error) => {
        if (!isQuotaExceededError(error)) throw error;
      });
      if (isMongoConfigured()) {
        const [walletCol, txCol, savedCol, profCol, intCol, outCol, waCol, igCol, gmCol] = await Promise.all([
          tryMongoCollection("wallet_accounts"),
          tryMongoCollection("wallet_transactions"),
          tryMongoCollection("saved_leads"),
          tryMongoCollection("user_profiles"),
          tryMongoCollection("user_integrations"),
          tryMongoCollection("outreach_history"),
          tryMongoCollection("whatsapp_sessions"),
          tryMongoCollection("instagram_sessions"),
          tryMongoCollection("google_messages_sessions"),
        ]);
        await Promise.all([
          walletCol?.deleteOne({ _id: body.uid } as never).catch(() => undefined),
          txCol?.deleteMany({ uid: body.uid }).catch(() => undefined),
          savedCol?.deleteMany({ userId: body.uid }).catch(() => undefined),
          profCol?.deleteOne({ _id: body.uid } as never).catch(() => undefined),
          intCol?.deleteOne({ _id: body.uid } as never).catch(() => undefined),
          outCol?.deleteMany({ userId: body.uid }).catch(() => undefined),
          waCol?.deleteOne({ _id: body.uid } as never).catch(() => undefined),
          igCol?.deleteOne({ _id: body.uid } as never).catch(() => undefined),
          gmCol?.deleteOne({ _id: body.uid } as never).catch(() => undefined),
        ]);
      }
      await adminServices()
        .auth.deleteUser(body.uid)
        .catch((error: unknown) => {
          const code =
            error && typeof error === "object" && "code" in error
              ? String(error.code)
              : "";
          if (code !== "auth/user-not-found") throw error;
        });
      await recordAuditEvent({
        actorUid: admin.uid,
        actorRole: "admin",
        action: "admin.user_deleted",
        targetType: "user",
        targetId: body.uid,
        ip: extractClientIp(request.headers),
        now,
      });
      invalidateCachePrefix("admin:");
      return NextResponse.json({ message: "User deleted." });
    }

    if (body.action === "promoCredit") {
      const amount = numberValue(body.amount);
      if (!body.uid || !Number.isInteger(amount) || amount <= 0 || amount > 100000)
        throw new Error("Enter a promo amount between ₹1 and ₹100000.");
      const note = text(body.note, 500) || "Admin promotional credit";
      const userRef = db.collection("users").doc(body.uid);
      const entryId = `promo_${crypto.randomUUID()}`;
      const ledgerRef = userRef.collection("ledger").doc(entryId);
      const transactionRef = userRef.collection("transactions").doc(entryId);
      const amountPaise = rupeesToPaise(amount);
      let updatedBalancePaise = 0;
      let promoEntry: Record<string, unknown> = {
        type: "admin_promo",
        amount,
        amountPaise,
        balanceAfterPaise: 0,
        note,
        createdAt: now,
        createdBy: admin.email,
      };
      let firestoreCredited = false;
      if (!isFirestoreQuotaOpen()) {
        try {
          await runFirestoreWithGuard(
            () =>
              db.runTransaction(async (transaction) => {
                const snapshot = await transaction.get(userRef);
                if (!snapshot.exists) throw new Error("User account was not found.");
                updatedBalancePaise = getWalletBalancePaise(snapshot.data() || {}) + amountPaise;
                promoEntry = {
                  ...promoEntry,
                  balanceAfterPaise: updatedBalancePaise,
                };
                transaction.set(userRef, walletBalanceFields(updatedBalancePaise, now), { merge: true });
                transaction.set(ledgerRef, promoEntry);
                transaction.set(transactionRef, promoEntry);
              }),
            3500,
          );
          firestoreCredited = true;
        } catch (error) {
          if (!isQuotaExceededError(error) || !isMongoConfigured()) throw error;
        }
      }
      if (!firestoreCredited) {
        if (!isMongoConfigured()) {
          throw new Error("Database quota is temporarily exceeded. Please try again in a moment.");
        }
        const walletCol = await tryMongoCollection("wallet_accounts");
        const updatedWallet = walletCol
          ? await walletCol.findOneAndUpdate(
              { _id: body.uid } as never,
              { $inc: { walletBalancePaise: amountPaise }, $set: { updatedAt: now } },
              { returnDocument: "after" },
            )
          : null;
        if (!updatedWallet) throw new Error("User account was not found.");
        updatedBalancePaise = Number(updatedWallet.walletBalancePaise ?? amountPaise);
        promoEntry = { ...promoEntry, balanceAfterPaise: updatedBalancePaise };
      }

      if (isMongoConfigured()) {
        await Promise.all([
          syncWalletAccountToMongo(body.uid, walletBalanceFields(updatedBalancePaise, now), now),
          recordWalletTransactionToMongo(body.uid, entryId, promoEntry, now),
        ]);
      }
      await recordAuditEvent({
        actorUid: admin.uid,
        actorRole: "admin",
        action: "admin.promo_credited",
        targetType: "wallet",
        targetId: body.uid,
        ip: extractClientIp(request.headers),
        details: { amountPaise },
        now,
      });
      invalidateCachePrefix("admin:");
      return NextResponse.json({ message: "Promo cash added." });
    }

    if (body.action === "createUserPopup") {
      const title = body.title?.trim();
      const popupBody = body.body?.trim();
      const type = body.type?.trim();
      if (
        !body.uid ||
        !title ||
        !popupBody ||
        !type ||
        !/^(style-[1-9]|style-10)$/.test(type)
      )
        throw new Error("User, title, message and a valid style are required.");
      const popupId = crypto.randomUUID().replace(/-/g, "").slice(0, 20);
      const popupMedia = await resolvePopupImageUpload(popupId, body.imageUrl);
      const personalPopupDoc = {
        id: popupId,
        targetUserId: body.uid,
        title,
        header: body.header?.trim() || "",
        body: popupBody,
        footer: body.footer?.trim() || "",
        imageUrl: popupMedia.imageUrl,
        ...(popupMedia.imageStorageKey ? { imageStorageKey: popupMedia.imageStorageKey } : {}),
        buttonText: text(body.buttonText, 100),
        buttonUrl: popupUrl(body.buttonUrl),
        duration: popupDuration(body.duration),
        backgroundColor: popupColor(body.backgroundColor, "#ffffff"),
        accentColor: popupColor(body.accentColor, "#bbef75"),
        type,
        active: true,
        createdAt: now,
        createdBy: admin.email,
      };
      const popupsCol = await tryMongoCollection("popups");
      if (popupsCol) {
        await popupsCol.updateOne({ _id: popupId } as never, { $set: personalPopupDoc }, { upsert: true }).catch(() => undefined);
      }
      if (!isFirestoreQuotaOpen()) {
        await runFirestoreWithGuard(() => db.collection("popups").doc(popupId).set(personalPopupDoc), 3000).catch((err) => {
          if (!popupsCol || !isQuotaExceededError(err)) throw err;
        });
      }
      invalidateCachePrefix("admin:");
      return NextResponse.json({ message: "Personal popup sent.", id: popupId });
    }

    if (body.action === "sendPushNotification") {
      const title = text(body.title, 120);
      const pushBody = text(body.body, 500);
      if (!title || !pushBody) throw new Error("Notification title and message are required.");
      const imageUrl = body.imageUrl ? popupImage(body.imageUrl) : "";
      const buttonUrl = body.buttonUrl ? popupUrl(body.buttonUrl) : "";
      if (isFirestoreQuotaOpen()) {
        throw new Error("Push notification device tokens are temporarily unavailable during database quota recovery.");
      }
      // Single collectionGroup query eliminates N+1 pushTokens reads across users (1+N -> 1).
      const targetPushUid = typeof body.uid === "string" ? body.uid.trim() : "";
      const tokenSnapshot = targetPushUid
        ? await runFirestoreWithGuard(() => db.collection("users").doc(targetPushUid).collection("pushTokens").get(), 3500)
        : await runFirestoreWithGuard(() => db.collectionGroup("pushTokens").limit(1000).get(), 3500);
      const tokens: string[] = [];
      tokenSnapshot.docs.forEach((tokenDoc) => {
        const token = tokenDoc.data().token;
        if (typeof token === "string" && token) tokens.push(token);
      });
      let sent = 0;
      let failed = 0;
      for (let index = 0; index < tokens.length; index += 500) {
        const response = await messaging.sendEachForMulticast({
          tokens: tokens.slice(index, index + 500),
          notification: { title, body: pushBody, ...(imageUrl ? { imageUrl } : {}) },
          data: { url: buttonUrl || "/" },
          webpush: {
            notification: {
              icon: "https://leadglut.in/icon-192.png",
              badge: "https://leadglut.in/icon-48.png",
            },
            fcmOptions: buttonUrl ? { link: buttonUrl } : undefined,
          },
        });
        sent += response.successCount;
        failed += response.failureCount;
      }
      return NextResponse.json({ message: `Push notification sent to ${sent} device${sent === 1 ? "" : "s"}.`, sent, failed });
    }

    if (body.action === "importLeads") {
      const result = await importAdminLeadsToStores(
        db,
        Array.isArray(body.leads) ? body.leads : [],
        admin.email,
        now,
      );
      return NextResponse.json({
        message: `${result.imported} available lead${result.imported === 1 ? "" : "s"} imported.${result.skipped ? ` ${result.skipped} skipped (invalid phone or name).` : ""}${result.quotaDegraded ? " (Saved in MongoDB; Firestore sync deferred due to quota)" : ""}`,
        imported: result.imported,
        skipped: result.skipped,
      });
    }

    if (body.action === "updateFlags") {
      const updated = await updateFeatureFlags(body.flags || {}, admin.email || admin.uid);
      await recordAuditEvent({
        actorUid: admin.uid,
        actorRole: "admin",
        action: "admin.feature_flags_updated",
        targetType: "feature_flags",
        targetId: "global",
        ip: extractClientIp(request.headers),
        details: { keys: Object.keys(body.flags || {}) },
        now,
      });
      invalidateCachePrefix("admin:");
      return NextResponse.json({
        message: "Feature flags updated.",
        featureFlags: updated,
      });
    }

    if (body.action === "resolveError") {
      const fingerprint = typeof body.fingerprint === "string" ? body.fingerprint.trim() : "";
      if (!fingerprint) throw new Error("Error fingerprint is required.");
      await resolveErrorEvent(fingerprint, body.resolved !== false);
      const trackedErrors = await listErrorEvents(50);
      return NextResponse.json({
        message: body.resolved !== false ? "Error marked resolved." : "Error reopened.",
        trackedErrors,
      });
    }

    if (body.action === "resolveBulkErrors") {
      const mode = body.mode === "all" ? "all" : "old_versions";
      const summary = await resolveBulkErrorEvents({ mode });
      await recordAuditEvent({
        actorUid: admin.uid,
        actorRole: "admin",
        action: "admin.errors_bulk_resolved",
        targetType: "error_events",
        targetId: mode,
        ip: extractClientIp(request.headers),
        details: summary,
        now,
      });
      const trackedErrors = await listErrorEvents(50);
      return NextResponse.json({
        message:
          summary.modifiedCount > 0
            ? `Resolved ${summary.modifiedCount} ${mode === "all" ? "open" : "old-build"} error${summary.modifiedCount === 1 ? "" : "s"}.`
            : "No matching open errors needed cleanup.",
        modifiedCount: summary.modifiedCount,
        trackedErrors,
      });
    }

    if (body.action === "nudgeReadyUsers") {
      const couponCode = text(body.couponCode, 32).toUpperCase();
      const maxUsers = Math.max(1, Math.min(25, Math.round(numberValue(body.maxUsers, 25))));
      const popupTitle = text(body.title, 120) || "Your verified LeadGlut workspace is ready";
      const defaultMsg = couponCode
        ? `Your +91 number is verified! Top up your wallet from the dashboard (use coupon ${couponCode}) to unlock verified local business leads & launch WhatsApp outreach.`
        : "Your +91 number is verified! Top up your wallet in 30 seconds to unlock verified local business leads & start WhatsApp outreach.";
      const popupBody = text(body.body, 500) || defaultMsg;

      const targets: string[] = [];
      if (isMongoConfigured()) {
        const [walletCol, txCol] = await Promise.all([
          tryMongoCollection<Record<string, unknown>>("wallet_accounts"),
          tryMongoCollection<Record<string, unknown>>("wallet_transactions"),
        ]);
        if (walletCol) {
          const verifiedAccounts = await walletCol
            .find({
              phoneVerified: true,
              permanentlyBlocked: { $ne: true },
              walletBalancePaise: { $lte: 0 },
            })
            .project({ _id: 1, uid: 1, blockedUntil: 1 })
            .limit(100)
            .toArray()
            .catch(() => []);
          const topupUids = new Set<string>();
          if (txCol && verifiedAccounts.length > 0) {
            const candidateIds = verifiedAccounts.map((a) => String(a.uid || a._id || "")).filter(Boolean);
            const topups = await txCol
              .find({ uid: { $in: candidateIds }, type: { $in: ["razorpay_topup", "razorpay_subscription"] } })
              .project({ uid: 1 })
              .toArray()
              .catch(() => []);
            for (const tx of topups) {
              if (tx.uid) topupUids.add(String(tx.uid));
            }
          }
          for (const acc of verifiedAccounts) {
            const uid = String(acc.uid || acc._id || "");
            const blockedUntil = acc.blockedUntil ? new Date(acc.blockedUntil as string | number | Date) : null;
            const isTempBlocked = blockedUntil && !Number.isNaN(blockedUntil.getTime()) && blockedUntil.getTime() > now.getTime();
            if (uid && uid !== admin.uid && !topupUids.has(uid) && !isTempBlocked) {
              targets.push(uid);
              if (targets.length >= maxUsers) break;
            }
          }
        }
      }

      if (targets.length > 0) {
        const userPopupsCol = isMongoConfigured() ? await tryMongoCollection("user_popups") : null;
        await Promise.allSettled(
          targets.map(async (uid) => {
            const popupId = `nudge_${now.getTime()}_${uid.slice(0, 6)}`;
            const popupDoc = {
              id: popupId,
              uid,
              title: popupTitle,
              header: "Ready to unlock leads",
              body: popupBody,
              footer: couponCode ? `Apply code ${couponCode} in Wallet` : "Quick UPI & Card top-up ready",
              imageUrl: "",
              buttonText: "Open Wallet ->",
              buttonUrl: "/?tab=Wallet",
              duration: 0,
              backgroundColor: "#ffffff",
              accentColor: "#bbef75",
              type: "style-2",
              active: true,
              dismissed: false,
              createdAt: now,
              createdBy: admin.email,
            };
            if (userPopupsCol) {
              await userPopupsCol.updateOne({ _id: popupId } as never, { $set: popupDoc }, { upsert: true }).catch(() => undefined);
            }
            if (!isFirestoreQuotaOpen()) {
              await runFirestoreWithGuard(
                () => db.collection("users").doc(uid).collection("popups").doc(popupId).set(popupDoc),
                2500,
              ).catch(() => undefined);
            }
          }),
        );
      }

      await recordAuditEvent({
        actorUid: admin.uid,
        actorRole: "admin",
        action: "admin.nudge_ready_users",
        targetType: "funnel",
        targetId: couponCode || "no_coupon",
        ip: extractClientIp(request.headers),
        details: { nudged: targets.length, couponCode: couponCode || null },
        now,
      });
      invalidateCachePrefix("admin:");
      return NextResponse.json({
        message:
          targets.length > 0
            ? `Sent warm Wallet nudge popup to ${targets.length} verified user${targets.length === 1 ? "" : "s"}.`
            : "No un-topup verified users currently waiting in the nudge queue.",
        nudged: targets.length,
      });
    }

    if (body.action === "replayDeadLetterJob") {
      const dlqId = typeof body.id === "string" ? body.id.trim() : "";
      if (!dlqId) throw new Error("Dead-letter job ID is required.");
      const replayed = await replayDeadLetterJob({ dlqId, now });
      await recordAuditEvent({
        actorUid: admin.uid,
        actorRole: "admin",
        action: "admin.dlq_replayed",
        targetType: "dead_letter_job",
        targetId: dlqId,
        ip: extractClientIp(request.headers),
        details: { sourceQueue: replayed.sourceQueue, sourceJobId: replayed.sourceJobId },
        now,
      });
      const deadLetterJobs = await listDeadLetterJobs({ status: "all", limit: 50 });
      return NextResponse.json({
        message: `Job ${replayed.sourceJobId} re-queued on ${replayed.sourceQueue}.`,
        replayed,
        deadLetterJobs,
      });
    }

    throw new Error("Unknown admin action.");
  } catch (error) {
    const resolved = resolveApiError(error, "Admin action failed.", 400);
    return NextResponse.json(
      { error: resolved.error, ...(resolved.code ? { code: resolved.code } : {}) },
      { status: resolved.status },
    );
  }
}

export const POST = withApiRoute("/api/admin", handlePost);
