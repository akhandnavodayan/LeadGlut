"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const {
  buildWhatsAppVerificationUrl,
  completePhoneVerification,
  createPendingPhoneVerification,
  findVerifiedPhoneOwner,
  getBusinessWhatsAppNumber,
  getPhoneVerificationStatus,
  hashValue,
  isValidInternalSecret,
  VERIFICATION_TTL_MS,
} = require("../lib/whatsapp-phone-verification");
const { creditVerifiedWalletOrder } = require("../lib/wallet-ledger");
const { FakeFirestore } = require("./fake-firestore.cjs");

const phone = "+919876543210";
const noLinkedPhone = { getUserByPhoneNumber: async () => {
  const error = new Error("User not found.");
  error.code = "auth/user-not-found";
  throw error;
} };

async function createPending(db, userId = "alice", now = new Date("2027-01-01T00:00:00.000Z")) {
  const pending = await createPendingPhoneVerification({ db, userId, phone, now });
  assert.match(pending.code, /^VERIFY-[A-Z0-9]{6}$/);
  assert.equal(pending.expiresAt.getTime(), now.getTime() + VERIFICATION_TTL_MS);
  return { ...pending, userId, now };
}

test("matching WhatsApp sender verifies the phone and the existing recharge bonus is granted once", async () => {
  const db = new FakeFirestore();
  db.seed("users/alice", {
    walletBalancePaise: 0,
    canonicalEmail: "alice@example.com",
    emailVerified: true,
  });
  const { code, now } = await createPending(db);

  const verified = await completePhoneVerification({
    db,
    code,
    senderPhone: phone,
    auth: noLinkedPhone,
    now: new Date(now.getTime() + 1000),
    messageId: "incoming-message-1",
  });
  assert.deepEqual({ status: verified.status, verified: verified.verified }, { status: "verified", verified: true });
  assert.equal(db.read("users/alice").phoneVerified, true);
  assert.equal(db.read("users/alice").verifiedPhone, phone);
  assert.equal(db.read(`phone_bonus_claims/${hashValue(phone)}`).bonusGranted, false);

  for (const orderId of ["first-topup", "second-topup"]) {
    db.seed(`wallet_orders/${orderId}`, {
      uid: "alice",
      status: "created",
      topUpPaise: 10000,
      bonusPaise: 0,
      payableAmountPaise: 10000,
    });
  }
  const first = await creditVerifiedWalletOrder(db, {
    uid: "alice",
    orderId: "first-topup",
    paymentId: "first-payment",
    gatewayAmountPaise: 10000,
    gatewayCurrency: "INR",
  });
  const second = await creditVerifiedWalletOrder(db, {
    uid: "alice",
    orderId: "second-topup",
    paymentId: "second-payment",
    gatewayAmountPaise: 10000,
    gatewayCurrency: "INR",
  });
  assert.equal(first.firstRechargeBonusGranted, true);
  assert.equal(second.firstRechargeBonusGranted, false);
  assert.equal(db.read("users/alice/ledger/first_recharge_bonus").amountPaise, 1000);
  assert.equal(db.read(`phone_bonus_claims/${hashValue(phone)}`).bonusGranted, true);
});

test("sender phone mismatch does not consume the pending code", async () => {
  const db = new FakeFirestore();
  const { code, now } = await createPending(db);

  const mismatch = await completePhoneVerification({
    db,
    code,
    senderPhone: "+919111111111",
    now: new Date(now.getTime() + 1000),
  });
  assert.equal(mismatch.status, "mismatch");
  assert.equal(db.read("users/alice").phoneVerified, undefined);
  assert.equal((await getPhoneVerificationStatus({ db, userId: "alice", now })).status, "mismatch");

  const verified = await completePhoneVerification({
    db,
    code,
    senderPhone: phone,
    auth: noLinkedPhone,
    now: new Date(now.getTime() + 2000),
  });
  assert.equal(verified.status, "verified");
});

