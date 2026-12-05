import { NextRequest, NextResponse } from "next/server";
import { requireUser } from "../../../../lib/api-auth";
import { adminServices } from "../../../../lib/firebase-admin";
import { enforceFirestoreRateLimit } from "../../../../lib/firestore-rate-limit";
import { WalletOperationError, purchaseLead } from "../../../../lib/wallet-ledger";

const defaultLeadId = "akhand-sample";

export async function GET(request: NextRequest) {
  try {
    const user = await requireUser(request);
    const { db } = adminServices();
    const leadId = request.nextUrl.searchParams.get("leadId") || defaultLeadId;
    const leadSnapshot = await db.collection("leads").doc(leadId).get();
    const savedSnapshot = await db.collection("users").doc(user.uid)
      .collection("savedLeads").doc(leadId).get();
    const lead = leadSnapshot.data() || {};
    const owner = lead.buyerUid || lead.purchasedBy || lead.buyerId || null;
    const purchased = owner === user.uid || savedSnapshot.exists;
    const available = !owner
      && lead.isSold !== true
      && lead.status !== "purchased"
      && lead.status !== "withdrawn"
      && lead.status !== "pending_review";
    return NextResponse.json({
      purchased,
      available: !purchased && available,
      lead: purchased && savedSnapshot.exists ? savedSnapshot.data() : null,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Saved leads could not be loaded.";
    return NextResponse.json({ error: message }, { status: 401 });
  }
}

export async function POST(request: NextRequest) {
  try {
    const user = await requireUser(request);
    const { db } = adminServices();
    const rate = await enforceFirestoreRateLimit(db, `lead-unlock:${user.uid}`, 30, 60 * 1000);
    if (!rate.allowed) {
      return NextResponse.json(
        { error: "Lead unlock rate limit reached. Try again shortly." },
        { status: 429, headers: { "Retry-After": String(rate.retryAfter) } },
      );
    }
    const body = await request.json().catch(() => ({})) as { leadId?: string };
    const leadId = body.leadId?.trim() || defaultLeadId;
    if (!leadId || leadId.length > 1500 || leadId.includes("/")) {
      return NextResponse.json({ error: "A valid leadId is required." }, { status: 400 });
    }

    const purchase = await purchaseLead(db, user.uid, leadId);
    return NextResponse.json({
      purchased: true,
      charged: purchase.charged,
      lead: purchase.lead,
      balance: purchase.balancePaise / 100,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Lead could not be purchased.";
    const status = error instanceof WalletOperationError ? error.status : 500;
    return NextResponse.json({ error: message }, { status });
  }
}
