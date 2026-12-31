import type { Metadata } from "next";
import { HomeClient } from "../components/pages/HomeClient";
import { StructuredData } from "../components/seo/StructuredData";
import { buildHomeJsonLd, buildPageMetadata } from "../lib/seo";

export const metadata: Metadata = buildPageMetadata({
  title: "LeadGlut — B2B Lead Generation India, Google Maps Leads & WhatsApp CRM",
  absoluteTitle: true,
  description:
    "Find verified B2B & local business leads in India from ₹1 per lead. Search Google Maps businesses, track CRM follow-ups, and automate WhatsApp, SMS & Email outreach.",
  path: "/",
  keywords: [
    "B2B lead generation India",
    "local business leads",
    "Google Maps lead finder",
    "WhatsApp outreach automation",
    "CRM for agencies",
    "pay per lead ₹1",
    "LeadGlut",
  ],
});

export default function HomePage() {
  return (
    <>
      <StructuredData data={buildHomeJsonLd()} />
      <HomeClient />
    </>
  );
}
