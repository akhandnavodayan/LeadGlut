"use strict";

const crypto = require("node:crypto");
const { isFirestoreQuotaOpen, isQuotaExceededError, runFirestoreWithGuard } = require("./api-errors");
const { canonicalEmail } = require("./email-identity");
const { MAX_POPUP_UPLOAD_BYTES, validateUploadedImagePayload } = require("./media-validation");
const { isMongoConfigured, MongoStoreError, tryMongoCollection } = require("./mongo-client");
const { scopeMongoFilter } = require("./mongo-rls");
const { getShortLivedObjectUrl, putUploadedObject } = require("./object-storage");
const { logger } = require("./structured-logger");
const { invalidateCachePrefix } = require("./ttl-cache");
const {
  WalletOperationError,
  creditVerifiedWalletOrder,
  getWalletBalancePaise,
  reserveWalletOrder,
} = require("./wallet-ledger");

const MANUAL_UPI_COLLECTION = "manual_upi_requests";
const MANUAL_UPI_UTR_RE = /^\d{12}$/;
const MAX_MANUAL_UPI_PENDING_PER_USER = 3;
const MAX_MANUAL_UPI_AMOUNT_INR = 10_000;
const DUPLICATE_UTR_MESSAGE = "This UTR has already been submitted.";

function normalizeManualUtr(raw) {
  if (typeof raw !== "string") {
    throw new WalletOperationError(
      "UTR must be a 12-digit numeric reference number.",
      400,
      "INVALID_UTR",
    );
  }
  const clean = raw.trim();
  if (!MANUAL_UPI_UTR_RE.test(clean)) {
    throw new WalletOperationError(
      "UTR must be exactly 12 numeric digits (no spaces or letters).",
      400,
      "INVALID_UTR",
    );
  }
  return clean;
}

function normalizeManualAmountInr(rawAmount, minRechargeInr = 1) {
  const minAllowed = Math.max(1, Math.min(5000, Math.round(Number(minRechargeInr) || 1)));
  const amount = Number(rawAmount);
  if (!Number.isInteger(amount) || amount < minAllowed || amount > MAX_MANUAL_UPI_AMOUNT_INR) {
    throw new WalletOperationError(
      `Recharge amount must be a whole rupee between ₹${minAllowed.toLocaleString("en-IN")} and ₹${MAX_MANUAL_UPI_AMOUNT_INR.toLocaleString("en-IN")}.`,
      400,
      "INVALID_RECHARGE_AMOUNT",
      { minRechargeInr: minAllowed, maxRechargeInr: MAX_MANUAL_UPI_AMOUNT_INR },
    );
  }
  return amount;
}

