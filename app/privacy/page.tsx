import type { Metadata } from "next";
import Link from "next/link";
import { InfoPage } from "../../components/pages/InfoPage";
import { StructuredData } from "../../components/seo/StructuredData";
import { buildBreadcrumbJsonLd, buildPageMetadata } from "../../lib/seo";

export const metadata: Metadata = buildPageMetadata({
  title: "Privacy Policy — LeadGlut Data Practices & Account Security",
  description:
    "How LeadGlut protects account credentials, workspace CRM data, Razorpay payment status, and DND outreach preferences for businesses and agencies.",
  path: "/privacy",
  keywords: [
    "LeadGlut privacy policy",
    "LeadGlut data security",
    "Webglut privacy",
  ],
});

export default function PrivacyPage() {
  const breadcrumbs = buildBreadcrumbJsonLd([
    { name: "Home", path: "/" },
    { name: "Privacy", path: "/privacy" },
  ]);

  return (
    <>
      <StructuredData data={breadcrumbs} />
      <InfoPage
        eyebrow="Privacy"
        title="Your data should work for you, not against you."
        intro="This page explains how LeadGlut (operated by Webglut) collects, isolates, and protects account, workspace, billing, and lead outreach data."
      >
        <section className="privacy-row">
          <span className="info-section-number">01</span>
          <div>
            <h2>What we collect</h2>
            <p>
              We collect the information needed to create your account, operate your workspace CRM, verify +91 phone numbers, process Razorpay wallet payments, and provide customer support. This includes your name, email address, workspace activity, and verified billing status.
            </p>
          </div>
        </section>
        <section className="privacy-row">
          <span className="info-section-number">02</span>
          <div>
            <h2>How we use it</h2>
            <p>
              We use this information strictly to operate{" "}
              <Link href="/">LeadGlut lead discovery and outreach</Link>, enforce role-based access control across workspaces, honor DND opt-out preferences, prevent abuse, and send service notifications. We never sell your personal information.
            </p>
          </div>
        </section>
        <section className="privacy-row">
          <span className="info-section-number">03</span>
          <div>
            <h2>Your choices</h2>
            <p>
              You can update, export, or request deletion of your account information, or ask questions via our{" "}
              <Link href="/contact">Contact page</Link> or by emailing{" "}
              <a href="mailto:privacy@leadglut.com">privacy@leadglut.com</a>. Learn more about the team on{" "}
              <Link href="/our-story">Our story</Link>.
            </p>
          </div>
        </section>
        <p className="info-updated">Last updated: 31 December 2026</p>
      </InfoPage>
    </>
  );
}
