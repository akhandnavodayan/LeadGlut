import crypto from "node:crypto";
import { adminServices } from "./firebase-admin";
import { canonicalEmail } from "./email-identity";
import { isFirestoreQuotaOpen, runFirestoreWithGuard } from "./api-errors";
import { isMongoConfigured, tryMongoCollection } from "./mongo-client";
import {
  REFERRAL_REWARD_PAISE,
  generateReferralCode,
  isReferralTopupEligible,
  normalizeReferralCode,
} from "./referral";
import { recordWalletTransactionToMongo, syncWalletAccountToMongo } from "./wallet-mongo";

type FirestoreDb = ReturnType<typeof adminServices>["db"];

function maskEmail(email: string | null | undefined) {
  if (!email || !email.includes("@")) return "User";
  const [local, domain] = email.split("@");
  return `${local.slice(0, 2)}***@${domain}`;
}

export async function ensureUserReferralCode(uid: string): Promise<string> {
  const code = generateReferralCode(uid);
  if (isMongoConfigured()) {
    const walletCol = await tryMongoCollection<Record<string, unknown>>("wallet_accounts");
    if (walletCol) {
      await walletCol
        .updateOne(
          { _id: uid } as never,
          { $set: { referralCode: code, updatedAt: new Date() }, $setOnInsert: { uid, walletBalancePaise: 0, walletBalance: 0, createdAt: new Date() } },
          { upsert: true },
        )
        .catch(() => undefined);
    }
  }
  return code;
}

export async function getReferralSummary(uid: string) {
  const myCode = await ensureUserReferralCode(uid);
  let referredByCode: string | null = null;
  let referrals: Array<{ id: string; maskedEmail: string; status: string; rewardRupees: number; createdAt: string }> = [];
  let creditedCount = 0;

  if (isMongoConfigured()) {
    const claimsCol = await tryMongoCollection<Record<string, unknown>>("referral_claims");
    if (claimsCol) {
      const [myClaim, outgoing] = await Promise.all([
        claimsCol.findOne({ _id: uid } as never).catch(() => null),
        claimsCol.find({ referrerUid: uid }).sort({ createdAt: -1 }).limit(30).toArray().catch(() => []),
      ]);
      referredByCode = typeof myClaim?.code === "string" ? myClaim.code : null;
      referrals = outgoing.map((doc) => ({
        id: String(doc._id || ""),
        maskedEmail: maskEmail(typeof doc.refereeEmail === "string" ? doc.refereeEmail : null),
        status: String(doc.status || "pending_topup"),
        rewardRupees: Math.round(Number(doc.rewardPaise || REFERRAL_REWARD_PAISE) / 100),
        createdAt: doc.createdAt instanceof Date ? doc.createdAt.toISOString() : new Date().toISOString(),
      }));
      creditedCount = referrals.filter((item) => item.status === "credited").length;
    }
  }

  return {
    myCode,
    referredByCode,
    rewardRupees: REFERRAL_REWARD_PAISE / 100,
    invitedCount: referrals.length,
    creditedCount,
    totalEarnedRupees: creditedCount * (REFERRAL_REWARD_PAISE / 100),
    referrals,
  };
}

