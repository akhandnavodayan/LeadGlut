import type { Metadata, Viewport } from "next";
import { GlobalErrorReporter } from "../components/GlobalErrorReporter";
import { GrowthAttributionTracker } from "../components/GrowthAttributionTracker";
import { MotionFeelRoot } from "../components/MotionFeel";
import { PwaInstaller } from "../components/PwaInstaller";
import { ToastViewport } from "../components/ToastViewport";
import {
  HOME_PAGE_DESCRIPTION,
  HOME_PAGE_TITLE,
  PRIMARY_CANONICAL_ORIGIN,
  resolveCanonicalOrigin,
} from "../lib/seo";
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
    default: HOME_PAGE_TITLE,
    template: "%s — LeadGlut",
  },
  description: HOME_PAGE_DESCRIPTION,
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
    languages: {
      "en-IN": `${PRIMARY_CANONICAL_ORIGIN}/`,
      "x-default": `${PRIMARY_CANONICAL_ORIGIN}/`,
    },
  },
  openGraph: {
    type: "website",
    locale: "en_IN",
    siteName: "LeadGlut",
    title: HOME_PAGE_TITLE,
    description: HOME_PAGE_DESCRIPTION,
  },
  twitter: {
    card: "summary_large_image",
    title: HOME_PAGE_TITLE,
    description: HOME_PAGE_DESCRIPTION,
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
      { url: "/icon-48.png", sizes: "48x48", type: "image/png" },
      { url: "/icon-96.png", sizes: "96x96", type: "image/png" },
      { url: "/icon-192.png", sizes: "192x192", type: "image/png" },
      { url: "/icon-512.png", sizes: "512x512", type: "image/png" },
      { url: "/favicon.ico", sizes: "48x48 32x32 16x16", type: "image/x-icon" },
    ],
    shortcut: "/favicon.ico",
    apple: "/apple-icon",
  },
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#f5f4fb" },
    { media: "(prefers-color-scheme: dark)", color: "#0e0f17" },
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
        <GrowthAttributionTracker />
        <PwaInstaller />
        <MotionFeelRoot>{children}</MotionFeelRoot>
        <ToastViewport />
      </body>
    </html>
  );
}
