import type { Metadata } from "next";
import Link from "next/link";
import { InfoPage } from "../../components/pages/InfoPage";
import { ContactPage as ContactForm } from "../../components/pages/ContactPage";
import { StructuredData } from "../../components/seo/StructuredData";
import {
  buildBreadcrumbJsonLd,
  buildContactPageJsonLd,
  buildPageMetadata,
} from "../../lib/seo";

export const metadata: Metadata = buildPageMetadata({
  title: "Contact LeadGlut — Sales, Agency Plans & Workspace Support",
  description:
    "Contact LeadGlut for B2B lead discovery questions, ₹1/lead wallet billing, WhatsApp/SMS outreach setup, or multi-seat agency onboarding in India.",
  path: "/contact",
  keywords: [
    "Contact LeadGlut",
    "LeadGlut support",
    "LeadGlut agency plans",
    "Webglut contact",
  ],
});

export default function ContactPage() {
  const breadcrumbs = buildBreadcrumbJsonLd([
    { name: "Home", path: "/" },
    { name: "Contact", path: "/contact" },
  ]);
  const contactJsonLd = buildContactPageJsonLd();

  return (
    <>
      <StructuredData data={breadcrumbs} />
      <StructuredData data={contactJsonLd} />
      <InfoPage
        eyebrow="Contact"
        title="Let’s make your next conversation count."
        intro="Have a question about LeadGlut, ₹1-per-lead wallet billing, or multi-seat agency workflows? We’re here to help."
      >
        <section className="contact-intro">
          <span className="contact-intro-icon">
            <svg width="22" height="22" viewBox="0 0 172 172" fill="currentColor" aria-hidden="true">
              <path d="M21.5,21.5v129h64.5v-32.25v-64.5v-32.25zM86,53.75c0,17.7805 14.4695,32.25 32.25,32.25c17.7805,0 32.25,-14.4695 32.25,-32.25c0,-17.7805 -14.4695,-32.25 -32.25,-32.25c-17.7805,0 -32.25,14.4695 -32.25,32.25zM118.25,86c-17.7805,0 -32.25,14.4695 -32.25,32.25c0,17.7805 14.4695,32.25 32.25,32.25c17.7805,0 32.25,-14.4695 32.25,-32.25c0,-17.7805 -14.4695,-32.25 -32.25,-32.25z" />
            </svg>
          </span>
          <div>
            <h2>We’re here to help.</h2>
            <p>
              Choose the best way to reach our team, or review{" "}
              <Link href="/#pricing">pricing &amp; FAQ</Link> and{" "}
              <Link href="/our-story">our story</Link>.
            </p>
          </div>
        </section>
        <section className="contact-grid">
          <div className="contact-card">
            <span className="contact-icon" aria-hidden="true">✉</span>
            <h2>Email us</h2>
            <p>For product questions, agency onboarding, and general enquiries.</p>
            <a href="mailto:hello@leadglut.com">hello@leadglut.com</a>
          </div>
          <div className="contact-card">
            <span className="contact-icon" aria-hidden="true">?</span>
            <h2>Need help?</h2>
            <p>Questions about Razorpay top-ups, WhatsApp Web linking, or team seats?</p>
            <a href="mailto:support@leadglut.com">support@leadglut.com</a>
          </div>
        </section>
        <ContactForm />
        <section className="info-callout">
          <span className="panel-kicker">A quick note</span>
          <h2>We usually reply within one business day.</h2>
          <p>
            Include the email connected to your workspace so we can assist you faster. Review our{" "}
            <Link href="/privacy">Privacy Policy</Link> anytime.
          </p>
        </section>
      </InfoPage>
    </>
  );
}
