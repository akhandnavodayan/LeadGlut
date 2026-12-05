"use strict";

const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const test = require("node:test");
const { canonicalEmail } = require("../lib/email-identity");
const {
  WalletOperationError,
  creditVerifiedWalletOrder,
  initializeWallet,
  purchaseLead,
  reserveWalletOrder,
} = require("../lib/wallet-ledger");
const { normalizePhoneToE164 } = require("../lib/phone-identity");
const { FakeFirestore } = require("./fake-firestore.cjs");

test("concurrent lead purchases charge one buyer exactly once", async () => {
  const db = new FakeFirestore();
  db.seed("users/alice", { walletBalance: 1 });
  db.seed("users/bob", { walletBalance: 1 });
  db.seed("leads/lead-1", { status: "available", businessName: "Example", phone: "9876543210" });

  const results = await Promise.allSettled([
    purchaseLead(db, "alice", "lead-1"),
    purchaseLead(db, "bob", "lead-1"),
  ]);
  assert.equal(results.filter((result) => result.status === "fulfilled").length, 1);
  assert.equal(results.filter((result) => result.status === "rejected")[0].reason.code, "LEAD_UNAVAILABLE");

  const owner = db.read("leads/lead-1").buyerUid;
  assert.equal(["alice", "bob"].includes(owner), true);
  assert.equal(db.read(`users/${owner}`).walletBalancePaise, 0);
  assert.equal(db.read(`users/${owner}/ledger/lead_purchase_lead-1`).amountPaise, -100);
});

test("double-click purchases by one account deduct the wallet only once", async () => {
  const db = new FakeFirestore();
  db.seed("users/alice", { walletBalancePaise: 200 });
  db.seed("leads/lead-double-click", {
    status: "available",
    businessName: "Example",
    phone: "9876543210",
  });

  const results = await Promise.all([
    purchaseLead(db, "alice", "lead-double-click"),
    purchaseLead(db, "alice", "lead-double-click"),
  ]);
  assert.equal(results.filter((result) => result.charged).length, 1);
  assert.equal(db.read("users/alice").walletBalancePaise, 100);
  assert.equal(db.read("users/alice/ledger/lead_purchase_lead-double-click").amountPaise, -100);
});

test("insufficient funds do not mutate the lead or create a ledger entry", async () => {
  const db = new FakeFirestore();
  db.seed("users/alice", { walletBalancePaise: 99, walletBalance: 0.99 });
  db.seed("leads/lead-2", { status: "available", phone: "9876543210" });

  await assert.rejects(
    purchaseLead(db, "alice", "lead-2"),
    (error) => error instanceof WalletOperationError && error.code === "INSUFFICIENT_FUNDS",
  );
  assert.equal(db.read("leads/lead-2").buyerUid, undefined);
  assert.equal(db.read("users/alice/ledger/lead_purchase_lead-2"), undefined);
  assert.equal(db.read("users/alice").walletBalancePaise, 99);
});

test("wallet initialization never grants the first-recharge bonus", async () => {
  const db = new FakeFirestore();
  const now = new Date("2026-12-01T00:00:00.000Z");
  assert.equal(canonicalEmail(" Jane.Doe+1@GMAIL.COM "), "janedoe@gmail.com");
  assert.equal(canonicalEmail("jane.doe+2@googlemail.com"), "janedoe@gmail.com");

  const [first, alias] = await Promise.all([
    initializeWallet(db, {
      uid: "alice",
      email: "Jane.Doe+1@gmail.com",
      email_verified: true,
    }, now),
    initializeWallet(db, {
      uid: "bob",
      email: "jane.doe+2@googlemail.com",
      email_verified: true,
    }, now),
  ]);
  assert.equal(first.balancePaise, 0);
  assert.equal(first.phoneVerified, false);
  assert.equal(alias.balancePaise, 0);
  assert.equal(db.read("users/alice").canonicalEmail, "janedoe@gmail.com");
  const aliasHash = createHash("sha256").update("janedoe@gmail.com").digest("hex");
  assert.equal(db.read(`email_bonus_claims/${aliasHash}`), undefined);
  assert.equal(db.read("users/bob/ledger/welcome_bonus"), undefined);
  assert.equal(db.read("users/alice/ledger/welcome_bonus"), undefined);
});