function escapeRegex(value) {
  return String(value || "").replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function unwrapFindOneAndUpdate(result) {
  if (!result || typeof result !== "object") return null;
  if ("value" in result && !("_id" in result)) {
    return result.value || null;
  }
  return result;
}

function toIsoDate(value) {
  if (!value) return null;
  if (value && typeof value === "object" && typeof value.toDate === "function") {
    return value.toDate().toISOString();
  }
  const dt = value instanceof Date ? value : new Date(value);
  return Number.isNaN(dt.getTime()) ? null : dt.toISOString();
}

async function resolveScreenshotUrl(storageKey) {
  if (typeof storageKey !== "string" || !storageKey.trim()) return null;
  try {
    return await getShortLivedObjectUrl(storageKey.trim(), { expiresInSec: 900 });
  } catch {
    return null;
  }
}

async function sanitizeManualUpiRequest(doc, { includeAdminFields = false } = {}) {
  if (!doc || typeof doc !== "object") return null;
  const screenshotUrl = await resolveScreenshotUrl(doc.screenshotStorageKey);
  const base = {
    id: String(doc.id || doc._id || ""),
    amountInr: Number(doc.amountInr ?? 0),
    utr: String(doc.utr || ""),
    status: String(doc.status || "pending"),
    upiIdSnapshot: String(doc.upiIdSnapshot || ""),
    rejectionReason: typeof doc.rejectionReason === "string" && doc.rejectionReason ? doc.rejectionReason : null,
    screenshotUrl,
    firstRechargeBonusGranted: doc.firstRechargeBonusGranted === true,
    reviewedAt: toIsoDate(doc.reviewedAt),
    createdAt: toIsoDate(doc.createdAt),
    updatedAt: toIsoDate(doc.updatedAt),
  };
  if (!includeAdminFields) return base;
  return {
    ...base,
    uid: String(doc.uid || ""),
    userEmail: typeof doc.userEmail === "string" ? doc.userEmail : null,
    userName: typeof doc.userName === "string" ? doc.userName : null,
    reviewedBy: typeof doc.reviewedBy === "string" ? doc.reviewedBy : null,
    creditedOrderId: typeof doc.creditedOrderId === "string" ? doc.creditedOrderId : null,
  };
}

async function storeManualUpiScreenshot(requestId, screenshotDataUrl) {
  const trimmed = typeof screenshotDataUrl === "string" ? screenshotDataUrl.trim() : "";
  if (!trimmed) return null;
  if (!trimmed.startsWith("data:image/")) {
    throw new WalletOperationError(
      "Payment screenshot must be uploaded as a PNG, JPEG, WebP, or GIF image.",
      400,
      "INVALID_SCREENSHOT_FORMAT",
    );
  }
  const validated = validateUploadedImagePayload(trimmed, { maxBytes: MAX_POPUP_UPLOAD_BYTES });
  const key = `manual-upi/${requestId}/${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}.${validated.ext}`;
  const stored = await putUploadedObject({
    key,
    buffer: validated.buffer,
    mime: validated.mime,
  });
  return stored.storageKey;
}

async function getManualUpiCollectionOrThrow() {
  if (!isMongoConfigured()) return null;
  const col = await tryMongoCollection(MANUAL_UPI_COLLECTION);
  if (!col) {
    throw new MongoStoreError(
      "Database is temporarily unreachable. Please retry in a moment.",
      503,
      "MONGODB_UNAVAILABLE",
    );
  }
  return col;
}

async function submitManualUpiRequest({
  db,
  user,
  amountInr,
  minRechargeInr = 1,
  utr,
  screenshotDataUrl = "",
  upiIdSnapshot = "",
  now = new Date(),
}) {
  if (!user || !user.uid) {
    throw new WalletOperationError("Authentication required.", 401, "UNAUTHENTICATED");
  }
  const cleanAmount = normalizeManualAmountInr(amountInr, minRechargeInr);
  const cleanUtr = normalizeManualUtr(utr);
  const cleanUpi = String(upiIdSnapshot || "").trim().slice(0, 120);
  const requestId = `mupi_${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`;

  const col = await getManualUpiCollectionOrThrow();
  if (col) {
    const existingUtr = await col.findOne({ utr: cleanUtr });
    if (existingUtr) {
      throw new WalletOperationError(DUPLICATE_UTR_MESSAGE, 409, "DUPLICATE_UTR");
    }
    const pendingCount = await col.countDocuments({ uid: user.uid, status: "pending" });
    if (pendingCount >= MAX_MANUAL_UPI_PENDING_PER_USER) {
      throw new WalletOperationError(
        `You already have ${MAX_MANUAL_UPI_PENDING_PER_USER} pending UPI requests awaiting review.`,
        429,
        "PENDING_UPI_LIMIT_REACHED",
      );
    }
  } else if (!db) {
    throw new WalletOperationError("Database service unavailable.", 503, "DB_UNAVAILABLE");
  }

  let screenshotStorageKey = null;
  if (typeof screenshotDataUrl === "string" && screenshotDataUrl.trim()) {
    try {
      screenshotStorageKey = await storeManualUpiScreenshot(requestId, screenshotDataUrl);
    } catch (err) {
      if (err instanceof WalletOperationError) throw err;
      throw new WalletOperationError(
        err?.message || "Invalid payment screenshot upload.",
        400,
        "INVALID_SCREENSHOT",
      );
    }
  }

  const userCanonEmail = canonicalEmail(user.email) || null;
  const record = {
    _id: requestId,
    id: requestId,
    uid: user.uid,
    userEmail: typeof user.email === "string" ? user.email.trim().toLowerCase() : null,
    canonicalEmail: userCanonEmail,
    userEmailVerified: user.email_verified === true,
    userName: typeof user.name === "string" ? user.name.trim().slice(0, 80) : null,
    amountInr: cleanAmount,
    utr: cleanUtr,
    status: "pending",
    upiIdSnapshot: cleanUpi,
    screenshotStorageKey,
    rejectionReason: null,
    reviewedBy: null,
    reviewedAt: null,
    creditedOrderId: null,
    creditedBalancePaise: null,
    firstRechargeBonusGranted: false,
    createdAt: now,
    updatedAt: now,
  };

  if (col) {
    try {
      await col.insertOne(record);
    } catch (error) {
      if (error?.code === 11000) {
        throw new WalletOperationError(DUPLICATE_UTR_MESSAGE, 409, "DUPLICATE_UTR");
      }
      throw error;
    }
    invalidateCachePrefix("admin:");
    return sanitizeManualUpiRequest(record, { includeAdminFields: false });
  }

  await runFirestoreWithGuard(
    () =>
      db.runTransaction(async (transaction) => {
        const utrRef = db.collection("manual_upi_utrs").doc(cleanUtr);
        const reqRef = db.collection(MANUAL_UPI_COLLECTION).doc(requestId);
        const pendingQuery = db
          .collection(MANUAL_UPI_COLLECTION)
          .where("uid", "==", user.uid)
          .where("status", "==", "pending");
        const [utrSnap, pendingSnap] = await Promise.all([
          transaction.get(utrRef),
          transaction.get(pendingQuery),
        ]);
        if (utrSnap.exists) {
          throw new WalletOperationError(DUPLICATE_UTR_MESSAGE, 409, "DUPLICATE_UTR");
        }
        if (pendingSnap.size >= MAX_MANUAL_UPI_PENDING_PER_USER) {
          throw new WalletOperationError(
            `You already have ${MAX_MANUAL_UPI_PENDING_PER_USER} pending UPI requests awaiting review.`,
            429,
            "PENDING_UPI_LIMIT_REACHED",
          );
        }
        transaction.create(utrRef, { requestId, uid: user.uid, utr: cleanUtr, createdAt: now });
        const fsDoc = { ...record };
        delete fsDoc._id;
        transaction.create(reqRef, fsDoc);
      }),
    4000,
  );

  return sanitizeManualUpiRequest(record, { includeAdminFields: false });
}

async function listUserManualUpiRequests({ db, uid, limit = 25 } = {}) {
  const cleanLimit = Math.max(1, Math.min(50, Math.round(Number(limit) || 25)));
  const col = await getManualUpiCollectionOrThrow();
  if (col) {
    const filter = scopeMongoFilter(MANUAL_UPI_COLLECTION, uid, {});
    const docs = await col
      .find(filter)
      .sort({ createdAt: -1 })
      .limit(cleanLimit)
      .toArray();
    return Promise.all(docs.map((doc) => sanitizeManualUpiRequest(doc, { includeAdminFields: false })));
  }

  if (!db || isFirestoreQuotaOpen()) return [];
  const snap = await runFirestoreWithGuard(
    () => db.collection(MANUAL_UPI_COLLECTION).where("uid", "==", uid).get(),
    3500,
  );
  const docs = snap.docs
    .map((doc) => ({ id: doc.id, ...(doc.data() || {}) }))
    .sort((a, b) => new Date(toIsoDate(b.createdAt) || 0).getTime() - new Date(toIsoDate(a.createdAt) || 0).getTime())
    .slice(0, cleanLimit);
  return Promise.all(docs.map((doc) => sanitizeManualUpiRequest(doc, { includeAdminFields: false })));
}

async function listAdminManualUpiRequests({
  db,
  status = "all",
  q = "",
  limit = 100,
} = {}) {
  const cleanStatus = ["all", "pending", "approved", "rejected"].includes(status) ? status : "all";
  const cleanQ = String(q || "").trim();
  const cleanLimit = Math.max(1, Math.min(200, Math.round(Number(limit) || 100)));

  const col = await getManualUpiCollectionOrThrow();
  if (col) {
    const filter = {};
    if (cleanStatus !== "all") filter.status = cleanStatus;
    if (cleanQ) {
      const rx = new RegExp(escapeRegex(cleanQ), "i");
      filter.$or = [
        { utr: rx },
        { userEmail: rx },
        { uid: rx },
        { userName: rx },
      ];
    }

    const [docs, allCount, pendingCount, approvedCount, rejectedCount] = await Promise.all([
      col.find(filter).sort({ createdAt: -1 }).limit(cleanLimit).toArray(),
      col.countDocuments({}),
      col.countDocuments({ status: "pending" }),
      col.countDocuments({ status: "approved" }),
      col.countDocuments({ status: "rejected" }),
    ]);

    const requests = await Promise.all(
      docs.map((doc) => sanitizeManualUpiRequest(doc, { includeAdminFields: true })),
    );
    return {
      requests,
      counts: {
        all: allCount,
        pending: pendingCount,
        approved: approvedCount,
        rejected: rejectedCount,
      },
    };
  }

  if (!db || isFirestoreQuotaOpen()) {
    return {
      requests: [],
      counts: { all: 0, pending: 0, approved: 0, rejected: 0 },
    };
  }

  const snap = await runFirestoreWithGuard(
    () => db.collection(MANUAL_UPI_COLLECTION).get(),
    3500,
  );
  const allDocs = snap.docs
    .map((doc) => ({ id: doc.id, ...(doc.data() || {}) }))
    .sort((a, b) => new Date(toIsoDate(b.createdAt) || 0).getTime() - new Date(toIsoDate(a.createdAt) || 0).getTime());

  const counts = {
    all: allDocs.length,
    pending: allDocs.filter((d) => d.status === "pending").length,
    approved: allDocs.filter((d) => d.status === "approved").length,
    rejected: allDocs.filter((d) => d.status === "rejected").length,
  };

  const qLower = cleanQ.toLowerCase();
  const filtered = allDocs
    .filter((doc) => {
      if (cleanStatus !== "all" && doc.status !== cleanStatus) return false;
      if (!qLower) return true;
      return (
        String(doc.utr || "").toLowerCase().includes(qLower) ||
        String(doc.userEmail || "").toLowerCase().includes(qLower) ||
        String(doc.uid || "").toLowerCase().includes(qLower) ||
        String(doc.userName || "").toLowerCase().includes(qLower)
      );
    })
    .slice(0, cleanLimit);

  const requests = await Promise.all(
    filtered.map((doc) => sanitizeManualUpiRequest(doc, { includeAdminFields: true })),
  );
  return { requests, counts };
}

async function decideManualUpiRequest({
  db,
  requestId,
  action,
  rejectionReason = "",
  admin,
  settleReferral = null,
  now = new Date(),
}) {
  const cleanId = typeof requestId === "string" ? requestId.trim() : "";
  if (!cleanId) {
    throw new WalletOperationError("Missing recharge request ID.", 400, "INVALID_REQUEST_ID");
  }
  if (action !== "approve" && action !== "reject") {
    throw new WalletOperationError("Unsupported decision action.", 400, "INVALID_ACTION");
  }
  const reviewer =
    (admin && typeof admin.email === "string" && admin.email.trim()) ||
    (admin && typeof admin.uid === "string" && admin.uid) ||
    "admin";

  const col = await getManualUpiCollectionOrThrow();

  if (action === "reject") {
    const cleanReason =
      String(rejectionReason || "").trim().slice(0, 280) ||
      "Payment reference could not be verified in our UPI statement.";

    if (col) {
      const updated = unwrapFindOneAndUpdate(
        await col.findOneAndUpdate(
          { _id: cleanId, status: "pending" },
          {
            $set: {
              status: "rejected",
              rejectionReason: cleanReason,
              reviewedBy: reviewer,
              reviewedAt: now,
              updatedAt: now,
            },
          },
          { returnDocument: "after" },
        ),
      );
      if (!updated) {
        const existing = await col.findOne({ _id: cleanId });
        if (!existing) {
          throw new WalletOperationError("Manual UPI request not found.", 404, "REQUEST_NOT_FOUND");
        }
        throw new WalletOperationError(
          `This request has already been ${existing.status === "approving" ? "processed" : existing.status}.`,
          409,
          "ALREADY_DECIDED",
        );
      }
      invalidateCachePrefix("admin:");
      return {
        ok: true,
        action: "reject",
        credited: false,
        balance: null,
        firstRechargeBonusGranted: false,
        request: await sanitizeManualUpiRequest(updated, { includeAdminFields: true }),
      };
    }

    if (!db) {
      throw new WalletOperationError("Database service unavailable.", 503, "DB_UNAVAILABLE");
    }
    const reqRef = db.collection(MANUAL_UPI_COLLECTION).doc(cleanId);
    const updatedDoc = await runFirestoreWithGuard(
      () =>
        db.runTransaction(async (transaction) => {
          const snap = await transaction.get(reqRef);
          if (!snap.exists) {
            throw new WalletOperationError("Manual UPI request not found.", 404, "REQUEST_NOT_FOUND");
          }
          const current = snap.data() || {};
          if (current.status !== "pending") {
            throw new WalletOperationError(
              `This request has already been ${current.status === "approving" ? "processed" : current.status}.`,
              409,
              "ALREADY_DECIDED",
            );
          }
          const next = {
            ...current,
            id: cleanId,
            status: "rejected",
            rejectionReason: cleanReason,
            reviewedBy: reviewer,
            reviewedAt: now,
            updatedAt: now,
          };
          transaction.set(reqRef, next, { merge: true });
          return next;
        }),
      3500,
    );
    invalidateCachePrefix("admin:");
    return {
      ok: true,
      action: "reject",
      credited: false,
      balance: null,
      firstRechargeBonusGranted: false,
      request: await sanitizeManualUpiRequest(updatedDoc, { includeAdminFields: true }),
    };
  }

  // Approve flow: atomic claim pending -> approving, then idempotent wallet credit via manual_upi:<utr>
  let claimed = null;
  if (col) {
    claimed = unwrapFindOneAndUpdate(
      await col.findOneAndUpdate(
        { _id: cleanId, status: "pending" },
        {
          $set: {
            status: "approving",
            approvingAt: now,
            updatedAt: now,
          },
        },
        { returnDocument: "before" },
      ),
    );
    if (!claimed) {
      const existing = await col.findOne({ _id: cleanId });
      if (!existing) {
        throw new WalletOperationError("Manual UPI request not found.", 404, "REQUEST_NOT_FOUND");
      }
      throw new WalletOperationError(
        `This request has already been ${existing.status === "approving" ? "claimed for processing" : existing.status}.`,
        409,
        "ALREADY_DECIDED",
      );
    }
  } else {
    if (!db) {
      throw new WalletOperationError("Database service unavailable.", 503, "DB_UNAVAILABLE");
    }
    const reqRef = db.collection(MANUAL_UPI_COLLECTION).doc(cleanId);
    claimed = await runFirestoreWithGuard(
      () =>
        db.runTransaction(async (transaction) => {
          const snap = await transaction.get(reqRef);
          if (!snap.exists) {
            throw new WalletOperationError("Manual UPI request not found.", 404, "REQUEST_NOT_FOUND");
          }
          const current = snap.data() || {};
          if (current.status !== "pending") {
            throw new WalletOperationError(
              `This request has already been ${current.status === "approving" ? "claimed for processing" : current.status}.`,
              409,
              "ALREADY_DECIDED",
            );
          }
          transaction.set(
            reqRef,
            { status: "approving", approvingAt: now, updatedAt: now },
            { merge: true },
          );
          return { id: cleanId, ...current };
        }),
      3500,
    );
  }

  const orderId = `manual_upi:${claimed.utr}`;
  const paymentId = `manual_upi_utr:${claimed.utr}`;
  const amountInr = Number(claimed.amountInr);
  const amountPaise = Math.round(amountInr * 100);
  let walletCredited = false;
  let creditResult = null;

  try {
    if (!Number.isSafeInteger(amountPaise) || amountPaise < 100) {
      throw new WalletOperationError("Request amount is invalid.", 400, "INVALID_RECHARGE_AMOUNT");
    }

    await reserveWalletOrder(
      db,
      {
        orderId,
        uid: claimed.uid,
        email: claimed.userEmail || null,
        canonicalEmail: claimed.canonicalEmail || canonicalEmail(claimed.userEmail) || null,
        emailVerified: claimed.userEmailVerified === true,
        amountInr,
        topUpPaise: amountPaise,
        payableAmountPaise: amountPaise,
        bonusPaise: 0,
        discountPaise: 0,
        currency: "INR",
        couponCode: null,
        couponId: null,
        couponDiscountPercent: 0,
        couponCreditAmount: 0,
        paymentMethod: "manual_upi",
        utr: claimed.utr,
        requestId: cleanId,
      },
      null,
      now,
    );

    creditResult = await creditVerifiedWalletOrder(
      db,
      {
        uid: claimed.uid,
        orderId,
        paymentId,
        gatewayAmountPaise: amountPaise,
        gatewayCurrency: "INR",
      },
      now,
    );
    walletCredited = true;

    if (creditResult.credited && typeof settleReferral === "function") {
      await settleReferral(db, claimed.uid, amountPaise, now).catch((err) => {
        logger.warn("manual_upi.referral_settle_failed", { error: err, uid: claimed.uid });
      });
    }

    let finalDoc = null;
    if (col) {
      finalDoc = unwrapFindOneAndUpdate(
        await col.findOneAndUpdate(
          { _id: cleanId, status: "approving" },
          {
            $set: {
              status: "approved",
              reviewedBy: reviewer,
              reviewedAt: now,
              creditedOrderId: orderId,
              creditedBalancePaise: creditResult.balancePaise,
              firstRechargeBonusGranted: creditResult.firstRechargeBonusGranted === true,
              updatedAt: now,
            },
            $unset: { approvingAt: "" },
          },
          { returnDocument: "after" },
        ),
      );
    } else if (db) {
      const reqRef = db.collection(MANUAL_UPI_COLLECTION).doc(cleanId);
      const patch = {
        status: "approved",
        reviewedBy: reviewer,
        reviewedAt: now,
        creditedOrderId: orderId,
        creditedBalancePaise: creditResult.balancePaise,
        firstRechargeBonusGranted: creditResult.firstRechargeBonusGranted === true,
        approvingAt: null,
        updatedAt: now,
      };
      await runFirestoreWithGuard(() => reqRef.set(patch, { merge: true }), 3500);
      finalDoc = { ...claimed, ...patch };
    }

    invalidateCachePrefix("admin:");
    const finalBalance = Number.isSafeInteger(creditResult?.balancePaise)
      ? creditResult.balancePaise / 100
      : getWalletBalancePaise(claimed) / 100;

    return {
      ok: true,
      action: "approve",
      credited: creditResult.credited === true,
      balance: finalBalance,
      firstRechargeBonusGranted: creditResult.firstRechargeBonusGranted === true,
      request: await sanitizeManualUpiRequest(finalDoc || claimed, { includeAdminFields: true }),
    };
  } catch (error) {
    // Only revert approving -> pending when the wallet was definitely not credited for this order.
    let orderAlreadyCredited = walletCredited;
    if (!orderAlreadyCredited) {
      if (col) {
        const ordersCol = await tryMongoCollection("wallet_orders").catch(() => null);
        const existingOrder = ordersCol ? await ordersCol.findOne({ _id: orderId }).catch(() => null) : null;
        orderAlreadyCredited = existingOrder?.status === "credited";
      } else if (db && !isFirestoreQuotaOpen()) {
        const orderSnap = await runFirestoreWithGuard(
          () => db.collection("wallet_orders").doc(orderId).get(),
          2500,
        ).catch(() => null);
        orderAlreadyCredited = orderSnap?.exists && orderSnap.get("status") === "credited";
      }
    }

    if (!orderAlreadyCredited) {
      if (col) {
        await col
          .updateOne(
            { _id: cleanId, status: "approving" },
            { $set: { status: "pending", updatedAt: new Date() }, $unset: { approvingAt: "" } },
          )
          .catch(() => undefined);
      } else if (db) {
        await runFirestoreWithGuard(
          () =>
            db
              .collection(MANUAL_UPI_COLLECTION)
              .doc(cleanId)
              .set({ status: "pending", approvingAt: null, updatedAt: new Date() }, { merge: true }),
          2500,
        ).catch(() => undefined);
      }
    }
    if (isQuotaExceededError(error)) {
      throw new WalletOperationError("Database quota temporarily exceeded. Please retry shortly.", 503, "DB_QUOTA_EXCEEDED");
    }
    throw error;
  }
}

module.exports = {
  DUPLICATE_UTR_MESSAGE,
  MANUAL_UPI_COLLECTION,
  MANUAL_UPI_UTR_RE,
  MAX_MANUAL_UPI_AMOUNT_INR,
  MAX_MANUAL_UPI_PENDING_PER_USER,
  decideManualUpiRequest,
  listAdminManualUpiRequests,
  listUserManualUpiRequests,
  normalizeManualAmountInr,
  normalizeManualUtr,
  submitManualUpiRequest,
};