test("expired verification codes are rejected and marked expired", async () => {
  const db = new FakeFirestore();
  const { code, now } = await createPending(db);
  const result = await completePhoneVerification({
    db,
    code,
    senderPhone: phone,
    now: new Date(now.getTime() + VERIFICATION_TTL_MS),
  });

  assert.equal(result.status, "expired");
  assert.equal(db.read("users/alice").phoneVerified, undefined);
  assert.equal((await getPhoneVerificationStatus({ db, userId: "alice", now: new Date(now.getTime() + VERIFICATION_TTL_MS) })).status, "expired");
});

test("a number already verified on another account is blocked", async () => {
  const db = new FakeFirestore();
  db.seed("users/bob", { phoneE164: phone, phoneVerified: true });
  const { code, now } = await createPending(db);

  assert.equal(await findVerifiedPhoneOwner({ db, userId: "alice", phone }), "bob");
  const result = await completePhoneVerification({
    db,
    code,
    senderPhone: phone,
    auth: noLinkedPhone,
    now: new Date(now.getTime() + 1000),
  });
  assert.equal(result.status, "duplicate_phone");
  assert.equal(db.read("users/alice").phoneVerified, undefined);
  assert.equal(db.read(`phone_bonus_claims/${hashValue(phone)}`), undefined);
});

test("an unverified phone profile does not block verification on another account", async () => {
  const db = new FakeFirestore();
  db.seed("users/bob", { phoneE164: phone, phoneVerified: false });
  const { code, now } = await createPending(db);

  assert.equal(await findVerifiedPhoneOwner({ db, userId: "alice", phone }), null);
  const result = await completePhoneVerification({
    db,
    code,
    senderPhone: phone,
    auth: noLinkedPhone,
    now: new Date(now.getTime() + 1000),
  });
  assert.equal(result.status, "verified");
});

test("a number owned by a different Mongo wallet account is blocked", async () => {
  const db = new FakeFirestore();
  const { code, now } = await createPending(db);
  const result = await completePhoneVerification({
    db,
    code,
    senderPhone: phone,
    existingPhoneOwnerId: "bob",
    now: new Date(now.getTime() + 1000),
  });

  assert.equal(result.status, "duplicate_phone");
  assert.equal(db.read("users/alice").phoneVerified, undefined);
  assert.equal(db.read(`phone_bonus_claims/${hashValue(phone)}`), undefined);
});

test("replaying a verified code is rejected as already used", async () => {
  const db = new FakeFirestore();
  const { code, now } = await createPending(db);
  const first = await completePhoneVerification({
    db,
    code,
    senderPhone: phone,
    auth: noLinkedPhone,
    now: new Date(now.getTime() + 1000),
  });
  const replay = await completePhoneVerification({
    db,
    code,
    senderPhone: phone,
    now: new Date(now.getTime() + 2000),
  });

  assert.equal(first.status, "verified");
  assert.equal(replay.status, "already_used");
  assert.equal(db.read(`phone_bonus_claims/${hashValue(phone)}`).bonusGranted, false);
});

test("verification code and WhatsApp URL use the configured business number", () => {
  const number = getBusinessWhatsAppNumber("+91 98765 43210");
  const url = buildWhatsAppVerificationUrl(number, "VERIFY-8K4P2M");
  assert.equal(number, "919876543210");
  assert.equal(url, "https://wa.me/919876543210?text=VERIFY-8K4P2M");
  assert.throws(() => getBusinessWhatsAppNumber(""), /not configured/);
});

test("internal webhook secret comparison is timing-safe and rejects missing values", () => {
  assert.equal(isValidInternalSecret("shared-secret", "shared-secret"), true);
  assert.equal(isValidInternalSecret("shared-secret", "other-secret"), false);
  assert.equal(isValidInternalSecret(null, "shared-secret"), false);
});
