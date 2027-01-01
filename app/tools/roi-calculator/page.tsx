import type { Metadata } from "next";
import Link from "next/link";
import { GrowthShell } from "../../../components/pages/GrowthShell";
import { ShareActions } from "../../../components/seo/ShareActions";
import { StructuredData } from "../../../components/seo/StructuredData";
import { RoiCalculatorTool } from "../../../components/tools/RoiCalculatorTool";
import {
  buildBreadcrumbJsonLd,
  buildPageMetadata,
  canonicalUrlForPath,
} from "../../../lib/seo";

const PAGE_URL = canonicalUrlForPath("/tools/roi-calculator");

export const metadata: Metadata = buildPageMetadata({
  title: "Agency Lead Gen ROI Calculator (₹1/Lead)",
  description:
    "Estimate agency profit, client acquisition cost and break-even return from local business leads at ₹1 each.",
  path: "/tools/roi-calculator",
  keywords: [
    "lead generation ROI calculator India",
    "agency client acquisition calculator",
    "cost per lead calculator INR",
    "LeadGlut ₹1 ROI",
  ],
});

export default function RoiCalculatorPage() {
  const breadcrumbs = buildBreadcrumbJsonLd([
    { name: "Home", path: "/" },
    { name: "Free Tools", path: "/tools" },
    { name: "Lead Gen ROI Calculator", path: "/tools/roi-calculator" },
  ]);

  const appSchema = {
    "@context": "https://schema.org",
    "@type": "WebApplication",
    name: "LeadGlut Agency Lead Gen ROI Calculator",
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
        name: "What is the minimum budget needed to test LeadGlut?",
        acceptedAnswer: {
          "@type": "Answer",
          text: "Wallet recharges start from ₹1 via Razorpay UPI and qualified leads unlock at ₹1 each—so even ₹100 unlocks 100 targeted businesses with zero monthly subscription lock-in.",
        },
      },
      {
        "@type": "Question",
        name: "Do Growth Plans cost extra on top of my lead credits?",
        acceptedAnswer: {
          "@type": "Answer",
          text: "Growth Plans (₹1, ₹2, or ₹3 per month) also include matching wallet credits, remove the LeadGlut WhatsApp footer, and unlock 2–15 team seats.",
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
        <span>Lead Gen ROI Calculator</span>
      </nav>

      <section className="growth-hero-card">
        <span className="panel-kicker">Interactive Calculator · INR Unit Economics</span>
        <h1>Agency Lead Generation ROI Calculator</h1>
        <p>
          Plug in your monthly outreach volume, realistic WhatsApp/call reply rate, and average retainer value in ₹ to see how quickly ₹1-per-lead prospecting pays for itself.
        </p>
        <ShareActions
          url={PAGE_URL}
          title="Agency Lead Gen ROI Calculator (₹1/lead) — LeadGlut"
          text="Forecast monthly client revenue and CAC at ₹1/lead:"
        />
      </section>

      <RoiCalculatorTool />

      <section className="growth-grid-3" style={{ marginTop: 28 }}>
        <article className="growth-card">
          <h3>225+ Lead Markets</h3>
          <p>Explore Indian cities &amp; local industries with active B2B demand.</p>
          <Link className="share-pill-btn" href="/leads">Browse directory →</Link>
        </article>
        <article className="growth-card">
          <h3>INR Proposal Maker</h3>
          <p>Turn ROI projections into a clean WhatsApp retainer proposal.</p>
          <Link className="share-pill-btn" href="/tools/agency-proposal-maker">Open builder →</Link>
        </article>
        <article className="growth-card">
          <h3>₹1/Lead Workspace</h3>
          <p>Start Pay-As-You-Go lead discovery on LeadGlut homepage.</p>
          <Link className="share-pill-btn" href="/">LeadGlut Home →</Link>
        </article>
      </section>
    </GrowthShell>
  );
}
