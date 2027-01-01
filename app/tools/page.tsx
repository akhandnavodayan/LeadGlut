import type { Metadata } from "next";
import Link from "next/link";
import { GrowthShell } from "../../components/pages/GrowthShell";
import { ShareActions } from "../../components/seo/ShareActions";
import { StructuredData } from "../../components/seo/StructuredData";
import { FREE_GROWTH_TOOLS } from "../../lib/growth-catalog";
import {
  buildBreadcrumbJsonLd,
  buildPageMetadata,
  canonicalUrlForPath,
} from "../../lib/seo";

export const metadata: Metadata = buildPageMetadata({
  title: "Free Growth & Outreach Tools for Indian Agencies",
  description:
    "Use LeadGlut's 100% free interactive tools: WhatsApp Link & QR Generator, Website Audit Grader, Cold Outreach Scripts, and Agency Lead Gen ROI Calculator.",
  path: "/tools",
  keywords: [
    "free agency tools India",
    "WhatsApp link generator QR",
    "website audit checklist tool",
    "cold WhatsApp outreach templates",
    "LeadGlut free tools",
  ],
});

export default function FreeToolsHubPage() {
  const breadcrumbs = buildBreadcrumbJsonLd([
    { name: "Home", path: "/" },
    { name: "Free Tools", path: "/tools" },
  ]);

  const itemListJsonLd = {
    "@context": "https://schema.org",
    "@type": "CollectionPage",
    name: "Free Growth & Outreach Tools by LeadGlut",
    url: canonicalUrlForPath("/tools"),
    mainEntity: {
      "@type": "ItemList",
      itemListElement: FREE_GROWTH_TOOLS.map((tool, index) => ({
        "@type": "ListItem",
        position: index + 1,
        name: tool.title,
        url: canonicalUrlForPath(`/tools/${tool.slug}`),
      })),
    },
  };

  return (
    <GrowthShell>
      <StructuredData data={breadcrumbs} />
      <StructuredData data={itemListJsonLd} />

      <section className="growth-hero-card">
        <span className="panel-kicker">100% Free · Zero Sign-Up Required</span>
        <h1>Free tools to help Indian agencies find, pitch &amp; close clients faster.</h1>
        <p>
          Bookmark and share these free utilities with your team—no login or watermarks. Ready for verified local prospect lists? Unlock live businesses across India from ₹1/lead inside LeadGlut.
        </p>
        <div className="growth-cta-row">
          <Link className="primary-button" href="/?signup=1">
            Open Live Lead Finder <span>→</span>
          </Link>
          <Link className="share-pill-btn" href="/leads">
            Browse 225+ Lead Markets
          </Link>
        </div>
        <ShareActions
          url={canonicalUrlForPath("/tools")}
          title="6 Free Agency Growth Tools — WhatsApp Link, Website Audit, Cold Scripts & ROI Calculator"
          text="6 free tools for digital agencies and freelancers in India (no login required):"
        />
      </section>

      <section className="growth-grid-2" aria-label="All free tools">
        {FREE_GROWTH_TOOLS.map((tool) => (
          <article key={tool.slug} className="growth-card">
            <span className="panel-kicker">{tool.kicker}</span>
            <h2>{tool.title}</h2>
            <p>{tool.description}</p>
            <div className="growth-cta-row" style={{ marginTop: "auto" }}>
              <Link className="primary-button" href={`/tools/${tool.slug}`}>
                Open tool <span>→</span>
              </Link>
            </div>
          </article>
        ))}
      </section>
    </GrowthShell>
  );
}