export async function applyReferralCodeForUser(params: {
  uid: string;
  email: string | null | undefined;
  emailVerified: boolean;
  rawCode: unknown;
}) {
  if (!isMongoConfigured()) {
    throw new Error("Referrals require MongoDB to be configured.");
  }
  const cleanEmail = canonicalEmail(params.email);
  if (!params.emailVerified || !cleanEmail) {
    throw new Error("Verify your email address before applying a referral code.");
  }
  const code = normalizeReferralCode(params.rawCode);
  if (!code) {
    throw new Error("Enter a valid referral code (e.g. LGXXXXXX).");
  }
  const ownCode = generateReferralCode(params.uid);
  if (code === ownCode) {
    throw new Error("You cannot apply your own referral code.");
  }

  const [walletCol, claimsCol, txCol] = await Promise.all([
    tryMongoCollection<Record<string, unknown>>("wallet_accounts"),
    tryMongoCollection<Record<string, unknown>>("referral_claims"),
    tryMongoCollection<Record<string, unknown>>("wallet_transactions"),
  ]);
  if (!walletCol || !claimsCol) {
    throw new Error("Referral service is temporarily unavailable.");
  }

  const existingClaim = await claimsCol.findOne({ _id: params.uid } as never);
  if (existingClaim) {
    throw new Error(`Referral code ${existingClaim.code} is already applied on your account.`);
  }

  if (txCol) {
    const priorTopup = await txCol.findOne({ uid: params.uid, type: "topup" }).catch(() => null);
    if (priorTopup) {
      throw new Error("Referral codes can only be applied before your first wallet recharge.");
    }
  }

  const referrer = await walletCol.findOne({ referralCode: code }).catch(() => null);
  if (!referrer) {
    throw new Error("Referral code was not found. Ask your friend to open their Wallet tab first.");
  }
  const referrerUid = String(referrer._id || referrer.uid || "");
  const referrerEmail = canonicalEmail(typeof referrer.email === "string" ? referrer.email : null);
  if (!referrerUid || referrerUid === params.uid || (referrerEmail && referrerEmail === cleanEmail)) {
    throw new Error("Self-referrals are not allowed.");
  }

  const now = new Date();
  await claimsCol.insertOne({
    _id: params.uid as never,
    refereeUid: params.uid,
    refereeEmail: cleanEmail,
    referrerUid,
    referrerEmail: referrerEmail || null,
    code,
    rewardPaise: REFERRAL_REWARD_PAISE,
    status: "pending_topup",
    createdAt: now,
    updatedAt: now,
  });

  await syncWalletAccountToMongo(params.uid, { referredByUid: referrerUid, referredByCode: code }, now);
  return {
    applied: true,
    code,
    rewardRupees: REFERRAL_REWARD_PAISE / 100,
    message: `Referral ${code} linked! ₹${REFERRAL_REWARD_PAISE / 100} bonus will be credited to both accounts after your first ₹100+ wallet top-up.`,
  };
}

export async function settleReferralOnFirstTopup(
  db: FirestoreDb,
  refereeUid: string,
  topUpAmountPaise: number,
  now = new Date(),
) {
  if (!isReferralTopupEligible(topUpAmountPaise)) {
    return { settled: false };
  }
  if (!isMongoConfigured()) return { settled: false };
  const [claimsCol, walletCol] = await Promise.all([
    tryMongoCollection<Record<string, unknown>>("referral_claims"),
    tryMongoCollection<Record<string, unknown>>("wallet_accounts"),
  ]);
  if (!claimsCol || !walletCol) return { settled: false };

  const claimed = await claimsCol.findOneAndUpdate(
    { _id: refereeUid as never, status: "pending_topup" },
    { $set: { status: "credited", creditedAt: now, updatedAt: now } },
    { returnDocument: "after" },
  );
  if (!claimed) return { settled: false };

  const rewardPaise = Number(claimed.rewardPaise || REFERRAL_REWARD_PAISE);
  const referrerUid = String(claimed.referrerUid || "");
  const refereeTxId = `ref_bonus_${crypto.createHash("sha256").update(`referee:${refereeUid}`).digest("hex").slice(0, 12)}`;
  const referrerTxId = `ref_reward_${crypto.createHash("sha256").update(`referrer:${referrerUid}:${refereeUid}`).digest("hex").slice(0, 12)}`;

  const creditAccount = async (targetUid: string, txId: string, note: string) => {
    if (!targetUid) return;
    const updated = await walletCol.findOneAndUpdate(
      { _id: targetUid as never },
      [
        {
          $set: {
            walletBalancePaise: { $add: [{ $ifNull: ["$walletBalancePaise", 0] }, rewardPaise] },
            updatedAt: now,
          },
        },
        {
          $set: {
            walletBalance: { $divide: ["$walletBalancePaise", 100] },
          },
        },
      ],
      { returnDocument: "after" },
    );
    const afterPaise = Number(updated?.walletBalancePaise ?? rewardPaise);
    await recordWalletTransactionToMongo(
      targetUid,
      txId,
      {
        type: "referral_bonus",
        amount: rewardPaise / 100,
        amountPaise: rewardPaise,
        balanceAfterPaise: afterPaise,
        note,
        createdAt: now,
      },
      now,
    );
    if (!isFirestoreQuotaOpen()) {
      await runFirestoreWithGuard(
        () =>
          db.collection("users").doc(targetUid).set(
            { walletBalancePaise: afterPaise, walletBalance: afterPaise / 100, updatedAt: now },
            { merge: true },
          ),
        2000,
      ).catch(() => undefined);
    }
  };

  await Promise.all([
    creditAccount(refereeUid, refereeTxId, `Referral bonus (${claimed.code})`),
    creditAccount(referrerUid, referrerTxId, `Referral reward from ${maskEmail(String(claimed.refereeEmail || ""))}`),
  ]);

  return { settled: true, rewardRupees: rewardPaise / 100 };
}
