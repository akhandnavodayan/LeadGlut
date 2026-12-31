import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { GrowthShell } from "../../../components/pages/GrowthShell";
import { CopyPitchButton } from "../../../components/seo/CopyPitchButton";
import { ShareActions } from "../../../components/seo/ShareActions";
import { StructuredData } from "../../../components/seo/StructuredData";
import {
  GROWTH_CITIES,
  GROWTH_INDUSTRIES,
  listAllLeadSlugPairs,
  parseLeadSlug,
} from "../../../lib/growth-catalog";
import {
  buildBreadcrumbJsonLd,
  buildPageMetadata,
  canonicalUrlForPath,
} from "../../../lib/seo";

export const dynamicParams = false;

export function generateStaticParams() {
  return listAllLeadSlugPairs().map((item) => ({ slug: item.slug }));
}

export async function generateMetadata({
  params,
}: {
  params: Promise<{ slug: string }>;
}): Promise<Metadata> {
  const { slug } = await params;
  const match = parseLeadSlug(slug);
  if (!match) {
    return buildPageMetadata({
      title: "Lead Market Not Found",
      description: "Browse verified Indian B2B lead markets on LeadGlut.",
      path: "/leads",
      noindex: true,
    });
  }
  const { industry, city } = match;
  return buildPageMetadata({
    title: `${industry.name} Leads in ${city.name} — ₹1/Lead B2B Finder`,
    description: `Find verified ${industry.name.toLowerCase()} in ${city.name} (${city.hubs.slice(0, 3).join(", ")}). Unlock phone numbers, audit website gaps, and start WhatsApp & SMS outreach for ₹1 per lead.`,
    path: `/leads/${slug}`,
    keywords: [
      `${industry.categoryQuery} leads ${city.name}`,
      `${industry.name} database ${city.name}`,
      `B2B leads ${city.name}`,
      "LeadGlut ₹1 leads",
    ],
  });
}