test("unverified and disposable emails cannot initialize a wallet", async () => {
  const db = new FakeFirestore();
  await assert.rejects(
    initializeWallet(db, {
      uid: "alice",
      email: "alice@mailinator.com",
      email_verified: true,
    }),
    (error) => error.code === "DISPOSABLE_EMAIL",
  );
  await assert.rejects(
    initializeWallet(db, {
      uid: "bob",
      email: "bob@example.com",
      email_verified: false,
    }),
    (error) => error.code === "EMAIL_NOT_VERIFIED",
  );
  const claimId = createHash("sha256").update("alice@mailinator.com").digest("hex");
  assert.equal(db.read(`email_bonus_claims/${claimId}`), undefined);
});

test("first-recharge bonus requires verified phone and a captured recharge of at least ₹100", async () => {
  const db = new FakeFirestore();
  db.seed("users/alice", {
    walletBalancePaise: 0,
    canonicalEmail: "alice@example.com",
    emailVerified: true,
    phoneE164: "+919876543210",
    phoneVerified: true,
  });
  db.seed("wallet_orders/qualifying-order", {
    uid: "alice",
    status: "created",
    topUpPaise: 10000,
    bonusPaise: 0,
    payableAmountPaise: 10000,
  });

  const result = await creditVerifiedWalletOrder(db, {
    uid: "alice",
    orderId: "qualifying-order",
    paymentId: "qualifying-payment",
    gatewayAmountPaise: 10000,
    gatewayCurrency: "INR",
  });
  const emailHash = createHash("sha256").update("alice@example.com").digest("hex");
  const phoneHash = createHash("sha256").update("+919876543210").digest("hex");
  assert.equal(result.firstRechargeBonusGranted, true);
  assert.equal(result.balancePaise, 11000);
  assert.equal(db.read("users/alice").firstRechargeBonusClaimed, true);
  assert.equal(db.read("users/alice/ledger/first_recharge_bonus").amountPaise, 1000);
  assert.equal(db.read(`email_bonus_claims/${emailHash}`).bonusGranted, true);
  assert.equal(db.read(`phone_bonus_claims/${phoneHash}`).bonusGranted, true);

  db.seed("wallet_orders/under-minimum-order", {
    uid: "carol",
    status: "created",
    topUpPaise: 9999,
    bonusPaise: 0,
    payableAmountPaise: 9999,
  });
  db.seed("users/carol", {
    walletBalancePaise: 0,
    canonicalEmail: "carol@example.com",
    emailVerified: true,
    phoneE164: "+919876543212",
    phoneVerified: true,
  });
  const underMinimum = await creditVerifiedWalletOrder(db, {
    uid: "carol",
    orderId: "under-minimum-order",
    paymentId: "under-minimum-payment",
    gatewayAmountPaise: 9999,
    gatewayCurrency: "INR",
  });
  assert.equal(underMinimum.firstRechargeBonusGranted, false);
  assert.equal(underMinimum.balancePaise, 9999);
  assert.equal(db.read("users/carol").firstRechargeBonusClaimed, undefined);
});

test("first-recharge bonus is not granted without a verified phone", async () => {
  const db = new FakeFirestore();
  db.seed("users/alice", {
    walletBalancePaise: 0,
    canonicalEmail: "alice@example.com",
    emailVerified: true,
    phoneVerified: false,
  });
  db.seed("wallet_orders/no-phone-order", {
    uid: "alice",
    status: "created",
    topUpPaise: 10000,
    bonusPaise: 0,
    payableAmountPaise: 10000,
  });

  const result = await creditVerifiedWalletOrder(db, {
    uid: "alice",
    orderId: "no-phone-order",
    paymentId: "no-phone-payment",
    gatewayAmountPaise: 10000,
    gatewayCurrency: "INR",
  });
  assert.equal(result.firstRechargeBonusGranted, false);
  assert.equal(result.balancePaise, 10000);
  assert.equal(db.read("users/alice").firstRechargeBonusClaimed, undefined);
});

