import type { Metadata } from "next";
import { GlobalErrorReporter } from "../components/GlobalErrorReporter";
import { ToastViewport } from "../components/ToastViewport";
import { THEME_INIT_SCRIPT } from "../lib/theme-script";
import "./globals.css";

export const metadata: Metadata = {
  title: "LeadGlut — Find your next customer",
  description: "Intent-led leads for ambitious teams.",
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
        {children}
        <ToastViewport />
      </body>
    </html>
  );
}
