import type { Metadata, Viewport } from "next";
import { GlobalErrorReporter } from "../components/GlobalErrorReporter";
import { PwaInstaller } from "../components/PwaInstaller";
import { ToastViewport } from "../components/ToastViewport";
import { THEME_INIT_SCRIPT } from "../lib/theme-script";
import "./globals.css";

function resolveMetadataBase() {
  const raw = process.env.APP_URL || process.env.NEXT_PUBLIC_SITE_URL || "https://leadglut.in";
  try {
    return new URL(raw);
  } catch {
    return new URL("https://leadglut.in");
  }
}

export const metadata: Metadata = {
  metadataBase: resolveMetadataBase(),
  title: "LeadGlut — Find your next customer",
  description: "Intent-led leads for ambitious teams.",
  manifest: "/manifest.webmanifest",
  appleWebApp: {
    capable: true,
    statusBarStyle: "default",
    title: "LeadGlut",
  },
  icons: {
    icon: "/icon.svg",
    apple: "/icon.svg",
  },
};

export const viewport: Viewport = {
  themeColor: "#0f172a",
};

const themeInitScript = THEME_INIT_SCRIPT;

export default function RootLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="en" suppressHydrationWarning>
      <head>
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
