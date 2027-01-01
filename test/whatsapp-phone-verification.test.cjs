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

test("reusing a consumed WhatsApp messageId across another pending code is rejected as already_used", async () => {
  const db = new FakeFirestore();
  db.seed("users/alice", {
    walletBalancePaise: 0,
    canonicalEmail: "alice@example.com",
    emailVerified: true,
  });
  db.seed("users/bob", {
    walletBalancePaise: 0,
    canonicalEmail: "bob@example.com",
    emailVerified: true,
  });
  const now = new Date("2027-01-01T00:00:00.000Z");
  const bobPhone = "+919876543211";

  const alicePending = await createPending(db, "alice", now);
  const first = await completePhoneVerification({
    db,
    code: alicePending.code,
    senderPhone: phone,
    messageId: "wamid-replay-1",
    auth: noLinkedPhone,
    now: new Date(now.getTime() + 1000),
  });
  assert.equal(first.status, "verified");
  assert.equal(first.verified, true);

  const bobPending = await createPendingPhoneVerification({
    db,
    userId: "bob",
    phone: bobPhone,
    now: new Date(now.getTime() + 2000),
  });
  const replay = await completePhoneVerification({
    db,
    code: bobPending.code,
    senderPhone: bobPhone,
    messageId: "wamid-replay-1",
    auth: noLinkedPhone,
    now: new Date(now.getTime() + 3000),
  });
  assert.equal(replay.status, "already_used");
  assert.equal(replay.verified, false);
  assert.equal(db.read("users/bob").phoneVerified, undefined);
});

test("findMongoWalletAccountByPhone ignores unverified phoneE164 docs and enforces verified owners", async () => {
  const mongoClientPath = require.resolve("../lib/mongo-client");
  const walletMongoPath = require.resolve("../lib/wallet-mongo");
  const originalMongoClientEntry = require.cache[mongoClientPath];
  const originalWalletMongoEntry = require.cache[walletMongoPath];

  function matches(doc, filter = {}) {
    for (const [key, cond] of Object.entries(filter)) {
      if (key === "$or") {
        if (!Array.isArray(cond) || !cond.some((sub) => matches(doc, sub))) return false;
        continue;
      }
      if (cond && typeof cond === "object" && !Array.isArray(cond) && "$ne" in cond) {
        if (doc[key] === cond.$ne) return false;
        continue;
      }
      if (doc[key] !== cond) return false;
    }
    return true;
  }

  let collectionAvailable = true;
  const docs = [
    { _id: "unverified-user", uid: "unverified-user", phoneE164: "+919811112222", phoneVerified: false },
    { _id: "legacy-verified", uid: "legacy-verified", verifiedPhone: "+919833334444" },
    { _id: "flag-verified", uid: "flag-verified", phoneE164: "+919855556666", phoneVerified: true },
  ];

  try {
    require.cache[mongoClientPath] = {
      id: mongoClientPath,
      filename: mongoClientPath,
      loaded: true,
      exports: {
        ...(originalMongoClientEntry ? originalMongoClientEntry.exports : require(mongoClientPath)),
        isMongoConfigured: () => true,
        tryMongoCollection: async (name) => {
          if (!collectionAvailable || name !== "wallet_accounts") return null;
          return {
            async findOne(filter) {
              return docs.find((doc) => matches(doc, filter)) || null;
            },
          };
        },
      },
    };
    delete require.cache[walletMongoPath];
    const walletMongo = require(walletMongoPath);

    assert.equal(await walletMongo.findMongoWalletAccountByPhone("+919811112222", "caller"), null);
    assert.equal((await walletMongo.findMongoWalletAccountByPhone("+919833334444", "caller"))?._id, "legacy-verified");
    assert.equal(await walletMongo.findMongoWalletAccountByPhone("+919833334444", "legacy-verified"), null);
    assert.equal((await walletMongo.findMongoWalletAccountByPhone("+919855556666", "caller"))?._id, "flag-verified");
    assert.equal(
      (await walletMongo.loadMongoWalletAccountForPhoneVerification("legacy-verified"))?._id,
      "legacy-verified",
    );

    collectionAvailable = false;
    await assert.rejects(
      () => walletMongo.findMongoWalletAccountByPhone("+919833334444", "caller"),
      (err) => err && err.code === "MONGODB_UNAVAILABLE" && err.status === 503,
    );
  } finally {
    if (originalMongoClientEntry) {
      require.cache[mongoClientPath] = originalMongoClientEntry;
    } else {
      delete require.cache[mongoClientPath];
    }
    if (originalWalletMongoEntry) {
      require.cache[walletMongoPath] = originalWalletMongoEntry;
    } else {
      delete require.cache[walletMongoPath];
    }
  }
});

test("dashboard phone verification flow uses WhatsApp CTAs and preserves duplicate-phone, timer, and polling guards", () => {
  const fs = require("node:fs");
  const path = require("node:path");
  const source = fs.readFileSync(path.join(__dirname, "..", "components", "DashboardClient.tsx"), "utf8");
  const flowStart = source.indexOf("const renderPhoneVerificationFlow =");
  assert.ok(flowStart > 0);
  const flowEnd = source.indexOf("const startTopUp =", flowStart);
  assert.ok(flowEnd > flowStart);
  const flowBlock = source.slice(flowStart, flowEnd);

  assert.match(flowBlock, /Get WhatsApp Code/);
  assert.match(flowBlock, /Verify on WhatsApp/);
  assert.match(flowBlock, /no SMS OTP/i);
  assert.match(flowBlock, /duplicate_phone/);
  assert.match(flowBlock, /phoneVerificationSecondsRemaining/);
  assert.doesNotMatch(flowBlock, /Send OTP/);
  assert.doesNotMatch(source, /Click Send OTP again|retry Send OTP|click Send OTP again/);
  assert.match(source, /\/api\/verify\/phone\/status/);
});
