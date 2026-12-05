import { NextRequest, NextResponse } from "next/server";
import { requireUser } from "../../../lib/api-auth";
import { adminServices } from "../../../lib/firebase-admin";
import { enforceFirestoreRateLimit } from "../../../lib/firestore-rate-limit";
import { isAvailableLead } from "../../../lib/wallet-ledger";

export async function GET(request: NextRequest) {
  try {
    const user = await requireUser(request);
    const { db } = adminServices();
    const savedOnly = request.nextUrl.searchParams.get("saved") === "1";
    const rate = await enforceFirestoreRateLimit(
      db,
      `${savedOnly ? "saved-leads" : "lead-search"}:${user.uid}`,
      savedOnly ? 120 : 60,
      60 * 1000,
    );
    if (!rate.allowed) {
      return NextResponse.json(
        { error: "Lead search rate limit reached. Try again shortly." },
        { status: 429, headers: { "Retry-After": String(rate.retryAfter) } },
      );
    }
    if (savedOnly) {
      const savedSnapshot = await db.collection("users").doc(user.uid).collection("savedLeads").limit(250).get();
      return NextResponse.json({
        leads: savedSnapshot.docs.map((document) => {
          const lead = document.data() as Record<string, any>;
          return {
            id: document.id,
            name: lead.name || lead.businessName || "Unnamed business",
            phone: null,
            work: lead.work || [lead.category, lead.status].filter(Boolean).join(" · ") || "Business lead",
            location: lead.location || lead.city || lead.address || "India",
            website: lead.website || null,
            email: lead.email || null,
            instagram: lead.instagram || null,
            category: lead.category || null,
            status: lead.status || null,
            contactedAt: lead.contactedAt || null,
            contactJobId: lead.contactJobId || null,
            contactStatus: lead.contactStatus || null,
          };
        }),
      });
    }
    const snapshot = await db.collection("leads").limit(250).get();
    const leads = snapshot.docs
      .map((document) => ({ id: document.id, ...document.data() } as Record<string, any>))
      .filter((lead) => isAvailableLead(lead))
      .map((lead) => ({
        id: lead.id,
        name: lead.businessName || lead.name || "Unnamed business",
        phone: null,
        category: lead.category || null,
        status: lead.status || null,
        work: [lead.category, lead.status].filter(Boolean).join(" · ") || "Business lead",
        location: lead.city || lead.address || "India",
        website: null,
        email: null,
        instagram: null,
        contactedAt: lead.contactedAt || null,
      }));
    return NextResponse.json({ leads });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Leads could not be loaded.";
    return NextResponse.json({ error: message }, { status: 401 });
  }
}
