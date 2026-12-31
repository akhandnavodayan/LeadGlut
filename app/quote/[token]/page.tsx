import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { BrandMark } from "../../../components/BrandGlyphs";
import { adminServices } from "../../../lib/firebase-admin";
import { getQuoteByToken } from "../../../lib/quotes-store";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Project Proposal & Payment Quote",
  robots: { index: false, follow: false },
};

export default async function PublicQuotePage({
  params,
}: {
  params: Promise<{ token: string }>;
}) {
  const { token } = await params;
  const { db } = adminServices();
  const quote = await getQuoteByToken({ db, token });
  if (!quote) {
    notFound();
  }

  return (
    <main
      id="main-content"
      tabIndex={-1}
      style={{
        minHeight: "100vh",
        background: "#f4f6f8",
        color: "#0f172a",
        padding: "32px 16px",
        fontFamily: "system-ui, -apple-system, sans-serif",
      }}
    >
      <article
        style={{
          maxWidth: 680,
          margin: "0 auto",
          background: "#ffffff",
          border: "1px solid #e2e8f0",
          borderRadius: 18,
          padding: 28,
          boxShadow: "0 14px 36px rgba(15, 23, 42, 0.06)",
        }}
      >
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 16, flexWrap: "wrap" }}>
          <div>
            <p style={{ margin: 0, fontSize: 12, textTransform: "uppercase", letterSpacing: "0.08em", color: "#64748b", fontWeight: 700 }}>
              Proposal from {quote.agencyName}
            </p>
            <h1 style={{ margin: "6px 0 4px", fontSize: 25 }}>{quote.title}</h1>
            <p style={{ margin: 0, color: "#475569", fontSize: 14 }}>
              Prepared for <strong>{quote.businessName}</strong>
            </p>
          </div>
          <div style={{ textAlign: "right" }}>
            <span
              style={{
                display: "inline-block",
                padding: "4px 10px",
                borderRadius: 999,
                fontSize: 12,
                fontWeight: 700,
                background: quote.status === "paid" ? "#dcfce7" : "#f1f5f9",
                color: quote.status === "paid" ? "#166534" : "#334155",
                textTransform: "uppercase",
              }}
            >
              {quote.status === "paid" ? "Paid" : quote.status}
            </span>
            <div style={{ marginTop: 8, fontSize: 28, fontWeight: 800 }}>
              ₹{quote.amountInr.toLocaleString("en-IN")}
            </div>
          </div>
        </div>

        <section style={{ marginTop: 22 }}>
          <h2 style={{ fontSize: 15, margin: "0 0 10px" }}>Included Deliverables</h2>
          <ul style={{ margin: 0, paddingLeft: 18, display: "grid", gap: 8, color: "#1e293b", fontSize: 14 }}>
            {quote.deliverables.map((item, idx) => (
              <li key={idx}>{item}</li>
            ))}
          </ul>
        </section>

        {quote.notes && (
          <section style={{ marginTop: 18, padding: 14, borderRadius: 12, background: "#f8fafc", border: "1px solid #e2e8f0", fontSize: 14, color: "#334155" }}>
            {quote.notes}
          </section>
        )}

        {quote.status !== "paid" && (
          <section style={{ marginTop: 24, display: "grid", gap: 12 }}>
            {quote.upiPayUri && (
              <a
                href={quote.upiPayUri}
                style={{
                  display: "inline-flex",
                  justifyContent: "center",
                  alignItems: "center",
                  minHeight: 46,
                  padding: "12px 18px",
                  borderRadius: 12,
                  background: "#166534",
                  color: "#ffffff",
                  fontWeight: 700,
                  textDecoration: "none",
                }}
              >
                Pay ₹{quote.amountInr.toLocaleString("en-IN")} via UPI App →
              </a>
            )}
            {quote.paymentLinkUrl && (
              <a
                href={quote.paymentLinkUrl}
                target="_blank"
                rel="noopener noreferrer"
                style={{
                  display: "inline-flex",
                  justifyContent: "center",
                  alignItems: "center",
                  minHeight: 46,
                  padding: "12px 18px",
                  borderRadius: 12,
                  background: "#0f172a",
                  color: "#ffffff",
                  fontWeight: 700,
                  textDecoration: "none",
                }}
              >
                Open Payment Link →
              </a>
            )}
            {quote.upiId && (
              <p style={{ margin: 0, fontSize: 13, color: "#475569", textAlign: "center" }}>
                UPI ID: <code>{quote.upiId}</code> · Mention <strong>{quote.businessName}</strong> in remark.
              </p>
            )}
          </section>
        )}
        <div
          style={{
            marginTop: 22,
            paddingTop: 12,
            borderTop: "1px dashed #e2e8f0",
            display: "flex",
            justifyContent: "space-between",
            alignItems: "center",
            flexWrap: "wrap",
            gap: 10,
            fontSize: 12,
            color: "#64748b",
          }}
        >
          <Link
            href="/?ref=quote"
            style={{
              display: "inline-flex",
              alignItems: "center",
              gap: 8,
              color: "#0f172a",
              fontWeight: 600,
              textDecoration: "none",
            }}
          >
            <BrandMark size={20} />
            <span>Powered by LeadGlut · Find &amp; close B2B leads from ₹1</span>
          </Link>
        </div>
      </article>
    </main>
  );
}