test("concurrent qualifying recharges grant one first-recharge bonus per account", async () => {
  const db = new FakeFirestore();
  db.seed("users/alice", {
    walletBalancePaise: 0,
    canonicalEmail: "alice@example.com",
    emailVerified: true,
    phoneE164: "+919876543210",
    phoneVerified: true,
  });
  for (const orderId of ["recharge-a", "recharge-b"]) {
    db.seed(`wallet_orders/${orderId}`, {
      uid: "alice",
      status: "created",
      topUpPaise: 10000,
      bonusPaise: 0,
      payableAmountPaise: 10000,
    });
  }

  const results = await Promise.all([
    creditVerifiedWalletOrder(db, {
      uid: "alice",
      orderId: "recharge-a",
      paymentId: "recharge-payment-a",
      gatewayAmountPaise: 10000,
      gatewayCurrency: "INR",
    }),
    creditVerifiedWalletOrder(db, {
      uid: "alice",
      orderId: "recharge-b",
      paymentId: "recharge-payment-b",
      gatewayAmountPaise: 10000,
      gatewayCurrency: "INR",
    }),
  ]);
  assert.equal(results.filter((result) => result.firstRechargeBonusGranted).length, 1);
  assert.equal(db.read("users/alice").walletBalancePaise, 21000);
  assert.equal(db.read("users/alice").firstRechargeBonusClaimed, true);
});

test("legacy welcome bonus grants are never awarded again on first recharge", async () => {
  const db = new FakeFirestore();
  db.seed("users/alice", {
    walletBalancePaise: 1000,
    bonusGranted: true,
    canonicalEmail: "alice@example.com",
    emailVerified: true,
    phoneE164: "+919876543210",
    phoneVerified: true,
  });
  db.seed("users/alice/ledger/welcome_bonus", { type: "welcome_bonus", amountPaise: 1000 });
  db.seed("users/alice/transactions/welcome_bonus", { type: "welcome_bonus", amountPaise: 1000 });
  const emailHash = createHash("sha256").update("alice@example.com").digest("hex");
  db.seed(`email_bonus_claims/${emailHash}`, { uid: "alice", bonusGranted: true });
  db.seed("wallet_orders/legacy-user-order", {
    uid: "alice",
    status: "created",
    topUpPaise: 10000,
    bonusPaise: 0,
    payableAmountPaise: 10000,
  });

  const result = await creditVerifiedWalletOrder(db, {
    uid: "alice",
    orderId: "legacy-user-order",
    paymentId: "legacy-user-payment",
    gatewayAmountPaise: 10000,
    gatewayCurrency: "INR",
  });
  assert.equal(result.firstRechargeBonusGranted, false);
  assert.equal(result.balancePaise, 11000);
  assert.equal(db.read("users/alice").firstRechargeBonusClaimed, true);
  assert.equal(db.read("users/alice/ledger/first_recharge_bonus"), undefined);
});

test("accounts with a prior captured recharge are not treated as first-recharge eligible", async () => {
  const db = new FakeFirestore();
  db.seed("users/alice", {
    walletBalancePaise: 5000,
    canonicalEmail: "alice@example.com",
    emailVerified: true,
    phoneE164: "+919876543210",
    phoneVerified: true,
  });
  db.seed("users/alice/transactions/topup_old-order", {
    type: "topup",
    amountPaise: 5000,
  });
  db.seed("wallet_orders/new-order", {
    uid: "alice",
    status: "created",
    topUpPaise: 10000,
    bonusPaise: 0,
    payableAmountPaise: 10000,
  });

  const result = await creditVerifiedWalletOrder(db, {
    uid: "alice",
    orderId: "new-order",
    paymentId: "new-payment",
    gatewayAmountPaise: 10000,
    gatewayCurrency: "INR",
  });
  assert.equal(result.firstRechargeBonusGranted, false);
  assert.equal(result.balancePaise, 15000);
  assert.equal(db.read("users/alice").firstRechargeBonusClaimed, true);
});

