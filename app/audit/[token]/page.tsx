import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Check, X } from "lucide-react";
import { BrandMark } from "../../../components/BrandGlyphs";
import { adminServices } from "../../../lib/firebase-admin";
import { getLeadAuditByToken } from "../../../lib/lead-audit";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Website & Digital Presence Audit",
  robots: { index: false, follow: false },
};

export default async function PublicLeadAuditPage({
  params,
}: {
  params: Promise<{ token: string }>;
}) {
  const { token } = await params;
  const { db } = adminServices();
  const audit = await getLeadAuditByToken({ db, token });
  if (!audit) {
    notFound();
  }

  return (
    <main
      id="main-content"
      tabIndex={-1}
      style={{
        minHeight: "100vh",
        background: "#f5f4fb",
        color: "#14142b",
        padding: "32px 16px",
        fontFamily: "system-ui, -apple-system, sans-serif",
      }}
    >
      <article
        style={{
          maxWidth: 720,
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
              Prepared by {audit.agencyName}
            </p>
            <h1 style={{ margin: "6px 0 4px", fontSize: 26, lineHeight: 1.2 }}>
              {audit.businessName}
            </h1>
            <p style={{ margin: 0, color: "#475569", fontSize: 14 }}>
              {[audit.category, audit.location, audit.website].filter(Boolean).join(" · ")}
            </p>
          </div>
          <div
            style={{
              textAlign: "center",
              background: audit.score >= 75 ? "#f0edfd" : audit.score >= 50 ? "#fef3c7" : "#fef2f2",
              border: "1px solid rgba(15,23,42,0.08)",
              borderRadius: 14,
              padding: "12px 18px",
              minWidth: 112,
            }}
          >
            <div style={{ fontSize: 30, fontWeight: 800, lineHeight: 1 }}>{audit.score}/100</div>
            <div style={{ fontSize: 12, marginTop: 4, fontWeight: 600, color: "#334155" }}>{audit.grade}</div>
          </div>
        </div>

        <section style={{ marginTop: 24 }}>
          <h2 style={{ fontSize: 15, margin: "0 0 12px" }}>Checked Signals</h2>
          <div style={{ display: "grid", gap: 8 }}>
            {audit.checks.map((item, idx) => (
              <div
                key={`${item.label}-${idx}`}
                style={{
                  display: "flex",
                  justifyContent: "space-between",
                  alignItems: "center",
                  padding: "10px 14px",
                  borderRadius: 10,
                  border: "1px solid #e2e8f0",
                  background: "#f8fafc",
                  gap: 12,
                }}
              >
                <span style={{ fontWeight: 600, fontSize: 14, display: "inline-flex", alignItems: "center", gap: 6 }}>
                  {item.passed ? <Check size={14} aria-hidden="true" /> : <X size={14} aria-hidden="true" />}
                  <span>{item.label}</span>
                </span>
                <span style={{ fontSize: 13, color: item.passed ? "#4f40e8" : "#b45309", fontWeight: 600 }}>
                  {item.detail}
                </span>
              </div>
            ))}
          </div>
        </section>

        {audit.issues.length > 0 && (
          <section style={{ marginTop: 24 }}>
            <h2 style={{ fontSize: 15, margin: "0 0 10px" }}>Key Growth Gaps Found</h2>
            <ul style={{ margin: 0, paddingLeft: 18, display: "grid", gap: 6, color: "#334155", fontSize: 14 }}>
              {audit.issues.map((issue, idx) => (
                <li key={idx}>{issue}</li>
              ))}
            </ul>
          </section>
        )}

        {audit.recommendations.length > 0 && (
          <section style={{ marginTop: 24 }}>
            <h2 style={{ fontSize: 15, margin: "0 0 10px" }}>Recommended Next Steps</h2>
            <ul style={{ margin: 0, paddingLeft: 18, display: "grid", gap: 6, color: "#0f172a", fontSize: 14 }}>
              {audit.recommendations.map((rec, idx) => (
                <li key={idx}>{rec}</li>
              ))}
            </ul>
          </section>
        )}

        <footer
          style={{
            marginTop: 28,
            paddingTop: 16,
            borderTop: "1px solid #e2e8f0",
            display: "flex",
            justifyContent: "space-between",
            alignItems: "center",
            flexWrap: "wrap",
            gap: 12,
            fontSize: 13,
            color: "#475569",
          }}
        >
          <span>Report prepared by <strong>{audit.agencyName}</strong></span>
          {audit.agencyPhone && (
            <a
              href={`tel:${audit.agencyPhone}`}
              style={{
                background: "#0f172a",
                color: "#ffffff",
                textDecoration: "none",
                padding: "10px 16px",
                borderRadius: 10,
                fontWeight: 600,
              }}
            >
              Call {audit.agencyName}: {audit.agencyPhone}
            </a>
          )}
        </footer>
        <div
          style={{
            marginTop: 18,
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
            href="/?ref=audit"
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
            <span>Audited with LeadGlut · Get local business leads from ₹1</span>
          </Link>
          <Link href="/tools/website-audit-checklist" style={{ color: "#4f40e8", fontWeight: 600, textDecoration: "none" }}>
            Run free website check →
          </Link>
        </div>
      </article>
    </main>
  );
}
