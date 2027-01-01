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
  title: "Free Agency Quote & INR Package Proposal Generator",
  description:
    "Build formatted website, Google Maps SEO, and WhatsApp automation proposals in INR and copy client-ready WhatsApp quotes in seconds.",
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
    </GrowthShell>
  );
}
