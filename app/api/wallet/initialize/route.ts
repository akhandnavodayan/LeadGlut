import { NextRequest, NextResponse } from "next/server";
import { requireUser } from "../../../../lib/api-auth";
import { adminServices } from "../../../../lib/firebase-admin";
import { enforceFirestoreRateLimit } from "../../../../lib/firestore-rate-limit";
import {
  initializeWallet,
  WalletOperationError,
} from "../../../../lib/wallet-ledger";

export async function POST(request: NextRequest) {
  try {
    const user = await requireUser(request);
    const { db } = adminServices();
    const rate = await enforceFirestoreRateLimit(db, `wallet-initialize:${user.uid}`, 10, 24 * 60 * 60 * 1000);
    if (!rate.allowed) {
      return NextResponse.json(
        { error: "Wallet initialization limit reached. Try again later." },
        { status: 429, headers: { "Retry-After": String(rate.retryAfter) } },
      );
    }
    const userRef = db.collection("users").doc(user.uid);
    const initialization = await initializeWallet(db, user);

    const historySnapshot = await userRef.collection("transactions")
      .orderBy("createdAt", "desc")
      .limit(20)
      .get();
    return NextResponse.json({
      balance: initialization.balancePaise / 100,
      phoneVerified: initialization.phoneVerified,
      phoneE164: initialization.phoneE164,
      firstRechargeBonusClaimed: initialization.firstRechargeBonusClaimed,
      history: historySnapshot.docs.map((item) => item.data()),
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unable to initialize wallet.";
    const status = error instanceof WalletOperationError ? error.status : 500;
    return NextResponse.json({ error: message }, { status });
  }
}