export default async function LeadCityIndustryPage({
  params,
}: {
  params: Promise<{ slug: string }>;
}) {
  const { slug } = await params;
  const match = parseLeadSlug(slug);
  if (!match) notFound();

  const { industry, city } = match;
  const pageUrl = canonicalUrlForPath(`/leads/${slug}`);
  const pitch = industry.samplePitch(city.name);
  const startHref = `/?signup=1&niche=${encodeURIComponent(industry.categoryQuery)}&city=${encodeURIComponent(city.name)}`;

  const breadcrumbs = buildBreadcrumbJsonLd([
    { name: "Home", path: "/" },
    { name: "Lead Directory", path: "/leads" },
    { name: `${industry.name} in ${city.name}`, path: `/leads/${slug}` },
  ]);

  const faqJsonLd = {
    "@context": "https://schema.org",
    "@type": "FAQPage",
    mainEntity: [
      ...industry.faqs.map((f) => ({
        "@type": "Question",
        name: f.question,
        acceptedAnswer: { "@type": "Answer", text: f.answer },
      })),
      {
        "@type": "Question",
        name: `How much does it cost to unlock ${industry.name.toLowerCase()} leads in ${city.name}?`,
        acceptedAnswer: {
          "@type": "Answer",
          text: `On LeadGlut Pay-As-You-Go, each verified ${industry.singular.toLowerCase()} lead in ${city.name} costs ₹1 with ₹0 mandatory monthly subscription.`,
        },
      },
    ],
  };

  const otherCities = GROWTH_CITIES.filter((c) => c.slug !== city.slug).slice(0, 5);
  const otherIndustries = GROWTH_INDUSTRIES.filter((i) => i.slug !== industry.slug).slice(0, 5);

  return (
    <GrowthShell>
      <StructuredData data={breadcrumbs} />
      <StructuredData data={faqJsonLd} />

      <nav aria-label="Breadcrumb" style={{ marginBottom: 18, fontSize: 13 }}>
        <Link href="/">Home</Link> · <Link href="/leads">Lead Directory</Link> ·{" "}
        <span>{industry.name} in {city.name}</span>
      </nav>

      <section className="growth-hero-card">
        <span className="panel-kicker">
          {city.name} ({city.state}) · Typ. Retainer {industry.typicalRetainerInr}
        </span>
        <h1>
          {industry.name} Leads in {city.name} — ₹1 per Qualified Lead
        </h1>
        <p>
          {city.marketNote} Target high-intent {industry.name.toLowerCase()} across {city.hubs.join(", ")}, inspect website gaps, and message decision-makers directly via WhatsApp Web, SIM SMS, and Email.
        </p>
        <div className="growth-cta-row">
          <Link className="primary-button" href={startHref}>
            Find {industry.categoryQuery} in {city.name} <span>→</span>
          </Link>
          <Link className="share-pill-btn" href="/tools/website-audit-checklist">
            Website Audit Grader
          </Link>
          <Link className="share-pill-btn" href="/tools/roi-calculator">
            Calculate ROI at ₹1/Lead
          </Link>
        </div>
        <ShareActions
          url={pageUrl}
          title={`${industry.name} Leads in ${city.name} — LeadGlut`}
          text={`Verified ${industry.name.toLowerCase()} leads in ${city.name} starting at ₹1/lead:`}
        />
      </section>

      <section className="growth-grid-2">
        <article className="growth-card">
          <span className="panel-kicker">High-Converting Audit Angles</span>
          <h2>Why {industry.name.toLowerCase()} in {city.name} buy right now</h2>
          <ul style={{ margin: 0, paddingLeft: 18, display: "grid", gap: 8, fontSize: 14, lineHeight: 1.55 }}>
            {industry.auditAngles.map((angle, idx) => (
              <li key={idx}>{angle}</li>
            ))}
          </ul>
        </article>

        <article className="growth-card">
          <span className="panel-kicker">Target Micro-Markets in {city.name}</span>
          <h2>Top business corridors to search first</h2>
          <p>Focus discovery runs in LeadGlut across these active neighborhoods:</p>
          <div className="growth-chip-grid">
            {city.hubs.map((hub) => (
              <span key={hub} className="growth-link-chip">
                {hub}
              </span>
            ))}
          </div>
          <p style={{ marginTop: 8 }}>
            <strong>Unit Economics:</strong> 100 qualified leads = ₹100 wallet spend vs one retainer ({industry.typicalRetainerInr}).
          </p>
        </article>
      </section>

      <section className="growth-card" style={{ marginTop: 24 }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 10 }}>
          <div>
            <span className="panel-kicker">Ready-to-Send Cold Outreach Script</span>
            <h2>High-reply WhatsApp / SMS pitch for {industry.name} in {city.name}</h2>
          </div>
          <CopyPitchButton text={pitch} label="Copy WhatsApp script" />
        </div>
        <div className="growth-pitch-box">{pitch}</div>
      </section>

      <section className="growth-card" style={{ marginTop: 24 }}>
        <span className="panel-kicker">Frequently Asked Questions</span>
        <h2>{industry.name} in {city.name} — Answers</h2>
        <div className="faq-list" style={{ marginTop: 12 }}>
          {industry.faqs.map((faq, idx) => (
            <details key={faq.question} open={idx === 0}>
              <summary>{faq.question}</summary>
              <p>{faq.answer}</p>
            </details>
          ))}
          <details>
            <summary>How much does it cost to unlock {industry.name.toLowerCase()} leads in {city.name}?</summary>
            <p>
              Each qualified lead unlocked in LeadGlut costs ₹1 on Pay-As-You-Go. Optional Growth Plans (₹1–₹3/month) remove the &ldquo;Powered by LeadGlut&rdquo; WhatsApp footer and unlock team seats.
            </p>
          </details>
        </div>
      </section>

      <section className="growth-grid-2" style={{ marginTop: 28 }}>
        <article className="growth-card">
          <h3>{industry.name} in other cities</h3>
          <div className="growth-chip-grid">
            {otherCities.map((c) => (
              <Link key={c.slug} className="growth-link-chip" href={`/leads/${industry.slug}-in-${c.slug}`}>
                {c.name}
              </Link>
            ))}
          </div>
        </article>
        <article className="growth-card">
          <h3>More niches in {city.name}</h3>
          <div className="growth-chip-grid">
            {otherIndustries.map((ind) => (
              <Link key={ind.slug} className="growth-link-chip" href={`/leads/${ind.slug}-in-${city.slug}`}>
                {ind.name}
              </Link>
            ))}
          </div>
        </article>
      </section>
    </GrowthShell>
  );
}
