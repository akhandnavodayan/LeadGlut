import type { Metadata } from "next";

export const PRIMARY_CANONICAL_ORIGIN = "https://leadglut.in";
export const HOME_PAGE_TITLE = "LeadGlut — B2B Lead Generation & WhatsApp CRM India";
export const HOME_PAGE_DESCRIPTION =
  "Verified local business leads in India from ₹1/lead. Find Google Maps leads, track CRM follow-ups, and automate WhatsApp.";
export const OPERATOR_NAME = "Webglut";
export const OPERATOR_URL = "https://webglut.in";
export const FOUNDER_NAME = "Akhand Pratap Singh";

export const OFFICIAL_SOCIAL_PROFILES = [
  {
    platform: "Instagram",
    label: "Instagram @leadglut",
    handle: "@leadglut",
    url: "https://www.instagram.com/leadglut/",
  },
  {
    platform: "Instagram",
    label: "Instagram @webglut_agency",
    handle: "@webglut_agency",
    url: "https://www.instagram.com/webglut_agency/",
  },
  {
    platform: "Peerlist",
    label: "Peerlist",
    handle: "leadglut",
    url: "https://peerlist.io/leadglut",
  },
  {
    platform: "LinkedIn",
    label: "LinkedIn",
    handle: "leadglut",
    url: "https://www.linkedin.com/in/leadglut/",
  },
  {
    platform: "Product Hunt",
    label: "Product Hunt",
    handle: "@leadglut",
    url: "https://www.producthunt.com/@leadglut",
  },
  {
    platform: "X",
    label: "X @LeadGlut",
    handle: "@LeadGlut",
    url: "https://x.com/LeadGlut",
  },
] as const;

export const SECONDARY_PUBLIC_HOSTS = new Set([
  "www.leadglut.in",
  "webglut.me",
  "www.webglut.me",
]);

export const AI_GEO_CRAWLER_USER_AGENTS = [
  "OAI-SearchBot",
  "GPTBot",
  "PerplexityBot",
  "ClaudeBot",
  "Google-Extended",
  "Applebot-Extended",
  "Bingbot",
] as const;

export const PRIVATE_DISALLOW_PATHS = [
  "/admin",
  "/api/",
  "/login",
  "/reset-password",
  "/team/",
  "/audit/",
  "/quote/",
  "/__/auth/",
];

export const LANDING_FAQS = [
  {
    question: "What is LeadGlut?",
    answer:
      "LeadGlut is an Indian B2B and local business lead generation workspace operated by Webglut. It helps digital agencies, freelancers, and sales teams discover verified businesses on Google Maps, inspect website quality, organize prospects in a CRM pipeline, and launch WhatsApp Web, SMS, and Email outreach from one dashboard.",
  },
  {
    question: "How much does LeadGlut cost per lead?",
    answer:
      "Pay-As-You-Go pricing on LeadGlut is ₹1 per qualified unlocked lead with free platform access and zero mandatory monthly fees. You can recharge your wallet from ₹1 via Razorpay UPI or cards, or activate Starter Growth (₹1/month), Agency Pro (₹2/month), or Scale Agency (₹3/month) plans to remove the LeadGlut WhatsApp footer and unlock extra team seats.",
  },
  {
    question: "Does LeadGlut support WhatsApp and SMS outreach?",
    answer:
      "Yes. LeadGlut includes integrated WhatsApp Web QR linking, SIM/Google Messages SMS dispatch, and SMTP/Gmail Email outreach inside the same CRM workspace. Teams can use dynamic message templates, opt-out (DND) tracking, follow-up alerts, and rate-limited outreach queues.",
  },
  {
    question: "Who is LeadGlut built for?",
    answer:
      "LeadGlut is built for digital marketing agencies, web developers, SEO and performance freelancers, and local B2B service businesses across India that want high-intent local prospects without expensive monthly per-seat SaaS retainers.",
  },
  {
    question: "What makes a LeadGlut business lead qualified?",
    answer:
      "Leads are discovered against the exact industry category, city or location, and digital-presence signals you choose—such as businesses without a website, outdated sites, or verified phone and social contact availability—so you only spend ₹1 per lead you unlock.",
  },
  {
    question: "Can my agency team share the same workspace?",
    answer:
      "Yes. Owners can invite managers and telecallers to collaborate on one shared Saved Leads CRM, assign prospects by role, track follow-up reminders, and sync unlocked leads externally through webhooks to Google Sheets, Pabbly Connect, or Zapier.",
  },
] as const;