test("canonical email aliases cannot claim first-recharge bonuses on separate accounts", async () => {
  const db = new FakeFirestore();
  db.seed("users/alice", {
    walletBalancePaise: 0,
    canonicalEmail: canonicalEmail("Jane.Doe+1@gmail.com"),
    emailVerified: true,
    phoneE164: "+919876543210",
    phoneVerified: true,
  });
  db.seed("users/bob", {
    walletBalancePaise: 0,
    canonicalEmail: canonicalEmail("jane.doe+2@googlemail.com"),
    emailVerified: true,
    phoneE164: "+919876543211",
    phoneVerified: true,
  });
  for (const [orderId, uid] of [["alice-order", "alice"], ["bob-order", "bob"]]) {
    db.seed(`wallet_orders/${orderId}`, {
      uid,
      status: "created",
      topUpPaise: 10000,
      bonusPaise: 0,
      payableAmountPaise: 10000,
    });
  }

  const outcomes = await Promise.all([
    creditVerifiedWalletOrder(db, {
      uid: "alice",
      orderId: "alice-order",
      paymentId: "alice-payment",
      gatewayAmountPaise: 10000,
      gatewayCurrency: "INR",
    }),
    creditVerifiedWalletOrder(db, {
      uid: "bob",
      orderId: "bob-order",
      paymentId: "bob-payment",
      gatewayAmountPaise: 10000,
      gatewayCurrency: "INR",
    }),
  ]);
  assert.equal(outcomes.filter((result) => result.firstRechargeBonusGranted).length, 1);
  assert.equal(db.read("users/alice").firstRechargeBonusClaimed, true);
  assert.equal(db.read("users/bob").firstRechargeBonusClaimed, true);
  assert.equal(db.read("users/alice").walletBalancePaise + db.read("users/bob").walletBalancePaise, 21000);
});

test("a phone number can earn the first-recharge bonus only once across accounts", async () => {
  const db = new FakeFirestore();
  db.seed("users/alice", {
    walletBalancePaise: 0,
    canonicalEmail: "alice@example.com",
    emailVerified: true,
    phoneE164: "+919876543210",
    phoneVerified: true,
  });
  db.seed("users/bob", {
    walletBalancePaise: 0,
    canonicalEmail: "bob@example.com",
    emailVerified: true,
    phoneE164: "+919876543210",
    phoneVerified: true,
  });
  for (const [orderId, uid] of [["alice-phone-order", "alice"], ["bob-phone-order", "bob"]]) {
    db.seed(`wallet_orders/${orderId}`, {
      uid,
      status: "created",
      topUpPaise: 10000,
      bonusPaise: 0,
      payableAmountPaise: 10000,
    });
  }

  const outcomes = await Promise.all([
    creditVerifiedWalletOrder(db, {
      uid: "alice",
      orderId: "alice-phone-order",
      paymentId: "alice-phone-payment",
      gatewayAmountPaise: 10000,
      gatewayCurrency: "INR",
    }),
    creditVerifiedWalletOrder(db, {
      uid: "bob",
      orderId: "bob-phone-order",
      paymentId: "bob-phone-payment",
      gatewayAmountPaise: 10000,
      gatewayCurrency: "INR",
    }),
  ]);
  assert.equal(outcomes.filter((result) => result.firstRechargeBonusGranted).length, 1);
  assert.equal(db.read("users/alice").walletBalancePaise + db.read("users/bob").walletBalancePaise, 21000);
});

test("Indian phone numbers normalize to E.164 and reject unsupported formats", () => {
  assert.equal(normalizePhoneToE164("98765 43210"), "+919876543210");
  assert.equal(normalizePhoneToE164("+91 (98765) 43210"), "+919876543210");
  assert.equal(normalizePhoneToE164("0091-98765-43210"), "+919876543210");
  assert.equal(normalizePhoneToE164("+1 415 555 2671"), null);
  assert.equal(normalizePhoneToE164("12345"), null);
});

