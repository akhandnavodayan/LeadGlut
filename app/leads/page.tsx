import type { Metadata } from "next";
import Link from "next/link";
import { GrowthShell } from "../../components/pages/GrowthShell";
import { LeadsDirectoryBrowser } from "../../components/seo/LeadsDirectoryBrowser";
import { ShareActions } from "../../components/seo/ShareActions";
import { StructuredData } from "../../components/seo/StructuredData";
import {
  GROWTH_CITIES,
  GROWTH_INDUSTRIES,
  SOLUTION_PAGES,
} from "../../lib/growth-catalog";
import {
  buildBreadcrumbJsonLd,
  buildPageMetadata,
  canonicalUrlForPath,
} from "../../lib/seo";

export const metadata: Metadata = buildPageMetadata({
  title: "B2B & Local Business Lead Directory India (225+ Markets)",
  description:
    "Browse 225+ verified Indian local business lead markets across Delhi NCR, Mumbai, Bengaluru, Hyderabad, Pune, Surat, Indore & more—unlock B2B leads from ₹1.",
  path: "/leads",
  keywords: [
    "B2B lead directory India",
    "local business leads by city",
    "Google Maps business leads India",
    "LeadGlut ₹1 leads",
  ],
});

export default function LeadsDirectoryPage() {
  const breadcrumbs = buildBreadcrumbJsonLd([
    { name: "Home", path: "/" },
    { name: "Lead Directory", path: "/leads" },
  ]);

  const directorySchema = {
    "@context": "https://schema.org",
    "@type": "CollectionPage",
    name: "LeadGlut B2B & Local Business Lead Directory India",
    url: canonicalUrlForPath("/leads"),
    mainEntity: {
      "@type": "ItemList",
      itemListElement: SOLUTION_PAGES.map((sol, idx) => ({
        "@type": "ListItem",
        position: idx + 1,
        name: sol.title,
        url: canonicalUrlForPath(`/solutions/${sol.slug}`),
      })),
    },
  };

  return (
    <GrowthShell>
      <StructuredData data={breadcrumbs} />
      <StructuredData data={directorySchema} />
      <section className="growth-hero-card">
        <span className="panel-kicker">
          {GROWTH_INDUSTRIES.length * GROWTH_CITIES.length}+ Indian B2B Lead Markets
        </span>
        <h1>Find verified local business leads across India, from ₹1/lead.</h1>
        <p>
          Explore industry and city playbooks built for digital marketing agencies, web designers, SEO freelancers, and local sales teams across 15 major metros. Filter by city or niche below to preview outreach scripts and launch discovery.
        </p>
        <div className="growth-cta-row">
          <Link className="primary-button" href="/?signup=1">
            Open Live Lead Finder <span>→</span>
          </Link>
          <Link className="share-pill-btn" href="/tools">
            Try 6 Free Agency Tools
          </Link>
        </div>
        <ShareActions
          url={canonicalUrlForPath("/leads")}
          title="225+ Local Business Lead Markets in India — LeadGlut"
          text="Explore verified B2B & Google Maps business lead markets across 15 Indian cities from ₹1/lead:"
        />
      </section>

      <section style={{ marginTop: 40 }} aria-labelledby="solutions-heading">
        <span className="panel-kicker">Workflows &amp; Comparisons</span>
        <h2 id="solutions-heading" style={{ marginTop: 8, fontSize: 28 }}>
          Popular agency outreach workflows &amp; guides
        </h2>
        <div className="growth-grid-3">
          {SOLUTION_PAGES.map((sol) => (
            <article key={sol.slug} className="growth-card">
              <span className="panel-kicker">{sol.kicker}</span>
              <h3>{sol.title}</h3>
              <p>{sol.metaDescription}</p>
              <Link className="share-pill-btn" href={`/solutions/${sol.slug}`}>
                Explore workflow →
              </Link>
            </article>
          ))}
        </div>
      </section>

      <section style={{ marginTop: 48 }} aria-labelledby="industries-dir-heading">
        <span className="panel-kicker">
          Browse {GROWTH_INDUSTRIES.length} Industries × {GROWTH_CITIES.length} Cities
        </span>
        <h2 id="industries-dir-heading" style={{ marginTop: 8, fontSize: 28 }}>
          All {GROWTH_INDUSTRIES.length * GROWTH_CITIES.length} local lead generation markets
        </h2>
        <LeadsDirectoryBrowser
          cities={GROWTH_CITIES.map((c) => ({
            slug: c.slug,
            name: c.name,
            state: c.state,
            hubs: c.hubs,
          }))}
          industries={GROWTH_INDUSTRIES.map((ind) => ({
            slug: ind.slug,
            name: ind.name,
            categoryQuery: ind.categoryQuery,
            typicalRetainerInr: ind.typicalRetainerInr,
          }))}
        />
      </section>
    </GrowthShell>
  );
}
