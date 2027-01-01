"use strict";

const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const test = require("node:test");
const { canonicalEmail } = require("../lib/email-identity");
const {
  WalletOperationError,
  creditVerifiedWalletOrder,
  getWalletTransactionHistory,
  initializeWallet,
  purchaseLead,
  redeemLead100Coupon,
  reserveDiscoverySearch,
  reserveWalletOrder,
  settleDiscoveryJobBilling,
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

test("purchased lead records keep normalized contact metadata and do not charge on repeat", async () => {
  const db = new FakeFirestore();
  db.seed("users/alice", { walletBalancePaise: 500 });
  db.seed("leads/lead-contact", {
    status: "available",
    businessName: "Example Studio",
    category: "Fitness",
    city: "Azamgarh",
    phone: "09876543210",
    email: "hello@example.com",
    website: "https://example.com",
  });

  const first = await purchaseLead(db, "alice", "lead-contact");
  assert.equal(first.charged, true);
  assert.equal(first.lead.phone, "+919876543210");
  assert.equal(first.lead.email, "hello@example.com");
  assert.equal(db.read("users/alice/savedLeads/lead-contact").status, "purchased");
  assert.equal(db.read("users/alice/savedLeads/lead-contact").phone, "+919876543210");

  const repeated = await purchaseLead(db, "alice", "lead-contact");
  assert.equal(repeated.charged, false);
  assert.equal(repeated.lead.phone, "+919876543210");
  assert.equal(db.read("users/alice").walletBalancePaise, 400);
});

test("legacy purchases owned by the user restore a durable saved lead without charging", async () => {
  const db = new FakeFirestore();
  db.seed("users/alice", { walletBalancePaise: 500 });
  db.seed("leads/legacy-lead", {
    status: "purchased",
    buyerUid: "alice",
    businessName: "Legacy Example",
    city: "Delhi",
    phone: "919876543210",
  });

  const result = await purchaseLead(db, "alice", "legacy-lead");
  assert.equal(result.charged, false);
  assert.equal(result.lead.status, "purchased");
  assert.equal(result.lead.phone, "+919876543210");
  assert.equal(db.read("users/alice/savedLeads/legacy-lead").purchasedAt instanceof Date, true);
  assert.equal(db.read("users/alice").walletBalancePaise, 500);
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

  db.seed("users/returning", {
    walletBalancePaise: 7500,
    walletBalance: 75,
    email: "returning@example.com",
    canonicalEmail: "returning@example.com",
    emailVerified: true,
    displayName: "Returning User",
    phoneVerified: true,
    phoneE164: "+919876543210",
  });
  for (let i = 0; i < 15; i += 1) {
    const repeated = await initializeWallet(db, {
      uid: "returning",
      email: "returning@example.com",
      email_verified: true,
      name: "Returning User",
    }, now);
    assert.equal(repeated.balancePaise, 7500);
    assert.equal(repeated.phoneVerified, true);
    assert.equal(repeated.phoneE164, "+919876543210");
  }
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
  assert.equal(normalizePhoneToE164("+91 098765 43210"), "+919876543210");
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
    expiresAt: new Date(Date.now() + 86_400_000 * 365),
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
    expiresAt: new Date(Date.now() + 86_400_000 * 365),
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

test("LEAD100 credits a verified wallet exactly once per UID and canonical email", async () => {
  const db = new FakeFirestore();
  db.seed("users/alice", {
    walletBalancePaise: 250,
    canonicalEmail: "alice@example.com",
    emailVerified: true,
  });
  db.seed("users/alice-alias", {
    walletBalancePaise: 0,
    canonicalEmail: "alice@example.com",
    emailVerified: true,
  });

  const results = await Promise.allSettled([
    redeemLead100Coupon(db, { uid: "alice", email: "alice@example.com" }),
    redeemLead100Coupon(db, { uid: "alice", email: "alice@example.com" }),
  ]);
  assert.equal(results.filter((result) => result.status === "fulfilled").length, 1);
  assert.equal(
    results.filter((result) => result.status === "rejected")[0].reason.code,
    "COUPON_ALREADY_USED",
  );
  assert.equal(db.read("users/alice").walletBalancePaise, 10250);
  assert.equal(db.read("users/alice").walletBalance, 102.5);
  assert.equal(db.read("users/alice/ledger/coupon_LEAD100").amountPaise, 10000);
  assert.equal(db.read("users/alice/transactions/coupon_LEAD100").couponCode, "LEAD100");
  await assert.rejects(
    redeemLead100Coupon(db, {
      uid: "alice-alias",
      email: "alice+second@example.com",
    }),
    (error) => error.code === "COUPON_ALREADY_USED",
  );
  assert.equal(db.read("users/alice-alias").walletBalancePaise, 0);
});

test("LEAD100 rejects wallets without verified canonical email", async () => {
  const db = new FakeFirestore();
  db.seed("users/alice", {
    walletBalancePaise: 0,
    canonicalEmail: "alice@example.com",
    emailVerified: false,
  });

  await assert.rejects(
    redeemLead100Coupon(db, { uid: "alice", email: "alice@example.com" }),
    (error) => error.code === "EMAIL_NOT_VERIFIED",
  );
  assert.equal(db.read("users/alice").walletBalancePaise, 0);
  assert.equal(db.read("users/alice/ledger/coupon_LEAD100"), undefined);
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
    expiresAt: new Date(Date.now() + 86_400_000 * 365),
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

test("discovery wallet checks disallow free searches, deduct exact per-lead amount, and enforce balance", async () => {
  const db = new FakeFirestore();
  db.seed("users/alice", { walletBalancePaise: 500, walletBalance: 5 });
  db.seed("users/broke", { walletBalancePaise: 0, walletBalance: 0 });

  await assert.rejects(
    reserveDiscoverySearch(db, {
      uid: "broke",
      jobId: "job-free-blocked",
      requestedLeads: 1,
      payloadHash: "hash-broke",
      idempotencyKey: "idem-broke-1",
      jobPayload: { mode: "manual", category: "Clinics", city: "Delhi" },
    }),
    (error) => error instanceof WalletOperationError && error.status === 402 && error.code === "INSUFFICIENT_BALANCE",
  );

  // Balance is ₹5: asking for 6 must be rejected with INSUFFICIENT_BALANCE and leave wallet unchanged
  await assert.rejects(
    reserveDiscoverySearch(db, {
      uid: "alice",
      jobId: "job-too-many",
      requestedLeads: 6,
      payloadHash: "hash-6",
      idempotencyKey: "idem-6",
      jobPayload: { mode: "manual", category: "Clinics", city: "Delhi" },
    }),
    (error) =>
      error instanceof WalletOperationError &&
      error.status === 402 &&
      error.code === "INSUFFICIENT_BALANCE" &&
      error.details?.balance === 5 &&
      error.details?.required === 6,
  );
  assert.equal(db.read("users/alice").walletBalancePaise, 500);

  // Balance is ₹5: searching 4 leads deducts ₹4 cleanly leaving ₹1
  const ok4 = await reserveDiscoverySearch(db, {
    uid: "alice",
    jobId: "job-4-leads",
    requestedLeads: 4,
    payloadHash: "hash-4",
    idempotencyKey: "idem-4",
    jobPayload: { mode: "manual", category: "Clinics", city: "Delhi" },
  });
  assert.equal(ok4.reused, false);
  assert.equal(ok4.balancePaise, 100);
  assert.equal(db.read("users/alice").walletBalance, 1);
  assert.equal(db.read("users/alice/ledger/discovery_search_job-4-leads").amountPaise, -400);

  // Idempotent retry must NOT double charge
  const retry4 = await reserveDiscoverySearch(db, {
    uid: "alice",
    jobId: "job-4-leads",
    requestedLeads: 4,
    payloadHash: "hash-4",
    idempotencyKey: "idem-4",
    jobPayload: { mode: "manual", category: "Clinics", city: "Delhi" },
  });
  assert.equal(retry4.reused, true);
  assert.equal(db.read("users/alice").walletBalancePaise, 100);

  // Searching 1 lead with remaining ₹1 succeeds down to ₹0
  const ok1 = await reserveDiscoverySearch(db, {
    uid: "alice",
    jobId: "job-1-lead",
    requestedLeads: 1,
    payloadHash: "hash-1",
    idempotencyKey: "idem-1",
    jobPayload: { mode: "manual", category: "Salons", city: "Pune" },
  });
  assert.equal(ok1.balancePaise, 0);

  // Settle job with 0 delivered refunds 100 paise idempotently
  const refund = await settleDiscoveryJobBilling(db, "job-1-lead", 0);
  assert.equal(refund.refundedPaise, 100);
  assert.equal(db.read("users/alice").walletBalancePaise, 100);
});

test("getWalletTransactionHistory merges ledger and transactions without duplicates and preserves normalized timestamps", async () => {
  const db = new FakeFirestore();
  db.seed("users/alice/transactions/order_ord-1", {
    type: "topup",
    amount: 100,
    amountPaise: 10000,
    createdAt: { _seconds: 1700000000, _nanoseconds: 0 },
  });
  db.seed("users/alice/ledger/topup_ord-1", {
    type: "topup",
    amount: 100,
    amountPaise: 10000,
    balanceAfterPaise: 10000,
    createdAt: { _seconds: 1700000000, _nanoseconds: 0 },
  });
  db.seed("users/alice/transactions/lead_lead-1", {
    type: "lead_purchase",
    amount: 1, // legacy unsigned debit
    leadName: "Acme Dental",
    createdAt: new Date("2025-02-01T10:00:00.000Z"),
  });
  db.seed("users/alice/ledger/lead_purchase_lead-1", {
    type: "lead_purchase",
    amount: -1,
    amountPaise: -100,
    balanceAfterPaise: 9900,
    leadName: "Acme Dental",
    createdAt: new Date("2025-02-01T10:00:00.000Z"),
  });
  db.seed("users/alice/ledger/discovery_search_job-9", {
    type: "discovery_search",
    amount: -4,
    amountPaise: -400,
    balanceAfterPaise: 9500,
    leadName: "Salons · Pune (4 leads)",
    createdAt: new Date("2025-02-02T12:00:00.000Z"),
  });

  const history = await getWalletTransactionHistory(db, "alice", 50);
  assert.equal(history.length, 3);
  assert.equal(history[0].type, "discovery_search");
  assert.equal(history[0].amount, -4);
  assert.equal(history[0].balanceAfter, 95);
  assert.equal(history[1].type, "lead_purchase");
  assert.equal(history[1].amount, -1);
  assert.equal(history[1].leadName, "Acme Dental");
  assert.equal(history[2].type, "topup");
  assert.equal(history[2].amount, 100);
  assert.equal(history[2].createdAt.seconds, 1700000000);
  assert.equal(history[2].createdAt._seconds, 1700000000);
  assert.equal(typeof history[2].createdAtIso, "string");
});
