import type { Metadata } from "next";
import Link from "next/link";
import { InfoPage } from "../../components/pages/InfoPage";
import { StructuredData } from "../../components/seo/StructuredData";
import { buildBreadcrumbJsonLd, buildPageMetadata } from "../../lib/seo";

export const metadata: Metadata = buildPageMetadata({
  title: "Our Story — B2B Lead Generation & Agency CRM in India",
  description:
    "How LeadGlut (operated by Webglut) helps Indian agencies and small sales teams discover local business leads from ₹1 per lead with built-in WhatsApp and CRM tools.",
  path: "/our-story",
  keywords: [
    "about LeadGlut",
    "Webglut B2B lead generation",
    "Akhand Pratap Singh LeadGlut",
    "Indian agency CRM software",
  ],
});

export default function OurStoryPage() {
  const breadcrumbs = buildBreadcrumbJsonLd([
    { name: "Home", path: "/" },
    { name: "Our story", path: "/our-story" },
  ]);

  return (
    <>
      <StructuredData data={breadcrumbs} />
      <InfoPage
        eyebrow="Our story"
        title="Better growth starts with better conversations."
        intro="LeadGlut was created by Webglut to make finding verified local business customers across India feel less like a hunt and more like a clear, repeatable ₹1-per-lead workflow."
      >
        <section className="info-feature">
          <div>
            <span className="info-section-number">01</span>
            <h2>Built for agencies and teams that do more with less.</h2>
          </div>
          <p>
            Small agencies, freelancers, and local B2B teams should not need a heavy enterprise retainer just to find verified prospects. Founded by{" "}
            <strong>Akhand Pratap Singh</strong> under{" "}
            <a href="https://webglut.in" rel="noopener noreferrer" target="_blank">
              Webglut
            </a>
            , LeadGlut combines Google Maps business discovery, instant website audits, CRM tracking, and WhatsApp, SMS, and Email outreach in one focused workspace.
          </p>
        </section>
        <section className="info-stat-grid">
          <div>
            <strong>01</strong>
            <h3>Signal over noise</h3>
            <p>
              Search local businesses by category, city, and digital gaps so your outreach starts with verified intent.
            </p>
          </div>
          <div>
            <strong>02</strong>
            <h3>Simple by default</h3>
            <p>
              Keep discovery, CRM stages, follow-up alerts, and WhatsApp/SMS templates unified inside{" "}
              <Link href="/">one LeadGlut workspace</Link>.
            </p>
          </div>
          <div>
            <strong>03</strong>
            <h3>Fair for every team</h3>
            <p>
              Pay just ₹1 per qualified unlocked lead, or scale seats and webhooks transparently. Need onboarding help?{" "}
              <Link href="/contact">Contact our team</Link>.
            </p>
          </div>
        </section>
        <section className="info-callout">
          <span className="panel-kicker">Our promise</span>
          <h2>Practical tools. Better conversations.</h2>
          <p>
            We keep LeadGlut transparent, fast, and aligned with privacy best practices documented in our{" "}
            <Link href="/privacy">Privacy Policy</Link>.
          </p>
        </section>
      </InfoPage>
    </>
  );
}