test("duplicate verification credits a top-up once", async () => {
  const db = new FakeFirestore();
  db.seed("users/alice", { walletBalancePaise: 250, walletBalance: 2.5 });
  db.seed("wallet_orders/order-1", {
    uid: "alice",
    status: "created",
    topUpPaise: 1000,
    bonusPaise: 0,
    payableAmountPaise: 1000,
  });
  const payment = {
    uid: "alice",
    orderId: "order-1",
    paymentId: "payment-1",
    gatewayAmountPaise: 1000,
    gatewayCurrency: "INR",
  };

  const first = await creditVerifiedWalletOrder(db, payment);
  const retry = await creditVerifiedWalletOrder(db, payment);
  assert.equal(first.credited, true);
  assert.equal(retry.credited, false);
  assert.equal(db.read("users/alice").walletBalancePaise, 1250);
  assert.equal(db.read("users/alice/ledger/topup_order-1").amountPaise, 1000);
  db.seed("wallet_orders/order-2", {
    uid: "alice",
    status: "created",
    topUpPaise: 1000,
    bonusPaise: 0,
    payableAmountPaise: 1000,
  });
  await assert.rejects(
    creditVerifiedWalletOrder(db, { ...payment, orderId: "order-2" }),
    (error) => error.code === "PAYMENT_REPLAY",
  );
  await assert.rejects(
    creditVerifiedWalletOrder(db, { ...payment, paymentId: "payment-2" }),
    (error) => error.code === "ORDER_ALREADY_CREDITED",
  );
});

test("the same Razorpay payment cannot credit two orders in a race", async () => {
  const db = new FakeFirestore();
  db.seed("users/alice", { walletBalancePaise: 0 });
  for (const orderId of ["order-a", "order-b"]) {
    db.seed(`wallet_orders/${orderId}`, {
      uid: "alice",
      status: "created",
      topUpPaise: 1000,
      bonusPaise: 0,
      payableAmountPaise: 1000,
    });
  }
  const payment = {
    uid: "alice",
    paymentId: "payment-replay",
    gatewayAmountPaise: 1000,
    gatewayCurrency: "INR",
  };
  const results = await Promise.allSettled([
    creditVerifiedWalletOrder(db, { ...payment, orderId: "order-a" }),
    creditVerifiedWalletOrder(db, { ...payment, orderId: "order-b" }),
  ]);

  assert.equal(results.filter((result) => result.status === "fulfilled").length, 1);
  assert.equal(results.filter((result) => result.status === "rejected")[0].reason.code, "PAYMENT_REPLAY");
  assert.equal(db.read("users/alice").walletBalancePaise, 1000);
});

test("promo max uses are reserved atomically across concurrent orders", async () => {
  const db = new FakeFirestore();
  db.seed("users/alice", { canonicalEmail: "alice@example.com" });
  db.seed("users/bob", { canonicalEmail: "bob@example.com" });
  db.seed("coupons/ONE-USE", {
    code: "ONE-USE",
    active: true,
    uses: 0,
    reservedUses: 0,
    maxUses: 1,
    discountPercent: 10,
    creditAmount: 0,
    expiresAt: new Date("2027-01-01T00:00:00.000Z"),
  });
  const couponRef = db.collection("coupons").doc("ONE-USE");
  const makeOrder = (orderId, uid, email) => reserveWalletOrder(db, {
    orderId,
    uid,
    canonicalEmail: email,
    topUpPaise: 10000,
    discountPaise: 1000,
    bonusPaise: 0,
    payableAmountPaise: 9000,
    couponId: "ONE-USE",
    couponCode: "ONE-USE",
    couponDiscountPercent: 10,
    couponCreditAmount: 0,
  }, couponRef);

  const results = await Promise.allSettled([
    makeOrder("order-a", "alice", "alice@example.com"),
    makeOrder("order-b", "bob", "bob@example.com"),
  ]);
  assert.equal(results.filter((result) => result.status === "fulfilled").length, 1);
  assert.ok(["COUPON_LIMIT", "COUPON_ALREADY_USED"].includes(
    results.filter((result) => result.status === "rejected")[0].reason.code,
  ));
  assert.equal(db.read("coupons/ONE-USE").reservedUses, 1);
});

