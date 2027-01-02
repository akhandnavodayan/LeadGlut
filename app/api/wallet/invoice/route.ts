import { NextRequest, NextResponse } from "next/server";
import { requireUser } from "../../../../lib/api-auth";
import { resolveApiError } from "../../../../lib/api-errors";
import { adminServices } from "../../../../lib/firebase-admin";
import { renderGstInvoiceHtml } from "../../../../lib/invoice";
import { loadUserProfile } from "../../../../lib/profile-store";
import { enforceRateLimit } from "../../../../lib/rate-limit";
import { assertWorkspaceRole, resolveWorkspaceForUser } from "../../../../lib/team-store";
import { getWalletTransactionHistory } from "../../../../lib/wallet-ledger";
import { listMongoWalletTransactions } from "../../../../lib/wallet-mongo";
import { withApiRoute } from "../../../../lib/api-route";

export const runtime = "nodejs";

async function handleGet(request: NextRequest) {
  try {
    const user = await requireUser(request, { allowQuotaFallback: true });
    const { db } = adminServices();
    const workspace = await resolveWorkspaceForUser(db, user);
    assertWorkspaceRole(workspace, ["owner"], "view or download GST billing invoices");
    const rate = enforceRateLimit(`invoice-get:${user.uid}`, 60, 60 * 1000);
    if (!rate.allowed) {
      return NextResponse.json(
        { error: "Too many invoice requests. Please wait a moment." },
        { status: 429, headers: { "Retry-After": String(rate.retryAfter) } },
      );
    }

    const txId = request.nextUrl.searchParams.get("txId")?.trim() || "";
    if (!txId) {
      return NextResponse.json({ error: "Transaction ID (txId) is required." }, { status: 400 });
    }

    const [history, profile] = await Promise.all([
      getWalletTransactionHistory(db, user.uid, 200)
        .catch(() => listMongoWalletTransactions(user.uid, 200))
        .catch(() => []),
      loadUserProfile(db, user.uid),
    ]);

    const tx = (Array.isArray(history) ? history : []).find((item) => {
      const id = String(item.id || "");
      return id === txId || String(item.orderId || "") === txId || String(item.paymentId || "") === txId;
    });

    if (!tx) {
      return NextResponse.json({ error: "Wallet recharge transaction not found." }, { status: 404 });
    }

    const amountPaise = Number.isSafeInteger(tx.amountPaise)
      ? Number(tx.amountPaise)
      : Math.round(Number(tx.amount ?? 0) * 100);
    if (!amountPaise || amountPaise <= 0) {
      return NextResponse.json(
        { error: "Invoices are available for positive wallet credit transactions." },
        { status: 400 },
      );
    }

    const shortHash = String(tx.paymentId || tx.orderId || txId).replace(/[^A-Za-z0-9]/g, "").slice(-8).toUpperCase() || "TX";
    const invoiceNumber = `LG-INV-${shortHash}`;
    const issuedAtIso = typeof tx.createdAtIso === "string" ? tx.createdAtIso : new Date().toISOString();

    const txRecord = tx as typeof tx & { paymentMethod?: string | null };
    const html = renderGstInvoiceHtml({
      invoiceNumber,
      issuedAtIso,
      paymentId: typeof tx.paymentId === "string" ? tx.paymentId : null,
      orderId: typeof tx.orderId === "string" ? tx.orderId : null,
      paymentMethod: typeof txRecord.paymentMethod === "string" ? txRecord.paymentMethod : null,
      txType: typeof tx.type === "string" ? tx.type : null,
      amountPaise,
      buyerName: profile.displayName || user.name || null,
      buyerCompany: profile.billingCompany || profile.businessName || null,
      buyerEmail: user.email || null,
      buyerGstin: profile.gstin || null,
      buyerAddress: profile.billingAddress || null,
    });

    const download = request.nextUrl.searchParams.get("download") === "1";
    return new NextResponse(html, {
      status: 200,
      headers: {
        "Content-Type": "text/html; charset=utf-8",
        ...(download ? { "Content-Disposition": `attachment; filename="${invoiceNumber}.html"` } : {}),
        "Cache-Control": "no-store",
      },
    });
  } catch (error) {
    const resolved = resolveApiError(error, "Could not generate GST invoice.");
    return NextResponse.json(
      { error: resolved.error, ...(resolved.code ? { code: resolved.code } : {}) },
      { status: resolved.status },
    );
  }
}

export const GET = withApiRoute("/api/wallet/invoice", handleGet);
