import type { Metadata } from "next";
import { cookies } from "next/headers";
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

type HomeSearchParams = Promise<Record<string, string | string[] | undefined>>;

export default async function HomePage({
  searchParams,
}: {
  searchParams?: HomeSearchParams;
}) {
  const [cookieStore, resolvedParams] = await Promise.all([
    cookies(),
    searchParams ?? Promise.resolve({} as Record<string, string | string[] | undefined>),
  ]);

  const tabParam = typeof resolvedParams?.tab === "string" ? resolvedParams.tab.trim() : "";
  const hasPublicModalParam =
    resolvedParams?.auth === "signin" || resolvedParams?.signup === "1";

  const initialSessionHint = Boolean(
    !hasPublicModalParam &&
      (cookieStore.has("lg_2fa_session") ||
        cookieStore.get("leadglut_ui_hint")?.value === "1" ||
        tabParam),
  );

  return (
    <>
      <StructuredData data={buildHomeJsonLd()} />
      <HomeClient initialSessionHint={initialSessionHint} />
    </>
  );
}