test("coupon redemption is one-time per UID and canonical email and rejects expired codes", async () => {
  const db = new FakeFirestore();
  db.seed("users/alice", { canonicalEmail: "alice@example.com" });
  db.seed("users/bob", { canonicalEmail: "alice@example.com" });
  db.seed("users/carol", { canonicalEmail: "carol@example.com" });
  db.seed("coupons/ONCE", {
    code: "ONCE",
    active: true,
    uses: 0,
    reservedUses: 0,
    maxUses: 0,
    discountPercent: 10,
    creditAmount: 0,
    expiresAt: new Date("2027-01-01T00:00:00.000Z"),
  });
  const couponRef = db.collection("coupons").doc("ONCE");
  const order = (orderId, uid, email) => reserveWalletOrder(db, {
    orderId,
    uid,
    canonicalEmail: email,
    topUpPaise: 1000,
    discountPaise: 100,
    bonusPaise: 0,
    payableAmountPaise: 900,
    couponId: "ONCE",
    couponCode: "ONCE",
    couponDiscountPercent: 10,
    couponCreditAmount: 0,
  }, couponRef);

  await order("order-alice", "alice", "alice@example.com");
  await assert.rejects(
    order("order-alias", "bob", "alice@example.com"),
    (error) => error.code === "COUPON_ALREADY_USED",
  );
  await assert.rejects(
    order("order-same-user", "alice", "carol@example.com"),
    (error) => error.code === "COUPON_ALREADY_USED",
  );

  db.seed("coupons/EXPIRED", {
    code: "EXPIRED",
    active: true,
    uses: 0,
    reservedUses: 0,
    maxUses: 0,
    discountPercent: 10,
    creditAmount: 0,
    expiresAt: new Date("2020-01-01T00:00:00.000Z"),
  });
  await assert.rejects(
    reserveWalletOrder(db, {
      orderId: "order-expired",
      uid: "carol",
      canonicalEmail: "carol@example.com",
      topUpPaise: 1000,
      discountPaise: 100,
      bonusPaise: 0,
      payableAmountPaise: 900,
      couponCode: "EXPIRED",
      couponDiscountPercent: 10,
      couponCreditAmount: 0,
    }, db.collection("coupons").doc("EXPIRED"), new Date("2026-12-01T00:00:00.000Z")),
    (error) => error.code === "COUPON_EXPIRED",
  );
});

test("promo bonuses become wallet credit only after captured payment", async () => {
  const db = new FakeFirestore();
  db.seed("users/alice", { walletBalancePaise: 0, canonicalEmail: "alice@example.com" });
  db.seed("coupons/BONUS", {
    code: "BONUS",
    active: true,
    uses: 0,
    reservedUses: 1,
    maxUses: 1,
    discountPercent: 0,
    creditAmount: 5,
    expiresAt: new Date("2027-01-01T00:00:00.000Z"),
  });
  db.seed("coupons/BONUS/reservations/order-bonus", {
    status: "reserved",
    uid: "alice",
    orderId: "order-bonus",
  });
  db.seed("coupons/BONUS/userRedemptions/alice", {
    status: "reserved",
    orderId: "order-bonus",
  });
  const canonicalHash = createHash("sha256").update("alice@example.com").digest("hex");
  db.seed(`coupons/BONUS/canonicalRedemptions/${canonicalHash}`, {
    status: "reserved",
    orderId: "order-bonus",
  });
  db.seed("wallet_orders/order-bonus", {
    uid: "alice",
    status: "created",
    topUpPaise: 1000,
    bonusPaise: 500,
    discountPaise: 0,
    payableAmountPaise: 1000,
    couponId: "BONUS",
    couponCode: "BONUS",
    canonicalEmail: "alice@example.com",
  });

  await creditVerifiedWalletOrder(db, {
    uid: "alice",
    orderId: "order-bonus",
    paymentId: "payment-bonus",
    gatewayAmountPaise: 1000,
    gatewayCurrency: "INR",
  });

  assert.equal(db.read("users/alice").walletBalancePaise, 1500);
  assert.equal(db.read("coupons/BONUS").uses, 1);
  assert.equal(db.read("coupons/BONUS").reservedUses, 0);
  assert.equal(db.read("coupons/BONUS/reservations/order-bonus").status, "redeemed");
  assert.equal(db.read("coupons/BONUS/userRedemptions/alice").status, "redeemed");
  assert.equal(db.read(`coupons/BONUS/canonicalRedemptions/${canonicalHash}`).status, "redeemed");
});