export const AEO_ANSWER_BLOCKS = [
  {
    id: "what-is-leadglut",
    kicker: "Platform summary",
    question: "What is LeadGlut?",
    answer:
      "LeadGlut is an India-first B2B lead discovery, CRM, and outreach workspace by Webglut. Agencies and sales teams search local Google Maps businesses, filter prospects missing websites or digital presence, unlock verified phone and social contacts for ₹1 per lead, and manage WhatsApp, SMS, and Email follow-ups from one place.",
  },
  {
    id: "how-discovery-works",
    kicker: "Local discovery",
    question: "How does LeadGlut find verified local business leads?",
    answer:
      "Enter any niche and Indian city inside Find Leads to scan live business profiles, websites, ratings, and contact channels. LeadGlut groups matching prospects cleanly so you avoid duplicate scraping, review fit scores first, and pay only ₹1 from your wallet when you unlock a qualified business lead.",
  },
  {
    id: "outreach-crm-sync",
    kicker: "Multichannel outreach",
    question: "How do WhatsApp, SMS, and CRM sync work?",
    answer:
      "Unlocked leads flow straight into Saved Leads with CRM stages, call notes, due reminders, and automated outreach queues. Connect your own WhatsApp Web session, Google Messages SIM SMS, or email templates, trigger instant audit and quote links, and stream new lead events to Google Sheets, Pabbly, or Zapier via webhooks.",
  },
] as const;

export function isStagingEnvironmentOrHost(host = ""): boolean {
  if (process.env.IS_STAGING === "1" || process.env.MONGODB_DB === "leadglut_staging") {
    return true;
  }
  const siteUrl = process.env.NEXT_PUBLIC_SITE_URL || process.env.APP_BASE_URL || "";
  return /^staging\./i.test(host) || /staging\./i.test(siteUrl);
}

export function normalizeHost(rawHost: string | null | undefined): string {
  return String(rawHost || "")
    .split(",")[0]
    .trim()
    .toLowerCase()
    .replace(/:\d+$/, "");
}

export function resolveCanonicalOrigin(rawEnvUrl?: string | null): string {
  const candidate = (
    rawEnvUrl ??
    process.env.APP_URL ??
    process.env.NEXT_PUBLIC_SITE_URL ??
    PRIMARY_CANONICAL_ORIGIN
  )
    .toString()
    .trim();
  if (!candidate) return PRIMARY_CANONICAL_ORIGIN;
  try {
    const parsed = new URL(candidate);
    const host = normalizeHost(parsed.host);
    if (SECONDARY_PUBLIC_HOSTS.has(host) || host === "leadglut.in") {
      return PRIMARY_CANONICAL_ORIGIN;
    }
    return parsed.origin.replace(/\/+$/, "");
  } catch {
    return PRIMARY_CANONICAL_ORIGIN;
  }
}

export function canonicalUrlForPath(pathname = "/"): string {
  const cleanPath = pathname === "/" ? "/" : `/${pathname.replace(/^\/+/, "")}`;
  const origin = resolveCanonicalOrigin();
  return cleanPath === "/" ? `${origin}/` : `${origin}${cleanPath}`;
}

export function resolveSecondaryDomainRedirect(params: {
  method: string;
  host: string;
  pathname: string;
  search?: string;
}): string | null {
  const upperMethod = String(params.method || "GET").toUpperCase();
  if (upperMethod !== "GET" && upperMethod !== "HEAD") return null;

  const cleanHost = normalizeHost(params.host);
  if (!cleanHost || isStagingEnvironmentOrHost(cleanHost)) return null;
  if (!SECONDARY_PUBLIC_HOSTS.has(cleanHost)) return null;

  const pathname = params.pathname || "/";
  const isRedirectablePublicRoute =
    pathname === "/" ||
    pathname === "/our-story" ||
    pathname === "/contact" ||
    pathname === "/privacy" ||
    pathname === "/leads" ||
    pathname.startsWith("/leads/") ||
    pathname === "/tools" ||
    pathname.startsWith("/tools/") ||
    pathname.startsWith("/solutions/") ||
    pathname === "/sitemap.xml" ||
    pathname === "/llms.txt" ||
    pathname === "/llms-full.txt";

  if (!isRedirectablePublicRoute) return null;

  const search = params.search || "";
  return `${PRIMARY_CANONICAL_ORIGIN}${pathname}${search}`;
}

