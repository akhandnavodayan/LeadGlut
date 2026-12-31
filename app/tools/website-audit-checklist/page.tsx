import type { Metadata } from "next";
import Link from "next/link";
import { GrowthShell } from "../../../components/pages/GrowthShell";
import { ShareActions } from "../../../components/seo/ShareActions";
import { StructuredData } from "../../../components/seo/StructuredData";
import { WebsiteAuditTool } from "../../../components/tools/WebsiteAuditTool";
import {
  buildBreadcrumbJsonLd,
  buildPageMetadata,
  canonicalUrlForPath,
} from "../../../lib/seo";

const PAGE_URL = canonicalUrlForPath("/tools/website-audit-checklist");

export const metadata: Metadata = buildPageMetadata({
  title: "Free Local Business Website & Maps Audit Grader — LeadGlut",
  description:
    "Score any local business website and Google Business Profile out of 100 in 15 seconds and copy a personalized cold audit pitch for WhatsApp or Email.",
  path: "/tools/website-audit-checklist",
  keywords: [
    "website audit checklist tool",
    "local SEO audit scorer",
    "agency audit pitch generator",
    "Google Maps website checker India",
  ],
});

export default function WebsiteAuditChecklistPage() {
  const breadcrumbs = buildBreadcrumbJsonLd([
    { name: "Home", path: "/" },
    { name: "Free Tools", path: "/tools" },
    { name: "Website Audit Grader", path: "/tools/website-audit-checklist" },
  ]);

  const appSchema = {
    "@context": "https://schema.org",
    "@type": "WebApplication",
    name: "LeadGlut Local Business Website Audit Grader",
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
        name: "How should agencies use this website audit checklist before pitching?",
        acceptedAnswer: {
          "@type": "Answer",
          text: "Review a prospect's Google Maps listing and mobile site against the 10 conversion checks, then copy the auto-generated scorecard message referencing their exact business gaps for a higher WhatsApp reply rate.",
        },
      },
      {
        "@type": "Question",
        name: "Can LeadGlut automate finding businesses with missing websites?",
        acceptedAnswer: {
          "@type": "Answer",
          text: "Yes. Inside LeadGlut Find Leads & Saved Leads, you can filter for Indian local businesses without websites and generate shareable audit links directly from the dashboard.",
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
        <span>Website Audit Grader</span>
      </nav>

      <section className="growth-hero-card">
        <span className="panel-kicker">Free Agency Sales Tool · Instant Pitch</span>
        <h1>Local Business Website &amp; Maps Audit Grader</h1>
        <p>
          Stop sending generic &ldquo;Sir need website?&rdquo; messages. Score a prospect across 10 real revenue signals in seconds and copy a sharp, value-first cold audit pitch.
        </p>
        <ShareActions
          url={PAGE_URL}
          title="Free Website & Maps Audit Grader — LeadGlut"
          text="Score any prospect's website /100 and generate an instant WhatsApp audit pitch:"
        />
      </section>

      <WebsiteAuditTool />

      <section className="growth-card" style={{ marginTop: 28 }}>
        <span className="panel-kicker">FAQ</span>
        <h2>Closing clients with quick audits</h2>
        <div className="faq-list" style={{ marginTop: 10 }}>
          <details open>
            <summary>How should agencies use this website audit checklist before pitching?</summary>
            <p>Check 3–4 basics on the prospect&apos;s Google Maps listing (SSL, mobile speed, WhatsApp button, reviews), tick what they already have, and send the generated 3-bullet score pitch.</p>
          </details>
          <details>
            <summary>Can LeadGlut find businesses without websites automatically?</summary>
            <p>Yes—use the No Website filter inside LeadGlut&apos;s <Link href="/solutions/local-businesses-without-website">Businesses Without a Website Finder</Link> starting at ₹1/lead.</p>
          </details>
        </div>
      </section>
    </GrowthShell>
  );
}
