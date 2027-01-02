"use strict";

const { createHash } = require("node:crypto");
const { canonicalEmail, isDisposableEmail } = require("./email-identity");
const { normalizePhoneToE164 } = require("./phone-identity");
const {
  isFirestoreQuotaOpen,
  isQuotaExceededError,
  markFirestoreQuotaExceeded,
  runFirestoreWithGuard,
} = require("./api-errors");
const { isMongoConfigured, MongoStoreError, tryMongoCollection } = require("./mongo-client");
const {
  canonicalTxKey,
  listMongoWalletTransactions,
  loadMongoWalletAccount,
  recordWalletTransactionToMongo,
  syncLeadPurchaseToMongo,
  syncWalletAccountToMongo,
} = require("./wallet-mongo");

const LEAD_UNLOCK_PRICE_PAISE = 100;
const FIRST_RECHARGE_BONUS_PAISE = 1000;
const MIN_FIRST_RECHARGE_PAISE = 10000;
const LEAD100_CREDIT_PAISE = 10000;
const LEAD100_CODE = "LEAD100";

class WalletOperationError extends Error {
  constructor(message, status, code, details = null) {
    super(message);
    this.name = "WalletOperationError";
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

function getWalletBalancePaise(user) {
  if (Number.isSafeInteger(user.walletBalancePaise) && user.walletBalancePaise >= 0) {
    return user.walletBalancePaise;
  }
  const legacyBalance = Number(user.walletBalance ?? 0);
  const balancePaise = Math.round(legacyBalance * 100);
  if (
    !Number.isFinite(legacyBalance) ||
    legacyBalance < 0 ||
    !Number.isSafeInteger(balancePaise) ||
    Math.abs(legacyBalance * 100 - balancePaise) > 0.000001
  ) {
    throw new WalletOperationError("Wallet balance is invalid.", 500, "INVALID_BALANCE");
  }
  return balancePaise;
}

function walletBalanceFields(balancePaise, updatedAt = new Date()) {
  if (!Number.isSafeInteger(balancePaise) || balancePaise < 0) {
    throw new WalletOperationError("Wallet balance is invalid.", 500, "INVALID_BALANCE");
  }
  return {
    walletBalancePaise: balancePaise,
    walletBalance: balancePaise / 100,
    updatedAt,
  };
}

function rupeesToPaise(amount) {
  const numericAmount = Number(amount);
  const paise = Math.round(numericAmount * 100);
  if (
    !Number.isFinite(numericAmount) ||
    numericAmount < 0 ||
    !Number.isSafeInteger(paise) ||
    Math.abs(numericAmount * 100 - paise) > 0.000001
  ) {
    throw new WalletOperationError("Amount is invalid.", 400, "INVALID_AMOUNT");
  }
  return paise;
}

async function ensureMongoWalletAccountForUser(db, uid, now = new Date(), seedDefaults = {}) {
  if (!uid || !isMongoConfigured()) return null;
  const walletCol = await tryMongoCollection("wallet_accounts");
  if (!walletCol) {
    throw new MongoStoreError(
      "Database is temporarily unreachable. Please retry in a moment.",
      503,
      "MONGODB_UNAVAILABLE",
    );
  }

  let existing = await walletCol.findOne({ _id: uid });
  if (existing) {
    if (!Number.isSafeInteger(existing.walletBalancePaise)) {
      const normalizedPaise = getWalletBalancePaise(existing);
      existing = await walletCol.findOneAndUpdate(
        { _id: uid, walletBalancePaise: { $exists: false } },
        { $set: walletBalanceFields(normalizedPaise, now) },
        { returnDocument: "after" },
      ) || { ...existing, ...walletBalanceFields(normalizedPaise, now) };
    }
    return existing;
  }

  let fsData = null;
  if (db && !isFirestoreQuotaOpen()) {
    try {
      const snap = await runFirestoreWithGuard(() => db.collection("users").doc(uid).get(), 2500);
      if (snap.exists) {
        fsData = snap.data() || {};
      }
    } catch (error) {
      if (!isQuotaExceededError(error) && error?.code !== "DEADLINE_EXCEEDED") {
        throw error;
      }
    }
  }

  const seededPaise = fsData ? getWalletBalancePaise(fsData) : 0;
  const insertDoc = {
    _id: uid,
    uid,
    ...walletBalanceFields(seededPaise, now),
    email: fsData?.email || seedDefaults.email || null,
    canonicalEmail: fsData?.canonicalEmail || seedDefaults.canonicalEmail || null,
    emailVerified: fsData ? fsData.emailVerified === true : Boolean(seedDefaults.emailVerified),
    phoneVerified: fsData ? fsData.phoneVerified === true : false,
    phoneE164: typeof fsData?.phoneE164 === "string" ? fsData.phoneE164 : null,
    firstRechargeBonusClaimed: fsData ? fsData.firstRechargeBonusClaimed === true : false,
    bonusGranted: fsData ? fsData.bonusGranted === true : false,
    ...(fsData?.displayName ? { displayName: fsData.displayName } : {}),
    ...(typeof fsData?.autoLeadEnabled === "boolean" ? { autoLeadEnabled: fsData.autoLeadEnabled } : {}),
    ...(typeof fsData?.autoLeadAutoContact === "boolean" ? { autoLeadAutoContact: fsData.autoLeadAutoContact } : {}),
    ...(typeof fsData?.autoLeadRandom === "boolean" ? { autoLeadRandom: fsData.autoLeadRandom } : {}),
    ...(Number.isSafeInteger(fsData?.autoLeadDailyLimit) ? { autoLeadDailyLimit: fsData.autoLeadDailyLimit } : {}),
    ...(fsData?.autoLeadCategory ? { autoLeadCategory: fsData.autoLeadCategory } : {}),
    ...(fsData?.autoLeadCity ? { autoLeadCity: fsData.autoLeadCity } : {}),
    ...(fsData?.autoLeadDay ? { autoLeadDay: fsData.autoLeadDay } : {}),
    ...(Number.isSafeInteger(fsData?.autoLeadCount) ? { autoLeadCount: fsData.autoLeadCount } : {}),
    createdAt: now,
  };

  await walletCol.updateOne(
    { _id: uid },
    { $setOnInsert: insertDoc },
    { upsert: true },
  );
  return (await walletCol.findOne({ _id: uid })) || insertDoc;
}

async function redeemLead100CouponViaMongo(db, { uid, email }, now = new Date()) {
  const normalizedEmail = canonicalEmail(email);
  if (!uid || !normalizedEmail) {
    throw new WalletOperationError(
      "A verified email address is required to redeem this coupon.",
      403,
      "COUPON_EMAIL_REQUIRED",
    );
  }
  if (isDisposableEmail(email)) {
    throw new WalletOperationError(
      "Disposable email addresses are not supported.",
      403,
      "DISPOSABLE_EMAIL",
    );
  }

  const emailHash = createHash("sha256").update(normalizedEmail).digest("hex");
  const walletCol = await tryMongoCollection("wallet_accounts");
  const claimsCol = await tryMongoCollection("coupon_redemptions");
  const txCol = await tryMongoCollection("wallet_transactions");
  if (!walletCol || !claimsCol || !txCol) {
    throw new MongoStoreError(
      "Database is temporarily unreachable. Please retry in a moment.",
      503,
      "MONGODB_UNAVAILABLE",
    );
  }

  const account = await ensureMongoWalletAccountForUser(db, uid, now, {
    email,
    canonicalEmail: normalizedEmail,
    emailVerified: true,
  });
  if (!account) {
    throw new WalletOperationError("User account was not found.", 404, "USER_NOT_FOUND");
  }
  const accountEmail = canonicalEmail(account.canonicalEmail || account.email || email);
  if (account.emailVerified !== true || !accountEmail) {
    throw new WalletOperationError("Verify your email before using this coupon.", 403, "EMAIL_NOT_VERIFIED");
  }
  if (accountEmail !== normalizedEmail) {
    throw new WalletOperationError("Account email identity does not match.", 409, "CANONICAL_EMAIL_MISMATCH");
  }

  const uidClaimId = `${LEAD100_CODE}:uid:${uid}`;
  const emailClaimId = `${LEAD100_CODE}:email:${emailHash}`;
  const [existingUidClaim, existingEmailClaim, existingTx] = await Promise.all([
    claimsCol.findOne({ _id: uidClaimId }),
    claimsCol.findOne({ _id: emailClaimId }),
    txCol.findOne({ uid, canonicalKey: canonicalTxKey(`coupon_${LEAD100_CODE}`, { type: "coupon", couponCode: LEAD100_CODE }) }),
  ]);
  if (existingUidClaim || existingEmailClaim || existingTx) {
    throw new WalletOperationError(
      "LEAD100 has already been redeemed by this account or email.",
      409,
      "COUPON_ALREADY_USED",
    );
  }

  if (db && !isFirestoreQuotaOpen()) {
    try {
      const couponRef = db.collection("coupons").doc(LEAD100_CODE);
      const userRef = db.collection("users").doc(uid);
      const [fsUserRedemption, fsEmailRedemption, fsLedger] = await runFirestoreWithGuard(
        () => Promise.all([
          couponRef.collection("userRedemptions").doc(uid).get(),
          couponRef.collection("canonicalRedemptions").doc(emailHash).get(),
          userRef.collection("ledger").doc(`coupon_${LEAD100_CODE}`).get(),
        ]),
        2500,
      );
      if (fsUserRedemption.exists || fsEmailRedemption.exists || fsLedger.exists) {
        throw new WalletOperationError(
          "LEAD100 has already been redeemed by this account or email.",
          409,
          "COUPON_ALREADY_USED",
        );
      }
    } catch (error) {
      if (error instanceof WalletOperationError) throw error;
      if (!isQuotaExceededError(error) && error?.code !== "DEADLINE_EXCEEDED") {
        throw error;
      }
    }
  }

  try {
    await claimsCol.insertOne({
      _id: uidClaimId,
      couponCode: LEAD100_CODE,
      uid,
      emailHash,
      status: "redeemed",
      amountPaise: LEAD100_CREDIT_PAISE,
      redeemedAt: now,
    });
  } catch (error) {
    if (error?.code === 11000) {
      throw new WalletOperationError(
        "LEAD100 has already been redeemed by this account or email.",
        409,
        "COUPON_ALREADY_USED",
      );
    }
    throw error;
  }

  try {
    await claimsCol.insertOne({
      _id: emailClaimId,
      couponCode: LEAD100_CODE,
      uid,
      emailHash,
      status: "redeemed",
      amountPaise: LEAD100_CREDIT_PAISE,
      redeemedAt: now,
    });
  } catch (error) {
    await claimsCol.deleteOne({ _id: uidClaimId }).catch(() => undefined);
    if (error?.code === 11000) {
      throw new WalletOperationError(
        "LEAD100 has already been redeemed by this account or email.",
        409,
        "COUPON_ALREADY_USED",
      );
    }
    throw error;
  }

  const updatedAccount = await walletCol.findOneAndUpdate(
    { _id: uid },
    {
      $inc: {
        walletBalancePaise: LEAD100_CREDIT_PAISE,
        walletBalance: LEAD100_CREDIT_PAISE / 100,
      },
      $set: {
        canonicalEmail: normalizedEmail,
        emailVerified: true,
        updatedAt: now,
      },
    },
    { returnDocument: "after" },
  );
  const updatedBalancePaise = Number(updatedAccount?.walletBalancePaise ?? getWalletBalancePaise(account) + LEAD100_CREDIT_PAISE);
  const entry = {
    type: "coupon",
    amountPaise: LEAD100_CREDIT_PAISE,
    amount: LEAD100_CREDIT_PAISE / 100,
    balanceAfterPaise: updatedBalancePaise,
    couponCode: LEAD100_CODE,
    createdAt: now,
  };
  await recordWalletTransactionToMongo(uid, `coupon_${LEAD100_CODE}`, entry, now);

  if (db && !isFirestoreQuotaOpen()) {
    const userRef = db.collection("users").doc(uid);
    const couponRef = db.collection("coupons").doc(LEAD100_CODE);
    void Promise.all([
      userRef.set({
        ...walletBalanceFields(updatedBalancePaise, now),
        canonicalEmail: normalizedEmail,
        emailVerified: true,
      }, { merge: true }),
      couponRef.collection("userRedemptions").doc(uid).set({
        uid,
        emailHash,
        couponCode: LEAD100_CODE,
        amountPaise: LEAD100_CREDIT_PAISE,
        redeemedAt: now,
      }, { merge: true }),
      couponRef.collection("canonicalRedemptions").doc(emailHash).set({
        uid,
        couponCode: LEAD100_CODE,
        amountPaise: LEAD100_CREDIT_PAISE,
        redeemedAt: now,
      }, { merge: true }),
      userRef.collection("ledger").doc(`coupon_${LEAD100_CODE}`).set(entry, { merge: true }),
      userRef.collection("transactions").doc(`coupon_${LEAD100_CODE}`).set(entry, { merge: true }),
    ]).catch((error) => {
      if (isQuotaExceededError(error)) markFirestoreQuotaExceeded();
    });
  }

  return {
    balancePaise: updatedBalancePaise,
    creditAmount: LEAD100_CREDIT_PAISE / 100,
    historyEntry: {
      ...entry,
      createdAt: { seconds: Math.floor(now.getTime() / 1000) },
    },
  };
}

async function initializeWallet(db, user, now = new Date()) {
  const normalizedEmail = canonicalEmail(user.email);
  if (!normalizedEmail) {
    throw new WalletOperationError("A valid email address is required.", 400, "INVALID_EMAIL");
  }
  if (isDisposableEmail(user.email)) {
    throw new WalletOperationError("Disposable email addresses are not supported.", 400, "DISPOSABLE_EMAIL");
  }
  if (user.email_verified !== true) {
    throw new WalletOperationError("Verify your email before initializing a wallet.", 403, "EMAIL_NOT_VERIFIED");
  }
  const authPhoneE164 = normalizePhoneToE164(user.phone_number || user.phoneNumber);

  if (isMongoConfigured()) {
    const mongoAccount = await loadMongoWalletAccount(user.uid);
    if (mongoAccount && Number.isSafeInteger(mongoAccount.walletBalancePaise)) {
      const storedPhoneE164 = normalizePhoneToE164(mongoAccount.phoneE164) ||
        (typeof mongoAccount.phoneE164 === "string" && mongoAccount.phoneE164.trim() ? mongoAccount.phoneE164.trim() : null);
      const resolvedPhoneVerified = mongoAccount.phoneVerified === true || Boolean(storedPhoneE164) || Boolean(authPhoneE164);
      const resolvedPhoneE164 = storedPhoneE164 || authPhoneE164 || null;
      const identityChanged =
        mongoAccount.email !== user.email ||
        mongoAccount.canonicalEmail !== normalizedEmail ||
        mongoAccount.emailVerified !== true ||
        (user.name && mongoAccount.displayName !== user.name) ||
        (resolvedPhoneVerified && mongoAccount.phoneVerified !== true) ||
        (resolvedPhoneE164 && mongoAccount.phoneE164 !== resolvedPhoneE164);
      if (identityChanged) {
        await syncWalletAccountToMongo(user.uid, {
          email: user.email,
          canonicalEmail: normalizedEmail,
          emailVerified: true,
          ...(resolvedPhoneVerified ? { phoneVerified: true } : {}),
          ...(resolvedPhoneE164 ? { phoneE164: resolvedPhoneE164 } : {}),
          ...(user.name ? { displayName: user.name } : {}),
        }, now);
      }
      return {
        balancePaise: mongoAccount.walletBalancePaise,
        phoneVerified: resolvedPhoneVerified,
        phoneE164: resolvedPhoneE164,
        firstRechargeBonusClaimed: mongoAccount.firstRechargeBonusClaimed === true,
      };
    }
  }

  const userRef = db.collection("users").doc(user.uid);
  let walletResult;
  try {
    walletResult = await runFirestoreWithGuard(
      () =>
        db.runTransaction(async (transaction) => {
          const snapshot = await transaction.get(userRef);
          const data = snapshot.data() || {};
          const balancePaise = getWalletBalancePaise(data);
          const resolvedPhoneE164 = normalizePhoneToE164(data.phoneE164) ||
            (typeof data.phoneE164 === "string" && data.phoneE164.trim() ? data.phoneE164.trim() : null) ||
            authPhoneE164 ||
            null;
          const resolvedPhoneVerified = data.phoneVerified === true || Boolean(resolvedPhoneE164);
          const matchesStoredIdentity = snapshot.exists
            && Number.isSafeInteger(data.walletBalancePaise)
            && data.email === user.email
            && data.canonicalEmail === normalizedEmail
            && data.emailVerified === true
            && (!user.name || data.displayName === user.name)
            && (!resolvedPhoneVerified || data.phoneVerified === true)
            && (!resolvedPhoneE164 || data.phoneE164 === resolvedPhoneE164);

          if (!matchesStoredIdentity) {
            transaction.set(userRef, {
              ...walletBalanceFields(balancePaise, now),
              email: user.email,
              canonicalEmail: normalizedEmail,
              emailVerified: true,
              ...(resolvedPhoneVerified ? { phoneVerified: true } : {}),
              ...(resolvedPhoneE164 ? { phoneE164: resolvedPhoneE164 } : {}),
              ...(user.name ? { displayName: user.name } : {}),
            }, { merge: true });
          }

          return {
            balancePaise,
            phoneVerified: resolvedPhoneVerified,
            phoneE164: resolvedPhoneE164,
            firstRechargeBonusClaimed: data.firstRechargeBonusClaimed === true,
          };
        }),
      5000,
    );
  } catch (error) {
    if (isQuotaExceededError(error) || error?.code === "DEADLINE_EXCEEDED") {
      if (isMongoConfigured()) {
        const existingMongo = await loadMongoWalletAccount(user.uid).catch(() => null);
        const recoveredPhoneE164 =
          normalizePhoneToE164(existingMongo?.phoneE164) ||
          (typeof existingMongo?.phoneE164 === "string" && existingMongo.phoneE164.trim()
            ? existingMongo.phoneE164.trim()
            : null) ||
          authPhoneE164 ||
          null;
        const recoveredPhoneVerified = existingMongo?.phoneVerified === true || Boolean(recoveredPhoneE164);
        // Persist verified identity without overwriting an unmigrated Firestore balance with 0.
        await syncWalletAccountToMongo(user.uid, {
          email: user.email,
          canonicalEmail: normalizedEmail,
          emailVerified: true,
          ...(recoveredPhoneVerified ? { phoneVerified: true } : {}),
          ...(recoveredPhoneE164 ? { phoneE164: recoveredPhoneE164 } : {}),
          ...(user.name ? { displayName: user.name } : {}),
        }, now);
        const mongoTx = await listMongoWalletTransactions(user.uid, 1).catch(() => null);
        const inferredBalance =
          Array.isArray(mongoTx) &&
          mongoTx[0] &&
          Number.isSafeInteger(Math.round(Number(mongoTx[0].balanceAfter ?? -1) * 100)) &&
          mongoTx[0].balanceAfter !== null
            ? Math.round(Number(mongoTx[0].balanceAfter) * 100)
            : 0;
        return {
          balancePaise: inferredBalance,
          phoneVerified: recoveredPhoneVerified,
          phoneE164: recoveredPhoneE164,
          firstRechargeBonusClaimed: existingMongo?.firstRechargeBonusClaimed === true,
          quotaDegraded: true,
        };
      }
      return {
        balancePaise: 0,
        phoneVerified: Boolean(authPhoneE164),
        phoneE164: authPhoneE164 || null,
        firstRechargeBonusClaimed: false,
        quotaDegraded: true,
      };
    }
    throw error;
  }

  if (isMongoConfigured()) {
    await syncWalletAccountToMongo(user.uid, {
      ...walletBalanceFields(walletResult.balancePaise, now),
      email: user.email,
      canonicalEmail: normalizedEmail,
      emailVerified: true,
      phoneVerified: walletResult.phoneVerified,
      phoneE164: walletResult.phoneE164,
      firstRechargeBonusClaimed: walletResult.firstRechargeBonusClaimed,
      ...(user.name ? { displayName: user.name } : {}),
    }, now);
  }

  return walletResult;
}

async function redeemLead100Coupon(db, { uid, email }, now = new Date()) {
  if (isMongoConfigured()) {
    return redeemLead100CouponViaMongo(db, { uid, email }, now);
  }
  const normalizedEmail = canonicalEmail(email);
  if (!uid || !normalizedEmail) {
    throw new WalletOperationError(
      "A verified email address is required to redeem this coupon.",
      403,
      "COUPON_EMAIL_REQUIRED",
    );
  }
  if (isDisposableEmail(email)) {
    throw new WalletOperationError(
      "Disposable email addresses are not supported.",
      403,
      "DISPOSABLE_EMAIL",
    );
  }

  const emailHash = createHash("sha256").update(normalizedEmail).digest("hex");
  const userRef = db.collection("users").doc(uid);
  const couponRef = db.collection("coupons").doc(LEAD100_CODE);
  const userRedemptionRef = couponRef.collection("userRedemptions").doc(uid);
  const emailRedemptionRef = couponRef.collection("canonicalRedemptions").doc(emailHash);
  const ledgerRef = userRef.collection("ledger").doc(`coupon_${LEAD100_CODE}`);
  const transactionRef = userRef.collection("transactions").doc(`coupon_${LEAD100_CODE}`);

  const result = await runFirestoreWithGuard(
    () =>
      db.runTransaction(async (transaction) => {
        const [
          userSnapshot,
          userRedemption,
          emailRedemption,
          ledgerSnapshot,
          transactionSnapshot,
        ] = await Promise.all([
          transaction.get(userRef),
          transaction.get(userRedemptionRef),
          transaction.get(emailRedemptionRef),
          transaction.get(ledgerRef),
          transaction.get(transactionRef),
        ]);

    if (!userSnapshot.exists) {
      throw new WalletOperationError("User account was not found.", 404, "USER_NOT_FOUND");
    }

    const user = userSnapshot.data() || {};
    const accountEmail = canonicalEmail(user.canonicalEmail || user.email);
    if (user.emailVerified !== true || !accountEmail) {
      throw new WalletOperationError(
        "Verify your email before using this coupon.",
        403,
        "EMAIL_NOT_VERIFIED",
      );
    }
    if (accountEmail !== normalizedEmail) {
      throw new WalletOperationError(
        "Account email identity does not match.",
        409,
        "CANONICAL_EMAIL_MISMATCH",
      );
    }
    if (
      userRedemption.exists ||
      emailRedemption.exists ||
      ledgerSnapshot.exists ||
      transactionSnapshot.exists
    ) {
      throw new WalletOperationError(
        "LEAD100 has already been redeemed by this account or email.",
        409,
        "COUPON_ALREADY_USED",
      );
    }

    const balancePaise = getWalletBalancePaise(user);
    const updatedBalancePaise = balancePaise + LEAD100_CREDIT_PAISE;
    if (!Number.isSafeInteger(updatedBalancePaise)) {
      throw new WalletOperationError(
        "Wallet balance exceeds the supported limit.",
        500,
        "BALANCE_LIMIT",
      );
    }

    const entry = {
      type: "coupon",
      amountPaise: LEAD100_CREDIT_PAISE,
      amount: LEAD100_CREDIT_PAISE / 100,
      balanceAfterPaise: updatedBalancePaise,
      couponCode: LEAD100_CODE,
      createdAt: now,
    };
    transaction.set(userRef, {
      ...walletBalanceFields(updatedBalancePaise, now),
      canonicalEmail: normalizedEmail,
      emailVerified: true,
    }, { merge: true });
    transaction.create(userRedemptionRef, {
      uid,
      emailHash,
      couponCode: LEAD100_CODE,
      amountPaise: LEAD100_CREDIT_PAISE,
      redeemedAt: now,
    });
    transaction.create(emailRedemptionRef, {
      uid,
      couponCode: LEAD100_CODE,
      amountPaise: LEAD100_CREDIT_PAISE,
      redeemedAt: now,
    });
    transaction.create(ledgerRef, entry);
    transaction.create(transactionRef, entry);

    return {
      balancePaise: updatedBalancePaise,
      creditAmount: LEAD100_CREDIT_PAISE / 100,
      historyEntry: {
        ...entry,
        createdAt: { seconds: Math.floor(now.getTime() / 1000) },
      },
    };
  }),
    6000,
  );

  if (isMongoConfigured()) {
    await Promise.all([
      syncWalletAccountToMongo(uid, {
        ...walletBalanceFields(result.balancePaise, now),
        canonicalEmail: normalizedEmail,
        emailVerified: true,
      }, now),
      recordWalletTransactionToMongo(uid, `coupon_${LEAD100_CODE}`, {
        ...result.historyEntry,
        createdAt: now,
      }, now),
    ]);
  }
  return result;
}

function leadOwner(lead) {
  return lead.buyerUid || lead.purchasedBy || lead.buyerId || null;
}

function isAvailableLead(lead) {
  const status = lead.status;
  return !leadOwner(lead)
    && lead.isSold !== true
    && status !== "purchased"
    && status !== "duplicate"
    && status !== "withdrawn"
    && status !== "pending_review";
}

function leadView(leadId, lead) {
  return {
    id: leadId,
    name: lead.businessName || lead.name || "Unnamed business",
    phone: normalizePhoneToE164(lead.phone),
    work: [lead.category, lead.work].filter(Boolean).join(" · ") || "Business lead",
    location: lead.city || lead.address || "India",
    website: lead.website || null,
    email: lead.email || null,
    instagram: lead.instagram || null,
  };
}

async function purchaseLeadViaMongoFallback(uid, leadId, now = new Date()) {
  const [leadsCol, savedCol, walletCol] = await Promise.all([
    tryMongoCollection("leads"),
    tryMongoCollection("saved_leads"),
    tryMongoCollection("wallet_accounts"),
  ]);
  if (!leadsCol || !savedCol || !walletCol) {
    return null;
  }

  const [existingSaved, existingLead, existingWallet] = await Promise.all([
    savedCol.findOne({ _id: `${uid}:${leadId}` }).catch(() => null),
    leadsCol.findOne({ _id: leadId }).catch(() => null),
    walletCol.findOne({ _id: uid }).catch(() => null),
  ]);

  if (!existingWallet) {
    throw new WalletOperationError("User account was not found.", 404, "USER_NOT_FOUND");
  }
  const existingOwner = existingLead ? leadOwner(existingLead) : null;
  if (existingOwner && existingOwner !== uid) {
    throw new WalletOperationError("This lead is no longer available.", 409, "LEAD_UNAVAILABLE");
  }
  if (existingSaved?.purchasedAt || existingOwner === uid) {
    const savedLead = {
      ...(existingLead ? leadView(leadId, existingLead) : {}),
      ...(existingSaved || {}),
      id: leadId,
      status: "purchased",
      purchasedAt: existingSaved?.purchasedAt || existingLead?.purchasedAt || now,
    };
    return {
      charged: false,
      balancePaise: getWalletBalancePaise(existingWallet),
      lead: savedLead,
      quotaDegraded: true,
    };
  }
  if (!existingLead || !isAvailableLead(existingLead)) {
    throw new WalletOperationError("This lead is no longer available.", 409, "LEAD_UNAVAILABLE");
  }
  const normalizedPhone = normalizePhoneToE164(existingLead.phone);
  if (!normalizedPhone) {
    throw new WalletOperationError("This lead does not have a valid phone number.", 409, "LEAD_INVALID");
  }

  const claimedLead = await leadsCol.findOneAndUpdate(
    {
      _id: leadId,
      isSold: { $ne: true },
      buyerUid: null,
      purchasedBy: null,
      buyerId: null,
      status: { $nin: ["purchased", "duplicate", "withdrawn", "pending_review"] },
    },
    {
      $set: {
        status: "purchased",
        buyerUid: uid,
        purchasedBy: uid,
        buyerId: uid,
        isSold: true,
        pricePaise: LEAD_UNLOCK_PRICE_PAISE,
        price: 1,
        purchasedAt: now,
        updatedAt: now,
      },
    },
    { returnDocument: "after" },
  );
  if (!claimedLead) {
    throw new WalletOperationError("This lead is no longer available.", 409, "LEAD_UNAVAILABLE");
  }

  const currentBalance = getWalletBalancePaise(existingWallet);
  if (currentBalance < LEAD_UNLOCK_PRICE_PAISE) {
    await leadsCol.updateOne(
      { _id: leadId, buyerUid: uid },
      {
        $set: {
          status: existingLead.status || "available",
          buyerUid: null,
          purchasedBy: null,
          buyerId: null,
          isSold: false,
          updatedAt: now,
        },
      },
    ).catch(() => undefined);
    throw new WalletOperationError(
      "Add at least ₹1 to your wallet before purchasing this lead.",
      402,
      "INSUFFICIENT_FUNDS",
    );
  }

  const updatedWallet = await walletCol.findOneAndUpdate(
    { _id: uid, walletBalancePaise: { $gte: LEAD_UNLOCK_PRICE_PAISE } },
    {
      $inc: {
        walletBalancePaise: -LEAD_UNLOCK_PRICE_PAISE,
        walletBalance: -(LEAD_UNLOCK_PRICE_PAISE / 100),
      },
      $set: { updatedAt: now },
    },
    { returnDocument: "after" },
  );
  if (!updatedWallet) {
    await leadsCol.updateOne(
      { _id: leadId, buyerUid: uid },
      {
        $set: {
          status: existingLead.status || "available",
          buyerUid: null,
          purchasedBy: null,
          buyerId: null,
          isSold: false,
          updatedAt: now,
        },
      },
    ).catch(() => undefined);
    throw new WalletOperationError(
      "Add at least ₹1 to your wallet before purchasing this lead.",
      402,
      "INSUFFICIENT_FUNDS",
    );
  }

  const updatedBalancePaise = Number(updatedWallet.walletBalancePaise);
  const purchasedLead = {
    ...leadView(leadId, claimedLead),
    phone: normalizedPhone,
    status: "purchased",
    purchasedAt: now,
  };
  const ledgerEntry = {
    type: "lead_purchase",
    amountPaise: -LEAD_UNLOCK_PRICE_PAISE,
    amount: -1,
    balanceAfterPaise: updatedBalancePaise,
    leadId,
    leadName: purchasedLead.name,
    createdAt: now,
  };
  await syncLeadPurchaseToMongo(uid, leadId, purchasedLead, updatedBalancePaise, ledgerEntry, now);
  return { charged: true, balancePaise: updatedBalancePaise, lead: purchasedLead, quotaDegraded: true };
}

async function purchaseLeadViaMongoPrimary(db, uid, leadId, now = new Date()) {
  const [leadsCol, walletCol] = await Promise.all([
    tryMongoCollection("leads"),
    tryMongoCollection("wallet_accounts"),
  ]);
  if (!leadsCol || !walletCol) {
    throw new MongoStoreError(
      "Database is temporarily unreachable. Please retry in a moment.",
      503,
      "MONGODB_UNAVAILABLE",
    );
  }

  await ensureMongoWalletAccountForUser(db, uid, now);

  const existingLead = await leadsCol.findOne({ _id: leadId }).catch(() => null);
  if (!existingLead && db && !isFirestoreQuotaOpen()) {
    try {
      const leadSnap = await runFirestoreWithGuard(() => db.collection("leads").doc(leadId).get(), 2500);
      if (leadSnap.exists) {
        const leadData = leadSnap.data() || {};
        await leadsCol.updateOne(
          { _id: leadId },
          { $setOnInsert: { _id: leadId, id: leadId, ...leadData } },
          { upsert: true },
        ).catch(() => undefined);
      }
    } catch (error) {
      if (!isQuotaExceededError(error) && error?.code !== "DEADLINE_EXCEEDED") {
        throw error;
      }
    }
  }

  const mongoResult = await purchaseLeadViaMongoFallback(uid, leadId, now);
  if (!mongoResult) {
    throw new MongoStoreError(
      "Database is temporarily unreachable. Please retry in a moment.",
      503,
      "MONGODB_UNAVAILABLE",
    );
  }

  if (mongoResult.charged && db && !isFirestoreQuotaOpen()) {
    const userRef = db.collection("users").doc(uid);
    const leadRef = db.collection("leads").doc(leadId);
    const savedRef = userRef.collection("savedLeads").doc(leadId);
    const ledgerRef = userRef.collection("ledger").doc(`lead_purchase_${leadId}`);
    const transactionRef = userRef.collection("transactions").doc(`lead_${leadId}`);
    void Promise.all([
      leadRef.set({
        status: "purchased",
        buyerUid: uid,
        purchasedBy: uid,
        buyerId: uid,
        isSold: true,
        pricePaise: LEAD_UNLOCK_PRICE_PAISE,
        price: 1,
        purchasedAt: mongoResult.lead?.purchasedAt || now,
        updatedAt: now,
      }, { merge: true }),
      savedRef.set(mongoResult.lead, { merge: true }),
      userRef.set(walletBalanceFields(mongoResult.balancePaise, now), { merge: true }),
      ledgerRef.set({
        type: "lead_purchase",
        amountPaise: -LEAD_UNLOCK_PRICE_PAISE,
        amount: -1,
        balanceAfterPaise: mongoResult.balancePaise,
        leadId,
        leadName: mongoResult.lead?.name,
        createdAt: now,
      }, { merge: true }),
      transactionRef.set({
        type: "lead_purchase",
        amount: -1,
        amountPaise: -LEAD_UNLOCK_PRICE_PAISE,
        leadId,
        leadName: mongoResult.lead?.name,
        createdAt: now,
      }, { merge: true }),
    ]).catch((error) => {
      if (isQuotaExceededError(error)) markFirestoreQuotaExceeded();
    });
  }

  return {
    charged: mongoResult.charged,
    balancePaise: mongoResult.balancePaise,
    lead: mongoResult.lead,
  };
}

async function purchaseLead(db, uid, leadId, now = new Date()) {
  if (isMongoConfigured()) {
    return purchaseLeadViaMongoPrimary(db, uid, leadId, now);
  }
  const userRef = db.collection("users").doc(uid);
  const leadRef = db.collection("leads").doc(leadId);
  const savedRef = userRef.collection("savedLeads").doc(leadId);
  const ledgerRef = userRef.collection("ledger").doc(`lead_purchase_${leadId}`);
  const legacyTransactionRef = userRef.collection("transactions").doc(`lead_${leadId}`);

  let result;
  let capturedLedgerEntry = null;
  try {
    result = await runFirestoreWithGuard(
      () =>
        db.runTransaction(async (transaction) => {
          const [leadSnapshot, userSnapshot, savedSnapshot, ledgerSnapshot] = await Promise.all([
            transaction.get(leadRef),
            transaction.get(userRef),
            transaction.get(savedRef),
            transaction.get(ledgerRef),
          ]);

      if (!leadSnapshot.exists) {
        throw new WalletOperationError("This lead is no longer available.", 404, "LEAD_NOT_FOUND");
      }
      if (!userSnapshot.exists) {
        throw new WalletOperationError("User account was not found.", 404, "USER_NOT_FOUND");
      }

      const lead = leadSnapshot.data() || {};
      const owner = leadOwner(lead);
      const saved = savedSnapshot.data() || {};
      if (owner && owner !== uid) {
        throw new WalletOperationError("This lead is no longer available.", 409, "LEAD_UNAVAILABLE");
      }
      if (owner === uid || (savedSnapshot.exists && saved.purchasedAt)) {
        const savedLead = {
          ...leadView(leadId, lead),
          ...saved,
          id: leadId,
          phone: normalizePhoneToE164(saved.phone) || normalizePhoneToE164(lead.phone),
          status: "purchased",
          purchasedAt: saved.purchasedAt || lead.purchasedAt || now,
        };
        if (
          owner === uid &&
          (!savedSnapshot.exists ||
            !saved.purchasedAt ||
            saved.phone !== savedLead.phone ||
            saved.status !== "purchased")
        ) {
          transaction.set(savedRef, savedLead, { merge: true });
        }
        return {
          charged: false,
          balancePaise: getWalletBalancePaise(userSnapshot.data() || {}),
          lead: savedLead,
        };
      }
      if (owner || !isAvailableLead(lead)) {
        throw new WalletOperationError("This lead is no longer available.", 409, "LEAD_UNAVAILABLE");
      }
      const normalizedPhone = normalizePhoneToE164(lead.phone);
      if (!normalizedPhone) {
        throw new WalletOperationError("This lead does not have a valid phone number.", 409, "LEAD_INVALID");
      }
      if (ledgerSnapshot.exists) {
        throw new WalletOperationError("Purchase ledger is inconsistent.", 500, "LEDGER_CONFLICT");
      }

      const user = userSnapshot.data() || {};
      const balancePaise = getWalletBalancePaise(user);
      if (balancePaise < LEAD_UNLOCK_PRICE_PAISE) {
        throw new WalletOperationError(
          "Add at least ₹1 to your wallet before purchasing this lead.",
          402,
          "INSUFFICIENT_FUNDS",
        );
      }

      const updatedBalancePaise = balancePaise - LEAD_UNLOCK_PRICE_PAISE;
      const purchasedLead = {
        ...leadView(leadId, lead),
        phone: normalizedPhone,
        status: "purchased",
        purchasedAt: now,
      };
      const ledgerEntry = {
        type: "lead_purchase",
        amountPaise: -LEAD_UNLOCK_PRICE_PAISE,
        amount: -1,
        balanceAfterPaise: updatedBalancePaise,
        leadId,
        leadName: purchasedLead.name,
        createdAt: now,
      };
      capturedLedgerEntry = ledgerEntry;
      transaction.set(leadRef, {
        status: "purchased",
        buyerUid: uid,
        purchasedBy: uid,
        buyerId: uid,
        isSold: true,
        pricePaise: LEAD_UNLOCK_PRICE_PAISE,
        price: 1,
        purchasedAt: now,
        updatedAt: now,
      }, { merge: true });
      transaction.set(savedRef, purchasedLead, { merge: true });
      transaction.set(userRef, walletBalanceFields(updatedBalancePaise, now), { merge: true });
      transaction.set(ledgerRef, ledgerEntry);
      transaction.set(legacyTransactionRef, {
        type: "lead_purchase",
        amount: -1,
        amountPaise: -LEAD_UNLOCK_PRICE_PAISE,
        leadId,
        leadName: purchasedLead.name,
        createdAt: now,
      });

      return { charged: true, balancePaise: updatedBalancePaise, lead: purchasedLead };
    }),
      6000,
    );
  } catch (error) {
    if ((isQuotaExceededError(error) || error?.code === "DEADLINE_EXCEEDED") && isMongoConfigured()) {
      const mongoPurchase = await purchaseLeadViaMongoFallback(uid, leadId, now);
      if (mongoPurchase) return mongoPurchase;
    }
    throw error;
  }

  if (isMongoConfigured()) {
    await syncLeadPurchaseToMongo(
      uid,
      leadId,
      result.lead,
      result.balancePaise,
      capturedLedgerEntry || {
        type: "lead_purchase",
        amountPaise: -LEAD_UNLOCK_PRICE_PAISE,
        amount: -1,
        balanceAfterPaise: result.balancePaise,
        leadId,
        leadName: result.lead?.name,
        createdAt: now,
      },
      now,
    );
  }
  return result;
}

async function reserveWalletOrderViaMongo(db, orderData, couponDescriptor = null, now = new Date()) {
  const [ordersCol, walletCol, couponsCol, claimsCol] = await Promise.all([
    tryMongoCollection("wallet_orders"),
    tryMongoCollection("wallet_accounts"),
    tryMongoCollection("coupons"),
    tryMongoCollection("coupon_redemptions"),
  ]);
  if (!ordersCol || !walletCol || !couponsCol || !claimsCol) {
    throw new MongoStoreError(
      "Database is temporarily unreachable. Please retry in a moment.",
      503,
      "MONGODB_UNAVAILABLE",
    );
  }

  const existingOrder = await ordersCol.findOne({ _id: orderData.orderId });
  if (existingOrder) {
    if (existingOrder.uid !== orderData.uid) {
      throw new WalletOperationError("Payment order already exists.", 409, "ORDER_CONFLICT");
    }
    return existingOrder;
  }

  const couponCode = typeof orderData.couponCode === "string" && orderData.couponCode.trim()
    ? orderData.couponCode.trim().toUpperCase()
    : "";
  const canonicalEmailId = couponCode && typeof orderData.canonicalEmail === "string"
    ? createHash("sha256").update(orderData.canonicalEmail).digest("hex")
    : null;

  let reservedCoupon = null;
  let uidClaimId = null;
  let emailClaimId = null;

  if (couponCode) {
    if (!canonicalEmailId) {
      throw new WalletOperationError("Verified canonical email is required for this coupon.", 403, "CANONICAL_EMAIL_REQUIRED");
    }

    const account = await ensureMongoWalletAccountForUser(db, orderData.uid, now, {
      canonicalEmail: orderData.canonicalEmail,
      emailVerified: true,
    });
    if (!account) {
      throw new WalletOperationError("User account was not found.", 404, "USER_NOT_FOUND");
    }
    const currentCanonicalEmail = account.canonicalEmail;
    if (currentCanonicalEmail && currentCanonicalEmail !== orderData.canonicalEmail) {
      throw new WalletOperationError("Account email identity does not match.", 409, "CANONICAL_EMAIL_MISMATCH");
    }

    let coupon = await couponsCol.findOne({ code: couponCode });
    if (!coupon && couponDescriptor && typeof couponDescriptor.get === "function" && !isFirestoreQuotaOpen()) {
      const snap = await runFirestoreWithGuard(() => couponDescriptor.get(), 2500).catch(() => null);
      if (snap?.exists) {
        coupon = { _id: snap.id, ...(snap.data() || {}) };
        await couponsCol.updateOne(
          { _id: snap.id },
          { $setOnInsert: coupon },
          { upsert: true },
        ).catch(() => undefined);
      }
    } else if (!coupon && couponDescriptor && typeof couponDescriptor === "object" && couponDescriptor.code) {
      coupon = couponDescriptor;
      await couponsCol.updateOne(
        { _id: coupon.id || coupon.code },
        { $setOnInsert: { ...coupon, code: couponCode } },
        { upsert: true },
      ).catch(() => undefined);
    }

    if (!coupon || coupon.active !== true) {
      throw new WalletOperationError("This coupon is no longer available.", 409, "COUPON_UNAVAILABLE");
    }
    const expiresAt = asDate(coupon.expiresAt);
    if (!expiresAt || expiresAt.getTime() <= now.getTime()) {
      throw new WalletOperationError("This coupon has expired.", 409, "COUPON_EXPIRED");
    }
    if (
      coupon.code !== couponCode ||
      Number(coupon.discountPercent ?? 0) !== orderData.couponDiscountPercent ||
      Number(coupon.creditAmount ?? 0) !== orderData.couponCreditAmount
    ) {
      throw new WalletOperationError("Coupon details changed. Please apply the code again.", 409, "COUPON_CHANGED");
    }

    uidClaimId = `${couponCode}:uid:${orderData.uid}`;
    emailClaimId = `${couponCode}:email:${canonicalEmailId}`;
    const [existingUidClaim, existingEmailClaim] = await Promise.all([
      claimsCol.findOne({ _id: uidClaimId }),
      claimsCol.findOne({ _id: emailClaimId }),
    ]);
    if (existingUidClaim || existingEmailClaim) {
      throw new WalletOperationError("This coupon has already been used by this account or email.", 409, "COUPON_ALREADY_USED");
    }

    const maxUses = Number(coupon.maxUses ?? 0);
    const uses = Number(coupon.uses ?? 0);
    const reservedUses = Number(coupon.reservedUses ?? 0);
    if (
      !Number.isSafeInteger(uses) || uses < 0 ||
      !Number.isSafeInteger(reservedUses) || reservedUses < 0 ||
      !Number.isSafeInteger(maxUses) || maxUses < 0
    ) {
      throw new WalletOperationError("Coupon usage configuration is invalid.", 500, "COUPON_USAGE_INVALID");
    }

    const couponFilter = coupon._id !== undefined ? { _id: coupon._id } : { code: couponCode };
    if (maxUses > 0) {
      couponFilter.$expr = { $lt: [{ $add: [{ $ifNull: ["$uses", 0] }, { $ifNull: ["$reservedUses", 0] }] }, maxUses] };
    }
    reservedCoupon = await couponsCol.findOneAndUpdate(
      couponFilter,
      { $inc: { reservedUses: 1 }, $set: { updatedAt: now } },
      { returnDocument: "after" },
    );
    if (!reservedCoupon) {
      throw new WalletOperationError("This coupon has reached its usage limit.", 409, "COUPON_LIMIT");
    }

    try {
      await claimsCol.insertOne({
        _id: uidClaimId,
        couponCode,
        uid: orderData.uid,
        orderId: orderData.orderId,
        status: "reserved",
        createdAt: now,
      });
      await claimsCol.insertOne({
        _id: emailClaimId,
        couponCode,
        uid: orderData.uid,
        emailHash: canonicalEmailId,
        orderId: orderData.orderId,
        status: "reserved",
        createdAt: now,
      });
    } catch (error) {
      await claimsCol.deleteOne({ _id: uidClaimId, orderId: orderData.orderId }).catch(() => undefined);
      await claimsCol.deleteOne({ _id: emailClaimId, orderId: orderData.orderId }).catch(() => undefined);
      await couponsCol.updateOne(
        coupon._id !== undefined ? { _id: coupon._id } : { code: couponCode },
        { $inc: { reservedUses: -1 }, $set: { updatedAt: now } },
      ).catch(() => undefined);
      if (error?.code === 11000) {
        throw new WalletOperationError("This coupon has already been used by this account or email.", 409, "COUPON_ALREADY_USED");
      }
      throw error;
    }

    await walletCol.updateOne(
      { _id: orderData.uid },
      { $set: { canonicalEmail: orderData.canonicalEmail, updatedAt: now } },
      { upsert: true },
    ).catch(() => undefined);
  }

  const storedOrder = {
    ...orderData,
    _id: orderData.orderId,
    couponCode: couponCode || null,
    status: "created",
    storage: "mongodb",
    createdAt: now,
    updatedAt: now,
  };
  try {
    await ordersCol.insertOne(storedOrder);
  } catch (error) {
    if (reservedCoupon && uidClaimId && emailClaimId) {
      await Promise.all([
        claimsCol.deleteOne({ _id: uidClaimId, orderId: orderData.orderId }).catch(() => undefined),
        claimsCol.deleteOne({ _id: emailClaimId, orderId: orderData.orderId }).catch(() => undefined),
        couponsCol.updateOne(
          reservedCoupon._id !== undefined ? { _id: reservedCoupon._id } : { code: couponCode },
          { $inc: { reservedUses: -1 }, $set: { updatedAt: now } },
        ).catch(() => undefined),
      ]);
    }
    if (error?.code === 11000) {
      const concurrent = await ordersCol.findOne({ _id: orderData.orderId });
      if (concurrent) {
        if (concurrent.uid !== orderData.uid) {
          throw new WalletOperationError("Payment order already exists.", 409, "ORDER_CONFLICT");
        }
        return concurrent;
      }
    }
    throw error;
  }

  return storedOrder;
}

async function reserveWalletOrder(db, orderData, couponRef = null, now = new Date()) {
  if (isMongoConfigured()) {
    return reserveWalletOrderViaMongo(db, orderData, couponRef, now);
  }
  const orderRef = db.collection("wallet_orders").doc(orderData.orderId);
  const reservationRef = couponRef
    ? couponRef.collection("reservations").doc(orderData.orderId)
    : null;
  const canonicalEmailId = couponRef && typeof orderData.canonicalEmail === "string"
    ? createHash("sha256").update(orderData.canonicalEmail).digest("hex")
    : null;
  const userRedemptionRef = couponRef
    ? couponRef.collection("userRedemptions").doc(orderData.uid)
    : null;
  const emailRedemptionRef = couponRef && canonicalEmailId
    ? couponRef.collection("canonicalRedemptions").doc(canonicalEmailId)
    : null;
  const accountRef = couponRef ? db.collection("users").doc(orderData.uid) : null;

  return db.runTransaction(async (transaction) => {
    const existingOrder = await transaction.get(orderRef);
    if (existingOrder.exists) {
      const current = existingOrder.data();
      if (current.uid !== orderData.uid) {
        throw new WalletOperationError("Payment order already exists.", 409, "ORDER_CONFLICT");
      }
      return current;
    }

    let couponSnapshot = null;
    let userRedemption = null;
    let emailRedemption = null;
    let accountSnapshot = null;
    if (couponRef) couponSnapshot = await transaction.get(couponRef);
    if (couponRef) {
      if (!canonicalEmailId || !userRedemptionRef || !emailRedemptionRef) {
        throw new WalletOperationError("Verified canonical email is required for this coupon.", 403, "CANONICAL_EMAIL_REQUIRED");
      }
      [userRedemption, emailRedemption, accountSnapshot] = await Promise.all([
        transaction.get(userRedemptionRef),
        transaction.get(emailRedemptionRef),
        transaction.get(accountRef),
      ]);
    }

    if (couponRef) {
      const coupon = couponSnapshot?.data() || {};
      if (!couponSnapshot?.exists || coupon.active !== true) {
        throw new WalletOperationError("This coupon is no longer available.", 409, "COUPON_UNAVAILABLE");
      }
      const expiresAt = asDate(coupon.expiresAt);
      if (!expiresAt || expiresAt.getTime() <= now.getTime()) {
        throw new WalletOperationError("This coupon has expired.", 409, "COUPON_EXPIRED");
      }
      if (
        coupon.code !== orderData.couponCode ||
        Number(coupon.discountPercent ?? 0) !== orderData.couponDiscountPercent ||
        Number(coupon.creditAmount ?? 0) !== orderData.couponCreditAmount
      ) {
        throw new WalletOperationError("Coupon details changed. Please apply the code again.", 409, "COUPON_CHANGED");
      }
      if (userRedemption?.exists || emailRedemption?.exists) {
        throw new WalletOperationError("This coupon has already been used by this account or email.", 409, "COUPON_ALREADY_USED");
      }
      if (!accountSnapshot?.exists) {
        throw new WalletOperationError("User account was not found.", 404, "USER_NOT_FOUND");
      }
      const currentCanonicalEmail = accountSnapshot.get("canonicalEmail");
      if (currentCanonicalEmail && currentCanonicalEmail !== orderData.canonicalEmail) {
        throw new WalletOperationError("Account email identity does not match.", 409, "CANONICAL_EMAIL_MISMATCH");
      }
      const uses = Number(coupon.uses ?? 0);
      const reservedUses = Number(coupon.reservedUses ?? 0);
      const maxUses = Number(coupon.maxUses ?? 0);
      if (
        !Number.isSafeInteger(uses) || uses < 0 ||
        !Number.isSafeInteger(reservedUses) || reservedUses < 0 ||
        !Number.isSafeInteger(maxUses) || maxUses < 0
      ) {
        throw new WalletOperationError("Coupon usage configuration is invalid.", 500, "COUPON_USAGE_INVALID");
      }
      if (maxUses > 0 && uses + reservedUses >= maxUses) {
        throw new WalletOperationError("This coupon has reached its usage limit.", 409, "COUPON_LIMIT");
      }
      transaction.set(couponRef, {
        reservedUses: reservedUses + 1,
        updatedAt: now,
      }, { merge: true });
      transaction.set(reservationRef, {
        orderId: orderData.orderId,
        uid: orderData.uid,
        canonicalEmailHash: canonicalEmailId,
        status: "reserved",
        createdAt: now,
      });
      transaction.create(userRedemptionRef, {
        uid: orderData.uid,
        orderId: orderData.orderId,
        status: "reserved",
        createdAt: now,
      });
      transaction.create(emailRedemptionRef, {
        orderId: orderData.orderId,
        status: "reserved",
        createdAt: now,
      });
      transaction.set(accountRef, {
        canonicalEmail: orderData.canonicalEmail,
      }, { merge: true });
    }

    const storedOrder = {
      ...orderData,
      status: "created",
      createdAt: now,
      updatedAt: now,
    };
    transaction.set(orderRef, storedOrder);
    return storedOrder;
  });
}

async function creditVerifiedWalletOrderViaMongo(db, {
  uid,
  orderId,
  paymentId,
  gatewayAmountPaise,
  gatewayCurrency,
}, now = new Date()) {
  const [ordersCol, walletCol, claimsCol, bonusClaimsCol, couponsCol, paymentClaimsCol, txCol] = await Promise.all([
    tryMongoCollection("wallet_orders"),
    tryMongoCollection("wallet_accounts"),
    tryMongoCollection("coupon_redemptions"),
    tryMongoCollection("bonus_claims"),
    tryMongoCollection("coupons"),
    tryMongoCollection("wallet_payment_claims"),
    tryMongoCollection("wallet_transactions"),
  ]);
  if (!ordersCol || !walletCol || !claimsCol || !bonusClaimsCol || !couponsCol || !paymentClaimsCol || !txCol) {
    throw new MongoStoreError(
      "Database is temporarily unreachable. Please retry in a moment.",
      503,
      "MONGODB_UNAVAILABLE",
    );
  }

  let order = await ordersCol.findOne({ _id: orderId });
  if (!order && db && !isFirestoreQuotaOpen()) {
    try {
      const snap = await runFirestoreWithGuard(() => db.collection("wallet_orders").doc(orderId).get(), 2500);
      if (snap.exists) {
        order = { _id: snap.id, ...(snap.data() || {}) };
        await ordersCol.updateOne({ _id: orderId }, { $setOnInsert: order }, { upsert: true }).catch(() => undefined);
      }
    } catch (error) {
      if (!isQuotaExceededError(error) && error?.code !== "DEADLINE_EXCEEDED") {
        throw error;
      }
    }
  }
  if (!order) {
    throw new WalletOperationError("Payment order was not found.", 404, "ORDER_NOT_FOUND");
  }
  if (order.uid !== uid) {
    throw new WalletOperationError("Payment order does not belong to this user.", 403, "ORDER_FORBIDDEN");
  }
  if (gatewayCurrency !== "INR" || gatewayAmountPaise !== order.payableAmountPaise) {
    throw new WalletOperationError("Payment amount does not match the order.", 400, "AMOUNT_MISMATCH");
  }

  const account = await ensureMongoWalletAccountForUser(db, uid, now);
  if (!account) {
    throw new WalletOperationError("User account was not found.", 404, "USER_NOT_FOUND");
  }

  const paymentClaimId = createHash("sha256").update(paymentId).digest("hex");
  const topupKey = canonicalTxKey(`topup_${orderId}`, { type: "topup", orderId });
  const existingTx = await txCol.findOne({ uid, canonicalKey: topupKey });
  if (existingTx || order.status === "credited") {
    if (order.paymentId && order.paymentId !== paymentId) {
      throw new WalletOperationError("Order has already been credited.", 409, "ORDER_ALREADY_CREDITED");
    }
    return {
      credited: false,
      balancePaise: getWalletBalancePaise(account),
      topUpAmountPaise: Number(order.topUpPaise),
    };
  }

  const existingPaymentClaim = await paymentClaimsCol.findOne({ _id: paymentClaimId });
  if (existingPaymentClaim) {
    throw new WalletOperationError("Payment ID has already been credited.", 409, "PAYMENT_ALREADY_CREDITED");
  }

  const claimedOrder = await ordersCol.findOneAndUpdate(
    { _id: orderId, uid, status: "created" },
    { $set: { status: "crediting", paymentId, updatedAt: now } },
    { returnDocument: "before" },
  );
  if (!claimedOrder) {
    const freshAccount = await walletCol.findOne({ _id: uid });
    return {
      credited: false,
      balancePaise: getWalletBalancePaise(freshAccount || account),
      topUpAmountPaise: Number(order.topUpPaise),
    };
  }

  let walletCreditStarted = false;
  try {
    try {
      await paymentClaimsCol.insertOne({
        _id: paymentClaimId,
        paymentId,
        orderId,
        uid,
        claimedAt: now,
      });
    } catch (error) {
      if (error?.code === 11000) {
        throw new WalletOperationError("Payment ID has already been credited.", 409, "PAYMENT_ALREADY_CREDITED");
      } else {
        throw error;
      }
    }

    const couponCode = typeof order.couponCode === "string" && order.couponCode.trim()
      ? order.couponCode.trim().toUpperCase()
      : "";
    if (couponCode) {
      const canonicalEmailId = typeof order.canonicalEmail === "string"
        ? createHash("sha256").update(order.canonicalEmail).digest("hex")
        : null;
      const uidClaim = await claimsCol.findOne({ _id: `${couponCode}:uid:${uid}` });
      const emailClaim = canonicalEmailId ? await claimsCol.findOne({ _id: `${couponCode}:email:${canonicalEmailId}` }) : null;
      if (
        !uidClaim ||
        uidClaim.orderId !== orderId ||
        uidClaim.status !== "reserved" ||
        !emailClaim ||
        emailClaim.orderId !== orderId ||
        emailClaim.status !== "reserved"
      ) {
        throw new WalletOperationError("Coupon reservation is no longer valid.", 409, "COUPON_RESERVATION_INVALID");
      }
      await Promise.all([
        claimsCol.updateOne(
          { _id: `${couponCode}:uid:${uid}`, orderId },
          { $set: { status: "redeemed", paymentId, redeemedAt: now } },
        ),
        claimsCol.updateOne(
          { _id: `${couponCode}:email:${canonicalEmailId}`, orderId },
          { $set: { status: "redeemed", paymentId, redeemedAt: now } },
        ),
        couponsCol.updateOne(
          { code: couponCode },
          [
            {
              $set: {
                uses: { $add: [{ $ifNull: ["$uses", 0] }, 1] },
                reservedUses: { $max: [0, { $subtract: [{ $ifNull: ["$reservedUses", 0] }, 1] }] },
                updatedAt: now,
              },
            },
          ],
        ).catch(() =>
          couponsCol.updateOne(
            { code: couponCode },
            { $inc: { uses: 1, reservedUses: -1 }, $set: { updatedAt: now } },
          ),
        ),
      ]);
    }

    const topUpPaise = Number(order.topUpPaise);
    const couponBonusPaise = Number(order.bonusPaise ?? 0);
    if (!Number.isSafeInteger(topUpPaise) || topUpPaise < 100 || !Number.isSafeInteger(couponBonusPaise) || couponBonusPaise < 0) {
      throw new WalletOperationError("Payment order credit is invalid.", 500, "INVALID_ORDER_CREDIT");
    }

    const canonical = canonicalEmail(account.canonicalEmail || account.email);
    const phoneE164 = normalizePhoneToE164(account.phoneE164);
    let firstRechargeBonusPaise = 0;
    let firstRechargeBonusGranted = false;

    if (
      topUpPaise >= MIN_FIRST_RECHARGE_PAISE &&
      account.emailVerified === true &&
      account.phoneVerified === true &&
      canonical &&
      phoneE164 &&
      account.firstRechargeBonusClaimed !== true
    ) {
      const priorTopup = await txCol.findOne({ uid, type: "topup" });
      const priorWelcome = await txCol.findOne({ uid, type: { $in: ["welcome_bonus", "first_recharge_bonus"] } });
      const emailClaimId = `email:${createHash("sha256").update(canonical).digest("hex")}`;
      const phoneClaimId = `phone:${createHash("sha256").update(phoneE164).digest("hex")}`;
      const [existingEmailBonus, existingPhoneBonus] = await Promise.all([
        bonusClaimsCol.findOne({ _id: emailClaimId }),
        bonusClaimsCol.findOne({ _id: phoneClaimId }),
      ]);
      const emailBlocked = existingEmailBonus && (existingEmailBonus.uid !== uid || existingEmailBonus.bonusGranted === true);
      const phoneBlocked = existingPhoneBonus && (existingPhoneBonus.uid !== uid || existingPhoneBonus.bonusGranted === true);
      if (
        account.bonusGranted !== true &&
        !priorTopup &&
        !priorWelcome &&
        !emailBlocked &&
        !phoneBlocked
      ) {
        firstRechargeBonusPaise = FIRST_RECHARGE_BONUS_PAISE;
        firstRechargeBonusGranted = true;
        await Promise.all([
          bonusClaimsCol.updateOne(
            { _id: emailClaimId },
            { $set: { uid, claimedAt: now, bonusGranted: true, firstRechargeOrderId: orderId } },
            { upsert: true },
          ),
          bonusClaimsCol.updateOne(
            { _id: phoneClaimId },
            { $set: { uid, claimedAt: now, bonusGranted: true, firstRechargeOrderId: orderId } },
            { upsert: true },
          ),
        ]);
      }
    }

    const totalBonusPaise = couponBonusPaise + firstRechargeBonusPaise;
    const creditPaise = topUpPaise + totalBonusPaise;
    if (!Number.isSafeInteger(creditPaise)) {
      throw new WalletOperationError("Payment order credit is invalid.", 500, "INVALID_ORDER_CREDIT");
    }

    walletCreditStarted = true;
    const updatedAccount = await walletCol.findOneAndUpdate(
      { _id: uid },
      {
        $inc: {
          walletBalancePaise: creditPaise,
          walletBalance: creditPaise / 100,
        },
        $set: {
          updatedAt: now,
          ...(firstRechargeBonusGranted
            ? { firstRechargeBonusClaimed: true, firstRechargeBonusClaimedAt: now, bonusGranted: true }
            : {}),
        },
      },
      { returnDocument: "after" },
    );
    const updatedBalancePaise = Number(
      updatedAccount?.walletBalancePaise ?? getWalletBalancePaise(account) + creditPaise,
    );

    const writes = [
      ordersCol.updateOne(
        { _id: orderId },
        { $set: { status: "credited", paymentId, creditedAt: now, updatedAt: now } },
      ),
      recordWalletTransactionToMongo(
        uid,
        `topup_${orderId}`,
        {
          type: "topup",
          amountPaise: creditPaise,
          amount: creditPaise / 100,
          balanceAfterPaise: updatedBalancePaise,
          topUpPaise,
          bonusPaise: totalBonusPaise,
          couponBonusPaise,
          firstRechargeBonusPaise,
          discountPaise: Number(order.discountPaise ?? 0),
          couponCode: couponCode || null,
          orderId,
          paymentId,
          createdAt: now,
        },
        now,
      ),
    ];
    if (firstRechargeBonusGranted) {
      writes.push(
        recordWalletTransactionToMongo(
          uid,
          "first_recharge_bonus",
          {
            type: "first_recharge_bonus",
            amount: FIRST_RECHARGE_BONUS_PAISE / 100,
            amountPaise: FIRST_RECHARGE_BONUS_PAISE,
            balanceAfterPaise: updatedBalancePaise,
            orderId,
            paymentId,
            createdAt: now,
          },
          now,
        ),
      );
    }
    await Promise.all(writes);

    return {
      credited: true,
      balancePaise: updatedBalancePaise,
      firstRechargeBonusGranted,
      topUpAmountPaise: topUpPaise,
    };
  } catch (error) {
    if (!walletCreditStarted) {
      await Promise.all([
        ordersCol.updateOne(
          { _id: orderId, status: "crediting" },
          { $set: { status: claimedOrder.status || "created", updatedAt: new Date() } },
        ).catch(() => undefined),
        paymentClaimsCol.deleteOne({ _id: paymentClaimId, orderId, uid }).catch(() => undefined),
      ]);
    }
    throw error;
  }
}

async function creditVerifiedWalletOrder(db, {
  uid,
  orderId,
  paymentId,
  gatewayAmountPaise,
  gatewayCurrency,
}, now = new Date()) {
  if (typeof paymentId !== "string" || !paymentId.trim() || !Number.isSafeInteger(gatewayAmountPaise)) {
    throw new WalletOperationError("Payment verification details are invalid.", 400, "INVALID_PAYMENT");
  }
  if (isMongoConfigured()) {
    return creditVerifiedWalletOrderViaMongo(db, {
      uid,
      orderId,
      paymentId,
      gatewayAmountPaise,
      gatewayCurrency,
    }, now);
  }
  const orderRef = db.collection("wallet_orders").doc(orderId);
  const paymentClaimId = createHash("sha256").update(paymentId).digest("hex");
  const paymentClaimRef = db.collection("wallet_payment_claims").doc(paymentClaimId);
  let mongoSyncOrder = null;
  let mongoBonusEntry = null;
  const result = await db.runTransaction(async (transaction) => {
    const [orderSnapshot, paymentClaimSnapshot] = await Promise.all([
      transaction.get(orderRef),
      transaction.get(paymentClaimRef),
    ]);
    if (!orderSnapshot.exists) {
      throw new WalletOperationError("Payment order was not found.", 404, "ORDER_NOT_FOUND");
    }
    const order = orderSnapshot.data() || {};
    if (order.uid !== uid) {
      throw new WalletOperationError("Payment order does not belong to this user.", 403, "ORDER_FORBIDDEN");
    }
    if (gatewayCurrency !== "INR" || gatewayAmountPaise !== order.payableAmountPaise) {
      throw new WalletOperationError("Payment amount does not match the order.", 400, "AMOUNT_MISMATCH");
    }

    const userRef = db.collection("users").doc(uid);
    const ledgerRef = userRef.collection("ledger").doc(`topup_${orderId}`);
    const legacyTransactionRef = userRef.collection("transactions").doc(`topup_${orderId}`);
    const [userSnapshot, ledgerSnapshot] = await Promise.all([
      transaction.get(userRef),
      transaction.get(ledgerRef),
    ]);
    if (!userSnapshot.exists) {
      throw new WalletOperationError("User account was not found.", 404, "USER_NOT_FOUND");
    }

    if (order.status === "credited") {
      if (order.paymentId !== paymentId) {
        throw new WalletOperationError("This payment order has already been processed.", 409, "ORDER_ALREADY_CREDITED");
      }
      if (paymentClaimSnapshot.exists
        && (paymentClaimSnapshot.get("orderId") !== orderId || paymentClaimSnapshot.get("uid") !== uid)) {
        throw new WalletOperationError("This payment has already been applied to another order.", 409, "PAYMENT_REPLAY");
      }
      if (!paymentClaimSnapshot.exists) {
        transaction.create(paymentClaimRef, { paymentId, orderId, uid, claimedAt: now });
      }
      return {
        credited: false,
        balancePaise: getWalletBalancePaise(userSnapshot.data() || {}),
        topUpAmountPaise: Number(order.topUpPaise),
      };
    }
    if (order.status !== "created" || ledgerSnapshot.exists) {
      throw new WalletOperationError("Payment order state is inconsistent.", 409, "ORDER_STATE_CONFLICT");
    }
    if (paymentClaimSnapshot.exists) {
      throw new WalletOperationError("This payment has already been applied to another order.", 409, "PAYMENT_REPLAY");
    }

    let couponRef = null;
    let reservationRef = null;
    let couponSnapshot = null;
    let reservationSnapshot = null;
    let userRedemptionSnapshot = null;
    let emailRedemptionSnapshot = null;
    let userRedemptionRef = null;
    let emailRedemptionRef = null;
    if (order.couponId) {
      couponRef = db.collection("coupons").doc(order.couponId);
      reservationRef = couponRef.collection("reservations").doc(orderId);
      userRedemptionRef = couponRef.collection("userRedemptions").doc(uid);
      const emailHash = typeof order.canonicalEmail === "string"
        ? createHash("sha256").update(order.canonicalEmail).digest("hex")
        : null;
      if (!emailHash) {
        throw new WalletOperationError("Coupon email identity is missing.", 409, "COUPON_IDENTITY_MISSING");
      }
      emailRedemptionRef = couponRef.collection("canonicalRedemptions").doc(emailHash);
      [couponSnapshot, reservationSnapshot, userRedemptionSnapshot, emailRedemptionSnapshot] = await Promise.all([
        transaction.get(couponRef),
        transaction.get(reservationRef),
        transaction.get(userRedemptionRef),
        transaction.get(emailRedemptionRef),
      ]);
      if (
        !couponSnapshot.exists ||
        !reservationSnapshot.exists ||
        reservationSnapshot.get("status") !== "reserved" ||
        reservationSnapshot.get("uid") !== uid ||
        reservationSnapshot.get("orderId") !== orderId ||
        !userRedemptionSnapshot.exists ||
        userRedemptionSnapshot.get("orderId") !== orderId ||
        userRedemptionSnapshot.get("status") !== "reserved" ||
        !emailRedemptionSnapshot.exists ||
        emailRedemptionSnapshot.get("orderId") !== orderId ||
        emailRedemptionSnapshot.get("status") !== "reserved"
      ) {
        throw new WalletOperationError("Coupon reservation is no longer valid.", 409, "COUPON_RESERVATION_INVALID");
      }
    }

    const topUpPaise = Number(order.topUpPaise);
    const couponBonusPaise = Number(order.bonusPaise ?? 0);
    if (
      !Number.isSafeInteger(topUpPaise) ||
      topUpPaise < 100 ||
      !Number.isSafeInteger(couponBonusPaise) ||
      couponBonusPaise < 0
    ) {
      throw new WalletOperationError("Payment order credit is invalid.", 500, "INVALID_ORDER_CREDIT");
    }

    const userData = userSnapshot.data() || {};
    const canonical = canonicalEmail(userData.canonicalEmail || userData.email);
    const phoneE164 = normalizePhoneToE164(userData.phoneE164);
    let firstRechargeBonusPaise = 0;
    let firstRechargeClaim = null;
    if (
      topUpPaise >= MIN_FIRST_RECHARGE_PAISE &&
      userData.emailVerified === true &&
      userData.phoneVerified === true &&
      canonical &&
      phoneE164 &&
      userData.firstRechargeBonusClaimed !== true
    ) {
      const emailClaimId = createHash("sha256").update(canonical).digest("hex");
      const phoneClaimId = createHash("sha256").update(phoneE164).digest("hex");
      const emailClaimRef = db.collection("email_bonus_claims").doc(emailClaimId);
      const phoneClaimRef = db.collection("phone_bonus_claims").doc(phoneClaimId);
      const welcomeLedgerRef = userRef.collection("ledger").doc("welcome_bonus");
      const welcomeTransactionRef = userRef.collection("transactions").doc("welcome_bonus");
      const firstRechargeLedgerRef = userRef.collection("ledger").doc("first_recharge_bonus");
      const firstRechargeTransactionRef = userRef.collection("transactions").doc("first_recharge_bonus");
      const previousLedgerTopups = userRef.collection("ledger")
        .where("type", "==", "topup")
        .limit(1);
      const previousTransactionTopups = userRef.collection("transactions")
        .where("type", "==", "topup")
        .limit(1);
      const [
        emailClaim,
        phoneClaim,
        welcomeLedger,
        welcomeTransaction,
        firstRechargeLedger,
        firstRechargeTransaction,
        priorLedgerTopups,
        priorTransactionTopups,
      ] = await Promise.all([
        transaction.get(emailClaimRef),
        transaction.get(phoneClaimRef),
        transaction.get(welcomeLedgerRef),
        transaction.get(welcomeTransactionRef),
        transaction.get(firstRechargeLedgerRef),
        transaction.get(firstRechargeTransactionRef),
        transaction.get(previousLedgerTopups),
        transaction.get(previousTransactionTopups),
      ]);
      const hasPreviousBonus = userData.bonusGranted === true
        || userData.firstRechargeBonusClaimed === true
        || welcomeLedger.exists
        || welcomeTransaction.exists
        || firstRechargeLedger.exists
        || firstRechargeTransaction.exists;
      const hasPreviousRecharge = !priorLedgerTopups.empty || !priorTransactionTopups.empty;
      const emailClaimBlocks = emailClaim.exists
        && (emailClaim.get("uid") !== uid || emailClaim.get("bonusGranted") === true);
      const phoneClaimBlocks = phoneClaim.exists
        && (phoneClaim.get("uid") !== uid || phoneClaim.get("bonusGranted") === true);
      const grantBonus = !hasPreviousBonus
        && !hasPreviousRecharge
        && !emailClaimBlocks
        && !phoneClaimBlocks;
      firstRechargeBonusPaise = grantBonus ? FIRST_RECHARGE_BONUS_PAISE : 0;
      firstRechargeClaim = {
        emailClaimRef,
        emailClaim,
        phoneClaimRef,
        phoneClaim,
        grantBonus,
      };
    }

    const totalBonusPaise = couponBonusPaise + firstRechargeBonusPaise;
    const creditPaise = topUpPaise + totalBonusPaise;
    if (!Number.isSafeInteger(creditPaise)) {
      throw new WalletOperationError("Payment order credit is invalid.", 500, "INVALID_ORDER_CREDIT");
    }
    const balancePaise = getWalletBalancePaise(userData);
    const updatedBalancePaise = balancePaise + creditPaise;
    if (!Number.isSafeInteger(updatedBalancePaise)) {
      throw new WalletOperationError("Wallet balance exceeds the supported limit.", 500, "BALANCE_LIMIT");
    }

    if (couponRef && couponSnapshot && reservationSnapshot) {
      const coupon = couponSnapshot.data() || {};
      transaction.set(couponRef, {
        uses: Number(coupon.uses ?? 0) + 1,
        reservedUses: Math.max(0, Number(coupon.reservedUses ?? 0) - 1),
        updatedAt: now,
      }, { merge: true });
      transaction.set(reservationRef, {
        status: "redeemed",
        paymentId,
        redeemedAt: now,
      }, { merge: true });
      transaction.set(userRedemptionRef, {
        status: "redeemed",
        paymentId,
        redeemedAt: now,
      }, { merge: true });
      transaction.set(emailRedemptionRef, {
        status: "redeemed",
        paymentId,
        redeemedAt: now,
      }, { merge: true });
    }

    transaction.set(userRef, {
      ...walletBalanceFields(updatedBalancePaise, now),
      ...(firstRechargeClaim ? {
        firstRechargeBonusClaimed: true,
        firstRechargeBonusClaimedAt: now,
        ...(firstRechargeClaim.grantBonus ? { bonusGranted: true } : {}),
      } : {}),
    }, { merge: true });
    if (firstRechargeClaim) {
      const claimData = {
        uid,
        claimedAt: now,
        bonusGranted: firstRechargeClaim.grantBonus,
        firstRechargeOrderId: orderId,
      };
      if (!firstRechargeClaim.emailClaim.exists) {
        transaction.create(firstRechargeClaim.emailClaimRef, claimData);
      } else if (
        firstRechargeClaim.grantBonus &&
        firstRechargeClaim.emailClaim.get("uid") === uid
      ) {
        transaction.set(firstRechargeClaim.emailClaimRef, claimData, { merge: true });
      }
      if (!firstRechargeClaim.phoneClaim.exists) {
        transaction.create(firstRechargeClaim.phoneClaimRef, claimData);
      } else if (
        firstRechargeClaim.grantBonus &&
        firstRechargeClaim.phoneClaim.get("uid") === uid
      ) {
        transaction.set(firstRechargeClaim.phoneClaimRef, claimData, { merge: true });
      }
      if (firstRechargeClaim.grantBonus) {
        const entry = {
          type: "first_recharge_bonus",
          amount: FIRST_RECHARGE_BONUS_PAISE / 100,
          amountPaise: FIRST_RECHARGE_BONUS_PAISE,
          balanceAfterPaise: updatedBalancePaise,
          orderId,
          paymentId,
          createdAt: now,
        };
        mongoBonusEntry = entry;
        transaction.set(userRef.collection("ledger").doc("first_recharge_bonus"), entry);
        transaction.set(userRef.collection("transactions").doc("first_recharge_bonus"), entry);
      }
    }
    const topupLedgerEntry = {
      type: "topup",
      amountPaise: creditPaise,
      amount: creditPaise / 100,
      balanceAfterPaise: updatedBalancePaise,
      topUpPaise,
      bonusPaise: totalBonusPaise,
      couponBonusPaise,
      firstRechargeBonusPaise,
      discountPaise: Number(order.discountPaise ?? 0),
      couponCode: order.couponCode || null,
      orderId,
      paymentId,
      createdAt: now,
    };
    mongoSyncOrder = topupLedgerEntry;
    transaction.set(ledgerRef, topupLedgerEntry);
    transaction.set(legacyTransactionRef, {
      type: "topup",
      amount: creditPaise / 100,
      amountPaise: creditPaise,
      firstRechargeBonusPaise,
      discountPaise: Number(order.discountPaise ?? 0),
      coupon: order.couponCode || null,
      paymentId,
      orderId,
      createdAt: now,
    });
    transaction.set(orderRef, {
      status: "credited",
      paymentId,
      creditedAt: now,
      updatedAt: now,
    }, { merge: true });
    transaction.create(paymentClaimRef, {
      paymentId,
      orderId,
      uid,
      claimedAt: now,
    });

    return {
      credited: true,
      balancePaise: updatedBalancePaise,
      firstRechargeBonusGranted: firstRechargeBonusPaise > 0,
      topUpAmountPaise: topUpPaise,
    };
  });

  if (isMongoConfigured() && result.credited) {
    const writes = [
      syncWalletAccountToMongo(uid, {
        ...walletBalanceFields(result.balancePaise, now),
        ...(result.firstRechargeBonusGranted ? { firstRechargeBonusClaimed: true } : {}),
      }, now),
    ];
    if (mongoSyncOrder) {
      writes.push(recordWalletTransactionToMongo(uid, `topup_${orderId}`, mongoSyncOrder, now));
    }
    if (mongoBonusEntry) {
      writes.push(recordWalletTransactionToMongo(uid, "first_recharge_bonus", mongoBonusEntry, now));
    }
    await Promise.all(writes);
  }

  return result;
}

async function creditVerifiedSubscriptionPayment(db, {
  uid,
  subscriptionId,
  paymentId,
  planId = null,
  gatewayAmountPaise,
  gatewayCurrency,
  note = null,
}, now = new Date()) {
  if (
    !uid ||
    typeof subscriptionId !== "string" ||
    !subscriptionId.trim() ||
    typeof paymentId !== "string" ||
    !paymentId.trim() ||
    !Number.isSafeInteger(gatewayAmountPaise) ||
    gatewayAmountPaise <= 0 ||
    gatewayCurrency !== "INR"
  ) {
    throw new WalletOperationError("Subscription payment verification details are invalid.", 400, "INVALID_PAYMENT");
  }

  const cleanSubId = subscriptionId.trim();
  const cleanPaymentId = paymentId.trim();
  const paymentClaimId = createHash("sha256").update(cleanPaymentId).digest("hex");
  const txDocId = `topup_sub_${cleanSubId}_${cleanPaymentId}`;
  const txNote = note || `Monthly Autopay${planId ? ` (${String(planId).toUpperCase()})` : ""}`;

  if (isMongoConfigured()) {
    const [walletCol, paymentClaimsCol] = await Promise.all([
      tryMongoCollection("wallet_accounts"),
      tryMongoCollection("wallet_payment_claims"),
    ]);
    if (!walletCol || !paymentClaimsCol) {
      throw new MongoStoreError(
        "Database is temporarily unreachable. Please retry in a moment.",
        503,
        "MONGODB_UNAVAILABLE",
      );
    }

    const account = await ensureMongoWalletAccountForUser(db, uid, now);
    if (!account) {
      throw new WalletOperationError("User account was not found.", 404, "USER_NOT_FOUND");
    }

    const existingClaim = await paymentClaimsCol.findOne({ _id: paymentClaimId });
    if (existingClaim) {
      if (existingClaim.uid === uid && existingClaim.subscriptionId === cleanSubId) {
        return {
          credited: false,
          balancePaise: getWalletBalancePaise(account),
        };
      }
      throw new WalletOperationError("Payment ID has already been credited.", 409, "PAYMENT_ALREADY_CREDITED");
    }

    try {
      await paymentClaimsCol.insertOne({
        _id: paymentClaimId,
        paymentId: cleanPaymentId,
        subscriptionId: cleanSubId,
        uid,
        claimedAt: now,
      });
    } catch (error) {
      if (error?.code === 11000) {
        const retryClaim = await paymentClaimsCol.findOne({ _id: paymentClaimId }).catch(() => null);
        if (retryClaim?.uid === uid && retryClaim?.subscriptionId === cleanSubId) {
          return {
            credited: false,
            balancePaise: getWalletBalancePaise(account),
          };
        }
        throw new WalletOperationError("Payment ID has already been credited.", 409, "PAYMENT_ALREADY_CREDITED");
      }
      throw error;
    }

    let walletCreditStarted = false;
    try {
      walletCreditStarted = true;
      const updatedAccount = await walletCol.findOneAndUpdate(
        { _id: uid },
        {
          $inc: {
            walletBalancePaise: gatewayAmountPaise,
            walletBalance: gatewayAmountPaise / 100,
          },
          $set: { updatedAt: now },
        },
        { returnDocument: "after" },
      );
      const updatedBalancePaise = Number(
        updatedAccount?.walletBalancePaise ?? getWalletBalancePaise(account) + gatewayAmountPaise,
      );
      await recordWalletTransactionToMongo(
        uid,
        txDocId,
        {
          type: "topup",
          amountPaise: gatewayAmountPaise,
          amount: gatewayAmountPaise / 100,
          balanceAfterPaise: updatedBalancePaise,
          topUpPaise: gatewayAmountPaise,
          subscriptionId: cleanSubId,
          planId: planId || null,
          note: txNote,
          paymentId: cleanPaymentId,
          createdAt: now,
        },
        now,
      );
      return {
        credited: true,
        balancePaise: updatedBalancePaise,
      };
    } catch (error) {
      if (!walletCreditStarted) {
        await paymentClaimsCol.deleteOne({ _id: paymentClaimId, uid }).catch(() => undefined);
      }
      throw error;
    }
  }

  const userRef = db.collection("users").doc(uid);
  const claimRef = db.collection("wallet_payment_claims").doc(paymentClaimId);
  const ledgerRef = userRef.collection("ledger").doc(txDocId);
  return db.runTransaction(async (transaction) => {
    const [userSnap, claimSnap] = await Promise.all([
      transaction.get(userRef),
      transaction.get(claimRef),
    ]);
    const userData = userSnap.data() || {};
    const currentBalancePaise = getWalletBalancePaise(userData);
    if (claimSnap.exists) {
      const claimData = claimSnap.data() || {};
      if (claimData.uid === uid && claimData.subscriptionId === cleanSubId) {
        return { credited: false, balancePaise: currentBalancePaise };
      }
      throw new WalletOperationError("Payment ID has already been credited.", 409, "PAYMENT_ALREADY_CREDITED");
    }
    const updatedBalancePaise = currentBalancePaise + gatewayAmountPaise;
    transaction.set(userRef, walletBalanceFields(updatedBalancePaise, now), { merge: true });
    transaction.set(claimRef, {
      paymentId: cleanPaymentId,
      subscriptionId: cleanSubId,
      uid,
      claimedAt: now,
    });
    transaction.set(ledgerRef, {
      type: "topup",
      amountPaise: gatewayAmountPaise,
      amount: gatewayAmountPaise / 100,
      balanceAfterPaise: updatedBalancePaise,
      subscriptionId: cleanSubId,
      planId: planId || null,
      note: txNote,
      paymentId: cleanPaymentId,
      createdAt: now,
    });
    return { credited: true, balancePaise: updatedBalancePaise };
  });
}

async function reserveDiscoverySearchViaMongo(
  db,
  {
    uid,
    jobId,
    requestedLeads,
    payloadHash,
    idempotencyKey,
    jobPayload,
    pricePaise,
    requiredPaise,
  },
  now = new Date(),
) {
  const [jobsCol, walletCol] = await Promise.all([
    tryMongoCollection("discovery_jobs"),
    tryMongoCollection("wallet_accounts"),
  ]);
  if (!jobsCol || !walletCol) {
    throw new MongoStoreError(
      "Database is temporarily unreachable. Please retry in a moment.",
      503,
      "MONGODB_UNAVAILABLE",
    );
  }

  const account = await ensureMongoWalletAccountForUser(db, uid, now);
  if (!account) {
    throw new WalletOperationError("User account was not found.", 404, "USER_NOT_FOUND");
  }

  const existingJob = await jobsCol.findOne({ _id: jobId });
  if (existingJob) {
    const balancePaise = getWalletBalancePaise(account);
    if (existingJob.payloadHash !== payloadHash) {
      return { conflict: true, reused: false, job: null, balancePaise };
    }
    return {
      conflict: false,
      reused: true,
      job: { id: existingJob.id || existingJob._id || jobId, ...existingJob },
      balancePaise,
    };
  }

  const balancePaise = getWalletBalancePaise(account);
  if (balancePaise < requiredPaise) {
    const balanceRupees = balancePaise / 100;
    const requiredRupees = requiredPaise / 100;
    throw new WalletOperationError(
      `Insufficient wallet balance. ₹${requiredRupees} is required to search ${requestedLeads} lead${requestedLeads === 1 ? "" : "s"}, but your wallet balance is ₹${balanceRupees}. Please recharge your wallet.`,
      402,
      "INSUFFICIENT_BALANCE",
      {
        balance: balanceRupees,
        balancePaise,
        required: requiredRupees,
        requiredPaise,
      },
    );
  }

  const updatedWallet = await walletCol.findOneAndUpdate(
    { _id: uid, walletBalancePaise: { $gte: requiredPaise } },
    {
      $inc: {
        walletBalancePaise: -requiredPaise,
        walletBalance: -(requiredPaise / 100),
      },
      $set: { updatedAt: now },
    },
    { returnDocument: "after" },
  );
  if (!updatedWallet) {
    const latest = await walletCol.findOne({ _id: uid });
    const latestPaise = latest ? getWalletBalancePaise(latest) : 0;
    const balanceRupees = latestPaise / 100;
    const requiredRupees = requiredPaise / 100;
    throw new WalletOperationError(
      `Insufficient wallet balance. ₹${requiredRupees} is required to search ${requestedLeads} lead${requestedLeads === 1 ? "" : "s"}, but your wallet balance is ₹${balanceRupees}. Please recharge your wallet.`,
      402,
      "INSUFFICIENT_BALANCE",
      {
        balance: balanceRupees,
        balancePaise: latestPaise,
        required: requiredRupees,
        requiredPaise,
      },
    );
  }

  const updatedBalancePaise = Number(updatedWallet.walletBalancePaise);
  const queuedJob = {
    _id: jobId,
    id: jobId,
    userId: uid,
    idempotencyKey,
    payloadHash,
    ...jobPayload,
    target: requestedLeads,
    reservedPaise: requiredPaise,
    leadPricePaise: pricePaise,
    billingSettled: false,
    refundedPaise: 0,
    status: "queued",
    found: 0,
    saved: 0,
    attemptCount: 0,
    maxAttempts: 5,
    nextAttemptAt: now,
    leaseId: null,
    leaseExpiresAt: null,
    storage: "mongodb",
    createdAtMs: now.getTime(),
    createdAt: now,
    updatedAt: now,
  };

  try {
    await jobsCol.insertOne(queuedJob);
  } catch (error) {
    await walletCol.updateOne(
      { _id: uid },
      {
        $inc: {
          walletBalancePaise: requiredPaise,
          walletBalance: requiredPaise / 100,
        },
        $set: { updatedAt: new Date() },
      },
    ).catch(() => undefined);

    if (error?.code === 11000) {
      const concurrent = await jobsCol.findOne({ _id: jobId });
      const freshWallet = await walletCol.findOne({ _id: uid });
      const freshBalancePaise = freshWallet ? getWalletBalancePaise(freshWallet) : updatedBalancePaise + requiredPaise;
      if (concurrent) {
        if (concurrent.payloadHash !== payloadHash) {
          return { conflict: true, reused: false, job: null, balancePaise: freshBalancePaise };
        }
        return {
          conflict: false,
          reused: true,
          job: { id: concurrent.id || jobId, ...concurrent },
          balancePaise: freshBalancePaise,
        };
      }
    }
    throw error;
  }

  const entry = {
    type: "discovery_search",
    amount: -(requiredPaise / 100),
    amountPaise: -requiredPaise,
    balanceAfterPaise: updatedBalancePaise,
    jobId,
    leadName: `${jobPayload?.category || "Lead discovery"} · ${jobPayload?.city || "India"} (${requestedLeads} leads)`,
    target: requestedLeads,
    createdAt: now,
  };
  await recordWalletTransactionToMongo(uid, `discovery_search_${jobId}`, entry, now);

  if (db && !isFirestoreQuotaOpen()) {
    const userRef = db.collection("users").doc(uid);
    const jobRef = db.collection("discoveryJobs").doc(jobId);
    const firestoreJobPayload = { ...queuedJob };
    delete firestoreJobPayload._id;
    void Promise.all([
      jobRef.set(firestoreJobPayload, { merge: true }),
      userRef.set(walletBalanceFields(updatedBalancePaise, now), { merge: true }),
      userRef.collection("ledger").doc(`discovery_search_${jobId}`).set(entry, { merge: true }),
      userRef.collection("transactions").doc(`discovery_search_${jobId}`).set(entry, { merge: true }),
    ]).catch((error) => {
      if (isQuotaExceededError(error)) markFirestoreQuotaExceeded();
    });
  }

  return {
    conflict: false,
    reused: false,
    job: queuedJob,
    balancePaise: updatedBalancePaise,
  };
}

async function reserveDiscoverySearch(
  db,
  {
    uid,
    jobId,
    requestedLeads,
    payloadHash,
    idempotencyKey,
    jobPayload,
    leadPricePaise = LEAD_UNLOCK_PRICE_PAISE,
  },
  now = new Date(),
) {
  if (!uid || !jobId || !Number.isInteger(requestedLeads) || requestedLeads < 1) {
    throw new WalletOperationError("Invalid lead discovery request.", 400, "INVALID_DISCOVERY_REQUEST");
  }
  const pricePaise = Number.isSafeInteger(leadPricePaise) && leadPricePaise > 0
    ? leadPricePaise
    : LEAD_UNLOCK_PRICE_PAISE;
  const requiredPaise = requestedLeads * pricePaise;
  if (!Number.isSafeInteger(requiredPaise)) {
    throw new WalletOperationError("Discovery charge exceeds supported limit.", 400, "INVALID_DISCOVERY_REQUEST");
  }

  if (isMongoConfigured()) {
    return reserveDiscoverySearchViaMongo(
      db,
      {
        uid,
        jobId,
        requestedLeads,
        payloadHash,
        idempotencyKey,
        jobPayload,
        pricePaise,
        requiredPaise,
      },
      now,
    );
  }

  const userRef = db.collection("users").doc(uid);
  const jobRef = db.collection("discoveryJobs").doc(jobId);
  const ledgerRef = userRef.collection("ledger").doc(`discovery_search_${jobId}`);
  const transactionRef = userRef.collection("transactions").doc(`discovery_search_${jobId}`);
  let discoveryEntry = null;
  const result = await runFirestoreWithGuard(
    () =>
      db.runTransaction(async (transaction) => {
        const [existingJobSnapshot, userSnapshot, ledgerSnapshot] = await Promise.all([
          transaction.get(jobRef),
          transaction.get(userRef),
          transaction.get(ledgerRef),
        ]);

    if (existingJobSnapshot.exists) {
      const existingData = existingJobSnapshot.data() || {};
      if (existingData.payloadHash !== payloadHash) {
        return {
          conflict: true,
          reused: false,
          job: null,
          balancePaise: userSnapshot.exists ? getWalletBalancePaise(userSnapshot.data() || {}) : 0,
        };
      }
      return {
        conflict: false,
        reused: true,
        job: { id: existingJobSnapshot.id, ...existingData },
        balancePaise: userSnapshot.exists ? getWalletBalancePaise(userSnapshot.data() || {}) : 0,
      };
    }

    if (!userSnapshot.exists) {
      throw new WalletOperationError("User account was not found.", 404, "USER_NOT_FOUND");
    }

    const userData = userSnapshot.data() || {};
    const balancePaise = getWalletBalancePaise(userData);
    if (balancePaise < requiredPaise) {
      const balanceRupees = balancePaise / 100;
      const requiredRupees = requiredPaise / 100;
      throw new WalletOperationError(
        `Insufficient wallet balance. ₹${requiredRupees} is required to search ${requestedLeads} lead${requestedLeads === 1 ? "" : "s"}, but your wallet balance is ₹${balanceRupees}. Please recharge your wallet.`,
        402,
        "INSUFFICIENT_BALANCE",
        {
          balance: balanceRupees,
          balancePaise,
          required: requiredRupees,
          requiredPaise,
        },
      );
    }
    if (ledgerSnapshot.exists) {
      throw new WalletOperationError("Discovery search ledger is inconsistent.", 500, "LEDGER_CONFLICT");
    }

    const updatedBalancePaise = balancePaise - requiredPaise;
    const queuedJob = {
      id: jobId,
      userId: uid,
      idempotencyKey,
      payloadHash,
      ...jobPayload,
      target: requestedLeads,
      reservedPaise: requiredPaise,
      leadPricePaise: pricePaise,
      billingSettled: false,
      refundedPaise: 0,
      status: "queued",
      found: 0,
      saved: 0,
      attemptCount: 0,
      maxAttempts: 5,
      nextAttemptAt: now,
      leaseId: null,
      leaseExpiresAt: null,
      createdAt: now,
      updatedAt: now,
    };
    const entry = {
      type: "discovery_search",
      amount: -(requiredPaise / 100),
      amountPaise: -requiredPaise,
      balanceAfterPaise: updatedBalancePaise,
      jobId,
      leadName: `${jobPayload?.category || "Lead discovery"} · ${jobPayload?.city || "India"} (${requestedLeads} leads)`,
      target: requestedLeads,
      createdAt: now,
    };

    discoveryEntry = entry;
    transaction.create(jobRef, queuedJob);
    transaction.set(userRef, walletBalanceFields(updatedBalancePaise, now), { merge: true });
    transaction.set(ledgerRef, entry);
    transaction.set(transactionRef, entry);

    return {
      conflict: false,
      reused: false,
      job: queuedJob,
      balancePaise: updatedBalancePaise,
    };
  }),
    6000,
  );

  if (isMongoConfigured() && !result.conflict && !result.reused && Number.isSafeInteger(result.balancePaise)) {
    await Promise.all([
      syncWalletAccountToMongo(uid, walletBalanceFields(result.balancePaise, now), now),
      discoveryEntry ? recordWalletTransactionToMongo(uid, `discovery_search_${jobId}`, discoveryEntry, now) : Promise.resolve(false),
    ]);
  }
  return result;
}

async function prepareDiscoveryBillingSettlement(transaction, db, jobSnapshot, deliveredCount) {
  const job = jobSnapshot.data() || {};
  const jobId = jobSnapshot.id;
  const reservedPaise = Number(job.reservedPaise ?? 0);
  if (!Number.isSafeInteger(reservedPaise) || reservedPaise <= 0 || job.billingSettled === true || !job.userId) {
    return null;
  }

  const pricePaise = Number.isSafeInteger(job.leadPricePaise) && job.leadPricePaise > 0
    ? job.leadPricePaise
    : LEAD_UNLOCK_PRICE_PAISE;
  const target = Number.isInteger(job.target) && job.target > 0 ? job.target : Math.floor(reservedPaise / pricePaise);
  const clampedDelivered = Math.max(0, Math.min(target, Number(deliveredCount ?? 0)));
  const chargePaise = clampedDelivered * pricePaise;
  const refundPaise = Math.max(0, reservedPaise - chargePaise);

  const userRef = db.collection("users").doc(job.userId);
  const refundLedgerRef = userRef.collection("ledger").doc(`discovery_refund_${jobId}`);
  const refundTransactionRef = userRef.collection("transactions").doc(`discovery_refund_${jobId}`);
  const [userSnapshot, refundLedgerSnapshot] = await Promise.all([
    transaction.get(userRef),
    transaction.get(refundLedgerRef),
  ]);

  return {
    jobId,
    job,
    userRef,
    userSnapshot,
    refundLedgerRef,
    refundTransactionRef,
    refundLedgerSnapshot,
    chargePaise,
    refundPaise,
    deliveredCount: clampedDelivered,
  };
}

function applyDiscoveryBillingSettlement(transaction, settlement, now = new Date()) {
  if (!settlement) {
    return null;
  }
  const {
    jobId,
    job,
    userRef,
    userSnapshot,
    refundLedgerRef,
    refundTransactionRef,
    refundLedgerSnapshot,
    chargePaise,
    refundPaise,
    deliveredCount,
  } = settlement;

  let actualRefundPaise = 0;
  if (refundPaise > 0 && userSnapshot.exists && !refundLedgerSnapshot.exists) {
    const balancePaise = getWalletBalancePaise(userSnapshot.data() || {});
    const updatedBalancePaise = balancePaise + refundPaise;
    const refundEntry = {
      type: "discovery_refund",
      amount: refundPaise / 100,
      amountPaise: refundPaise,
      balanceAfterPaise: updatedBalancePaise,
      jobId,
      deliveredCount,
      leadName: `${job.category || "Lead discovery"} · ${job.city || "India"} (unused search refund)`,
      createdAt: now,
    };
    transaction.set(userRef, walletBalanceFields(updatedBalancePaise, now), { merge: true });
    transaction.set(refundLedgerRef, refundEntry);
    transaction.set(refundTransactionRef, refundEntry);
    actualRefundPaise = refundPaise;
  }

  return {
    billingSettled: true,
    billingSettledAt: now,
    finalChargedPaise: chargePaise,
    refundedPaise: actualRefundPaise,
  };
}

async function settleMongoDiscoveryJobBilling(jobDocOrId, deliveredCount, now = new Date()) {
  if (!isMongoConfigured()) {
    return { settled: false, refundedPaise: 0 };
  }
  const [jobsCol, walletCol, txCol] = await Promise.all([
    tryMongoCollection("discovery_jobs"),
    tryMongoCollection("wallet_accounts"),
    tryMongoCollection("wallet_transactions"),
  ]);
  if (!jobsCol || !walletCol || !txCol) {
    return { settled: false, refundedPaise: 0 };
  }

  const jobId = typeof jobDocOrId === "string"
    ? jobDocOrId
    : String(jobDocOrId?.id || jobDocOrId?._id || "");
  if (!jobId) {
    return { settled: false, refundedPaise: 0 };
  }

  const job = typeof jobDocOrId === "object" && jobDocOrId && Number.isSafeInteger(jobDocOrId.reservedPaise)
    ? jobDocOrId
    : await jobsCol.findOne({ _id: jobId });
  if (!job) {
    return { settled: false, refundedPaise: 0 };
  }

  const reservedPaise = Number(job.reservedPaise ?? 0);
  if (!Number.isSafeInteger(reservedPaise) || reservedPaise <= 0 || !job.userId) {
    return { settled: Boolean(job.billingSettled), refundedPaise: Number(job.refundedPaise ?? 0) };
  }
  if (job.billingSettled === true) {
    return {
      settled: true,
      finalChargedPaise: Number(job.finalChargedPaise ?? 0),
      refundedPaise: Number(job.refundedPaise ?? 0),
    };
  }

  const pricePaise = Number.isSafeInteger(job.leadPricePaise) && job.leadPricePaise > 0
    ? job.leadPricePaise
    : LEAD_UNLOCK_PRICE_PAISE;
  const target = Number.isInteger(job.target) && job.target > 0 ? job.target : Math.floor(reservedPaise / pricePaise);
  const clampedDelivered = Math.max(0, Math.min(target, Number(deliveredCount ?? job.saved ?? 0)));
  const chargePaise = clampedDelivered * pricePaise;
  const refundPaise = Math.max(0, reservedPaise - chargePaise);

  const lockResult = await jobsCol.findOneAndUpdate(
    { _id: jobId, billingSettled: { $ne: true } },
    {
      $set: {
        billingSettled: true,
        billingSettledAt: now,
        finalChargedPaise: chargePaise,
        refundedPaise: 0,
        updatedAt: now,
      },
    },
    { returnDocument: "before" },
  );
  if (!lockResult) {
    const existing = await jobsCol.findOne({ _id: jobId });
    return {
      settled: Boolean(existing?.billingSettled),
      finalChargedPaise: Number(existing?.finalChargedPaise ?? chargePaise),
      refundedPaise: Number(existing?.refundedPaise ?? 0),
    };
  }

  let actualRefundPaise = 0;
  if (refundPaise > 0) {
    const docId = `discovery_refund_${jobId}`;
    const canonicalKey = canonicalTxKey(docId, { type: "discovery_refund", jobId });
    const refundEntry = {
      uid: job.userId,
      docId,
      canonicalKey,
      type: "discovery_refund",
      amount: refundPaise / 100,
      amountPaise: refundPaise,
      balanceAfterPaise: null,
      jobId,
      deliveredCount: clampedDelivered,
      leadName: `${job.category || "Lead discovery"} · ${job.city || "India"} (unused search refund)`,
      createdAt: now,
      createdAtIso: now.toISOString(),
      createdAtMs: now.getTime(),
      updatedAt: now,
    };
    const priorTx = await txCol.findOneAndUpdate(
      { uid: job.userId, canonicalKey },
      { $setOnInsert: refundEntry },
      { upsert: true, returnDocument: "before" },
    );
    if (!priorTx) {
      const updatedWallet = await walletCol.findOneAndUpdate(
        { _id: job.userId },
        {
          $inc: {
            walletBalancePaise: refundPaise,
            walletBalance: refundPaise / 100,
          },
          $set: { updatedAt: now },
        },
        { upsert: true, returnDocument: "after" },
      );
      const updatedBal = Number(updatedWallet?.walletBalancePaise ?? refundPaise);
      await txCol.updateOne(
        { uid: job.userId, canonicalKey },
        { $set: { balanceAfterPaise: updatedBal } },
      ).catch(() => undefined);
      actualRefundPaise = refundPaise;
    }
  }

  if (actualRefundPaise > 0) {
    await jobsCol.updateOne(
      { _id: jobId },
      { $set: { refundedPaise: actualRefundPaise, updatedAt: now } },
    ).catch(() => undefined);
  }

  return {
    settled: true,
    billingSettled: true,
    billingSettledAt: now,
    finalChargedPaise: chargePaise,
    refundedPaise: actualRefundPaise,
  };
}

async function settleDiscoveryJobBilling(db, jobId, deliveredCount, now = new Date()) {
  if (isMongoConfigured()) {
    const jobsCol = await tryMongoCollection("discovery_jobs");
    const mongoJob = jobsCol ? await jobsCol.findOne({ _id: jobId }).catch(() => null) : null;
    if (mongoJob) {
      return settleMongoDiscoveryJobBilling(mongoJob, deliveredCount, now);
    }
  }
  const jobRef = db.collection("discoveryJobs").doc(jobId);
  let mongoRefundSync = null;
  const result = await db.runTransaction(async (transaction) => {
    const jobSnapshot = await transaction.get(jobRef);
    if (!jobSnapshot.exists) {
      return { settled: false, refundedPaise: 0 };
    }
    const settlement = await prepareDiscoveryBillingSettlement(transaction, db, jobSnapshot, deliveredCount);
    if (!settlement) {
      const existing = jobSnapshot.data() || {};
      return { settled: Boolean(existing.billingSettled), refundedPaise: Number(existing.refundedPaise ?? 0) };
    }
    const billingUpdate = applyDiscoveryBillingSettlement(transaction, settlement, now);
    if (billingUpdate?.refundedPaise > 0 && settlement.userSnapshot?.exists) {
      const prevBal = getWalletBalancePaise(settlement.userSnapshot.data() || {});
      const updatedBal = prevBal + billingUpdate.refundedPaise;
      mongoRefundSync = {
        uid: settlement.job.userId,
        balancePaise: updatedBal,
        entry: {
          type: "discovery_refund",
          amount: billingUpdate.refundedPaise / 100,
          amountPaise: billingUpdate.refundedPaise,
          balanceAfterPaise: updatedBal,
          jobId,
          deliveredCount: settlement.deliveredCount,
          leadName: `${settlement.job.category || "Lead discovery"} · ${settlement.job.city || "India"} (unused search refund)`,
          createdAt: now,
        },
      };
    }
    transaction.update(jobRef, { ...billingUpdate, updatedAt: now });
    return {
      settled: true,
      finalChargedPaise: billingUpdate.finalChargedPaise,
      refundedPaise: billingUpdate.refundedPaise,
    };
  });

  if (isMongoConfigured() && mongoRefundSync) {
    await Promise.all([
      syncWalletAccountToMongo(mongoRefundSync.uid, walletBalanceFields(mongoRefundSync.balancePaise, now), now),
      recordWalletTransactionToMongo(mongoRefundSync.uid, `discovery_refund_${jobId}`, mongoRefundSync.entry, now),
    ]);
  }
  return result;
}

function asDate(value) {
  if (!value) return null;
  if (value?.toDate) return value.toDate();
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value;
  if (typeof value === "object") {
    const seconds = typeof value.seconds === "number"
      ? value.seconds
      : typeof value._seconds === "number"
        ? value._seconds
        : null;
    if (seconds !== null) {
      const date = new Date(seconds * 1000);
      return Number.isNaN(date.getTime()) ? null : date;
    }
  }
  if (typeof value === "string" || typeof value === "number") {
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? null : date;
  }
  return null;
}

function canonicalHistoryKey(docId, data = {}) {
  if (docId.startsWith("lead_purchase_")) return `lead:${docId.slice("lead_purchase_".length)}`;
  if (docId.startsWith("lead_")) return `lead:${docId.slice("lead_".length)}`;
  if (docId.startsWith("topup_")) return `topup:${docId.slice("topup_".length)}`;
  if (docId.startsWith("order_")) return `topup:${docId.slice("order_".length)}`;
  if (data.type === "lead_purchase" && data.leadId) return `lead:${data.leadId}`;
  if (data.type === "topup" && data.orderId) return `topup:${data.orderId}`;
  return `doc:${docId}`;
}

async function getWalletTransactionHistory(db, uid, limitCount = 50) {
  if (!uid) return [];
  let mongoAccount = null;
  if (isMongoConfigured()) {
    const [mongoRecords, account] = await Promise.all([
      listMongoWalletTransactions(uid, limitCount),
      loadMongoWalletAccount(uid).catch(() => null),
    ]);
    mongoAccount = account;
    if (Array.isArray(mongoRecords) && mongoRecords.length > 0) {
      return mongoRecords;
    }
    if (account?.transactionsSyncedAt || isFirestoreQuotaOpen()) {
      return Array.isArray(mongoRecords) ? mongoRecords : [];
    }
  } else if (isFirestoreQuotaOpen()) {
    return [];
  }

  const fetchLimit = Math.min(120, Math.max(50, limitCount * 2));
  const userRef = db.collection("users").doc(uid);
  let ledgerSnapshot;
  let transactionSnapshot;
  try {
    [ledgerSnapshot, transactionSnapshot] = await runFirestoreWithGuard(
      () =>
        Promise.all([
          userRef.collection("ledger").limit(fetchLimit).get(),
          userRef.collection("transactions").limit(fetchLimit).get(),
        ]),
      3500,
    );
  } catch (error) {
    if (isQuotaExceededError(error) || error?.code === "DEADLINE_EXCEEDED") {
      const fallbackRecords = await listMongoWalletTransactions(uid, limitCount).catch(() => null);
      return Array.isArray(fallbackRecords) ? fallbackRecords : [];
    }
    throw error;
  }

  const merged = new Map();
  const ingest = (doc, source) => {
    const data = doc.data() || {};
    const key = canonicalHistoryKey(doc.id, data);
    const existing = merged.get(key) || {};
    const combined = source === "ledger"
      ? { ...existing, ...data, id: existing.id || doc.id }
      : { ...data, ...existing, id: doc.id };
    merged.set(key, combined);
  };

  for (const doc of transactionSnapshot.docs) ingest(doc, "transactions");
  for (const doc of ledgerSnapshot.docs) ingest(doc, "ledger");

  const records = [];
  for (const entry of merged.values()) {
    const type = String(entry.type || "topup");
    const hasPaise = Number.isSafeInteger(entry.amountPaise);
    const rawAmount = Number(entry.amount ?? 0);
    let amountPaise = hasPaise
      ? entry.amountPaise
      : Number.isFinite(rawAmount)
        ? Math.round(rawAmount * 100)
        : 0;
    if ((type === "lead_purchase" || type === "discovery_search") && amountPaise > 0) {
      amountPaise = -amountPaise;
    }
    const createdDate = asDate(entry.createdAt);
    const createdMs = createdDate ? createdDate.getTime() : 0;
    const balanceAfter = Number.isSafeInteger(entry.balanceAfterPaise)
      ? entry.balanceAfterPaise / 100
      : null;

    records.push({
      id: String(entry.id || ""),
      type,
      amount: amountPaise / 100,
      amountPaise,
      balanceAfter,
      leadName: entry.leadName || null,
      note: entry.note || null,
      coupon: entry.couponCode || entry.coupon || null,
      orderId: entry.orderId || null,
      paymentId: entry.paymentId || null,
      paymentMethod: entry.paymentMethod || null,
      createdAtIso: createdDate ? createdDate.toISOString() : null,
      createdAt: createdDate
        ? {
          seconds: Math.floor(createdMs / 1000),
          _seconds: Math.floor(createdMs / 1000),
        }
        : null,
      _sortMs: createdMs,
    });
  }

  records.sort((a, b) => {
    if (b._sortMs !== a._sortMs) return b._sortMs - a._sortMs;
    return b.id.localeCompare(a.id);
  });

  if (isMongoConfigured()) {
    if (mongoAccount) {
      void syncWalletAccountToMongo(uid, { transactionsSyncedAt: new Date() }).catch(() => false);
    }
    if (records.length > 0) {
      void Promise.allSettled(
        records.slice(0, 60).map((record) =>
          recordWalletTransactionToMongo(uid, record.id, {
            ...record,
            balanceAfterPaise: record.balanceAfter !== null ? Math.round(record.balanceAfter * 100) : null,
            createdAt: record.createdAtIso ? new Date(record.createdAtIso) : new Date(),
          }),
        ),
      );
    }
  }

  return records.slice(0, Math.max(1, limitCount)).map((record) => {
    const clean = { ...record };
    delete clean._sortMs;
    return clean;
  });
}

module.exports = {
  FIRST_RECHARGE_BONUS_PAISE,
  LEAD100_CREDIT_PAISE,
  LEAD_UNLOCK_PRICE_PAISE,
  MIN_FIRST_RECHARGE_PAISE,
  WalletOperationError,
  applyDiscoveryBillingSettlement,
  creditVerifiedSubscriptionPayment,
  creditVerifiedWalletOrder,
  getWalletBalancePaise,
  getWalletTransactionHistory,
  initializeWallet,
  isAvailableLead,
  normalizePhoneToE164,
  prepareDiscoveryBillingSettlement,
  purchaseLead,
  redeemLead100Coupon,
  reserveDiscoverySearch,
  reserveWalletOrder,
  rupeesToPaise,
  settleDiscoveryJobBilling,
  settleMongoDiscoveryJobBilling,
  walletBalanceFields,
};
