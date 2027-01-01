import type { Metadata } from "next";
import { HomeClient } from "../components/pages/HomeClient";
import { StructuredData } from "../components/seo/StructuredData";
import { loadAppPricingSettings } from "../lib/pricing-config";
import { adminServices } from "../lib/firebase-admin";
import {
  buildHomeJsonLd,
  buildPageMetadata,
  HOME_PAGE_DESCRIPTION,
  HOME_PAGE_TITLE,
} from "../lib/seo";

export const metadata: Metadata = buildPageMetadata({
  title: HOME_PAGE_TITLE,
  absoluteTitle: true,
  description: HOME_PAGE_DESCRIPTION,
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

export default async function HomePage() {
  let db: unknown = null;
  try {
    db = adminServices().db;
  } catch {
    db = null;
  }
  const initialPricing = await loadAppPricingSettings({ db });
  return (
    <>
      <StructuredData data={buildHomeJsonLd()} />
      <HomeClient initialPricing={initialPricing} />
    </>
  );
}
