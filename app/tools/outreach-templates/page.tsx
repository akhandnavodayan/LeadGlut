import type { Metadata } from "next";
import Link from "next/link";
import { GrowthShell } from "../../../components/pages/GrowthShell";
import { ShareActions } from "../../../components/seo/ShareActions";
import { StructuredData } from "../../../components/seo/StructuredData";
import { OutreachTemplatesTool } from "../../../components/tools/OutreachTemplatesTool";
import {
  buildBreadcrumbJsonLd,
  buildPageMetadata,
  canonicalUrlForPath,
} from "../../../lib/seo";

const PAGE_URL = canonicalUrlForPath("/tools/outreach-templates");

export const metadata: Metadata = buildPageMetadata({
  title: "12+ Cold WhatsApp, SMS & Email Scripts (India)",
  description:
    "Copy free WhatsApp, Hinglish, SMS and email outreach templates to pitch local businesses across India with confidence.",
  path: "/tools/outreach-templates",
  keywords: [
    "cold WhatsApp message templates India",
    "B2B SMS outreach templates",
    "web design cold outreach scripts",
    "LeadGlut templates",
  ],
});

export default function OutreachTemplatesPage() {
  const breadcrumbs = buildBreadcrumbJsonLd([
    { name: "Home", path: "/" },
    { name: "Free Tools", path: "/tools" },
    { name: "Cold Outreach Scripts", path: "/tools/outreach-templates" },
  ]);

  const appSchema = {
    "@context": "https://schema.org",
    "@type": "WebApplication",
    name: "LeadGlut Cold WhatsApp, SMS & Email Templates",
    url: PAGE_URL,
    applicationCategory: "BusinessApplication",
    operatingSystem: "Web",
    isAccessibleForFree: true,
    offers: { "@type": "Offer", price: "0", priceCurrency: "INR" },
  };

  const faqSchema = {
    "@context": "https://schema.org",
    "@type": "FAQPage",
    mainEntity: [
      {
        "@type": "Question",
        name: "What placeholders work inside LeadGlut WhatsApp, SMS & Email templates?",
        acceptedAnswer: {
          "@type": "Answer",
          text: "LeadGlut templates replace merge tokens such as {business_name}, {city}, and {rating} automatically for every lead inside Saved Leads.",
        },
      },
      {
        "@type": "Question",
        name: "Which outreach channel performs best for local businesses in India?",
        acceptedAnswer: {
          "@type": "Answer",
          text: "Combining a polite WhatsApp audit opener with a crisp SIM SMS nudge 48 hours later typically yields higher replies from clinic, salon, and showroom owners than email alone.",
        },
      },
    ],
  };

  return (
    <GrowthShell>
      <StructuredData data={breadcrumbs} />
      <StructuredData data={appSchema} />
      <StructuredData data={faqSchema} />

      <nav aria-label="Breadcrumb" style={{ marginBottom: 18, fontSize: 13 }}>
        <Link href="/">Home</Link> · <Link href="/tools">Free Tools</Link> ·{" "}
        <span>Cold Outreach Scripts</span>
      </nav>

      <section className="growth-hero-card">
        <span className="panel-kicker">Copy-Paste Swipe File · Free</span>
        <h1>12+ Proven Cold WhatsApp, Hinglish, SMS &amp; Email Scripts</h1>
        <p>
          Copy conversion-tested templates written specifically for Indian local businesses—ready to paste manually or automate inside LeadGlut with dynamic merge tags.
        </p>
        <div className="growth-cta-row">
          <Link className="primary-button" href="/?signup=1">
            Load Templates in LeadGlut CRM <span>→</span>
          </Link>
          <Link className="share-pill-btn" href="/solutions/whatsapp-outreach-crm-india">
            Explore WhatsApp CRM
          </Link>
        </div>
        <ShareActions
          url={PAGE_URL}
          title="12+ Cold WhatsApp & SMS Templates for Indian B2B Sales — LeadGlut"
          text="High-reply Hinglish, WhatsApp, SMS & cold email outreach templates:"
        />
      </section>

      <OutreachTemplatesTool />

      <section className="growth-grid-3" style={{ marginTop: 28 }}>
        <article className="growth-card">
          <h3>225+ Lead Markets</h3>
          <p>Pick your niche &amp; city to find prospects ready for these scripts.</p>
          <Link className="share-pill-btn" href="/leads">Explore /leads →</Link>
        </article>
        <article className="growth-card">
          <h3>Cold Call Openers</h3>
          <p>Pair WhatsApp outreach with 30-sec Hinglish &amp; Hindi call scripts.</p>
          <Link className="share-pill-btn" href="/tools/cold-call-opener-generator">Generate script →</Link>
        </article>
        <article className="growth-card">
          <h3>Automate on LeadGlut</h3>
          <p>Send templated WhatsApp &amp; SIM SMS campaigns from ₹1/lead.</p>
          <Link className="share-pill-btn" href="/">LeadGlut Home →</Link>
        </article>
      </section>
    </GrowthShell>
  );
}
