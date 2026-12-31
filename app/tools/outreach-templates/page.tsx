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
  title: "12+ Cold WhatsApp, SIM SMS & Email Templates for Indian B2B Sales",
  description:
    "Copy tested WhatsApp, Hinglish, SIM SMS, and cold email templates for web design, SEO, dental, real estate, coaching, salons & local Indian businesses.",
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
    </GrowthShell>
  );
}
