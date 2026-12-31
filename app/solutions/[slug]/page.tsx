import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { GrowthShell } from "../../../components/pages/GrowthShell";
import { ShareActions } from "../../../components/seo/ShareActions";
import { StructuredData } from "../../../components/seo/StructuredData";
import {
  GROWTH_CITIES,
  SOLUTION_PAGES,
  getSolutionBySlug,
} from "../../../lib/growth-catalog";
import {
  buildBreadcrumbJsonLd,
  buildPageMetadata,
  canonicalUrlForPath,
} from "../../../lib/seo";

export const dynamicParams = false;

export function generateStaticParams() {
  return SOLUTION_PAGES.map((s) => ({ slug: s.slug }));
}

export async function generateMetadata({
  params,
}: {
  params: Promise<{ slug: string }>;
}): Promise<Metadata> {
  const { slug } = await params;
  const spec = getSolutionBySlug(slug);
  if (!spec) {
    return buildPageMetadata({
      title: "Solution Not Found",
      description: "Explore LeadGlut solutions.",
      path: "/leads",
      noindex: true,
    });
  }
  return buildPageMetadata({
    title: spec.metaTitle,
    description: spec.metaDescription,
    path: `/solutions/${slug}`,
  });
}

export default async function SolutionDetailPage({
  params,
}: {
  params: Promise<{ slug: string }>;
}) {
  const { slug } = await params;
  const spec = getSolutionBySlug(slug);
  if (!spec) notFound();

  const breadcrumbs = buildBreadcrumbJsonLd([
    { name: "Home", path: "/" },
    { name: "Lead Directory", path: "/leads" },
    { name: spec.title, path: `/solutions/${slug}` },
  ]);

  const faqSchema = {
    "@context": "https://schema.org",
    "@type": "FAQPage",
    mainEntity: spec.faqs.map((f) => ({
      "@type": "Question",
      name: f.question,
      acceptedAnswer: { "@type": "Answer", text: f.answer },
    })),
  };

  return (
    <GrowthShell>
      <StructuredData data={breadcrumbs} />
      <StructuredData data={faqSchema} />

      <section className="growth-hero-card">
        <span className="panel-kicker">{spec.kicker}</span>
        <h1>{spec.headline}</h1>
        <p>{spec.intro}</p>
        <div className="growth-cta-row">
          <Link className="primary-button" href={spec.ctaHref}>
            {spec.ctaLabel}
          </Link>
          <Link className="share-pill-btn" href="/tools">
            Free Growth Tools
          </Link>
        </div>
        <ShareActions
          url={canonicalUrlForPath(`/solutions/${slug}`)}
          title={spec.metaTitle}
          text={spec.metaDescription}
        />
      </section>

      <section className="growth-grid-3">
        {spec.highlights.map((item) => (
          <article key={item.title} className="growth-card">
            <h2>{item.title}</h2>
            <p>{item.body}</p>
          </article>
        ))}
      </section>

      <section className="growth-card" style={{ marginTop: 28 }}>
        <span className="panel-kicker">Popular Cities</span>
        <h2>Start finding leads in major Indian hubs</h2>
        <div className="growth-chip-grid">
          {GROWTH_CITIES.map((city) => (
            <Link
              key={city.slug}
              className="growth-link-chip"
              href={`/leads/dentists-in-${city.slug}`}
            >
              Dentists in {city.name}
            </Link>
          ))}
        </div>
      </section>

      <section className="growth-card" style={{ marginTop: 24 }}>
        <span className="panel-kicker">FAQ</span>
        <h2>Common questions</h2>
        <div className="faq-list" style={{ marginTop: 10 }}>
          {spec.faqs.map((faq, idx) => (
            <details key={faq.question} open={idx === 0}>
              <summary>{faq.question}</summary>
              <p>{faq.answer}</p>
            </details>
          ))}
        </div>
      </section>
    </GrowthShell>
  );
}
