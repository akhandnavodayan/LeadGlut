import type { Metadata } from "next";
import Link from "next/link";
import { GrowthShell } from "../../../components/pages/GrowthShell";
import { ShareActions } from "../../../components/seo/ShareActions";
import { StructuredData } from "../../../components/seo/StructuredData";
import { ColdCallOpenerTool } from "../../../components/tools/ColdCallOpenerTool";
import {
  buildBreadcrumbJsonLd,
  buildPageMetadata,
  canonicalUrlForPath,
} from "../../../lib/seo";

const PAGE_URL = canonicalUrlForPath("/tools/cold-call-opener-generator");

export const metadata: Metadata = buildPageMetadata({
  title: "Hindi & English Cold Call Script Generator",
  description:
    "Generate Hindi, Hinglish and English cold-call scripts with objection replies for clinics, salons and Indian local businesses.",
  path: "/tools/cold-call-opener-generator",
  keywords: [
    "cold call script generator India",
    "Hinglish telecalling script",
    "agency sales opener India",
    "LeadGlut telecaller tools",
  ],
});

export default function ColdCallOpenerGeneratorPage() {
  const breadcrumbs = buildBreadcrumbJsonLd([
    { name: "Home", path: "/" },
    { name: "Free Tools", path: "/tools" },
    { name: "Cold Call & Voice-Note Generator", path: "/tools/cold-call-opener-generator" },
  ]);

  const appSchema = {
    "@context": "https://schema.org",
    "@type": "WebApplication",
    name: "LeadGlut Cold Call & Voice-Note Script Generator",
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
        <span>Cold Call &amp; Voice-Note Generator</span>
      </nav>

      <section className="growth-hero-card">
        <span className="panel-kicker">Hindi · Hinglish · English · Free</span>
        <h1>Cold Call &amp; Voice-Note Opener Script Generator</h1>
        <p>
          Stop freezing on the first 10 seconds of a discovery call. Generate low-friction Hinglish, Hindi, or English scripts plus instant objection replies built for local Indian business owners.
        </p>
        <ShareActions
          url={PAGE_URL}
          title="Free Hindi & English Cold Call Script Generator — LeadGlut"
          text="Generate 30-sec Hinglish & English cold call openers + objection replies (free):"
        />
      </section>

      <ColdCallOpenerTool />

      <section className="growth-grid-3" style={{ marginTop: 28 }}>
        <article className="growth-card">
          <h3>225+ Lead Markets</h3>
          <p>Find phone-verified Indian clinics, salons, and brokers at ₹1.</p>
          <Link className="share-pill-btn" href="/leads">Explore /leads →</Link>
        </article>
        <article className="growth-card">
          <h3>WhatsApp Scripts</h3>
          <p>Follow up warm calls with 12+ Hinglish WhatsApp &amp; SMS templates.</p>
          <Link className="share-pill-btn" href="/tools/outreach-templates">Copy scripts →</Link>
        </article>
        <article className="growth-card">
          <h3>Launch LeadGlut</h3>
          <p>Unlock prospects &amp; track call outcomes in Saved Leads CRM.</p>
          <Link className="share-pill-btn" href="/">LeadGlut Home →</Link>
        </article>
      </section>
    </GrowthShell>
  );
}
