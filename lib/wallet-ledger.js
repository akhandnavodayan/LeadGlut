"use strict";

const { createHash } = require("node:crypto");
const { canonicalEmail, isDisposableEmail } = require("./email-identity");
const { normalizePhoneToE164 } = require("./phone-identity");

const LEAD_UNLOCK_PRICE_PAISE = 100;
const FIRST_RECHARGE_BONUS_PAISE = 1000;
const MIN_FIRST_RECHARGE_PAISE = 10000;

class WalletOperationError extends Error {
  constructor(message, status, code) {
    super(message);
    this.name = "WalletOperationError";
    this.status = status;
    this.code = code;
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

  const userRef = db.collection("users").doc(user.uid);
  return db.runTransaction(async (transaction) => {
    const snapshot = await transaction.get(userRef);
    const data = snapshot.data() || {};
    const balancePaise = getWalletBalancePaise(data);

    transaction.set(userRef, {
      ...walletBalanceFields(balancePaise, now),
      email: user.email,
      canonicalEmail: normalizedEmail,
      emailVerified: true,
      ...(user.name ? { displayName: user.name } : {}),
    }, { merge: true });

    return {
      balancePaise,
      phoneVerified: data.phoneVerified === true,
      phoneE164: typeof data.phoneE164 === "string" ? data.phoneE164 : null,
      firstRechargeBonusClaimed: data.firstRechargeBonusClaimed === true,
    };
  });
}

function leadOwner(lead) {
  return lead.buyerUid || lead.purchasedBy || lead.buyerId || null;
}

function isAvailableLead(lead) {
  const status = lead.status;
  return !leadOwner(lead)
    && lead.isSold !== true
    && status !== "purchased"
    && status !== "withdrawn"
    && status !== "pending_review";
}

function leadView(leadId, lead) {
  return {
    id: leadId,
    name: lead.businessName || lead.name || "Unnamed business",
    phone: lead.phone || null,
    work: [lead.category, lead.status].filter(Boolean).join(" · ") || "Business lead",
    location: lead.city || lead.address || "India",
    website: lead.website || null,
    email: lead.email || null,
    instagram: lead.instagram || null,
  };
}

async function purchaseLead(db, uid, leadId, now = new Date()) {
  const userRef = db.collection("users").doc(uid);
  const leadRef = db.collection("leads").doc(leadId);
  const savedRef = userRef.collection("savedLeads").doc(leadId);
  const ledgerRef = userRef.collection("ledger").doc(`lead_purchase_${leadId}`);
  const legacyTransactionRef = userRef.collection("transactions").doc(`lead_${leadId}`);

  return db.runTransaction(async (transaction) => {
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
    if (owner === uid || (savedSnapshot.exists && savedSnapshot.data()?.purchasedAt)) {
      return {
        charged: false,
        balancePaise: getWalletBalancePaise(userSnapshot.data() || {}),
        lead: savedSnapshot.exists ? savedSnapshot.data() : leadView(leadId, lead),
      };
    }
    if (owner || !isAvailableLead(lead)) {
      throw new WalletOperationError("This lead is no longer available.", 409, "LEAD_UNAVAILABLE");
    }
    if (typeof lead.phone !== "string" || !lead.phone.trim()) {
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
      status: "purchased",
      purchasedAt: now,
    };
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
    transaction.set(ledgerRef, {
      type: "lead_purchase",
      amountPaise: -LEAD_UNLOCK_PRICE_PAISE,
      amount: -1,
      balanceAfterPaise: updatedBalancePaise,
      leadId,
      leadName: purchasedLead.name,
      createdAt: now,
    });
    transaction.set(legacyTransactionRef, {
      type: "lead_purchase",
      amount: -1,
      amountPaise: -LEAD_UNLOCK_PRICE_PAISE,
      leadId,
      leadName: purchasedLead.name,
      createdAt: now,
    });

    return { charged: true, balancePaise: updatedBalancePaise, lead: purchasedLead };
  });
}

async function reserveWalletOrder(db, orderData, couponRef = null, now = new Date()) {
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
  const orderRef = db.collection("wallet_orders").doc(orderId);
  const paymentClaimId = createHash("sha256").update(paymentId).digest("hex");
  const paymentClaimRef = db.collection("wallet_payment_claims").doc(paymentClaimId);
  return db.runTransaction(async (transaction) => {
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
        priorLedgerTopups,
        priorTransactionTopups,
      ] = await Promise.all([
        transaction.get(emailClaimRef),
        transaction.get(phoneClaimRef),
        transaction.get(welcomeLedgerRef),
        transaction.get(welcomeTransactionRef),
        transaction.get(previousLedgerTopups),
        transaction.get(previousTransactionTopups),
      ]);
      const hasPreviousBonus = userData.bonusGranted === true
        || welcomeLedger.exists
        || welcomeTransaction.exists;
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
        transaction.set(userRef.collection("ledger").doc("first_recharge_bonus"), entry);
        transaction.set(userRef.collection("transactions").doc("first_recharge_bonus"), entry);
      }
    }
    transaction.set(ledgerRef, {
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
    });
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
    };
  });
}

function asDate(value) {
  if (value?.toDate) return value.toDate();
  if (value instanceof Date) return value;
  if (typeof value === "string" || typeof value === "number") {
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? null : date;
  }
  return null;
}

module.exports = {
  FIRST_RECHARGE_BONUS_PAISE,
  LEAD_UNLOCK_PRICE_PAISE,
  MIN_FIRST_RECHARGE_PAISE,
  WalletOperationError,
  creditVerifiedWalletOrder,
  getWalletBalancePaise,
  initializeWallet,
  isAvailableLead,
  purchaseLead,
  reserveWalletOrder,
  rupeesToPaise,
  walletBalanceFields,
};
