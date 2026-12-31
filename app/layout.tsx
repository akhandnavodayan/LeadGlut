import type { Metadata, Viewport } from "next";
import { GlobalErrorReporter } from "../components/GlobalErrorReporter";
import { PwaInstaller } from "../components/PwaInstaller";
import { ToastViewport } from "../components/ToastViewport";
import { resolveCanonicalOrigin } from "../lib/seo";
import { THEME_INIT_SCRIPT } from "../lib/theme-script";
import "./globals.css";

function resolveMetadataBase() {
  const origin = resolveCanonicalOrigin();
  try {
    return new URL(origin);
  } catch {
    return new URL("https://leadglut.in");
  }
}

const googleVerification =
  process.env.GOOGLE_SITE_VERIFICATION?.trim() ||
  "9i8nlMTJ44nu6ovps5eSmODbWPSelsLiv8Z6mn4LD0I";
const bingVerification =
  process.env.BING_SITE_VERIFICATION?.trim() ||
  "A2BDB62497F21E176CF70BD9291BA32B";

export const metadata: Metadata = {
  metadataBase: resolveMetadataBase(),
  applicationName: "LeadGlut",
  title: {
    default: "LeadGlut — B2B Lead Generation India, Google Maps Leads & WhatsApp CRM",
    template: "%s — LeadGlut",
  },
  description:
    "Find verified B2B and local business leads in India from ₹1 per lead. Google Maps lead finder, agency CRM pipeline, and WhatsApp, SMS & Email outreach automation.",
  keywords: [
    "B2B lead generation India",
    "local business leads",
    "Google Maps lead finder",
    "WhatsApp outreach automation",
    "CRM for agencies",
    "LeadGlut",
  ],
  authors: [{ name: "Akhand Pratap Singh" }, { name: "Webglut", url: "https://webglut.in" }],
  creator: "Webglut",
  publisher: "Webglut",
  category: "Business",
  alternates: {
    canonical: "/",
  },
  openGraph: {
    type: "website",
    locale: "en_IN",
    siteName: "LeadGlut",
    title: "LeadGlut — B2B Lead Generation India, Google Maps Leads & WhatsApp CRM",
    description:
      "Find verified B2B and local business leads in India from ₹1 per lead. Google Maps lead finder, CRM pipeline, and WhatsApp, SMS & Email outreach.",
  },
  twitter: {
    card: "summary_large_image",
    title: "LeadGlut — B2B Lead Generation India, Google Maps Leads & WhatsApp CRM",
    description:
      "Find verified B2B and local business leads in India from ₹1 per lead. Google Maps lead finder, CRM pipeline, and WhatsApp, SMS & Email outreach.",
  },
  ...(googleVerification || bingVerification
    ? {
        verification: {
          ...(googleVerification ? { google: googleVerification } : {}),
          ...(bingVerification ? { other: { "msvalidate.01": bingVerification } } : {}),
        },
      }
    : {}),
  manifest: "/manifest.webmanifest",
  appleWebApp: {
    capable: true,
    statusBarStyle: "default",
    title: "LeadGlut",
  },
  icons: {
    icon: [
      { url: "/icon.svg", type: "image/svg+xml" },
    ],
    shortcut: "/icon.svg",
    apple: "/apple-icon",
  },
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#ffffff" },
    { media: "(prefers-color-scheme: dark)", color: "#0d1412" },
  ],
};

const themeInitScript = THEME_INIT_SCRIPT;

export default function RootLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        <link
          rel="alternate"
          type="text/plain"
          href="/llms.txt"
          title="LeadGlut LLM Summary"
        />
        <script dangerouslySetInnerHTML={{ __html: themeInitScript }} />
      </head>
      <body>
        <a className="skip-link" href="#main-content">
          Skip to main content
        </a>
        <GlobalErrorReporter />
        <PwaInstaller />
        {children}
        <ToastViewport />
      </body>
    </html>
  );
}