export function buildPageMetadata(options: {
  title: string;
  absoluteTitle?: boolean;
  description: string;
  path: string;
  keywords?: string[];
  noindex?: boolean;
}): Metadata {
  const staging = isStagingEnvironmentOrHost();
  const origin = resolveCanonicalOrigin();
  const cleanPath = options.path === "/" ? "/" : `/${options.path.replace(/^\/+/, "")}`;
  const canonical = cleanPath === "/" ? `${origin}/` : `${origin}${cleanPath}`;
  const imageUrl = `${origin}/opengraph-image`;
  const noindex = Boolean(options.noindex || staging);

  return {
    title: options.absoluteTitle ? { absolute: options.title } : options.title,
    description: options.description,
    ...(options.keywords?.length ? { keywords: options.keywords } : {}),
    alternates: {
      canonical: cleanPath === "/" ? "/" : cleanPath,
      ...(noindex
        ? {}
        : {
            languages: {
              "en-IN": canonical,
              "x-default": canonical,
            },
          }),
    },
    robots: noindex
      ? { index: false, follow: false, nocache: true }
      : {
          index: true,
          follow: true,
          googleBot: {
            index: true,
            follow: true,
            "max-image-preview": "large",
            "max-snippet": -1,
            "max-video-preview": -1,
          },
        },
    openGraph: {
      type: "website",
      locale: "en_IN",
      url: canonical,
      siteName: "LeadGlut",
      title: options.title,
      description: options.description,
      images: [
        {
          url: imageUrl,
          width: 1200,
          height: 630,
          alt: "LeadGlut — Verified B2B & Local Business Leads, CRM, and WhatsApp Outreach",
        },
      ],
    },
    twitter: {
      card: "summary_large_image",
      title: options.title,
      description: options.description,
      images: [imageUrl],
    },
  };
}

export function serializeJsonLd(payload: unknown): string {
  return JSON.stringify(payload)
    .replace(/</g, "\\u003c")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");
}

