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
  title: "Agency Lead Generation ROI Calculator (₹1/Lead Economics) — LeadGlut",
  description:
    "Calculate your monthly agency profit, cost per acquired client (CAC), and break-even return when unlocking local business leads at ₹1/lead.",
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
    </GrowthShell>
  );
}
