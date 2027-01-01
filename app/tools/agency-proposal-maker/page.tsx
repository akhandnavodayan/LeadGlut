import type { Metadata } from "next";
import Link from "next/link";
import { GrowthShell } from "../../../components/pages/GrowthShell";
import { ShareActions } from "../../../components/seo/ShareActions";
import { StructuredData } from "../../../components/seo/StructuredData";
import { AgencyProposalTool } from "../../../components/tools/AgencyProposalTool";
import {
  buildBreadcrumbJsonLd,
  buildPageMetadata,
  canonicalUrlForPath,
} from "../../../lib/seo";

const PAGE_URL = canonicalUrlForPath("/tools/agency-proposal-maker");

export const metadata: Metadata = buildPageMetadata({
  title: "Free Agency Quote & INR Proposal Maker",
  description:
    "Create INR quotes for website, local SEO and WhatsApp automation projects, then copy client-ready agency proposals free.",
  path: "/tools/agency-proposal-maker",
  keywords: [
    "digital agency quote generator India",
    "freelance web design pricing calculator INR",
    "WhatsApp proposal maker",
    "LeadGlut proposal builder",
  ],
});

export default function AgencyProposalMakerPage() {
  const breadcrumbs = buildBreadcrumbJsonLd([
    { name: "Home", path: "/" },
    { name: "Free Tools", path: "/tools" },
    { name: "Agency Proposal Maker", path: "/tools/agency-proposal-maker" },
  ]);

  const appSchema = {
    "@context": "https://schema.org",
    "@type": "WebApplication",
    name: "LeadGlut Agency Quote & Package Calculator",
    url: PAGE_URL,
    applicationCategory: "BusinessApplication",
    operatingSystem: "Web",
    isAccessibleForFree: true,
    offers: { "@type": "Offer", price: "0", priceCurrency: "INR" },
  };

  return (
    <GrowthShell>
      <StructuredData data={breadcrumbs} />
      <StructuredData data={appSchema} />

      <nav aria-label="Breadcrumb" style={{ marginBottom: 18, fontSize: 13 }}>
        <Link href="/">Home</Link> · <Link href="/tools">Free Tools</Link> ·{" "}
        <span>Agency Quote &amp; Proposal Maker</span>
      </nav>

      <section className="growth-hero-card">
        <span className="panel-kicker">Instant INR Quotes · No Login</span>
        <h1>Agency Quote &amp; Retainer Package Builder</h1>
        <p>
          Stop typing quotes manually in WhatsApp chats. Select deliverables, review total package pricing in INR, and copy a structured client-ready proposal message instantly.
        </p>
        <ShareActions
          url={PAGE_URL}
          title="Free Agency Quote & Proposal Builder (INR) — LeadGlut"
          text="Build & copy client-ready WhatsApp agency quotes in seconds (free tool):"
        />
      </section>

      <AgencyProposalTool />

      <section className="growth-grid-3" style={{ marginTop: 28 }}>
        <article className="growth-card">
          <h3>225+ Lead Markets</h3>
          <p>Find local businesses ready to pitch across 15 Indian metros.</p>
          <Link className="share-pill-btn" href="/leads">Browse directory →</Link>
        </article>
        <article className="growth-card">
          <h3>Website Audit Grader</h3>
          <p>Audit the prospect&apos;s site first before sending your INR quote.</p>
          <Link className="share-pill-btn" href="/tools/website-audit-checklist">Audit site →</Link>
        </article>
        <article className="growth-card">
          <h3>Hosted CRM Quotes</h3>
          <p>Send trackable /quote links directly from LeadGlut CRM.</p>
          <Link className="share-pill-btn" href="/">LeadGlut Home →</Link>
        </article>
      </section>
    </GrowthShell>
  );
}