export function buildHomeJsonLd() {
  const origin = resolveCanonicalOrigin();
  const rootUrl = `${origin}/`;
  const sameAsUrls = OFFICIAL_SOCIAL_PROFILES.map((item) => item.url);
  return {
    "@context": "https://schema.org",
    "@graph": [
      {
        "@type": "Organization",
        "@id": `${origin}/#organization`,
        name: "LeadGlut",
        alternateName: OPERATOR_NAME,
        url: rootUrl,
        logo: {
          "@type": "ImageObject",
          "@id": `${origin}/#logo`,
          url: `${origin}/logo.png`,
          contentUrl: `${origin}/logo.png`,
          width: 512,
          height: 512,
          encodingFormat: "image/png",
          caption: "LeadGlut",
        },
        image: { "@id": `${origin}/#logo` },
        founder: {
          "@type": "Person",
          name: FOUNDER_NAME,
        },
        parentOrganization: {
          "@type": "Organization",
          name: OPERATOR_NAME,
          url: OPERATOR_URL,
        },
        email: "hello@leadglut.com",
        sameAs: sameAsUrls,
        contactPoint: [
          {
            "@type": "ContactPoint",
            contactType: "customer support",
            email: "support@leadglut.com",
            url: `${origin}/contact`,
            areaServed: "IN",
            availableLanguage: ["English", "Hindi"],
          },
        ],
      },
      {
        "@type": "WebSite",
        "@id": `${origin}/#website`,
        name: "LeadGlut",
        url: rootUrl,
        description: HOME_PAGE_DESCRIPTION,
        publisher: {
          "@id": `${origin}/#organization`,
        },
        inLanguage: "en-IN",
      },
      {
        "@type": "WebPage",
        "@id": `${origin}/#webpage`,
        url: rootUrl,
        name: HOME_PAGE_TITLE,
        isPartOf: { "@id": `${origin}/#website` },
        about: { "@id": `${origin}/#software` },
        primaryImageOfPage: {
          "@type": "ImageObject",
          url: `${origin}/opengraph-image`,
          width: 1200,
          height: 630,
        },
        description: HOME_PAGE_DESCRIPTION,
        inLanguage: "en-IN",
      },
      {
        "@type": "WebApplication",
        "@id": `${origin}/#software`,
        name: "LeadGlut",
        applicationCategory: "BusinessApplication",
        operatingSystem: "Web",
        browserRequirements: "Requires JavaScript. Modern desktop or mobile browser.",
        url: rootUrl,
        image: `${origin}/opengraph-image`,
        screenshot: `${origin}/opengraph-image`,
        creator: { "@id": `${origin}/#organization` },
        featureList:
          "Google Maps & local business lead discovery across India, Website audit scoring & missing-website filtering, Pay-per-lead ₹1 wallet pricing via Razorpay UPI and Cards, CRM pipeline stages & follow-up due alerts, WhatsApp Web & SIM SMS outreach, Role-based team seats, Outbound webhooks for Google Sheets, Pabbly Connect & Zapier",
        offers: [
          {
            "@type": "Offer",
            name: "Pay-As-You-Go Lead Unlock",
            price: "1",
            priceCurrency: "INR",
            availability: "https://schema.org/InStock",
            url: `${origin}/#pricing`,
            description: "₹1 per qualified local business lead unlocked, zero monthly fee.",
          },
          {
            "@type": "Offer",
            name: "Starter Growth Plan",
            price: "1",
            priceCurrency: "INR",
            availability: "https://schema.org/InStock",
            url: `${origin}/#pricing`,
            description: "₹1/month with ₹1 wallet credit, 2 team seats, white-label WhatsApp, and 3 webhooks.",
          },
          {
            "@type": "Offer",
            name: "Agency Pro Plan",
            price: "2",
            priceCurrency: "INR",
            availability: "https://schema.org/InStock",
            url: `${origin}/#pricing`,
            description: "₹2/month with ₹2 wallet credits, 5 team seats, white-label WhatsApp, and 5 webhooks.",
          },
          {
            "@type": "Offer",
            name: "Scale Agency Plan",
            price: "3",
            priceCurrency: "INR",
            availability: "https://schema.org/InStock",
            url: `${origin}/#pricing`,
            description: "₹3/month with ₹3 wallet credits, 15 team seats, white-label WhatsApp, and 10 webhooks.",
          },
        ],
      },
      {
        "@type": "FAQPage",
        "@id": `${origin}/#faq`,
        mainEntity: LANDING_FAQS.map((item) => ({
          "@type": "Question",
          name: item.question,
          acceptedAnswer: {
            "@type": "Answer",
            text: item.answer,
          },
        })),
      },
    ],
  };
}

export function buildBreadcrumbJsonLd(items: Array<{ name: string; path: string }>) {
  const origin = resolveCanonicalOrigin();
  return {
    "@context": "https://schema.org",
    "@type": "BreadcrumbList",
    itemListElement: items.map((item, idx) => ({
      "@type": "ListItem",
      position: idx + 1,
      name: item.name,
      item: item.path === "/" ? origin : `${origin}/${item.path.replace(/^\/+/, "")}`,
    })),
  };
}

export function buildContactPageJsonLd() {
  const origin = resolveCanonicalOrigin();
  return {
    "@context": "https://schema.org",
    "@type": "ContactPage",
    name: "Contact LeadGlut",
    url: `${origin}/contact`,
    description: "Contact LeadGlut sales, agency support, or workspace onboarding assistance.",
    mainEntity: {
      "@type": "Organization",
      name: "LeadGlut",
      url: `${origin}/`,
      email: "hello@leadglut.com",
      sameAs: OFFICIAL_SOCIAL_PROFILES.map((item) => item.url),
      contactPoint: [
        {
          "@type": "ContactPoint",
          contactType: "sales",
          email: "hello@leadglut.com",
          availableLanguage: ["English", "Hindi"],
        },
        {
          "@type": "ContactPoint",
          contactType: "customer support",
          email: "support@leadglut.com",
          availableLanguage: ["English", "Hindi"],
        },
      ],
    },
  };
}
